/** Auction (event) administration: create/duplicate, settings, activation, archive. */
import crypto from 'node:crypto';
import { feasibilityWarnings, maxLegalBid, effectiveMaxSquad, squadTotal, type SetupWarning } from '@shared/rules';
import {
  cosmeticSettingsSchema,
  createAuctionSchema,
  ruleSettingsSchema,
} from '@shared/schemas';
import { AUDIO_SLOTS, DEFAULT_AUDIO, DEFAULT_DISPLAY, DEFAULT_THEME } from '@shared/types';
import type { z } from 'zod';
import { Prisma, type Tx } from '../db';
import { invalidState, notFound, validation } from '../errors';
import type { Auction } from '../generated/prisma/client';
import { writeAudit } from '../domain/audit';
import type { Actor, Ctx } from '../domain/context';
import { applyFemaleFirst } from '../domain/lots';
import { squadRulesOf, teamFundsOf } from '../domain/rules-of';
import { emitEvent, withAuctionTx } from '../domain/tx';
import { createAudienceLinkInTx } from './audience';
import { bus } from '../realtime/bus';

const RULE_FIELDS = [
  'defaultBasePrice',
  'defaultTeamBudget',
  'incrementMode',
  'fixedIncrement',
  'incrementBands',
  'allowJumpBids',
  'playerTimerSec',
  'antiSnipeEnabled',
  'antiSnipeWindowSec',
  'antiSnipeResetSec',
  'minSquadSize',
  'maxSquadSize',
  'reserveForMinSquad',
  'captainInSquad',
  'shuffleOrder',
  'roleTargets',
] as const;

export function pickRules(a: Auction) {
  const out: Record<string, unknown> = {};
  for (const k of RULE_FIELDS) out[k] = a[k];
  return out;
}

export async function createAuction(ctx: Ctx, actor: Actor, input: z.input<typeof createAuctionSchema>) {
  const data = createAuctionSchema.parse(input);
  const app = await ctx.db.appSettings.findUnique({ where: { id: 1 } });
  const source = data.duplicateFromId ? await ctx.db.auction.findUnique({ where: { id: data.duplicateFromId } }) : null;
  if (data.duplicateFromId && !source) throw notFound('Source auction');

  return ctx.db.$transaction(async (tx) => {
    const auction = await tx.auction.create({
      data: {
        name: data.name,
        season: data.season ?? source?.season ?? null,
        description: data.description ?? source?.description ?? null,
        eventDate: data.eventDate ? new Date(data.eventDate) : null,
        timezone: source?.timezone ?? app?.defaultTimezone ?? 'Asia/Kolkata',
        companyName: source?.companyName ?? null,
        companyLogoId: source?.companyLogoId ?? null,
        sponsorText: source?.sponsorText ?? null,
        theme: (source?.theme ?? DEFAULT_THEME) as Prisma.InputJsonValue,
        display: (source?.display ?? DEFAULT_DISPLAY) as Prisma.InputJsonValue,
        audio: (source?.audio ?? DEFAULT_AUDIO) as Prisma.InputJsonValue,
        currencyMode: source?.currencyMode ?? 'POINTS',
        inrPerPoint: source?.inrPerPoint ?? 1000,
        resultDisplaySec: source?.resultDisplaySec ?? 8,
        advanceMode: source?.advanceMode ?? 'MANUAL',
        holdAtTimerEnd: source?.holdAtTimerEnd ?? true,
        femaleFirst: source?.femaleFirst ?? true,
        ...(source ? (pickRules(source) as object) : {}),
        currentRound: 1,
        duplicatedFromId: source?.id ?? null,
        createdById: actor.userId,
      } as Prisma.AuctionUncheckedCreateInput,
    });
    await tx.round.create({ data: { auctionId: auction.id, number: 1, name: 'Round 1' } });

    const sourceSlots = source ? await tx.audioSlotConfig.findMany({ where: { auctionId: source.id } }) : [];
    for (const slot of AUDIO_SLOTS) {
      const s = sourceSlots.find((x) => x.slot === slot);
      await tx.audioSlotConfig.create({
        data: { auctionId: auction.id, slot, assetId: s?.assetId ?? null, enabled: s?.enabled ?? true, volume: s?.volume ?? 80 },
      });
    }

    if (source) {
      // Copy team configuration only: names, colours, logos, purse and limits. No financial history.
      const teams = await tx.team.findMany({ where: { auctionId: source.id, archivedAt: null }, orderBy: { sortOrder: 'asc' } });
      for (const t of teams) {
        const team = await tx.team.create({
          data: {
            auctionId: auction.id,
            name: t.name,
            shortName: t.shortName,
            primaryColor: t.primaryColor,
            secondaryColor: t.secondaryColor,
            logoId: t.logoId,
            minSquadSize: t.minSquadSize,
            maxSquadSize: t.maxSquadSize,
            sortOrder: t.sortOrder,
            initialBudget: t.initialBudget,
            budgetTotal: t.initialBudget,
          },
        });
        await tx.ledgerEntry.create({
          data: {
            auctionId: auction.id,
            teamId: team.id,
            type: 'ALLOCATION',
            amount: t.initialBudget,
            balanceAfter: t.initialBudget,
            reason: 'Initial purse',
            createdById: actor.userId,
          },
        });
      }
    }

    await createAudienceLinkInTx(tx, ctx, auction.id, actor);
    await writeAudit(tx, actor, {
      action: source ? 'auction.duplicate' : 'auction.create',
      auctionId: auction.id,
      entityType: 'Auction',
      entityId: auction.id,
      after: { name: auction.name, duplicatedFrom: source?.id ?? null },
    });
    return auction;
  });
}

export async function updateCosmeticSettings(ctx: Ctx, actor: Actor, auctionId: string, input: unknown) {
  const data = cosmeticSettingsSchema.partial().parse(input);
  return withAuctionTx(ctx, auctionId, async (tx) => {
    const before = await tx.auction.findUniqueOrThrow({ where: { id: auctionId } });
    if (before.status === 'ARCHIVED') throw invalidState('Archived auctions are read-only');
    const updated = await tx.auction.update({
      where: { id: auctionId },
      data: {
        ...data,
        eventDate: data.eventDate === undefined ? undefined : data.eventDate ? new Date(data.eventDate) : null,
        theme: data.theme as Prisma.InputJsonValue | undefined,
        display: data.display as Prisma.InputJsonValue | undefined,
        audio: data.audio as Prisma.InputJsonValue | undefined,
      },
    });
    // Turning "female players first" on reorders the queue straight away.
    if (data.femaleFirst && !before.femaleFirst) await applyFemaleFirst(tx, updated);
    await writeAudit(tx, actor, {
      action: 'auction.updateDisplaySettings',
      auctionId,
      entityType: 'Auction',
      entityId: auctionId,
      before: Object.fromEntries(Object.keys(data).map((k) => [k, (before as Record<string, unknown>)[k]])),
      after: data,
    });
    await emitEvent(tx, auctionId, 'AUCTION_UPDATED', { fields: Object.keys(data) }, actor.userId);
    return updated;
  });
}

/**
 * Rule (financial) settings: allowed in DRAFT, READY and PAUSED only, and
 * validated so they cannot corrupt the active lot or existing squads.
 * Base price and timer changes apply to future lots (the active lot's base
 * price and deadline are already persisted).
 */
export async function updateRuleSettings(ctx: Ctx, actor: Actor, auctionId: string, input: unknown) {
  return withAuctionTx(ctx, auctionId, async (tx) => {
    const before = await tx.auction.findUniqueOrThrow({ where: { id: auctionId } });
    if (!['DRAFT', 'READY', 'PAUSED'].includes(before.status)) {
      throw invalidState('Pause the auction before changing bidding or financial rules', 'NOT_PAUSED');
    }
    const merged = { ...pickRules(before), ...(input as object) };
    const parsed = ruleSettingsSchema.safeParse(merged);
    if (!parsed.success) throw validation('Invalid rule settings', parsed.error.issues);
    const next = parsed.data;
    const nextRules = {
      minSquadSize: next.minSquadSize,
      maxSquadSize: next.maxSquadSize,
      reserveForMinSquad: next.reserveForMinSquad,
      reservePerSlot: next.defaultBasePrice,
    };
    const teams = await tx.team.findMany({ where: { auctionId, archivedAt: null } });
    const lot = before.activeAppearanceId ? await tx.appearance.findUnique({ where: { id: before.activeAppearanceId } }) : null;
    for (const t of teams) {
      const funds = teamFundsOf(t, { captainInSquad: next.captainInSquad });
      const max = effectiveMaxSquad(funds, nextRules);
      const total = squadTotal(funds);
      const leading = lot?.leadingTeamId === t.id && lot.highestAmount !== null;
      if (total > max || (leading && total >= max)) {
        throw invalidState(`${t.name} already has ${total} squad members${funds.fixedMembers ? ' (including the captain)' : ''}${leading ? ' and leads the active lot' : ''}; maximum squad size is too small`);
      }
      if (leading && maxLegalBid(funds, nextRules) < lot!.highestAmount!) {
        throw invalidState(`${t.name}'s leading bid of ${lot!.highestAmount} would become unaffordable under these rules`);
      }
    }
    const updated = await tx.auction.update({
      where: { id: auctionId },
      data: {
        ...next,
        incrementBands: next.incrementBands as Prisma.InputJsonValue,
        roleTargets: next.roleTargets as Prisma.InputJsonValue,
      },
    });
    await writeAudit(tx, actor, {
      action: 'auction.updateRules',
      auctionId,
      entityType: 'Auction',
      entityId: auctionId,
      before: pickRules(before),
      after: pickRules(updated),
    });
    await emitEvent(tx, auctionId, 'AUCTION_UPDATED', { rules: true }, actor.userId);
    return updated;
  });
}

export async function setupWarnings(ctx: Ctx, auctionId: string, tx?: Tx): Promise<SetupWarning[]> {
  const db = tx ?? ctx.db;
  const auction = await db.auction.findUnique({ where: { id: auctionId } });
  if (!auction) throw notFound('Auction');
  const teams = await db.team.findMany({ where: { auctionId, archivedAt: null } });
  const available = await db.enrollment.count({
    where: { auctionId, status: { in: ['PENDING', 'UNSOLD', 'ACTIVE'] }, player: { availability: 'AVAILABLE', archivedAt: null } },
  });
  const appearances = await db.appearance.findMany({ where: { auctionId, status: 'QUEUED' }, select: { basePrice: true } });
  const minBase = appearances.length ? Math.min(...appearances.map((a) => a.basePrice)) : auction.defaultBasePrice;
  const warnings = feasibilityWarnings({
    teams: teams.map((t) => ({ ...teamFundsOf(t, auction), name: t.name, hasCaptain: !!t.captainUserId })),
    availablePlayers: available,
    minBasePrice: minBase,
    squadRules: squadRulesOf(auction),
  });
  if (auction.reserveForMinSquad) {
    warnings.push({
      level: 'info',
      code: 'RESERVATION_ON',
      message: `Fund reservation is ON: max bid = remaining − max(0, min squad − (squad + 1)) × ${auction.defaultBasePrice}.`,
    });
  }
  return warnings;
}

export async function activateAuction(ctx: Ctx, actor: Actor, auctionId: string) {
  return withAuctionTx(ctx, auctionId, async (tx) => {
    const auction = await tx.auction.findUniqueOrThrow({ where: { id: auctionId } });
    if (auction.status !== 'DRAFT') throw invalidState(`Only draft auctions can be activated (currently ${auction.status})`);
    const warnings = await setupWarnings(ctx, auctionId, tx);
    const errors = warnings.filter((w) => w.level === 'error');
    if (errors.length) throw invalidState(errors.map((e) => e.message).join(' '), 'SETUP_INCOMPLETE');
    if (auction.shuffleOrder) {
      const queued = await tx.appearance.findMany({ where: { auctionId, status: 'QUEUED' }, select: { id: true } });
      const ids = queued.map((q) => q.id);
      for (let i = ids.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        [ids[i], ids[j]] = [ids[j]!, ids[i]!];
      }
      for (let i = 0; i < ids.length; i++) await tx.appearance.update({ where: { id: ids[i] }, data: { queuePosition: i + 1 } });
    }
    await applyFemaleFirst(tx, auction);
    await tx.auction.update({ where: { id: auctionId }, data: { status: 'READY' } });
    await writeAudit(tx, actor, { action: 'auction.activate', auctionId, entityType: 'Auction', entityId: auctionId, after: { warnings } });
    await emitEvent(tx, auctionId, 'AUCTION_STATUS', { status: 'READY' }, actor.userId);
    return { warnings };
  });
}

export async function revertToDraft(ctx: Ctx, actor: Actor, auctionId: string) {
  return withAuctionTx(ctx, auctionId, async (tx) => {
    const auction = await tx.auction.findUniqueOrThrow({ where: { id: auctionId } });
    if (auction.status !== 'READY') throw invalidState('Only READY auctions can return to draft');
    await tx.auction.update({ where: { id: auctionId }, data: { status: 'DRAFT' } });
    await writeAudit(tx, actor, { action: 'auction.revertToDraft', auctionId, entityType: 'Auction', entityId: auctionId });
    await emitEvent(tx, auctionId, 'AUCTION_STATUS', { status: 'DRAFT' }, actor.userId);
  });
}

export async function archiveAuction(ctx: Ctx, actor: Actor, auctionId: string) {
  return withAuctionTx(ctx, auctionId, async (tx) => {
    const auction = await tx.auction.findUniqueOrThrow({ where: { id: auctionId } });
    if (!['DRAFT', 'READY', 'COMPLETED'].includes(auction.status)) {
      throw invalidState('Complete the event before archiving it');
    }
    const now = new Date();
    await tx.auction.update({ where: { id: auctionId }, data: { status: 'ARCHIVED', archivedAt: now, musicPlaying: false } });
    await tx.audienceLink.updateMany({ where: { auctionId, revokedAt: null }, data: { revokedAt: now } });
    await writeAudit(tx, actor, { action: 'auction.archive', auctionId, entityType: 'Auction', entityId: auctionId });
    await emitEvent(tx, auctionId, 'AUCTION_STATUS', { status: 'ARCHIVED' }, actor.userId);
  });
}

export async function listAuctions(ctx: Ctx, opts: { includeArchived?: boolean } = {}) {
  const auctions = await ctx.db.auction.findMany({
    where: opts.includeArchived ? {} : { status: { not: 'ARCHIVED' } },
    orderBy: { createdAt: 'desc' },
  });
  const counts = await ctx.db.enrollment.groupBy({ by: ['auctionId', 'status'], _count: { _all: true } });
  const teamCounts = await ctx.db.team.groupBy({ by: ['auctionId'], where: { archivedAt: null }, _count: { _all: true } });
  return auctions.map((a) => {
    const c = (s: string) => counts.find((x) => x.auctionId === a.id && x.status === s)?._count._all ?? 0;
    return {
      id: a.id,
      name: a.name,
      season: a.season,
      status: a.status,
      eventDate: a.eventDate,
      createdAt: a.createdAt,
      teams: teamCounts.find((t) => t.auctionId === a.id)?._count._all ?? 0,
      players: c('PENDING') + c('ACTIVE') + c('SOLD') + c('UNSOLD') + c('UNAVAILABLE') + c('WITHDRAWN'),
      sold: c('SOLD'),
      unsold: c('UNSOLD'),
      recoveryRequired: a.recoveryRequired,
    };
  });
}

export function auctionDto(a: Auction) {
  const { audiencePinHash, ...rest } = a;
  return { ...rest, audiencePinEnabled: !!audiencePinHash };
}

/**
 * Permanently delete an event that is not running. Draft/ready events (never
 * started) need a simple confirmation; events with results (completed,
 * archived, or any bids) need the admin to type the event's exact name.
 * Players and captain accounts are shared across events and stay. The audit
 * log keeps its history and records the deletion.
 */
export async function deleteAuction(ctx: Ctx, actor: Actor, auctionId: string, confirmName?: string) {
  const result = await withAuctionTx(ctx, auctionId, async (tx) => {
    const auction = await tx.auction.findUnique({ where: { id: auctionId } });
    if (!auction) throw notFound('Auction');
    if (auction.status === 'LIVE' || auction.status === 'PAUSED') {
      throw invalidState('This event is running. End it in Live Control before deleting it.');
    }
    const where = { auctionId };
    const counts = {
      teams: await tx.team.count({ where }),
      players: await tx.enrollment.count({ where }),
      sales: await tx.sale.count({ where }),
      bids: await tx.bid.count({ where }),
    };
    const hasResults = auction.status === 'COMPLETED' || auction.status === 'ARCHIVED' || counts.bids > 0;
    if (hasResults && (confirmName ?? '').trim() !== auction.name.trim()) {
      throw validation(`Type the event name exactly ("${auction.name}") to delete it and all its results.`);
    }
    const captainIds = (await tx.team.findMany({ where: { auctionId, captainUserId: { not: null } }, select: { captainUserId: true } })).map((t) => t.captainUserId!);
    // Children before parents (foreign keys are RESTRICT).
    await tx.correction.deleteMany({ where });
    await tx.ledgerEntry.deleteMany({ where });
    await tx.rosterEntry.deleteMany({ where });
    await tx.sale.deleteMany({ where });
    await tx.bid.deleteMany({ where });
    await tx.auction.update({ where: { id: auctionId }, data: { activeAppearanceId: null, onDeckAppearanceId: null, lastResultAppearanceId: null } });
    await tx.appearance.deleteMany({ where });
    await tx.round.deleteMany({ where });
    await tx.enrollment.deleteMany({ where });
    await tx.team.deleteMany({ where });
    await tx.audienceSession.deleteMany({ where });
    await tx.audienceLink.deleteMany({ where });
    await tx.audioSlotConfig.deleteMany({ where });
    await tx.auctionEvent.deleteMany({ where });
    await tx.job.deleteMany({ where });
    await tx.auction.delete({ where: { id: auctionId } });
    await writeAudit(tx, actor, { action: 'auction.delete', auctionId, entityType: 'Auction', entityId: auctionId, before: { name: auction.name, status: auction.status, ...counts } });
    return { name: auction.name, captainIds, counts };
  });
  // Live screens still open on this event are disconnected straight away.
  bus.emitTyped('audience-access-changed', { auctionId });
  if (result.captainIds.length) bus.emitTyped('captain-access-changed', { auctionId, userIds: result.captainIds });
  return { name: result.name, ...result.counts };
}
