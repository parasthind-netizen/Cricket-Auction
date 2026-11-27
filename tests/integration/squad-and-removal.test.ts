/** Playing captain counts as a squad member; removing captains, players and teams safely. */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PRIMARY_ADMIN_USERNAME } from '../../src/shared/accounts';
import { maxLegalBid, reservedFunds } from '../../src/shared/rules';
import { squadRulesOf, teamFundsOf } from '../../src/server/domain/rules-of';
import { buildRosters, buildSnapshot } from '../../src/server/domain/snapshot';
import { setupWarnings } from '../../src/server/services/auctions';
import { deletePlayer } from '../../src/server/services/players';
import { archiveTeam, updateTeam } from '../../src/server/services/teams';
import { createUser, deleteUser } from '../../src/server/services/users';
import { bidNext, createTestCtx, lotState, queued, resetDb, run, seedAuction, startNext, type Fixture } from '../helpers/ctx';

const ctx = createTestCtx();
afterAll(() => ctx.close());
beforeEach(() => resetDb(ctx));

async function sellTo(f: Fixture, captainIdx: number) {
  const lotId = await startNext(ctx, f);
  const r = await bidNext(ctx, f, f.captains[captainIdx]!, lotId);
  if (!r.ok) return r;
  const lot = await lotState(ctx, lotId);
  return run(ctx, f.admin, f.auctionId, { type: 'LOT_CLOSE', appearanceId: lotId, expectedLotVersion: lot.version });
}

describe('playing captain counts as one squad member', () => {
  it('with max squad 3 a captained team can buy only 2 players', async () => {
    const f = await seedAuction(ctx, { rules: { maxSquadSize: 3, minSquadSize: 0 } });
    expect((await sellTo(f, 0)).ok).toBe(true);
    expect((await sellTo(f, 0)).ok).toBe(true);
    const lotId = await startNext(ctx, f);
    expect((await bidNext(ctx, f, f.captains[0]!, lotId)).error?.reason).toBe('SQUAD_FULL');
    const snap = await buildSnapshot(ctx, f.auctionId, 'public');
    const team = snap.teams.find((t) => t.id === f.teamIds[0])!;
    expect(team.squadCount).toBe(3); // 2 bought + captain
    expect(team.captainCounted).toBe(true);
    expect(team.maxBid).toBe(0);
    // The captain is listed first in the roster.
    const rosters = await buildRosters(ctx, f.auctionId, 'captain');
    const players = rosters.rosters.find((r) => r.teamId === f.teamIds[0])!.players;
    expect(players).toHaveLength(3);
    expect(players[0]).toMatchObject({ isCaptain: true, name: 'Captain 1', role: null });
  });

  it('can be switched off per event (non-playing captains)', async () => {
    const f = await seedAuction(ctx, { rules: { maxSquadSize: 2, minSquadSize: 0, captainInSquad: false } });
    expect((await sellTo(f, 0)).ok).toBe(true);
    expect((await sellTo(f, 0)).ok).toBe(true);
    const rosters = await buildRosters(ctx, f.auctionId, 'captain');
    expect(rosters.rosters.find((r) => r.teamId === f.teamIds[0])!.players.every((p) => !p.isCaptain)).toBe(true);
  });

  it('counts the captain in minimum-squad reservation and setup checks', async () => {
    const f = await seedAuction(ctx, { start: false, players: 6, rules: { minSquadSize: 6, maxSquadSize: 10, reserveForMinSquad: true } });
    const auction = await ctx.db.auction.findUniqueOrThrow({ where: { id: f.auctionId } });
    const team = await ctx.db.team.findUniqueOrThrow({ where: { id: f.teamIds[0] } });
    const funds = teamFundsOf(team, auction);
    // min 6 = captain + 5 bought; after the next purchase 4 slots remain × 100.
    expect(reservedFunds(funds, squadRulesOf(auction))).toBe(400);
    expect(maxLegalBid(funds, squadRulesOf(auction))).toBe(10_000 - 400);
    // 3 teams × 5 slots to fill = 15 > 6 available players.
    const w = await setupWarnings(ctx, f.auctionId);
    expect(w.find((x) => x.code === 'MIN_SQUAD_UNREACHABLE')?.message).toContain('15');
  });

  it('blocks assigning a captain to a team whose squad is already full', async () => {
    const f = await seedAuction(ctx, { teams: 2, rules: { maxSquadSize: 2, minSquadSize: 0, captainInSquad: false } });
    expect((await sellTo(f, 0)).ok).toBe(true);
    expect((await sellTo(f, 0)).ok).toBe(true);
    await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_PAUSE' });
    await ctx.db.auction.update({ where: { id: f.auctionId }, data: { captainInSquad: true } });
    await updateTeam(ctx, f.admin, f.teamIds[0]!, { captainUserId: null });
    await expect(updateTeam(ctx, f.admin, f.teamIds[0]!, { captainUserId: f.captains[0]!.userId })).rejects.toThrow(/full squad/);
  });
});

describe('removing captains, players and teams', () => {
  it('deletes a captain with no bids and unassigns the team; keeps captains with bids', async () => {
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[1]!, lotId);
    await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_PAUSE' });
    await deleteUser(ctx, f.admin, f.captains[0]!.userId!);
    expect(await ctx.db.user.findUnique({ where: { id: f.captains[0]!.userId! } })).toBeNull();
    expect((await ctx.db.team.findUniqueOrThrow({ where: { id: f.teamIds[0] } })).captainUserId).toBeNull();
    await expect(deleteUser(ctx, f.admin, f.captains[1]!.userId!)).rejects.toThrow(/Deactivate it instead/);
    await expect(deleteUser(ctx, f.admin, f.admin.userId!)).rejects.toThrow(/your own account/);
    const primary = (await createUser(ctx, { userId: null, role: 'SYSTEM', label: 't' }, { username: PRIMARY_ADMIN_USERNAME, displayName: 'HR', role: 'ADMIN', password: 'PrimaryPass2026' }, { mustChange: false })).user;
    await expect(deleteUser(ctx, f.admin, primary.id)).rejects.toThrow(/primary administrator/);
  });

  it('refuses to delete a captain of a live auction until it is paused', async () => {
    const f = await seedAuction(ctx);
    await expect(deleteUser(ctx, f.admin, f.captains[2]!.userId!)).rejects.toThrow(/Pause the auction first/);
  });

  it('deletes a player with only queued entries; keeps players with history', async () => {
    const f = await seedAuction(ctx);
    const [, second] = await queued(ctx, f.auctionId);
    await deletePlayer(ctx, f.admin, second!.playerId);
    expect(await ctx.db.player.findUnique({ where: { id: second!.playerId } })).toBeNull();
    expect(await ctx.db.enrollment.count({ where: { playerId: second!.playerId } })).toBe(0);
    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lotId);
    const lot = await lotState(ctx, lotId);
    await expect(deletePlayer(ctx, f.admin, lot.playerId)).rejects.toThrow(/Archive the player/);
  });

  it('removes a team with no bids while paused, but not one with purchases', async () => {
    const f = await seedAuction(ctx, { teams: 3 });
    expect((await sellTo(f, 0)).ok).toBe(true);
    await expect(archiveTeam(ctx, f.admin, f.teamIds[2]!)).rejects.toThrow(/paused/);
    await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_PAUSE' });
    await archiveTeam(ctx, f.admin, f.teamIds[2]!);
    expect((await ctx.db.team.findUniqueOrThrow({ where: { id: f.teamIds[2] } })).archivedAt).not.toBeNull();
    await expect(archiveTeam(ctx, f.admin, f.teamIds[0]!)).rejects.toThrow(/bids or players/);
  });
});
