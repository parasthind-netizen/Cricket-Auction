/** Lot (appearance) helpers: creation with player snapshot, settlement, pausing. */
import type { Tx } from '../db';
import { invalidState } from '../errors';
import type { Auction, Enrollment, Player } from '../generated/prisma/client';
import { isSquadFull } from '@shared/rules';
import type { Actor } from './context';
import { squadRulesOf, teamFundsOf } from './rules-of';
import { dbNow, emitEvent, lockAppearanceRow, lockTeamRows, scheduleJob, settleJobKey } from './tx';

export function basePriceFor(auction: Pick<Auction, 'defaultBasePrice'>, enrollment: Pick<Enrollment, 'basePriceOverride'>, player: Pick<Player, 'defaultBasePrice'>): number {
  return enrollment.basePriceOverride ?? player.defaultBasePrice ?? auction.defaultBasePrice;
}

export function playerSnapshot(player: Player) {
  return {
    playerName: player.fullName,
    playerRole: player.role,
    department: player.department,
    photoId: player.photoId,
    battingStyle: player.battingStyle,
    bowlingStyle: player.bowlingStyle,
    profile: player.profile,
    category: player.category,
  };
}

export async function nextQueuePosition(tx: Tx, auctionId: string): Promise<number> {
  const agg = await tx.appearance.aggregate({ where: { auctionId }, _max: { queuePosition: true } });
  return (agg._max.queuePosition ?? 0) + 1;
}

export async function currentRoundId(tx: Tx, auction: Pick<Auction, 'id' | 'currentRound'>): Promise<string> {
  const round = await tx.round.findUnique({ where: { auctionId_number: { auctionId: auction.id, number: Math.max(1, auction.currentRound) } } });
  if (!round) throw invalidState('The auction has no current round');
  return round.id;
}

/** Queued players who are not marked female (Prisma's `not` alone would skip a missing gender). */
const NOT_FEMALE = { OR: [{ gender: null }, { gender: { not: 'FEMALE' as const } }] };

/**
 * Create a QUEUED appearance for an enrollment at the end of the queue. When the
 * event puts female players first, a female player goes to the end of the female
 * group instead (everyone after her moves down one place).
 */
export async function queueAppearance(
  tx: Tx,
  auction: Auction,
  enrollment: Enrollment,
  player: Player,
  opts: { roundId?: string; basePrice?: number; position?: number } = {},
) {
  const roundId = opts.roundId ?? (await currentRoundId(tx, auction));
  let position = opts.position ?? (await nextQueuePosition(tx, auction.id));
  if (opts.position === undefined && auction.femaleFirst && player.gender === 'FEMALE') {
    const firstOther = await tx.appearance.findFirst({
      where: { auctionId: auction.id, status: 'QUEUED', enrollment: { player: NOT_FEMALE } },
      orderBy: [{ queuePosition: 'asc' }, { createdAt: 'asc' }],
      select: { queuePosition: true },
    });
    if (firstOther) {
      position = firstOther.queuePosition;
      await tx.appearance.updateMany({
        where: { auctionId: auction.id, status: 'QUEUED', queuePosition: { gte: position } },
        data: { queuePosition: { increment: 1 } },
      });
    }
  }
  return tx.appearance.create({
    data: {
      auctionId: auction.id,
      roundId,
      enrollmentId: enrollment.id,
      playerId: player.id,
      status: 'QUEUED',
      queuePosition: position,
      basePrice: opts.basePrice ?? basePriceFor(auction, enrollment, player),
      ...playerSnapshot(player),
    },
  });
}

/** Female players first, each group keeping its order. */
export function femaleFirstOrder<T extends { female: boolean }>(items: T[]): T[] {
  return [...items.filter((i) => i.female), ...items.filter((i) => !i.female)];
}

/** The queue in order, with each player's gender. */
export async function queuedWithGender(tx: Tx, auctionId: string) {
  const rows = await tx.appearance.findMany({
    where: { auctionId, status: 'QUEUED' },
    orderBy: [{ queuePosition: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, enrollment: { select: { player: { select: { gender: true } } } } },
  });
  return rows.map((r) => ({ id: r.id, female: r.enrollment.player.gender === 'FEMALE' }));
}

/** Write a new queue order (positions after every earlier appearance, like a manual reorder). */
export async function writeQueueOrder(tx: Tx, auctionId: string, ids: string[]) {
  const base = await nextQueuePosition(tx, auctionId);
  for (let i = 0; i < ids.length; i++) await tx.appearance.update({ where: { id: ids[i] }, data: { queuePosition: base + i } });
}

/**
 * When the event puts female players first, move them to the top of the queue,
 * keeping each group's order. Returns true when the order changed. The caller
 * holds the auction lock and emits the event.
 */
export async function applyFemaleFirst(tx: Tx, auction: Pick<Auction, 'id' | 'femaleFirst'>): Promise<boolean> {
  if (!auction.femaleFirst) return false;
  const queue = await queuedWithGender(tx, auction.id);
  const ordered = femaleFirstOrder(queue);
  if (ordered.every((q, i) => q.id === queue[i]!.id)) return false;
  await writeQueueOrder(tx, auction.id, ordered.map((q) => q.id));
  return true;
}

export type SettleReason = 'TIMER' | 'MANUAL' | 'MANUAL_UNSOLD';

export interface SettleOutcome {
  settled: boolean;
  outcome: 'SOLD' | 'UNSOLD' | 'NOOP';
  saleId?: string;
  teamId?: string;
  amount?: number;
  version?: number;
  status?: string;
}

/**
 * The single settlement transaction body, used by timer expiry and manual close.
 * Caller must already hold the auction lock (withAuctionTx). Idempotent: a lot
 * that is no longer LIVE/PAUSED is left untouched.
 */
export async function settleLot(tx: Tx, auction: Auction, appearanceId: string, reason: SettleReason, actor: Actor): Promise<SettleOutcome> {
  await lockAppearanceRow(tx, appearanceId);
  const lot = await tx.appearance.findUnique({ where: { id: appearanceId } });
  if (!lot || lot.auctionId !== auction.id) throw invalidState('Lot does not belong to this auction');
  if (lot.status !== 'LIVE' && lot.status !== 'PAUSED') {
    return { settled: false, outcome: 'NOOP', status: lot.status };
  }
  const now = await dbNow(tx);
  const resultUntil = new Date(now.getTime() + auction.resultDisplaySec * 1000);
  let outcome: SettleOutcome;

  // MANUAL_UNSOLD is the auctioneer's override and is allowed even with bids:
  // the bids stay in history, no team is charged, and the command path audits
  // which highest bid was set aside.
  if (lot.leadingBidId && lot.leadingTeamId && lot.highestAmount !== null && reason !== 'MANUAL_UNSOLD') {
    await lockTeamRows(tx, [lot.leadingTeamId]);
    const team = await tx.team.findUniqueOrThrow({ where: { id: lot.leadingTeamId } });
    const rules = squadRulesOf(auction);
    if (isSquadFull(teamFundsOf(team, auction), rules)) {
      throw invalidState(`${team.name}'s squad is already full; cancel this lot instead.`);
    }
    const amount = lot.highestAmount;
    const remaining = team.budgetTotal - team.spent;
    if (amount > remaining) throw invalidState(`${team.name} no longer has funds for ${amount}; cancel this lot instead.`);

    const sale = await tx.sale.create({
      data: {
        auctionId: auction.id,
        appearanceId: lot.id,
        bidId: lot.leadingBidId,
        playerId: lot.playerId,
        teamId: team.id,
        amount,
        playerName: lot.playerName,
        teamName: team.name,
        createdAt: now,
      },
    });
    await tx.rosterEntry.create({
      data: { auctionId: auction.id, teamId: team.id, playerId: lot.playerId, saleId: sale.id, acquiredAt: now },
    });
    await tx.team.update({
      where: { id: team.id },
      data: { spent: { increment: amount }, squadCount: { increment: 1 } },
    });
    await tx.ledgerEntry.create({
      data: {
        auctionId: auction.id,
        teamId: team.id,
        type: 'PURCHASE',
        amount: -amount,
        balanceAfter: remaining - amount,
        saleId: sale.id,
        reason: `Purchased ${lot.playerName}`,
        createdById: actor.userId,
        createdAt: now,
      },
    });
    await tx.appearance.update({
      where: { id: lot.id },
      data: {
        status: 'SOLD',
        settledAt: now,
        settleReason: reason,
        deadlineAt: null,
        remainingMs: null,
        deadlineVersion: { increment: 1 },
        version: { increment: 1 },
      },
    });
    await tx.enrollment.update({ where: { id: lot.enrollmentId }, data: { status: 'SOLD' } });
    outcome = { settled: true, outcome: 'SOLD', saleId: sale.id, teamId: team.id, amount };
  } else {
    await tx.appearance.update({
      where: { id: lot.id },
      data: {
        status: 'UNSOLD',
        settledAt: now,
        settleReason: reason,
        deadlineAt: null,
        remainingMs: null,
        deadlineVersion: { increment: 1 },
        version: { increment: 1 },
      },
    });
    await tx.enrollment.update({ where: { id: lot.enrollmentId }, data: { status: 'UNSOLD' } });
    outcome = { settled: true, outcome: 'UNSOLD' };
  }

  await tx.auction.update({
    where: { id: auction.id },
    data: { activeAppearanceId: null, lastResultAppearanceId: lot.id, resultUntil },
  });

  if (auction.advanceMode === 'AUTO' && auction.status === 'LIVE') {
    await scheduleJob(tx, {
      type: 'AUTO_ADVANCE',
      auctionId: auction.id,
      appearanceId: lot.id,
      dedupeKey: `advance:${lot.id}`,
      runAt: resultUntil,
      payload: { afterAppearanceId: lot.id },
    });
  }

  outcome.version = await emitEvent(
    tx,
    auction.id,
    outcome.outcome === 'SOLD' ? 'LOT_SOLD' : 'LOT_UNSOLD',
    {
      appearanceId: lot.id,
      playerName: lot.playerName,
      teamId: outcome.teamId ?? null,
      amount: outcome.amount ?? null,
      reason,
    },
    actor.userId,
    { rostersChanged: outcome.outcome === 'SOLD' },
  );
  return outcome;
}

/** Freeze an active LIVE lot: persist remaining duration and invalidate pending timeouts. */
export async function freezeLot(tx: Tx, appearanceId: string, now: Date): Promise<number | null> {
  await lockAppearanceRow(tx, appearanceId);
  const lot = await tx.appearance.findUnique({ where: { id: appearanceId } });
  if (!lot || lot.status !== 'LIVE' || !lot.deadlineAt) return null;
  const remainingMs = Math.max(0, lot.deadlineAt.getTime() - now.getTime());
  await tx.appearance.update({
    where: { id: lot.id },
    data: {
      status: 'PAUSED',
      remainingMs,
      deadlineAt: null,
      deadlineVersion: { increment: 1 },
      version: { increment: 1 },
    },
  });
  return remainingMs;
}

/** Unfreeze a PAUSED lot with a fresh deadline from the persisted remaining duration. */
export async function unfreezeLot(tx: Tx, auctionId: string, appearanceId: string, now: Date, minRemainingMs: number) {
  await lockAppearanceRow(tx, appearanceId);
  const lot = await tx.appearance.findUnique({ where: { id: appearanceId } });
  if (!lot || lot.status !== 'PAUSED') return null;
  const remaining = Math.max(lot.remainingMs ?? 0, minRemainingMs);
  const deadlineAt = new Date(now.getTime() + remaining);
  const updated = await tx.appearance.update({
    where: { id: lot.id },
    data: {
      status: 'LIVE',
      deadlineAt,
      remainingMs: null,
      deadlineVersion: { increment: 1 },
      version: { increment: 1 },
    },
  });
  await scheduleJob(tx, {
    type: 'SETTLE_LOT',
    auctionId,
    appearanceId: lot.id,
    dedupeKey: settleJobKey(lot.id, updated.deadlineVersion),
    runAt: deadlineAt,
    payload: { deadlineVersion: updated.deadlineVersion },
  });
  return { deadlineAt, remainingMs: remaining };
}
