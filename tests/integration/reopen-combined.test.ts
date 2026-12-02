/**
 * Corrections after an event (reopen a completed event) and one report across
 * several events (e.g. the main auction and a later event for unsold players).
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { budgetSummary, combinedReports, finalSquads } from '../../src/server/services/reports';
import { enrollPlayers } from '../../src/server/services/enrollment';
import { updateTeam } from '../../src/server/services/teams';
import { createUser } from '../../src/server/services/users';
import { createTestCtx, lotState, queued, resetDb, run, seedAuction, type Fixture } from '../helpers/ctx';

const ctx = createTestCtx();
afterAll(() => ctx.close());
beforeEach(() => resetDb(ctx));

/** Put a lot up and sell it straight to a team at a price (Mark sold). */
async function sell(f: Fixture, teamIdx: number, amount: number, appearanceId?: string) {
  const lotId = appearanceId ?? (await queued(ctx, f.auctionId))[0]!.id;
  expect((await run(ctx, f.admin, f.auctionId, { type: 'LOT_START', appearanceId: lotId })).ok).toBe(true);
  const r = await run(ctx, f.admin, f.auctionId, { type: 'LOT_SELL', appearanceId: lotId, teamId: f.teamIds[teamIdx]!, amount, expectedLotVersion: (await lotState(ctx, lotId)).version });
  expect(r.ok).toBe(true);
  return lotId;
}

describe('reopen a completed event for corrections', () => {
  it('unlocks teams, captains and sale corrections, then ends again; reports show the corrections', async () => {
    const f = await seedAuction(ctx, { teams: 2, players: 3 });
    await sell(f, 0, 100);
    await sell(f, 1, 150);
    expect((await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_COMPLETE' })).ok).toBe(true);

    // Completed: changes are refused with a pointer to Reopen.
    await expect(updateTeam(ctx, f.admin, f.teamIds[0]!, { name: 'Royal Rockets' })).rejects.toThrow(/Reopen for corrections/);
    // Reopening needs a reason and only works on a completed event.
    await expect(run(ctx, f.admin, f.auctionId, { type: 'AUCTION_REOPEN', reason: '' })).rejects.toThrow(/Invalid command/);
    const reopened = await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_REOPEN', reason: 'Team names were wrong' });
    expect(reopened.ok).toBe(true);
    expect(await ctx.db.auction.findUniqueOrThrow({ where: { id: f.auctionId } })).toMatchObject({ status: 'PAUSED', completedAt: null, revealStep: null });
    expect((await ctx.db.auditLog.findFirstOrThrow({ where: { action: 'auction.reopen', auctionId: f.auctionId } })).reason).toBe('Team names were wrong');
    expect((await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_REOPEN', reason: 'Again' })).error?.reason).toBe('WRONG_STATUS');

    // Teams and captains can change; a wrong sale is corrected and nobody else is touched.
    const { user: newCaptain } = await createUser(ctx, f.admin, { username: `cap-new-${Date.now()}`, email: `cap-new-${Date.now()}@example.test`, displayName: 'New Captain', role: 'CAPTAIN' }, { mustChange: false });
    await updateTeam(ctx, f.admin, f.teamIds[0]!, { name: 'Royal Rockets', captainUserId: newCaptain.id });
    const wrongSale = await ctx.db.sale.findFirstOrThrow({ where: { auctionId: f.auctionId, teamId: f.teamIds[1] } });
    expect((await run(ctx, f.admin, f.auctionId, { type: 'SALE_REVERSE', saleId: wrongSale.id, reason: 'Sold to the wrong team', requeue: true })).ok).toBe(true);
    // ... and the player is sold again, this time to the right team at the right price.
    expect((await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_RESUME' })).ok).toBe(true);
    const requeued = (await queued(ctx, f.auctionId)).find((a) => a.playerId === wrongSale.playerId)!;
    await sell(f, 0, 200, requeued.id);
    expect((await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_COMPLETE' })).ok).toBe(true);

    const report = await finalSquads(ctx, f.auctionId);
    const rows = report.rows.map((r) => [r.team, r.captain, r.player, r.amount]);
    expect(rows.filter((r) => r[0] === 'Royal Rockets')).toHaveLength(3); // playing captain + 2 players
    expect(rows.find((r) => r[2] === wrongSale.playerName)).toEqual(['Royal Rockets', 'New Captain', wrongSale.playerName, 200]);
    expect(rows.filter((r) => r[0] === 'Team 2' && r[3] !== '')).toHaveLength(0);
    const teams = await ctx.db.team.findMany({ where: { auctionId: f.auctionId }, orderBy: { name: 'asc' } });
    expect(teams.map((t) => [t.name, t.spent, t.squadCount])).toEqual([
      ['Royal Rockets', 300, 2], // bought players (the playing captain is counted separately)
      ['Team 2', 0, 0],
    ]);
  });
});

describe('players still unsold after every event', () => {
  it('are listed once across events and can be assigned to a team at a price', async () => {
    const main = await seedAuction(ctx, { teams: 2, players: 3, budget: 1000 });
    await sell(main, 0, 100); // player 0 bought
    const [p1] = await queued(ctx, main.auctionId);
    expect((await run(ctx, main.admin, main.auctionId, { type: 'LOT_START', appearanceId: p1!.id })).ok).toBe(true);
    expect((await run(ctx, main.admin, main.auctionId, { type: 'LOT_MARK_UNSOLD', appearanceId: p1!.id, expectedLotVersion: (await lotState(ctx, p1!.id)).version })).ok).toBe(true);
    expect((await run(ctx, main.admin, main.auctionId, { type: 'AUCTION_COMPLETE' })).ok).toBe(true); // player 2 never put up

    // Second event for the leftovers: player 1 goes unsold again.
    const second = await seedAuction(ctx, { teams: 2, players: 1, budget: 1000 });
    await sell(second, 0, 100);
    await enrollPlayers(ctx, second.admin, second.auctionId, [main.playerIds[1]!]);
    const [again] = await queued(ctx, second.auctionId);
    expect((await run(ctx, second.admin, second.auctionId, { type: 'LOT_START', appearanceId: again!.id })).ok).toBe(true);
    expect((await run(ctx, second.admin, second.auctionId, { type: 'LOT_MARK_UNSOLD', appearanceId: again!.id, expectedLotVersion: (await lotState(ctx, again!.id)).version })).ok).toBe(true);
    expect((await run(ctx, second.admin, second.auctionId, { type: 'AUCTION_COMPLETE' })).ok).toBe(true);

    const before = (await combinedReports(ctx, [main.auctionId, second.auctionId])).unsold.rows;
    expect(before.map((r) => [r.employee_id, r.status, r.auction_id])).toEqual([
      [(await ctx.db.player.findUniqueOrThrow({ where: { id: main.playerIds[1] } })).employeeId, 'Unsold', second.auctionId], // the later event's entry
      [(await ctx.db.player.findUniqueOrThrow({ where: { id: main.playerIds[2] } })).employeeId, 'Not auctioned', main.auctionId],
    ]);

    // Assign the leftover to team 2 of the second event (the event is completed: allowed, audited).
    const leftover = before[0]!;
    const assign = (teamIdx: number, amount: number, enrollmentId = String(leftover.enrollment_id)) =>
      run(ctx, second.admin, second.auctionId, { type: 'PLAYER_ASSIGN', enrollmentId, teamId: second.teamIds[teamIdx]!, amount });
    expect((await assign(1, 5000)).error?.reason).toBe('INSUFFICIENT_FUNDS');
    expect((await assign(1, 300)).ok).toBe(true);
    expect((await assign(0, 300)).error?.reason).toBe('NOT_UNSOLD');

    const team = await ctx.db.team.findUniqueOrThrow({ where: { id: second.teamIds[1] } });
    expect([team.spent, team.squadCount]).toEqual([300, 1]);
    expect((await budgetSummary(ctx, second.auctionId)).allReconcile).toBe(true);
    expect((await ctx.db.auditLog.findFirstOrThrow({ where: { action: 'player.assign', auctionId: second.auctionId } })).after).toMatchObject({ amount: 300, previousStatus: 'UNSOLD' });
    expect(await ctx.db.auctionEvent.count({ where: { auctionId: second.auctionId, type: 'PLAYER_ASSIGNED' } })).toBe(1);

    const after = await combinedReports(ctx, [main.auctionId, second.auctionId]);
    expect(after.unsold.rows).toHaveLength(1);
    const assigned = after.squads.rows.find((r) => r.employee_id === leftover.employee_id)!;
    expect(assigned).toMatchObject({ team: 'Team 2', amount: 300 });
  });
});

describe('combined report across events', () => {
  it('puts teams with the same name together, keeps each event, and flags a player bought twice', async () => {
    const main = await seedAuction(ctx, { teams: 2, players: 2 });
    await sell(main, 0, 100);
    expect((await run(ctx, main.admin, main.auctionId, { type: 'AUCTION_COMPLETE' })).ok).toBe(true);

    const second = await seedAuction(ctx, { teams: 2, players: 1 });
    await updateTeam(ctx, second.admin, second.teamIds[0]!, { name: '  team 1 ' }); // same team, different spelling
    await sell(second, 0, 150);
    // A player already bought in the main event is (wrongly) sold again: flagged, not hidden.
    await enrollPlayers(ctx, second.admin, second.auctionId, [main.playerIds[0]!]);
    await sell(second, 1, 200);
    expect((await run(ctx, second.admin, second.auctionId, { type: 'AUCTION_COMPLETE' })).ok).toBe(true);

    await expect(combinedReports(ctx, [main.auctionId])).rejects.toThrow(/at least two events/);
    const { squads, summary } = await combinedReports(ctx, [second.auctionId, main.auctionId]);
    const mainName = (await ctx.db.auction.findUniqueOrThrow({ where: { id: main.auctionId } })).name;
    const secondName = (await ctx.db.auction.findUniqueOrThrow({ where: { id: second.auctionId } })).name;

    const team1 = squads.rows.filter((r) => r.team === 'Team 1');
    expect(team1.map((r) => [r.role === 'Captain (playing)' ? 'captain' : r.event, r.amount])).toEqual([
      ['captain', ''], // the same captain name in both events: listed once
      [mainName, 100],
      [secondName, 150],
    ]);
    const twice = squads.rows.filter((r) => r.employee_id && r.note);
    expect(twice.map((r) => [r.team, r.event])).toEqual([
      ['Team 1', mainName],
      ['Team 2', secondName],
    ]);

    expect(summary.columns.map((c) => c.header)).toEqual(expect.arrayContaining([`Spent in ${mainName}`, `Spent in ${secondName}`, `Left after ${secondName}`]));
    const s1 = summary.rows.find((r) => r.team === 'Team 1')!;
    expect(s1).toMatchObject({ players_bought: 2, squad_size: 3, total_spent: 250, spent_0: 100, spent_1: 150, bought_0: 1, bought_1: 1 });
    const s2 = summary.rows.find((r) => r.team === 'Team 2')!;
    expect(s2).toMatchObject({ players_bought: 1, total_spent: 200, spent_0: 0, spent_1: 200 });
  });
});
