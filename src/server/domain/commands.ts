/**
 * The single authoritative command path for bids and auction lifecycle actions.
 * HTTP routes and Socket.IO handlers both call `executeCommand`.
 *
 * Every command carries an idempotency key bound to (actor, action, payload hash).
 * Accepted and rejected outcomes are both recorded, so a retry with the same key
 * returns the original outcome; reuse with a different payload is rejected.
 */
import crypto from 'node:crypto';
import { antiSnipeDeadline, bidEligibility, checkBidAmount, isSquadFull, maxLegalBid } from '@shared/rules';
import { commandEnvelopeSchema, type AdminCommand, type BidCommand, type CommandEnvelope } from '@shared/schemas';
import type { BidRejectReason, CommandResult } from '@shared/types';
import { isUniqueViolation, Prisma, type Tx } from '../db';
import { AppError, forbidden, invalidState, notFound, validation } from '../errors';
import type { Auction } from '../generated/prisma/client';
import { writeAudit } from './audit';
import type { Actor, Ctx } from './context';
import {
  applyFemaleFirst,
  basePriceFor,
  currentRoundId,
  femaleFirstOrder,
  freezeLot,
  nextQueuePosition,
  playerSnapshot,
  queueAppearance,
  queuedWithGender,
  settleLot,
  unfreezeLot,
  writeQueueOrder,
} from './lots';
import { buildRevealSlides } from './reveal';
import { bidRulesOf, squadRulesOf, teamFundsOf } from './rules-of';
import { dbNow, emitEvent, lockAppearanceRow, lockTeamRows, scheduleJob, settleJobKey, withAuctionTx } from './tx';

export const BID_REJECT_MESSAGES: Record<BidRejectReason, string> = {
  WRONG_LOT: 'That player is no longer up for bidding',
  LOT_NOT_LIVE: 'Bidding is not open for this player',
  AUCTION_PAUSED: 'The auction is paused',
  RECOVERY: 'The auction is paused for recovery review',
  EXPIRED: 'Bidding time has expired',
  STALE_AMOUNT: 'The price has changed — review the new amount',
  INVALID_AMOUNT: 'Bid amounts must be in steps of the bid increment',
  STALE_VERSION: 'The lot changed before your bid arrived — review and bid again',
  ALREADY_LEADING: 'Your team already holds the highest bid',
  SQUAD_FULL: 'Your squad is full',
  INSUFFICIENT_FUNDS: 'Your team cannot afford this bid',
  NOT_CAPTAIN: 'You are not the captain of a team in this auction',
  PLAYER_UNAVAILABLE: 'This player is no longer available',
};

function rejectBid(reason: BidRejectReason, details?: unknown): never {
  throw new AppError('BID_REJECTED', BID_REJECT_MESSAGES[reason], { reason, details });
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys
    .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
    .join(',')}}`;
}

export function hashRequest(env: CommandEnvelope): string {
  return crypto
    .createHash('sha256')
    .update(canonicalJson({ auctionId: env.auctionId, expectedVersion: env.expectedVersion, command: env.command }))
    .digest('hex');
}

interface HandlerCtx {
  tx: Tx;
  ctx: Ctx;
  actor: Actor;
  auction: Auction;
  idempotencyKey: string;
}

type HandlerResult = { version: number; data: Record<string, unknown> };

async function readAuction(tx: Tx, auctionId: string): Promise<Auction> {
  const a = await tx.auction.findUnique({ where: { id: auctionId } });
  if (!a) throw notFound('Auction');
  return a;
}

// ---------------------------------------------------------------------------
// Bid
// ---------------------------------------------------------------------------

async function handleBid(h: HandlerCtx, cmd: BidCommand): Promise<HandlerResult> {
  const { tx, actor, auction } = h;
  if (actor.role !== 'CAPTAIN' || !actor.userId) throw forbidden('Only captains can bid');

  // Authorisation is derived from the session's user, never from a submitted team id.
  const membership = await tx.team.findFirst({
    where: { auctionId: auction.id, captainUserId: actor.userId, archivedAt: null },
    select: { id: true },
  });
  if (!membership) rejectBid('NOT_CAPTAIN');
  const user = await tx.user.findUnique({ where: { id: actor.userId }, select: { isActive: true } });
  if (!user?.isActive) rejectBid('NOT_CAPTAIN');
  return placeBid(h, membership.id, cmd, 'CAPTAIN');
}

/**
 * Shared bid placement for captain bids and admin-recorded (called-out) bids.
 * Every rule is identical; only the source of the team id differs.
 */
async function placeBid(
  h: HandlerCtx,
  teamId: string,
  cmd: { appearanceId: string; amount: number; expectedLotVersion: number },
  source: 'CAPTAIN' | 'ADMIN',
  /**
   * finalSale: the auctioneer's "Mark sold" price, recorded just before the sale.
   * When the event waits for the auctioneer at timer end, it is allowed after the
   * deadline (bidding is closed, the auctioneer decides) and never extends the timer.
   */
  opts: { finalSale?: boolean } = {},
): Promise<HandlerResult> {
  const { tx, actor, auction } = h;
  if (auction.recoveryRequired) rejectBid('RECOVERY');
  if (auction.status === 'PAUSED') rejectBid('AUCTION_PAUSED');
  if (auction.status !== 'LIVE') rejectBid('LOT_NOT_LIVE');
  if (!auction.activeAppearanceId || auction.activeAppearanceId !== cmd.appearanceId) rejectBid('WRONG_LOT');

  await lockAppearanceRow(tx, cmd.appearanceId);
  await lockTeamRows(tx, [teamId]);
  const lot = await tx.appearance.findUniqueOrThrow({ where: { id: cmd.appearanceId } });
  const team = await tx.team.findUniqueOrThrow({ where: { id: teamId } });

  if (lot.status === 'PAUSED') rejectBid('AUCTION_PAUSED');
  if (lot.status !== 'LIVE' || !lot.deadlineAt) rejectBid('LOT_NOT_LIVE');

  // Deadline decision uses database time evaluated after all locks are held.
  const now = await dbNow(tx);
  const decidingAfterTimer = !!opts.finalSale && auction.holdAtTimerEnd;
  if (lot.deadlineAt.getTime() <= now.getTime() && !decidingAfterTimer) rejectBid('EXPIRED');

  const player = await tx.player.findUnique({ where: { id: lot.playerId }, select: { availability: true } });
  const enrollment = await tx.enrollment.findUnique({ where: { id: lot.enrollmentId }, select: { status: true } });
  if (player?.availability !== 'AVAILABLE' || enrollment?.status === 'WITHDRAWN') rejectBid('PLAYER_UNAVAILABLE');

  if (lot.version !== cmd.expectedLotVersion) {
    rejectBid('STALE_VERSION', { lotVersion: lot.version });
  }

  const bidRules = bidRulesOf(auction);
  const squadRules = squadRulesOf(auction);
  const elig = bidEligibility({
    auctionStatus: auction.status,
    recoveryRequired: auction.recoveryRequired,
    lot: { status: lot.status, basePrice: lot.basePrice, highestAmount: lot.highestAmount, leadingTeamId: lot.leadingTeamId },
    team: { id: team.id, ...teamFundsOf(team, auction) },
    bidRules,
    squadRules,
  });
  if (!elig.ok) {
    const map: Record<string, BidRejectReason> = {
      ALREADY_LEADING: 'ALREADY_LEADING',
      SQUAD_FULL: 'SQUAD_FULL',
      INSUFFICIENT_FUNDS: 'INSUFFICIENT_FUNDS',
      PAUSED: 'AUCTION_PAUSED',
      RECOVERY: 'RECOVERY',
      EXPIRED: 'EXPIRED',
    };
    rejectBid(map[elig.reason] ?? 'LOT_NOT_LIVE', { nextAmount: elig.amount, maxBid: elig.maxBid });
  }
  // Exact next amount, or (if the event allows jump bids) a higher amount on the increment grid within the team's max bid.
  const amountCheck = checkBidAmount(cmd.amount, elig.amount, elig.maxBid, bidRules);
  if (!amountCheck.ok) rejectBid(amountCheck.reason, { nextAmount: elig.amount, maxBid: elig.maxBid });

  const sequence = lot.bidCount + 1;
  const bid = await tx.bid.create({
    data: {
      auctionId: auction.id,
      appearanceId: lot.id,
      teamId: team.id,
      userId: actor.userId!,
      amount: cmd.amount,
      sequence,
      idempotencyKey: h.idempotencyKey,
      createdAt: now,
    },
  });

  const newDeadline = antiSnipeDeadline(now.getTime(), lot.deadlineAt.getTime(), {
    enabled: auction.antiSnipeEnabled && !opts.finalSale,
    windowSec: auction.antiSnipeWindowSec,
    resetSec: auction.antiSnipeResetSec,
  });
  const extended = newDeadline > lot.deadlineAt.getTime();
  const updated = await tx.appearance.update({
    where: { id: lot.id },
    data: {
      highestAmount: cmd.amount,
      leadingTeamId: team.id,
      leadingBidId: bid.id,
      bidCount: sequence,
      version: { increment: 1 },
      ...(extended ? { deadlineAt: new Date(newDeadline), deadlineVersion: { increment: 1 } } : {}),
    },
  });
  if (extended) {
    await scheduleJob(tx, {
      type: 'SETTLE_LOT',
      auctionId: auction.id,
      appearanceId: lot.id,
      dedupeKey: settleJobKey(lot.id, updated.deadlineVersion),
      runAt: new Date(newDeadline),
      payload: { deadlineVersion: updated.deadlineVersion },
    });
  }
  const version = await emitEvent(
    tx,
    auction.id,
    'BID_ACCEPTED',
    { appearanceId: lot.id, teamId: team.id, amount: cmd.amount, sequence, extended, enteredBy: source },
    actor.userId,
  );
  if (source === 'ADMIN') {
    await writeAudit(tx, actor, {
      action: 'bid.recordedByAdmin',
      auctionId: auction.id,
      entityType: 'Bid',
      entityId: bid.id,
      after: { team: team.name, amount: cmd.amount, player: lot.playerName, sequence },
    });
  }
  return {
    version,
    data: {
      bidId: bid.id,
      amount: cmd.amount,
      sequence,
      teamId: team.id,
      lotVersion: updated.version,
      deadlineAt: updated.deadlineAt?.toISOString() ?? null,
      extended,
    },
  };
}

// ---------------------------------------------------------------------------
// Admin lifecycle
// ---------------------------------------------------------------------------

function requireStatus(auction: Auction, allowed: Auction['status'][], action: string) {
  if (!allowed.includes(auction.status)) {
    throw invalidState(`Cannot ${action} while the auction is ${auction.status}`, 'WRONG_STATUS');
  }
}

async function getActiveLot(tx: Tx, auction: Auction, appearanceId: string) {
  if (!auction.activeAppearanceId || auction.activeAppearanceId !== appearanceId) {
    throw invalidState('That player is not the active lot', 'WRONG_LOT');
  }
  await lockAppearanceRow(tx, appearanceId);
  return tx.appearance.findUniqueOrThrow({ where: { id: appearanceId } });
}

async function startLot(h: HandlerCtx, appearanceId: string): Promise<HandlerResult> {
  const { tx, auction, actor } = h;
  requireStatus(auction, ['LIVE'], 'start bidding');
  if (auction.recoveryRequired) throw invalidState('Resolve the recovery pause first', 'RECOVERY');
  if (auction.activeAppearanceId) throw invalidState('Another player is already up for bidding', 'ACTIVE_LOT');
  await lockAppearanceRow(tx, appearanceId);
  const lot = await tx.appearance.findUnique({ where: { id: appearanceId } });
  if (!lot || lot.auctionId !== auction.id) throw notFound('Queued player');
  if (lot.status !== 'QUEUED') throw invalidState('That player is not in the queue', 'NOT_QUEUED');
  const player = await tx.player.findUniqueOrThrow({ where: { id: lot.playerId } });
  const enrollment = await tx.enrollment.findUniqueOrThrow({ where: { id: lot.enrollmentId } });
  if (player.availability !== 'AVAILABLE' || enrollment.status === 'WITHDRAWN' || player.archivedAt) {
    throw invalidState(`${player.fullName} is not available`, 'PLAYER_UNAVAILABLE');
  }
  const owned = await tx.rosterEntry.findFirst({ where: { auctionId: auction.id, playerId: player.id, releasedAt: null } });
  if (owned) throw invalidState(`${player.fullName} already belongs to a team`, 'ALREADY_OWNED');

  const now = await dbNow(tx);
  const deadlineAt = new Date(now.getTime() + auction.playerTimerSec * 1000);
  const updated = await tx.appearance.update({
    where: { id: lot.id },
    data: {
      ...playerSnapshot(player), // freeze profile details as of the moment bidding starts
      status: 'LIVE',
      startedAt: now,
      deadlineAt,
      remainingMs: null,
      deadlineVersion: { increment: 1 },
      version: { increment: 1 },
    },
  });
  await tx.enrollment.update({ where: { id: enrollment.id }, data: { status: 'ACTIVE' } });
  await tx.auction.update({
    where: { id: auction.id },
    data: { activeAppearanceId: lot.id, onDeckAppearanceId: null, lastResultAppearanceId: null, resultUntil: null },
  });
  await scheduleJob(tx, {
    type: 'SETTLE_LOT',
    auctionId: auction.id,
    appearanceId: lot.id,
    dedupeKey: settleJobKey(lot.id, updated.deadlineVersion),
    runAt: deadlineAt,
    payload: { deadlineVersion: updated.deadlineVersion },
  });
  const version = await emitEvent(
    tx,
    auction.id,
    'LOT_STARTED',
    { appearanceId: lot.id, playerName: player.fullName, basePrice: lot.basePrice, deadlineAt: deadlineAt.toISOString() },
    actor.userId,
  );
  return { version, data: { appearanceId: lot.id, deadlineAt: deadlineAt.toISOString() } };
}

async function firstQueued(tx: Tx, auctionId: string) {
  return tx.appearance.findFirst({
    where: { auctionId, status: 'QUEUED' },
    orderBy: [{ queuePosition: 'asc' }, { createdAt: 'asc' }],
  });
}

export async function pauseAuctionInTx(
  tx: Tx,
  auction: Auction,
  actor: Actor,
  opts: { reason: string | null; recovery: boolean },
): Promise<number> {
  const now = await dbNow(tx);
  let remainingMs: number | null = null;
  if (auction.activeAppearanceId) remainingMs = await freezeLot(tx, auction.activeAppearanceId, now);
  await tx.auction.update({
    where: { id: auction.id },
    data: {
      status: 'PAUSED',
      pausedAt: now,
      pauseReason: opts.reason,
      ...(opts.recovery ? { recoveryRequired: true, recoveryReason: opts.reason, recoveryAt: now } : {}),
    },
  });
  return emitEvent(
    tx,
    auction.id,
    opts.recovery ? 'RECOVERY_PAUSE' : 'AUCTION_STATUS',
    { status: 'PAUSED', reason: opts.reason, remainingMs, recovery: opts.recovery },
    actor.userId,
  );
}

async function handleAdmin(h: HandlerCtx, cmd: AdminCommand): Promise<HandlerResult> {
  const { tx, auction, actor, ctx } = h;
  if (actor.role !== 'ADMIN' && actor.role !== 'SYSTEM') throw forbidden('Administrator access required');

  switch (cmd.type) {
    case 'AUCTION_START': {
      requireStatus(auction, ['READY'], 'start the event');
      const teams = await tx.team.count({ where: { auctionId: auction.id, archivedAt: null } });
      if (teams < 2) throw invalidState('At least two teams are required to start');
      const now = await dbNow(tx);
      // Optional start countdown: live screens count down to this moment (server time), then show the teams.
      const countdownSec = cmd.countdownSec ?? 0;
      const startCountdownUntil = countdownSec > 0 ? new Date(now.getTime() + countdownSec * 1000) : null;
      await tx.auction.update({ where: { id: auction.id }, data: { status: 'LIVE', startedAt: auction.startedAt ?? now, startCountdownUntil } });
      const version = await emitEvent(tx, auction.id, 'AUCTION_STATUS', { status: 'LIVE', countdownSec }, actor.userId);
      return { version, data: { status: 'LIVE', countdownSec } };
    }

    case 'AUCTION_PAUSE': {
      requireStatus(auction, ['LIVE'], 'pause');
      const version = await pauseAuctionInTx(tx, auction, actor, { reason: cmd.reason ?? null, recovery: false });
      return { version, data: { status: 'PAUSED' } };
    }

    case 'AUCTION_RESUME': {
      requireStatus(auction, ['PAUSED'], 'resume');
      const now = await dbNow(tx);
      // After a recovery pause captains always get a fair window back. A normal pause of a lot
      // that was already waiting for the auctioneer (timer over) resumes still closed.
      const minMs = auction.recoveryRequired ? ctx.config.recoveryMinResumeSec * 1000 : auction.holdAtTimerEnd ? 0 : 1000;
      let deadline: { deadlineAt: Date; remainingMs: number } | null = null;
      if (auction.activeAppearanceId) deadline = await unfreezeLot(tx, auction.id, auction.activeAppearanceId, now, minMs);
      await tx.auction.update({
        where: { id: auction.id },
        data: { status: 'LIVE', pausedAt: null, pauseReason: null, recoveryRequired: false, recoveryReason: null },
      });
      const version = await emitEvent(
        tx,
        auction.id,
        'AUCTION_STATUS',
        { status: 'LIVE', resumedFromRecovery: auction.recoveryRequired, remainingMs: deadline?.remainingMs ?? null },
        actor.userId,
      );
      return { version, data: { status: 'LIVE', deadlineAt: deadline?.deadlineAt.toISOString() ?? null } };
    }

    case 'AUCTION_COMPLETE': {
      requireStatus(auction, ['LIVE', 'PAUSED'], 'complete the event');
      if (auction.activeAppearanceId) {
        throw invalidState('Settle or cancel the active player before ending the event', 'ACTIVE_LOT');
      }
      const now = await dbNow(tx);
      await tx.auction.update({
        where: { id: auction.id },
        data: { status: 'COMPLETED', completedAt: now, onDeckAppearanceId: null, recoveryRequired: false, musicPlaying: false, revealStep: null },
      });
      await tx.job.updateMany({
        where: { auctionId: auction.id, status: 'PENDING' },
        data: { status: 'SKIPPED', result: 'auction completed', finishedAt: now },
      });
      const version = await emitEvent(tx, auction.id, 'AUCTION_STATUS', { status: 'COMPLETED' }, actor.userId);
      return { version, data: { status: 'COMPLETED' } };
    }

    case 'AUCTION_REOPEN': {
      // Corrections after the event: back to PAUSED, where teams, captains, budgets, rules and
      // sales can be changed through their usual checked paths. Nothing is deleted; the reason
      // is audited, and "End event" completes it again.
      requireStatus(auction, ['COMPLETED'], 'reopen the event');
      const now = await dbNow(tx);
      await tx.auction.update({
        where: { id: auction.id },
        data: { status: 'PAUSED', completedAt: null, pausedAt: now, pauseReason: 'Results are being corrected', revealStep: null },
      });
      await writeAudit(tx, actor, { action: 'auction.reopen', auctionId: auction.id, entityType: 'Auction', entityId: auction.id, reason: cmd.reason });
      const version = await emitEvent(tx, auction.id, 'AUCTION_STATUS', { status: 'PAUSED', reopened: true }, actor.userId);
      return { version, data: { status: 'PAUSED' } };
    }

    case 'LOT_SELECT': {
      requireStatus(auction, ['READY', 'LIVE', 'PAUSED'], 'select a player');
      if (cmd.appearanceId) {
        const lot = await tx.appearance.findUnique({ where: { id: cmd.appearanceId } });
        if (!lot || lot.auctionId !== auction.id || lot.status !== 'QUEUED') throw invalidState('That player is not in the queue');
      }
      await tx.auction.update({ where: { id: auction.id }, data: { onDeckAppearanceId: cmd.appearanceId } });
      const version = await emitEvent(tx, auction.id, 'LOT_ON_DECK', { appearanceId: cmd.appearanceId }, actor.userId);
      return { version, data: { appearanceId: cmd.appearanceId } };
    }

    case 'LOT_START':
      return startLot(h, cmd.appearanceId);

    case 'ADMIN_BID': {
      // A bid called out in the room, recorded by the auctioneer for a team. Same validation as captain bids.
      if (!actor.userId) throw forbidden('Only a signed-in administrator can record bids');
      const team = await tx.team.findFirst({ where: { id: cmd.teamId, auctionId: auction.id, archivedAt: null }, select: { id: true } });
      if (!team) throw notFound('Team');
      return placeBid(h, team.id, cmd, 'ADMIN');
    }

    case 'ADVANCE_NEXT': {
      requireStatus(auction, ['LIVE', 'PAUSED'], 'advance');
      if (auction.activeAppearanceId) throw invalidState('A player is still up for bidding', 'ACTIVE_LOT');
      const next = auction.onDeckAppearanceId
        ? await tx.appearance.findUnique({ where: { id: auction.onDeckAppearanceId } })
        : await firstQueued(tx, auction.id);
      const onDeck = next && next.status === 'QUEUED' ? next.id : null;
      await tx.auction.update({
        where: { id: auction.id },
        data: { lastResultAppearanceId: null, resultUntil: null, onDeckAppearanceId: onDeck },
      });
      const version = await emitEvent(tx, auction.id, 'LOT_ON_DECK', { appearanceId: onDeck }, actor.userId);
      return { version, data: { appearanceId: onDeck } };
    }

    case 'LOT_ADD_TIME': {
      requireStatus(auction, ['LIVE', 'PAUSED'], 'add time');
      const lot = await getActiveLot(tx, auction, cmd.appearanceId);
      const addMs = cmd.seconds * 1000;
      let deadlineAt: Date | null = null;
      if (lot.status === 'LIVE' && lot.deadlineAt) {
        const now = await dbNow(tx);
        const base = Math.max(lot.deadlineAt.getTime(), now.getTime());
        deadlineAt = new Date(base + addMs);
        const updated = await tx.appearance.update({
          where: { id: lot.id },
          data: { deadlineAt, deadlineVersion: { increment: 1 }, version: { increment: 1 } },
        });
        await scheduleJob(tx, {
          type: 'SETTLE_LOT',
          auctionId: auction.id,
          appearanceId: lot.id,
          dedupeKey: settleJobKey(lot.id, updated.deadlineVersion),
          runAt: deadlineAt,
          payload: { deadlineVersion: updated.deadlineVersion },
        });
      } else if (lot.status === 'PAUSED') {
        await tx.appearance.update({
          where: { id: lot.id },
          data: { remainingMs: (lot.remainingMs ?? 0) + addMs, version: { increment: 1 } },
        });
      } else {
        throw invalidState('This lot is not active');
      }
      const version = await emitEvent(
        tx,
        auction.id,
        'TIMER_CHANGED',
        { appearanceId: lot.id, addedSeconds: cmd.seconds, deadlineAt: deadlineAt?.toISOString() ?? null },
        actor.userId,
      );
      return { version, data: { deadlineAt: deadlineAt?.toISOString() ?? null } };
    }

    case 'LOT_CLOSE':
    case 'LOT_MARK_UNSOLD': {
      requireStatus(auction, ['LIVE', 'PAUSED'], 'settle a player');
      const lot = await getActiveLot(tx, auction, cmd.appearanceId);
      if (lot.version !== cmd.expectedLotVersion) {
        throw new AppError('STALE', 'The lot changed (a new bid may have arrived). Review and confirm again.', {
          reason: 'STALE_VERSION',
          details: { lotVersion: lot.version },
        });
      }
      const outcome = await settleLot(tx, auction, lot.id, cmd.type === 'LOT_CLOSE' ? 'MANUAL' : 'MANUAL_UNSOLD', actor);
      // Marking unsold over valid bids is an override: record the bid that was set aside.
      const setAside = cmd.type === 'LOT_MARK_UNSOLD' && lot.bidCount > 0 ? { setAsideBid: { teamId: lot.leadingTeamId, amount: lot.highestAmount, bidCount: lot.bidCount } } : {};
      await writeAudit(tx, actor, {
        action: cmd.type === 'LOT_CLOSE' ? 'lot.close' : 'lot.markUnsold',
        auctionId: auction.id,
        entityType: 'Appearance',
        entityId: lot.id,
        after: { ...outcome, ...setAside },
      });
      return { version: outcome.version!, data: { ...outcome } };
    }

    case 'LOT_SELL': {
      // "Mark sold": the auctioneer sells now to a team at a price. If that team is not already
      // leading at that price, the price is first recorded as the final bid (every usual bid check:
      // minimum, increments, budget, squad), then the lot settles — all in this one transaction.
      if (!actor.userId) throw forbidden('Only a signed-in administrator can sell a player');
      requireStatus(auction, ['LIVE', 'PAUSED'], 'sell a player');
      const team = await tx.team.findFirst({ where: { id: cmd.teamId, auctionId: auction.id, archivedAt: null }, select: { id: true, name: true } });
      if (!team) throw notFound('Team');
      const lot = await getActiveLot(tx, auction, cmd.appearanceId);
      if (lot.version !== cmd.expectedLotVersion) {
        throw new AppError('STALE', 'The lot changed (a new bid may have arrived). Review and confirm again.', {
          reason: 'STALE_VERSION',
          details: { lotVersion: lot.version },
        });
      }
      const alreadyLeading = lot.leadingTeamId === team.id && lot.highestAmount === cmd.amount;
      if (!alreadyLeading) await placeBid(h, team.id, { appearanceId: lot.id, amount: cmd.amount, expectedLotVersion: lot.version }, 'ADMIN', { finalSale: true });
      const outcome = await settleLot(tx, auction, lot.id, 'MANUAL', actor);
      if (outcome.outcome !== 'SOLD') throw invalidState('The player could not be sold');
      await writeAudit(tx, actor, {
        action: 'lot.markSold',
        auctionId: auction.id,
        entityType: 'Appearance',
        entityId: lot.id,
        after: { ...outcome, team: team.name, recordedFinalBid: !alreadyLeading },
      });
      return { version: outcome.version!, data: { ...outcome } };
    }

    case 'LOT_CANCEL': {
      requireStatus(auction, ['LIVE', 'PAUSED'], 'cancel a player');
      const lot = await getActiveLot(tx, auction, cmd.appearanceId);
      const now = await dbNow(tx);
      await tx.appearance.update({
        where: { id: lot.id },
        data: {
          status: 'CANCELLED',
          cancelReason: cmd.reason,
          settledAt: now,
          settleReason: 'CANCELLED',
          deadlineAt: null,
          remainingMs: null,
          deadlineVersion: { increment: 1 },
          version: { increment: 1 },
        },
      });
      let requeuedId: string | null = null;
      const enrollment = await tx.enrollment.findUniqueOrThrow({ where: { id: lot.enrollmentId } });
      if (cmd.requeue) {
        const player = await tx.player.findUniqueOrThrow({ where: { id: lot.playerId } });
        if (player.availability !== 'AVAILABLE') throw invalidState(`${player.fullName} is not available to requeue`);
        const appearance = await queueAppearance(tx, auction, enrollment, player, { basePrice: lot.basePrice });
        requeuedId = appearance.id;
        await tx.enrollment.update({ where: { id: enrollment.id }, data: { status: 'PENDING' } });
      } else {
        await tx.enrollment.update({ where: { id: enrollment.id }, data: { status: 'UNSOLD' } });
      }
      await tx.auction.update({
        where: { id: auction.id },
        data: { activeAppearanceId: null, lastResultAppearanceId: lot.id, resultUntil: new Date(now.getTime() + auction.resultDisplaySec * 1000) },
      });
      await writeAudit(tx, actor, {
        action: 'lot.cancel',
        auctionId: auction.id,
        entityType: 'Appearance',
        entityId: lot.id,
        reason: cmd.reason,
        after: { requeuedAppearanceId: requeuedId, bidsRetained: lot.bidCount },
      });
      const version = await emitEvent(
        tx,
        auction.id,
        'LOT_CANCELLED',
        { appearanceId: lot.id, playerName: lot.playerName, requeued: !!requeuedId },
        actor.userId,
      );
      return { version, data: { requeuedAppearanceId: requeuedId } };
    }

    case 'QUEUE_REORDER': {
      requireStatus(auction, ['DRAFT', 'READY', 'LIVE', 'PAUSED'], 'reorder the queue');
      const queued = await tx.appearance.findMany({ where: { auctionId: auction.id, status: 'QUEUED' }, select: { id: true } });
      const ids = new Set(queued.map((q) => q.id));
      if (cmd.appearanceIds.length !== ids.size || cmd.appearanceIds.some((id) => !ids.has(id)) || new Set(cmd.appearanceIds).size !== ids.size) {
        throw new AppError('STALE', 'The queue changed — refresh and try again', { reason: 'QUEUE_MISMATCH' });
      }
      await writeQueueOrder(tx, auction.id, cmd.appearanceIds);
      await applyFemaleFirst(tx, auction); // female players stay on top when the event says so
      const version = await emitEvent(tx, auction.id, 'QUEUE_CHANGED', { count: cmd.appearanceIds.length }, actor.userId);
      return { version, data: { count: cmd.appearanceIds.length } };
    }

    case 'QUEUE_SHUFFLE': {
      requireStatus(auction, ['DRAFT', 'READY', 'LIVE', 'PAUSED'], 'shuffle the queue');
      const queued = await queuedWithGender(tx, auction.id);
      for (let i = queued.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        [queued[i], queued[j]] = [queued[j]!, queued[i]!];
      }
      // With female players first, each group is shuffled on its own and the female group stays on top.
      const ids = (auction.femaleFirst ? femaleFirstOrder(queued) : queued).map((q) => q.id);
      await writeQueueOrder(tx, auction.id, ids);
      const version = await emitEvent(tx, auction.id, 'QUEUE_CHANGED', { count: ids.length, shuffled: true }, actor.userId);
      return { version, data: { count: ids.length } };
    }

    case 'ROUND_CREATE': {
      requireStatus(auction, ['READY', 'LIVE', 'PAUSED'], 'create a round');
      if (auction.activeAppearanceId) throw invalidState('Settle the active player first', 'ACTIVE_LOT');
      const enrollments = await tx.enrollment.findMany({
        where: { id: { in: cmd.enrollmentIds }, auctionId: auction.id },
        include: { player: true },
      });
      if (enrollments.length !== new Set(cmd.enrollmentIds).size) throw validation('Some selected players are not enrolled in this auction');
      for (const e of enrollments) {
        if (e.status !== 'UNSOLD') {
          throw invalidState(`${e.player.fullName} is ${e.status.toLowerCase()} and cannot enter a new round`, 'NOT_UNSOLD');
        }
        if (e.player.availability !== 'AVAILABLE' || e.player.archivedAt) {
          throw invalidState(`${e.player.fullName} is not available`, 'PLAYER_UNAVAILABLE');
        }
        const owned = await tx.rosterEntry.findFirst({ where: { auctionId: auction.id, playerId: e.playerId, releasedAt: null } });
        if (owned) throw invalidState(`${e.player.fullName} already belongs to a team`, 'ALREADY_OWNED');
      }
      const number = auction.currentRound + 1;
      const round = await tx.round.create({ data: { auctionId: auction.id, number, name: cmd.name ?? `Round ${number}` } });
      await tx.auction.update({ where: { id: auction.id }, data: { currentRound: number } });
      const fresh = { ...auction, currentRound: number };
      let position = await nextQueuePosition(tx, auction.id);
      for (const e of enrollments) {
        const last = await tx.appearance.findFirst({ where: { enrollmentId: e.id }, orderBy: { createdAt: 'desc' } });
        const basePrice = cmd.basePrices?.[e.id] ?? last?.basePrice ?? undefined;
        await queueAppearance(tx, fresh, e, e.player, { roundId: round.id, basePrice, position: position++ });
        await tx.enrollment.update({ where: { id: e.id }, data: { status: 'PENDING' } });
      }
      await applyFemaleFirst(tx, fresh);
      await writeAudit(tx, actor, {
        action: 'round.create',
        auctionId: auction.id,
        entityType: 'Round',
        entityId: round.id,
        after: { number, players: enrollments.length, basePrices: cmd.basePrices ?? {} },
      });
      const version = await emitEvent(tx, auction.id, 'ROUND_CREATED', { roundNumber: number, count: enrollments.length }, actor.userId);
      return { version, data: { roundId: round.id, number } };
    }

    case 'SALE_REVERSE':
      return reverseSale(h, cmd);

    case 'PLAYER_ASSIGN':
      return assignPlayer(h, cmd);

    case 'TEAM_ADJUST_BUDGET': {
      requireStatus(auction, ['DRAFT', 'READY', 'PAUSED'], 'adjust a budget (pause the auction first)');
      await lockTeamRows(tx, [cmd.teamId]);
      const team = await tx.team.findUnique({ where: { id: cmd.teamId } });
      if (!team || team.auctionId !== auction.id) throw notFound('Team');
      const after = { ...teamFundsOf(team, auction), budgetTotal: team.budgetTotal + cmd.delta };
      const remainingAfter = after.budgetTotal - after.spent;
      if (remainingAfter < 0) throw invalidState(`This would leave ${team.name} with negative funds (${remainingAfter})`);
      if (auction.activeAppearanceId) {
        const lot = await tx.appearance.findUnique({ where: { id: auction.activeAppearanceId } });
        if (lot?.leadingTeamId === team.id && lot.highestAmount !== null) {
          if (maxLegalBid(after, squadRulesOf(auction)) < lot.highestAmount) {
            throw invalidState(`${team.name} leads the active player at ${lot.highestAmount}; this adjustment would invalidate that bid`);
          }
        }
      }
      await tx.team.update({ where: { id: team.id }, data: { budgetTotal: after.budgetTotal } });
      await tx.ledgerEntry.create({
        data: {
          auctionId: auction.id,
          teamId: team.id,
          type: 'ADJUSTMENT',
          amount: cmd.delta,
          balanceAfter: remainingAfter,
          reason: cmd.reason,
          createdById: actor.userId,
        },
      });
      await writeAudit(tx, actor, {
        action: 'team.adjustBudget',
        auctionId: auction.id,
        entityType: 'Team',
        entityId: team.id,
        reason: cmd.reason,
        before: { budgetTotal: team.budgetTotal },
        after: { budgetTotal: after.budgetTotal },
      });
      const version = await emitEvent(tx, auction.id, 'BUDGET_ADJUSTED', { teamId: team.id, delta: cmd.delta }, actor.userId);
      return { version, data: { teamId: team.id, budgetTotal: after.budgetTotal, remaining: remainingAfter } };
    }

    case 'MUSIC_CUE': {
      requireStatus(auction, ['DRAFT', 'READY', 'LIVE', 'PAUSED', 'COMPLETED'], 'change music');
      const now = await dbNow(tx);
      await tx.auction.update({ where: { id: auction.id }, data: { musicPlaying: cmd.playing, musicChangedAt: now } });
      const version = await emitEvent(tx, auction.id, 'MUSIC_CUE', { playing: cmd.playing }, actor.userId);
      return { version, data: { playing: cmd.playing } };
    }

    case 'RESULTS_REVEAL': {
      requireStatus(auction, ['COMPLETED'], 'reveal results');
      let data: Record<string, unknown> = { step: null };
      if (cmd.step !== null) {
        const slides = await buildRevealSlides(tx, auction, 'public');
        const slide = slides[cmd.step];
        if (!slide) throw invalidState(`There are ${slides.length} reveal slides (steps 0–${slides.length - 1})`);
        // Only non-spoiler facts go in the event; the slide itself travels in each audience's snapshot.
        data = { step: cmd.step, kind: slide.kind, rank: slide.kind === 'TEAM' ? slide.team.rank : null };
      }
      await tx.auction.update({ where: { id: auction.id }, data: { revealStep: cmd.step } });
      const version = await emitEvent(tx, auction.id, 'RESULTS_REVEAL', data, actor.userId);
      return { version, data };
    }
  }
}

// ---------------------------------------------------------------------------
// Assign a leftover player
// ---------------------------------------------------------------------------

/**
 * Assign a player who went unsold (or was never put up) straight to a team at a
 * price, without bidding: e.g. the players still left after every round. Same
 * squad and budget checks as a purchase; recorded as the auctioneer's bid and a
 * sale, so ledgers, rosters and reports stay consistent. No SOLD moment on the
 * live screens; the audit log records it.
 */
async function assignPlayer(h: HandlerCtx, cmd: Extract<AdminCommand, { type: 'PLAYER_ASSIGN' }>): Promise<HandlerResult> {
  const { tx, auction, actor } = h;
  if (!actor.userId) throw forbidden('Only a signed-in administrator can assign a player');
  requireStatus(auction, ['LIVE', 'PAUSED', 'COMPLETED'], 'assign a player');
  if (auction.activeAppearanceId) throw invalidState('Settle or cancel the player up for bidding first', 'ACTIVE_LOT');
  const enrollment = await tx.enrollment.findUnique({ where: { id: cmd.enrollmentId }, include: { player: true } });
  if (!enrollment || enrollment.auctionId !== auction.id) throw notFound('Enrolled player');
  const player = enrollment.player;
  if (enrollment.status !== 'UNSOLD' && enrollment.status !== 'PENDING') {
    throw invalidState(`${player.fullName} is ${enrollment.status.toLowerCase()}; only unsold or not yet auctioned players can be assigned`, 'NOT_UNSOLD');
  }
  const owned = await tx.rosterEntry.findFirst({ where: { auctionId: auction.id, playerId: player.id, releasedAt: null } });
  if (owned) throw invalidState(`${player.fullName} already belongs to a team`, 'ALREADY_OWNED');
  await lockTeamRows(tx, [cmd.teamId]);
  const team = await tx.team.findUnique({ where: { id: cmd.teamId } });
  if (!team || team.auctionId !== auction.id || team.archivedAt) throw notFound('Team');
  const funds = teamFundsOf(team, auction);
  const rules = squadRulesOf(auction);
  if (isSquadFull(funds, rules)) throw invalidState(`${team.name}'s squad is full`, 'SQUAD_FULL');
  const maxBid = maxLegalBid(funds, rules);
  if (cmd.amount > maxBid) throw invalidState(`${team.name} can pay at most ${maxBid}`, 'INSUFFICIENT_FUNDS');

  const now = await dbNow(tx);
  // A queued entry for this player (not yet auctioned) is replaced by the assignment.
  await tx.appearance.updateMany({
    where: { enrollmentId: enrollment.id, status: 'QUEUED' },
    data: { status: 'CANCELLED', cancelReason: 'Assigned to a team', settleReason: 'CANCELLED', settledAt: now },
  });
  if (auction.onDeckAppearanceId) {
    const od = await tx.appearance.findUnique({ where: { id: auction.onDeckAppearanceId } });
    if (od?.enrollmentId === enrollment.id) await tx.auction.update({ where: { id: auction.id }, data: { onDeckAppearanceId: null } });
  }
  const appearance = await tx.appearance.create({
    data: {
      auctionId: auction.id,
      roundId: await currentRoundId(tx, auction),
      enrollmentId: enrollment.id,
      playerId: player.id,
      status: 'SOLD',
      queuePosition: await nextQueuePosition(tx, auction.id),
      basePrice: basePriceFor(auction, enrollment, player),
      ...playerSnapshot(player),
      startedAt: now,
      settledAt: now,
      settleReason: 'ASSIGNED',
      highestAmount: cmd.amount,
      leadingTeamId: team.id,
      bidCount: 1,
    },
  });
  const bid = await tx.bid.create({
    data: { auctionId: auction.id, appearanceId: appearance.id, teamId: team.id, userId: actor.userId, amount: cmd.amount, sequence: 1, idempotencyKey: h.idempotencyKey, createdAt: now },
  });
  await tx.appearance.update({ where: { id: appearance.id }, data: { leadingBidId: bid.id } });
  const sale = await tx.sale.create({
    data: { auctionId: auction.id, appearanceId: appearance.id, bidId: bid.id, playerId: player.id, teamId: team.id, amount: cmd.amount, playerName: player.fullName, teamName: team.name, createdAt: now },
  });
  await tx.rosterEntry.create({ data: { auctionId: auction.id, teamId: team.id, playerId: player.id, saleId: sale.id, acquiredAt: now } });
  await tx.team.update({ where: { id: team.id }, data: { spent: { increment: cmd.amount }, squadCount: { increment: 1 } } });
  await tx.ledgerEntry.create({
    data: {
      auctionId: auction.id,
      teamId: team.id,
      type: 'PURCHASE',
      amount: -cmd.amount,
      balanceAfter: team.budgetTotal - team.spent - cmd.amount,
      saleId: sale.id,
      reason: `Assigned ${player.fullName}`,
      createdById: actor.userId,
      createdAt: now,
    },
  });
  await tx.enrollment.update({ where: { id: enrollment.id }, data: { status: 'SOLD' } });
  await writeAudit(tx, actor, {
    action: 'player.assign',
    auctionId: auction.id,
    entityType: 'Sale',
    entityId: sale.id,
    after: { player: player.fullName, team: team.name, amount: cmd.amount, previousStatus: enrollment.status },
  });
  const version = await emitEvent(tx, auction.id, 'PLAYER_ASSIGNED', { appearanceId: appearance.id, teamId: team.id, amount: cmd.amount, playerName: player.fullName }, actor.userId, { rostersChanged: true });
  return { version, data: { saleId: sale.id, teamId: team.id, amount: cmd.amount } };
}

// ---------------------------------------------------------------------------
// Sale correction
// ---------------------------------------------------------------------------

async function reverseSale(h: HandlerCtx, cmd: Extract<AdminCommand, { type: 'SALE_REVERSE' }>): Promise<HandlerResult> {
  const { tx, auction, actor } = h;
  if (auction.status !== 'PAUSED' && auction.status !== 'COMPLETED') {
    throw invalidState('Pause the auction before correcting a sale', 'NOT_PAUSED');
  }
  if (cmd.requeue && auction.status !== 'PAUSED') throw invalidState('Requeueing requires a paused (not completed) auction');
  const sale = await tx.sale.findUnique({ where: { id: cmd.saleId } });
  if (!sale || sale.auctionId !== auction.id) throw notFound('Sale');
  if (sale.reversedAt) throw invalidState('This sale has already been reversed', 'ALREADY_REVERSED');
  await lockAppearanceRow(tx, sale.appearanceId);
  await lockTeamRows(tx, [sale.teamId]);
  const team = await tx.team.findUniqueOrThrow({ where: { id: sale.teamId } });
  const roster = await tx.rosterEntry.findUnique({ where: { saleId: sale.id } });
  if (!roster || roster.releasedAt) throw invalidState('The roster assignment for this sale is not active');
  const appearance = await tx.appearance.findUniqueOrThrow({ where: { id: sale.appearanceId } });
  if (appearance.status !== 'SOLD') throw invalidState('The lot is not in SOLD state');
  const enrollment = await tx.enrollment.findUniqueOrThrow({ where: { id: appearance.enrollmentId }, include: { player: true } });
  if (cmd.requeue && (enrollment.player.availability !== 'AVAILABLE' || enrollment.player.archivedAt)) {
    throw invalidState(`${enrollment.player.fullName} is not available and cannot be requeued`, 'PLAYER_UNAVAILABLE');
  }
  if (team.spent < sale.amount || team.squadCount < 1) {
    throw invalidState('Team ledger does not reconcile with this sale; reversal blocked', 'LEDGER_MISMATCH');
  }

  const now = await dbNow(tx);
  const correction = await tx.correction.create({
    data: { auctionId: auction.id, saleId: sale.id, reason: cmd.reason, requeued: cmd.requeue, createdById: actor.userId! },
  });
  await tx.sale.update({ where: { id: sale.id }, data: { reversedAt: now } });
  await tx.rosterEntry.update({ where: { id: roster.id }, data: { releasedAt: now, releaseReason: `Sale reversed: ${cmd.reason}` } });
  await tx.team.update({ where: { id: team.id }, data: { spent: { decrement: sale.amount }, squadCount: { decrement: 1 } } });
  await tx.ledgerEntry.create({
    data: {
      auctionId: auction.id,
      teamId: team.id,
      type: 'REVERSAL',
      amount: sale.amount,
      balanceAfter: team.budgetTotal - team.spent + sale.amount,
      saleId: sale.id,
      correctionId: correction.id,
      reason: cmd.reason,
      createdById: actor.userId,
      createdAt: now,
    },
  });
  await tx.appearance.update({ where: { id: appearance.id }, data: { status: 'REVERSED', version: { increment: 1 } } });

  let newAppearanceId: string | null = null;
  if (cmd.requeue) {
    const a = await queueAppearance(tx, auction, enrollment, enrollment.player, { basePrice: appearance.basePrice });
    newAppearanceId = a.id;
    await tx.enrollment.update({ where: { id: enrollment.id }, data: { status: 'PENDING' } });
    await tx.correction.update({ where: { id: correction.id }, data: { newAppearanceId } });
  } else {
    await tx.enrollment.update({ where: { id: enrollment.id }, data: { status: 'UNSOLD' } });
  }
  if (auction.lastResultAppearanceId === appearance.id) {
    await tx.auction.update({ where: { id: auction.id }, data: { lastResultAppearanceId: null, resultUntil: null } });
  }
  await writeAudit(tx, actor, {
    action: 'sale.reverse',
    auctionId: auction.id,
    entityType: 'Sale',
    entityId: sale.id,
    reason: cmd.reason,
    before: { teamId: team.id, teamName: team.name, amount: sale.amount, player: sale.playerName },
    after: { refunded: sale.amount, requeued: cmd.requeue, newAppearanceId },
  });
  const version = await emitEvent(
    tx,
    auction.id,
    'SALE_REVERSED',
    { saleId: sale.id, teamId: team.id, amount: sale.amount, playerName: sale.playerName, requeued: cmd.requeue },
    actor.userId,
    { rostersChanged: true },
  );
  return { version, data: { correctionId: correction.id, refunded: sale.amount, newAppearanceId } };
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

function storedResponse(rec: { response: unknown }): CommandResult {
  return { ...(rec.response as CommandResult), replayed: true };
}

async function findRecord(ctx: Ctx, actorKey: string, key: string) {
  return ctx.db.idempotencyRecord.findUnique({ where: { actorKey_key: { actorKey, key } } });
}

function checkRecord(rec: { action: string; requestHash: string; response: unknown }, action: string, hash: string): CommandResult {
  if (rec.action !== action || rec.requestHash !== hash) {
    throw new AppError('IDEMPOTENCY_MISMATCH', 'This idempotency key was already used for a different request');
  }
  return storedResponse(rec);
}

export async function executeCommand(ctx: Ctx, actor: Actor, input: unknown): Promise<CommandResult> {
  const parsed = commandEnvelopeSchema.safeParse(input);
  if (!parsed.success) throw validation('Invalid command', parsed.error.issues);
  const env = parsed.data;
  const action = env.command.type;
  if (action === 'BID' ? actor.role !== 'CAPTAIN' : actor.role !== 'ADMIN' && actor.role !== 'SYSTEM') {
    throw forbidden();
  }
  const actorKey = actor.userId ?? `system:${actor.label}`;
  const hash = hashRequest(env);

  const existing = await findRecord(ctx, actorKey, env.idempotencyKey);
  if (existing) return checkRecord(existing, action, hash);

  try {
    return await withAuctionTx(ctx, env.auctionId, async (tx) => {
      const auction = await readAuction(tx, env.auctionId);
      if (env.expectedVersion !== undefined && env.expectedVersion !== auction.version) {
        throw new AppError('STALE', 'The auction changed since you loaded it. Review and try again.', {
          reason: 'STALE_VERSION',
          details: { version: auction.version },
        });
      }
      const h: HandlerCtx = { tx, ctx, actor, auction, idempotencyKey: env.idempotencyKey };
      const out = env.command.type === 'BID' ? await handleBid(h, env.command) : await handleAdmin(h, env.command);
      const response: CommandResult = { ok: true, version: out.version, result: out.data };
      await tx.idempotencyRecord.create({
        data: { actorKey, key: env.idempotencyKey, action, requestHash: hash, response: response as unknown as Prisma.InputJsonValue },
      });
      return response;
    });
  } catch (err) {
    // A concurrent request with the same key committed first: return its outcome.
    if (isUniqueViolation(err)) {
      const rec = await findRecord(ctx, actorKey, env.idempotencyKey);
      if (rec) return checkRecord(rec, action, hash);
      throw new AppError('CONFLICT', 'Conflicting concurrent change, please retry');
    }
    if (err instanceof AppError && err.code !== 'VALIDATION' && err.code !== 'FORBIDDEN' && err.code !== 'NOT_FOUND') {
      // Record the rejection so a retry with the same key gets the same answer.
      const auction = await ctx.db.auction.findUnique({ where: { id: env.auctionId }, select: { version: true } });
      const response: CommandResult = {
        ok: false,
        version: auction?.version ?? 0,
        error: { code: err.code, message: err.message, reason: err.reason },
      };
      try {
        await ctx.db.idempotencyRecord.create({
          data: { actorKey, key: env.idempotencyKey, action, requestHash: hash, response: response as unknown as Prisma.InputJsonValue },
        });
      } catch (e) {
        if (isUniqueViolation(e)) {
          const rec = await findRecord(ctx, actorKey, env.idempotencyKey);
          if (rec) return checkRecord(rec, action, hash);
        }
        throw e;
      }
      return response;
    }
    throw err;
  }
}

/** Status-code mapping used by HTTP routes for a rejected CommandResult. */
export function commandHttpStatus(result: CommandResult): number {
  if (result.ok) return 200;
  switch (result.error?.code) {
    case 'IDEMPOTENCY_MISMATCH':
      return 422;
    case 'VALIDATION':
      return 400;
    case 'FORBIDDEN':
      return 403;
    case 'NOT_FOUND':
      return 404;
    default:
      return 409;
  }
}

/** Start a queued lot from inside an existing auction transaction (auto-advance). */
export async function startLotInTx(tx: Tx, ctx: Ctx, auction: Auction, actor: Actor, appearanceId: string) {
  return startLot({ tx, ctx, actor, auction, idempotencyKey: 'system' }, appearanceId);
}

export { readAuction };
