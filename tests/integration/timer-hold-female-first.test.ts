/**
 * "Wait for the auctioneer" at timer end, and "female players first" in the queue.
 * Real PostgreSQL, through the single command path.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureOverdueJobs, processDueJobs } from '../../src/server/domain/jobs';
import { buildSnapshot } from '../../src/server/domain/snapshot';
import { activateAuction, createAuction, updateCosmeticSettings } from '../../src/server/services/auctions';
import { enrollPlayers } from '../../src/server/services/enrollment';
import { commitImport, createPlayer, previewImport, updatePlayer } from '../../src/server/services/players';
import { bidNext, createTestCtx, expireLot, lotState, queued, resetDb, run, seedAuction, startNext, type Fixture } from '../helpers/ctx';

const ctx = createTestCtx();
afterAll(() => ctx.close());
beforeEach(() => resetDb(ctx));

const WORKER = { requireApiHeartbeat: false };
const HOLD = { cosmetic: { holdAtTimerEnd: true } };

/** Let the timer run out and give the worker its chance to settle. */
async function timerRunsOut(lotId: string) {
  await expireLot(ctx, lotId);
  await ensureOverdueJobs(ctx);
  await processDueJobs(ctx, 'w1', WORKER);
  await processDueJobs(ctx, 'w2', { requireApiHeartbeat: true });
}

describe('timer end waits for the auctioneer', () => {
  it('no automatic sale or unsold: bidding closes and the lot stays on screen', async () => {
    const f = await seedAuction(ctx, HOLD);
    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lotId);
    await timerRunsOut(lotId);
    await timerRunsOut(lotId); // the safety sweep and repeated jobs change nothing either

    const lot = await lotState(ctx, lotId);
    expect(lot.status).toBe('LIVE');
    expect(await ctx.db.sale.count({ where: { appearanceId: lotId } })).toBe(0);
    expect((await ctx.db.auction.findUniqueOrThrow({ where: { id: f.auctionId } })).activeAppearanceId).toBe(lotId);
    expect((await ctx.db.job.findFirstOrThrow({ where: { appearanceId: lotId, status: 'DONE' } })).result).toMatch(/waiting for the auctioneer/);

    // Captains can no longer bid; every screen gets "time up, waiting" from the snapshot.
    expect((await bidNext(ctx, f, f.captains[1]!, lotId)).error?.reason).toBe('EXPIRED');
    const snap = await buildSnapshot(ctx, f.auctionId, 'captain');
    expect(snap.rules.holdAtTimerEnd).toBe(true);
    expect(snap.lot).toMatchObject({ appearanceId: lotId, status: 'LIVE', remainingMs: 0, leadingTeamId: f.teamIds[0] });

    // The auctioneer sells to the highest bidder.
    const close = await run(ctx, f.admin, f.auctionId, { type: 'LOT_CLOSE', appearanceId: lotId, expectedLotVersion: lot.version });
    expect(close.ok).toBe(true);
    expect(await ctx.db.sale.findUniqueOrThrow({ where: { appearanceId: lotId } })).toMatchObject({ teamId: f.teamIds[0], amount: lot.highestAmount });
  });

  it('after the timer the auctioneer sells to any team at their price, or marks unsold', async () => {
    const f = await seedAuction(ctx, { ...HOLD, budget: 5000 });
    const sell = async (lotId: string, teamIdx: number, amount: number) =>
      run(ctx, f.admin, f.auctionId, { type: 'LOT_SELL', appearanceId: lotId, teamId: f.teamIds[teamIdx]!, amount, expectedLotVersion: (await lotState(ctx, lotId)).version });

    // No bids: sold to team 3 at a price the auctioneer names.
    const lot1 = await startNext(ctx, f);
    await timerRunsOut(lot1);
    const before = await lotState(ctx, lot1);
    expect((await sell(lot1, 2, 300)).ok).toBe(true);
    expect(await lotState(ctx, lot1)).toMatchObject({ status: 'SOLD', leadingTeamId: f.teamIds[2], highestAmount: 300, deadlineVersion: before.deadlineVersion + 1 });
    expect(await ctx.db.sale.findUniqueOrThrow({ where: { appearanceId: lot1 } })).toMatchObject({ teamId: f.teamIds[2], amount: 300 });
    expect((await ctx.db.team.findUniqueOrThrow({ where: { id: f.teamIds[2] } })).spent).toBe(300);

    // With bids: sold to another team above the highest bid; usual checks still apply.
    const lot2 = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lot2);
    await timerRunsOut(lot2);
    const l2 = await lotState(ctx, lot2);
    expect((await sell(lot2, 1, l2.highestAmount!)).error?.reason).toBe('STALE_AMOUNT');
    expect((await sell(lot2, 1, 1_000_000)).error?.reason).toBe('INSUFFICIENT_FUNDS');
    expect((await lotState(ctx, lot2)).status).toBe('LIVE');
    expect((await sell(lot2, 1, l2.highestAmount! + 100)).ok).toBe(true);
    expect(await ctx.db.sale.findUniqueOrThrow({ where: { appearanceId: lot2 } })).toMatchObject({ teamId: f.teamIds[1], amount: l2.highestAmount! + 100 });

    // Or unsold.
    const lot3 = await startNext(ctx, f);
    await timerRunsOut(lot3);
    const l3 = await lotState(ctx, lot3);
    expect((await run(ctx, f.admin, f.auctionId, { type: 'LOT_MARK_UNSOLD', appearanceId: lot3, expectedLotVersion: l3.version })).ok).toBe(true);
    expect((await lotState(ctx, lot3)).status).toBe('UNSOLD');
    expect(await ctx.db.ledgerEntry.count({ where: { auctionId: f.auctionId, type: 'PURCHASE' } })).toBe(2);
  });

  it('+10s reopens bidding; pausing and resuming a closed lot keeps it closed', async () => {
    const f = await seedAuction(ctx, HOLD);
    const lotId = await startNext(ctx, f);
    await timerRunsOut(lotId);

    expect((await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_PAUSE' })).ok).toBe(true);
    expect((await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_RESUME' })).ok).toBe(true);
    expect((await bidNext(ctx, f, f.captains[0]!, lotId)).error?.reason).toBe('EXPIRED');
    await processDueJobs(ctx, 'w3', WORKER);
    expect((await lotState(ctx, lotId)).status).toBe('LIVE');

    expect((await run(ctx, f.admin, f.auctionId, { type: 'LOT_ADD_TIME', appearanceId: lotId, seconds: 10 })).ok).toBe(true);
    expect((await bidNext(ctx, f, f.captains[0]!, lotId)).ok).toBe(true);
    expect((await lotState(ctx, lotId)).leadingTeamId).toBe(f.teamIds[0]);
  });

  it('with the setting off the timer decides: automatic settlement, and no sale after the deadline', async () => {
    const f = await seedAuction(ctx); // test default: holdAtTimerEnd off
    const lotId = await startNext(ctx, f);
    await expireLot(ctx, lotId);
    const late = await run(ctx, f.admin, f.auctionId, { type: 'LOT_SELL', appearanceId: lotId, teamId: f.teamIds[1]!, amount: 100, expectedLotVersion: (await lotState(ctx, lotId)).version });
    expect(late.error?.reason).toBe('EXPIRED');
    await processDueJobs(ctx, 'w1', WORKER);
    expect((await lotState(ctx, lotId)).status).toBe('UNSOLD');
  });

  it('is on for new events, and a duplicated event copies the choice', async () => {
    const f = await seedAuction(ctx, { start: false }); // the test helper switches waiting off
    expect(await createAuction(ctx, f.admin, { name: 'Defaults' })).toMatchObject({ holdAtTimerEnd: true, femaleFirst: true });
    expect(await createAuction(ctx, f.admin, { name: 'Copy', duplicateFromId: f.auctionId })).toMatchObject({ holdAtTimerEnd: false, femaleFirst: true });
  });
});

describe('female players first', () => {
  const order = async (f: Fixture) => (await queued(ctx, f.auctionId)).map((a) => f.playerIds.indexOf(a.playerId));
  const setGender = (f: Fixture, i: number, gender: 'FEMALE' | 'MALE' | null) => updatePlayer(ctx, f.admin, f.playerIds[i]!, { gender });

  it('keeps female players on top: gender changes, shuffle, reorder and players added later', async () => {
    const f = await seedAuction(ctx, { players: 6, start: false });
    expect(await order(f)).toEqual([0, 1, 2, 3, 4, 5]);

    await setGender(f, 4, 'FEMALE');
    expect(await order(f)).toEqual([4, 0, 1, 2, 3, 5]);
    await setGender(f, 1, 'FEMALE');
    await setGender(f, 2, 'MALE');
    expect(await order(f)).toEqual([4, 1, 0, 2, 3, 5]);

    for (let i = 0; i < 5; i++) {
      expect((await run(ctx, f.admin, f.auctionId, { type: 'QUEUE_SHUFFLE' })).ok).toBe(true);
      expect((await order(f)).slice(0, 2).sort()).toEqual([1, 4]);
    }

    // A manual order that puts a male player first: female players move back on top, the rest keep the chosen order.
    const ids = (i: number[]) => i.map((n) => f.playerIds[n]!);
    const byPlayer = new Map((await queued(ctx, f.auctionId)).map((a) => [a.playerId, a.id]));
    const reorder = await run(ctx, f.admin, f.auctionId, { type: 'QUEUE_REORDER', appearanceIds: ids([5, 4, 3, 2, 1, 0]).map((p) => byPlayer.get(p)!) });
    expect(reorder.ok).toBe(true);
    expect(await order(f)).toEqual([4, 1, 5, 3, 2, 0]);

    // A female player added later joins the end of the female group, not the end of the queue.
    const added = await createPlayer(ctx, f.admin, { employeeId: `F-${Date.now()}`, fullName: 'Late Entry', role: 'BOWLER', gender: 'FEMALE' });
    await enrollPlayers(ctx, f.admin, f.auctionId, [added.id]);
    const withAdded = (await queued(ctx, f.auctionId)).map((a) => a.playerId);
    expect(withAdded.indexOf(added.id)).toBe(2);
    expect(withAdded.slice(3).map((p) => f.playerIds.indexOf(p))).toEqual([5, 3, 2, 0]);

    // No longer female: moves down out of the female group.
    await setGender(f, 4, null);
    expect((await queued(ctx, f.auctionId)).map((a) => a.playerId).slice(0, 2)).toEqual([f.playerIds[1], added.id]);

    // Setting off: a manual order sticks. Back on: female players return to the top.
    await updateCosmeticSettings(ctx, f.admin, f.auctionId, { femaleFirst: false });
    const current = await queued(ctx, f.auctionId);
    const reversed = [...current].reverse().map((a) => a.id);
    expect((await run(ctx, f.admin, f.auctionId, { type: 'QUEUE_REORDER', appearanceIds: reversed })).ok).toBe(true);
    expect((await queued(ctx, f.auctionId)).map((a) => a.id)).toEqual(reversed);
    await updateCosmeticSettings(ctx, f.admin, f.auctionId, { femaleFirst: true });
    expect((await queued(ctx, f.auctionId)).map((a) => a.playerId).slice(0, 2)).toEqual([added.id, f.playerIds[1]]);
  });

  it('a requeued or new-round female player rejoins the female group', async () => {
    const f = await seedAuction(ctx, { players: 4, start: false });
    await setGender(f, 3, 'FEMALE');
    expect(await order(f)).toEqual([3, 0, 1, 2]);
    await activateAuction(ctx, f.admin, f.auctionId);
    expect((await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_START' })).ok).toBe(true);

    const lotId = await startNext(ctx, f); // player 3
    expect((await lotState(ctx, lotId)).playerId).toBe(f.playerIds[3]);
    await expireLot(ctx, lotId);
    await processDueJobs(ctx, 'w1', WORKER); // unsold (test default settles automatically)
    const enrollmentId = (await lotState(ctx, lotId)).enrollmentId;
    expect((await run(ctx, f.admin, f.auctionId, { type: 'ROUND_CREATE', enrollmentIds: [enrollmentId] })).ok).toBe(true);
    expect(await order(f)).toEqual([3, 0, 1, 2]);

    const lot2 = await startNext(ctx, f);
    expect((await run(ctx, f.admin, f.auctionId, { type: 'LOT_CANCEL', appearanceId: lot2, reason: 'Wrong player', requeue: true })).ok).toBe(true);
    expect(await order(f)).toEqual([3, 0, 1, 2]);
  });

  it('imports gender; a blank cell keeps what is set, an unknown value is an error', async () => {
    const f = await seedAuction(ctx, { players: 2, start: false });
    const existing = await ctx.db.player.findUniqueOrThrow({ where: { id: f.playerIds[0] } });
    await setGender(f, 0, 'FEMALE');
    const header = 'employee_id,full_name,role,gender,availability';
    const bad = await previewImport(ctx, f.admin, Buffer.from(`${header}\nNEW-1,New One,Batsman,X,Available\n`), 'players.csv');
    expect(bad.errors).toEqual([expect.objectContaining({ row: 2, field: 'gender' })]);

    const csv = `${header}\n${existing.employeeId},${existing.fullName},Batsman,,Available\nNEW-2,New Two,Bowler,F,Available\nNEW-3,New Three,Bowler,Male,Available\n`;
    const preview = await previewImport(ctx, f.admin, Buffer.from(csv), 'players.csv');
    expect(preview.errors).toEqual([]);
    await commitImport(ctx, f.admin, preview.batchId, { updateExisting: true, enrollAuctionId: f.auctionId });
    expect((await ctx.db.player.findUniqueOrThrow({ where: { id: existing.id } })).gender).toBe('FEMALE');
    const byEmp = async (e: string) => (await ctx.db.player.findFirstOrThrow({ where: { employeeId: e } })).gender;
    expect([await byEmp('NEW-2'), await byEmp('NEW-3')]).toEqual(['FEMALE', 'MALE']);
    // The new female player joins the female group at the top.
    const top = (await queued(ctx, f.auctionId)).slice(0, 2).map((a) => a.playerId);
    expect(top).toEqual([existing.id, (await ctx.db.player.findFirstOrThrow({ where: { employeeId: 'NEW-2' } })).id]);
  });
});
