/** Teams: per-auction purse, squad limits, captains; reusable templates. */
import { maxLegalBid, effectiveMaxSquad, squadTotal } from '@shared/rules';
import { teamInputSchema } from '@shared/schemas';
import { z } from 'zod';
import type { Tx } from '../db';
import { invalidState, notFound, REOPEN_HINT, validation } from '../errors';
import type { Auction } from '../generated/prisma/client';
import { writeAudit } from '../domain/audit';
import type { Actor, Ctx } from '../domain/context';
import { squadRulesOf, teamFundsOf } from '../domain/rules-of';
import { emitEvent, lockTeamRows, withAuctionTx } from '../domain/tx';
import { bus } from '../realtime/bus';

async function validateCaptain(tx: Tx, auctionId: string, userId: string, teamId?: string) {
  const user = await tx.user.findUnique({ where: { id: userId } });
  if (!user || !user.isActive) throw validation('Captain account not found or inactive');
  if (user.role !== 'CAPTAIN') throw validation('Only captain accounts can be assigned to a team');
  const other = await tx.team.findFirst({ where: { auctionId, captainUserId: userId, archivedAt: null, ...(teamId ? { id: { not: teamId } } : {}) } });
  if (other) throw validation(`${user.displayName} already captains ${other.name} in this auction`);
}

const editableWhileLive = new Set(['name', 'shortName', 'primaryColor', 'secondaryColor', 'sortOrder']);

export async function createTeam(ctx: Ctx, actor: Actor, auctionId: string, input: unknown) {
  const data = teamInputSchema.parse(input);
  return withAuctionTx(ctx, auctionId, async (tx) => {
    const auction = await tx.auction.findUniqueOrThrow({ where: { id: auctionId } });
    if (auction.status === 'COMPLETED') throw invalidState(REOPEN_HINT, 'COMPLETED');
    if (!['DRAFT', 'READY', 'PAUSED'].includes(auction.status)) {
      throw invalidState('Teams can only be added while the auction is in draft, ready or paused');
    }
    if (data.captainUserId) await validateCaptain(tx, auctionId, data.captainUserId);
    const budget = data.initialBudget ?? auction.defaultTeamBudget;
    const count = await tx.team.count({ where: { auctionId } });
    const team = await tx.team.create({
      data: {
        auctionId,
        name: data.name,
        shortName: data.shortName.toUpperCase(),
        primaryColor: data.primaryColor,
        secondaryColor: data.secondaryColor,
        captainUserId: data.captainUserId ?? null,
        minSquadSize: data.minSquadSize ?? null,
        maxSquadSize: data.maxSquadSize ?? null,
        sortOrder: data.sortOrder ?? count,
        initialBudget: budget,
        budgetTotal: budget,
      },
    });
    await tx.ledgerEntry.create({
      data: { auctionId, teamId: team.id, type: 'ALLOCATION', amount: budget, balanceAfter: budget, reason: 'Initial purse', createdById: actor.userId },
    });
    await writeAudit(tx, actor, { action: 'team.create', auctionId, entityType: 'Team', entityId: team.id, after: { ...data, initialBudget: budget } });
    await emitEvent(tx, auctionId, 'TEAM_UPDATED', { teamId: team.id, created: true }, actor.userId);
    return team;
  });
}

export async function updateTeam(ctx: Ctx, actor: Actor, teamId: string, input: unknown) {
  const data = teamInputSchema.partial().parse(input);
  const existing = await ctx.db.team.findUnique({ where: { id: teamId } });
  if (!existing) throw notFound('Team');
  const auctionId = existing.auctionId;
  let captainChange: string[] = [];
  const result = await withAuctionTx(ctx, auctionId, async (tx) => {
    await lockTeamRows(tx, [teamId]);
    const auction = await tx.auction.findUniqueOrThrow({ where: { id: auctionId } });
    const team = await tx.team.findUniqueOrThrow({ where: { id: teamId } });
    if (auction.status === 'ARCHIVED') throw invalidState('Archived events are read-only');
    if (auction.status === 'COMPLETED') throw invalidState(REOPEN_HINT, 'COMPLETED');
    const restricted = Object.keys(data).filter((k) => !editableWhileLive.has(k));
    if (auction.status === 'LIVE' && restricted.length) {
      throw invalidState(`Pause the auction before changing ${restricted.join(', ')}`, 'NOT_PAUSED');
    }
    const update: Record<string, unknown> = {};
    for (const k of editableWhileLive) if (k in data) update[k] = (data as Record<string, unknown>)[k];
    if (data.shortName) update.shortName = data.shortName.toUpperCase();

    if (data.captainUserId !== undefined && data.captainUserId !== team.captainUserId) {
      if (data.captainUserId) await validateCaptain(tx, auctionId, data.captainUserId, teamId);
      update.captainUserId = data.captainUserId;
      captainChange = [team.captainUserId, data.captainUserId].filter((x): x is string => !!x);
    }

    const rules = squadRulesOf(auction);
    const lot = auction.activeAppearanceId ? await tx.appearance.findUnique({ where: { id: auction.activeAppearanceId } }) : null;
    const leading = lot?.leadingTeamId === teamId && lot.highestAmount !== null;
    if (update.captainUserId && !team.captainUserId && auction.captainInSquad) {
      const withCaptain = teamFundsOf({ ...team, captainUserId: update.captainUserId as string }, auction);
      if (squadTotal(withCaptain) > effectiveMaxSquad(withCaptain, rules)) {
        throw invalidState(`${team.name} already has a full squad; the playing captain would exceed the maximum`);
      }
    }

    if (data.minSquadSize !== undefined || data.maxSquadSize !== undefined) {
      const after = { ...teamFundsOf({ ...team, captainUserId: (update.captainUserId as string | null | undefined) ?? team.captainUserId }, auction), minSquadSize: data.minSquadSize ?? team.minSquadSize, maxSquadSize: data.maxSquadSize ?? team.maxSquadSize };
      if ((data.minSquadSize !== undefined ? data.minSquadSize : team.minSquadSize) !== null && after.maxSquadSize !== null && (after.minSquadSize ?? 0) > after.maxSquadSize) {
        throw validation('Minimum squad size cannot exceed maximum');
      }
      const max = effectiveMaxSquad(after, rules);
      if (squadTotal(after) > max || (leading && squadTotal(after) >= max)) {
        throw invalidState(`${team.name} already has ${squadTotal(after)} squad members; maximum is too small`);
      }
      if (leading && maxLegalBid(after, rules) < lot!.highestAmount!) throw invalidState('This would invalidate the active leading bid');
      update.minSquadSize = after.minSquadSize;
      update.maxSquadSize = after.maxSquadSize;
    }

    if (data.initialBudget !== undefined && data.initialBudget !== team.initialBudget) {
      if (!['DRAFT', 'READY'].includes(auction.status)) {
        throw invalidState('After the event starts, change budgets with a reasoned adjustment instead');
      }
      const delta = data.initialBudget - team.initialBudget;
      const budgetTotal = team.budgetTotal + delta;
      if (budgetTotal - team.spent < 0) throw invalidState('Budget cannot drop below what the team has spent');
      update.initialBudget = data.initialBudget;
      update.budgetTotal = budgetTotal;
      await tx.ledgerEntry.create({
        data: {
          auctionId,
          teamId,
          type: 'ALLOCATION',
          amount: delta,
          balanceAfter: budgetTotal - team.spent,
          reason: `Initial purse changed ${team.initialBudget} → ${data.initialBudget}`,
          createdById: actor.userId,
        },
      });
    }

    const updated = await tx.team.update({ where: { id: teamId }, data: update });
    await writeAudit(tx, actor, {
      action: 'team.update',
      auctionId,
      entityType: 'Team',
      entityId: teamId,
      before: Object.fromEntries(Object.keys(update).map((k) => [k, (team as Record<string, unknown>)[k]])),
      after: update,
    });
    await emitEvent(tx, auctionId, 'TEAM_UPDATED', { teamId }, actor.userId);
    return updated;
  });
  if (captainChange.length) bus.emitTyped('captain-access-changed', { auctionId, userIds: captainChange });
  return result;
}

export async function setTeamLogo(ctx: Ctx, actor: Actor, teamId: string, assetId: string | null) {
  const team = await ctx.db.team.findUnique({ where: { id: teamId } });
  if (!team) throw notFound('Team');
  return withAuctionTx(ctx, team.auctionId, async (tx) => {
    const updated = await tx.team.update({ where: { id: teamId }, data: { logoId: assetId } });
    await writeAudit(tx, actor, { action: 'team.setLogo', auctionId: team.auctionId, entityType: 'Team', entityId: teamId });
    await emitEvent(tx, team.auctionId, 'TEAM_UPDATED', { teamId }, actor.userId);
    return updated;
  });
}

export async function archiveTeam(ctx: Ctx, actor: Actor, teamId: string) {
  const team = await ctx.db.team.findUnique({ where: { id: teamId } });
  if (!team) throw notFound('Team');
  await withAuctionTx(ctx, team.auctionId, async (tx) => {
    const auction = await tx.auction.findUniqueOrThrow({ where: { id: team.auctionId } });
    if (!['DRAFT', 'READY', 'PAUSED'].includes(auction.status)) throw invalidState('Teams can be removed in draft or ready, or while the auction is paused');
    const bids = await tx.bid.count({ where: { teamId } });
    if (bids > 0 || team.squadCount > 0) throw invalidState('This team has bids or players and cannot be removed');
    await tx.team.update({ where: { id: teamId }, data: { archivedAt: new Date(), captainUserId: null, name: `${team.name} (removed ${Date.now()})` } });
    await writeAudit(tx, actor, { action: 'team.archive', auctionId: team.auctionId, entityType: 'Team', entityId: teamId, before: { name: team.name } });
    await emitEvent(tx, team.auctionId, 'TEAM_UPDATED', { teamId, archived: true }, actor.userId);
  });
  if (team.captainUserId) bus.emitTyped('captain-access-changed', { auctionId: team.auctionId, userIds: [team.captainUserId] });
}

export async function listTeams(ctx: Ctx, auctionId: string) {
  const auction = await ctx.db.auction.findUnique({ where: { id: auctionId } });
  if (!auction) throw notFound('Auction');
  const teams = await ctx.db.team.findMany({
    where: { auctionId, archivedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: { captain: { select: { id: true, displayName: true, username: true } } },
  });
  const rules = squadRulesOf(auction);
  const roster = await ctx.db.rosterEntry.findMany({ where: { auctionId, releasedAt: null } });
  const appearances = await ctx.db.appearance.findMany({
    where: { auctionId, status: 'SOLD', playerId: { in: roster.map((r) => r.playerId) } },
    select: { playerId: true, playerRole: true },
  });
  const roleOf = new Map(appearances.map((a) => [a.playerId, a.playerRole]));
  return teams.map((t) => {
    const funds = teamFundsOf(t, auction);
    const composition: Record<string, number> = { BATSMAN: 0, BOWLER: 0, ALL_ROUNDER: 0, WICKETKEEPER: 0 };
    for (const r of roster.filter((x) => x.teamId === t.id)) {
      const role = roleOf.get(r.playerId);
      if (role) composition[role] = (composition[role] ?? 0) + 1;
    }
    return { ...t, remaining: t.budgetTotal - t.spent, maxBid: maxLegalBid(funds, rules), squadTotal: squadTotal(funds), captainCounted: (funds.fixedMembers ?? 0) > 0, composition };
  });
}

// --- Templates -------------------------------------------------------------

export const templateSchema = z.object({
  name: z.string().trim().min(1).max(60),
  shortName: z.string().trim().min(1).max(6),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  secondaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  defaultBudget: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  logoId: z.string().nullable().optional(),
});

export async function teamsFromTemplates(ctx: Ctx, actor: Actor, auction: Auction, templateIds: string[]) {
  const templates = await ctx.db.teamTemplate.findMany({ where: { id: { in: templateIds }, archivedAt: null } });
  const created = [];
  for (const t of templates) {
    const team = await createTeam(ctx, actor, auction.id, {
      name: t.name,
      shortName: t.shortName,
      primaryColor: t.primaryColor,
      secondaryColor: t.secondaryColor,
      initialBudget: t.defaultBudget ?? auction.defaultTeamBudget,
    });
    if (t.logoId) await setTeamLogo(ctx, actor, team.id, t.logoId);
    created.push(team);
  }
  return created;
}
