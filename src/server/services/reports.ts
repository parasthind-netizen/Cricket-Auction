/**
 * Reports from committed database state. The budget summary reconciles each
 * team's cached totals against the ledger and flags any mismatch.
 */
import { ROLE_LABELS } from '@shared/types';
import { notFound } from '../errors';
import type { Ctx } from '../domain/context';
import type { Sheet } from './spreadsheet';

export const REPORT_KINDS = ['final-squads', 'budget-summary', 'ledger', 'players', 'rounds', 'bids', 'sales'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

async function auctionOrThrow(ctx: Ctx, auctionId: string) {
  const auction = await ctx.db.auction.findUnique({ where: { id: auctionId } });
  if (!auction) throw notFound('Auction');
  return auction;
}

export async function finalSquads(ctx: Ctx, auctionId: string): Promise<Sheet> {
  const auction = await auctionOrThrow(ctx, auctionId);
  const teams = await ctx.db.team.findMany({
    where: { auctionId, archivedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: { captain: { select: { displayName: true } } },
  });
  const roster = await ctx.db.rosterEntry.findMany({ where: { auctionId, releasedAt: null }, orderBy: { acquiredAt: 'asc' } });
  const sales = await ctx.db.sale.findMany({ where: { id: { in: roster.map((r) => r.saleId) } } });
  const players = await ctx.db.player.findMany({ where: { id: { in: roster.map((r) => r.playerId) } } });
  const apps = await ctx.db.appearance.findMany({ where: { id: { in: sales.map((s) => s.appearanceId) } }, include: { round: true } });
  const saleById = new Map(sales.map((s) => [s.id, s]));
  const playerById = new Map(players.map((p) => [p.id, p]));
  const appById = new Map(apps.map((a) => [a.id, a]));
  const rows: Record<string, unknown>[] = [];
  for (const t of teams) {
    if (auction.captainInSquad && t.captain) {
      rows.push({ team: t.name, captain: t.captain.displayName, player: t.captain.displayName, employee_id: '', department: '', role: 'Captain (playing)', round: '', amount: '', acquired_at: '' });
    }
    for (const r of roster.filter((x) => x.teamId === t.id)) {
      const sale = saleById.get(r.saleId)!;
      const p = playerById.get(r.playerId)!;
      const app = appById.get(sale.appearanceId)!;
      rows.push({
        team: t.name,
        captain: t.captain?.displayName ?? '',
        player: app.playerName,
        employee_id: p.employeeId,
        department: app.department ?? '',
        role: ROLE_LABELS[app.playerRole],
        round: app.round.number,
        amount: sale.amount,
        acquired_at: r.acquiredAt.toISOString(),
      });
    }
  }
  return {
    name: 'Final squads',
    columns: [
      { key: 'team', header: 'Team', width: 20 },
      { key: 'captain', header: 'Captain', width: 20 },
      { key: 'player', header: 'Player', width: 24 },
      { key: 'employee_id', header: 'Employee ID', width: 14 },
      { key: 'department', header: 'Department', width: 16 },
      { key: 'role', header: 'Role', width: 14 },
      { key: 'round', header: 'Round', width: 8 },
      { key: 'amount', header: 'Winning amount (pts)', width: 20 },
      { key: 'acquired_at', header: 'Acquired at (UTC)', width: 24 },
    ],
    rows,
  };
}

export async function budgetSummary(ctx: Ctx, auctionId: string) {
  await auctionOrThrow(ctx, auctionId);
  const teams = await ctx.db.team.findMany({ where: { auctionId, archivedAt: null }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
  const sums = await ctx.db.ledgerEntry.groupBy({ by: ['teamId', 'type'], where: { auctionId }, _sum: { amount: true } });
  const rosterCounts = await ctx.db.rosterEntry.groupBy({ by: ['teamId'], where: { auctionId, releasedAt: null }, _count: { _all: true } });
  const activeSales = await ctx.db.sale.groupBy({ by: ['teamId'], where: { auctionId, reversedAt: null }, _sum: { amount: true } });
  const rows = teams.map((t) => {
    const s = (type: string) => sums.find((x) => x.teamId === t.id && x.type === type)?._sum.amount ?? 0;
    const allocation = s('ALLOCATION');
    const adjustment = s('ADJUSTMENT');
    const purchases = -s('PURCHASE');
    const reversals = s('REVERSAL');
    const ledgerBalance = allocation + adjustment - purchases + reversals;
    const remaining = t.budgetTotal - t.spent;
    const squad = rosterCounts.find((r) => r.teamId === t.id)?._count._all ?? 0;
    const salesTotal = activeSales.find((r) => r.teamId === t.id)?._sum.amount ?? 0;
    const reconciles =
      ledgerBalance === remaining &&
      allocation === t.initialBudget &&
      allocation + adjustment === t.budgetTotal &&
      purchases - reversals === t.spent &&
      salesTotal === t.spent &&
      squad === t.squadCount;
    return {
      team: t.name,
      initial_budget: t.initialBudget,
      adjustments: adjustment,
      budget_total: t.budgetTotal,
      purchases,
      reversals,
      spent: t.spent,
      remaining,
      ledger_balance: ledgerBalance,
      squad_count: t.squadCount,
      roster_entries: squad,
      reconciles: reconciles ? 'Yes' : 'NO — investigate',
      _ok: reconciles,
    };
  });
  return {
    sheet: {
      name: 'Budget summary',
      columns: [
        { key: 'team', header: 'Team', width: 20 },
        { key: 'initial_budget', header: 'Initial purse' },
        { key: 'adjustments', header: 'Adjustments' },
        { key: 'budget_total', header: 'Adjusted budget' },
        { key: 'purchases', header: 'Purchases' },
        { key: 'reversals', header: 'Reversals' },
        { key: 'spent', header: 'Spent' },
        { key: 'remaining', header: 'Remaining' },
        { key: 'ledger_balance', header: 'Ledger balance' },
        { key: 'squad_count', header: 'Squad size' },
        { key: 'roster_entries', header: 'Roster entries' },
        { key: 'reconciles', header: 'Reconciles', width: 18 },
      ],
      rows,
    } satisfies Sheet,
    allReconcile: rows.every((r) => r._ok),
  };
}

export async function ledgerSheet(ctx: Ctx, auctionId: string): Promise<Sheet> {
  await auctionOrThrow(ctx, auctionId);
  const entries = await ctx.db.ledgerEntry.findMany({ where: { auctionId }, orderBy: { createdAt: 'asc' } });
  const teams = await ctx.db.team.findMany({ where: { auctionId } });
  const name = new Map(teams.map((t) => [t.id, t.name]));
  return {
    name: 'Ledger',
    columns: [
      { key: 'at', header: 'Time (UTC)', width: 24 },
      { key: 'team', header: 'Team', width: 20 },
      { key: 'type', header: 'Type' },
      { key: 'amount', header: 'Amount' },
      { key: 'balance_after', header: 'Balance after' },
      { key: 'reason', header: 'Reason', width: 40 },
      { key: 'sale_id', header: 'Sale ID', width: 38 },
    ],
    rows: entries.map((e) => ({
      at: e.createdAt.toISOString(),
      team: name.get(e.teamId) ?? e.teamId,
      type: e.type,
      amount: e.amount,
      balance_after: e.balanceAfter,
      reason: e.reason,
      sale_id: e.saleId,
    })),
  };
}

export async function playersStatus(ctx: Ctx, auctionId: string): Promise<Sheet> {
  await auctionOrThrow(ctx, auctionId);
  const enrollments = await ctx.db.enrollment.findMany({
    where: { auctionId },
    include: { player: true, appearances: { orderBy: { createdAt: 'asc' }, include: { round: true } } },
    orderBy: { player: { fullName: 'asc' } },
  });
  const sales = await ctx.db.sale.findMany({ where: { auctionId, reversedAt: null } });
  const saleByPlayer = new Map(sales.map((s) => [s.playerId, s]));
  return {
    name: 'Players',
    columns: [
      { key: 'player', header: 'Player', width: 24 },
      { key: 'employee_id', header: 'Employee ID', width: 14 },
      { key: 'department', header: 'Department', width: 16 },
      { key: 'role', header: 'Role' },
      { key: 'status', header: 'Status' },
      { key: 'team', header: 'Team', width: 18 },
      { key: 'amount', header: 'Amount' },
      { key: 'history', header: 'Round history', width: 50 },
    ],
    rows: enrollments.map((e) => {
      const sale = saleByPlayer.get(e.playerId);
      return {
        player: e.player.fullName,
        employee_id: e.player.employeeId,
        department: e.player.department,
        role: ROLE_LABELS[e.player.role],
        status: e.status,
        team: sale?.teamName ?? '',
        amount: sale?.amount ?? null,
        history: e.appearances.map((a) => `R${a.round.number}:${a.status}${a.highestAmount ? `@${a.highestAmount}` : ''}`).join(' · '),
      };
    }),
  };
}

export async function roundsSheet(ctx: Ctx, auctionId: string): Promise<Sheet> {
  await auctionOrThrow(ctx, auctionId);
  const rounds = await ctx.db.round.findMany({ where: { auctionId }, orderBy: { number: 'asc' }, include: { appearances: true } });
  return {
    name: 'Rounds',
    columns: [
      { key: 'round', header: 'Round' },
      { key: 'name', header: 'Name', width: 18 },
      { key: 'appearances', header: 'Appearances' },
      { key: 'sold', header: 'Sold' },
      { key: 'unsold', header: 'Unsold' },
      { key: 'cancelled', header: 'Cancelled' },
      { key: 'reversed', header: 'Reversed' },
      { key: 'queued', header: 'Still queued' },
    ],
    rows: rounds.map((r) => {
      const c = (s: string) => r.appearances.filter((a) => a.status === s).length;
      return { round: r.number, name: r.name, appearances: r.appearances.length, sold: c('SOLD'), unsold: c('UNSOLD'), cancelled: c('CANCELLED'), reversed: c('REVERSED'), queued: c('QUEUED') };
    }),
  };
}

export async function bidsSheet(ctx: Ctx, auctionId: string): Promise<Sheet> {
  await auctionOrThrow(ctx, auctionId);
  const bids = await ctx.db.bid.findMany({
    where: { auctionId },
    orderBy: [{ createdAt: 'asc' }, { sequence: 'asc' }],
    include: { appearance: { include: { round: true } }, user: { select: { displayName: true } } },
  });
  const teams = await ctx.db.team.findMany({ where: { auctionId } });
  const name = new Map(teams.map((t) => [t.id, t.name]));
  return {
    name: 'Bids',
    columns: [
      { key: 'at', header: 'Time (UTC)', width: 24 },
      { key: 'round', header: 'Round' },
      { key: 'player', header: 'Player', width: 24 },
      { key: 'sequence', header: '#' },
      { key: 'team', header: 'Team', width: 18 },
      { key: 'captain', header: 'Captain', width: 18 },
      { key: 'amount', header: 'Amount' },
      { key: 'lot_result', header: 'Lot result' },
    ],
    rows: bids.map((b) => ({
      at: b.createdAt.toISOString(),
      round: b.appearance.round.number,
      player: b.appearance.playerName,
      sequence: b.sequence,
      team: name.get(b.teamId),
      captain: b.user.displayName,
      amount: b.amount,
      lot_result: b.appearance.status,
    })),
  };
}

export async function salesSheet(ctx: Ctx, auctionId: string): Promise<Sheet> {
  await auctionOrThrow(ctx, auctionId);
  const sales = await ctx.db.sale.findMany({ where: { auctionId }, orderBy: { createdAt: 'asc' } });
  const corrections = await ctx.db.correction.findMany({ where: { auctionId } });
  const corr = new Map(corrections.map((c) => [c.saleId, c]));
  return {
    name: 'Sales',
    columns: [
      { key: 'at', header: 'Sold at (UTC)', width: 24 },
      { key: 'player', header: 'Player', width: 24 },
      { key: 'team', header: 'Team', width: 18 },
      { key: 'amount', header: 'Amount' },
      { key: 'reversed_at', header: 'Reversed at', width: 24 },
      { key: 'correction_reason', header: 'Correction reason', width: 40 },
    ],
    rows: sales.map((s) => ({
      at: s.createdAt.toISOString(),
      player: s.playerName,
      team: s.teamName,
      amount: s.amount,
      reversed_at: s.reversedAt?.toISOString() ?? '',
      correction_reason: corr.get(s.id)?.reason ?? '',
    })),
  };
}

export async function buildReport(ctx: Ctx, auctionId: string, kind: ReportKind): Promise<Sheet> {
  switch (kind) {
    case 'final-squads':
      return finalSquads(ctx, auctionId);
    case 'budget-summary':
      return (await budgetSummary(ctx, auctionId)).sheet;
    case 'ledger':
      return ledgerSheet(ctx, auctionId);
    case 'players':
      return playersStatus(ctx, auctionId);
    case 'rounds':
      return roundsSheet(ctx, auctionId);
    case 'bids':
      return bidsSheet(ctx, auctionId);
    case 'sales':
      return salesSheet(ctx, auctionId);
  }
}
