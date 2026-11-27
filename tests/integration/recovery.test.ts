/** Crash-recovery barrier (criterion 14) and sale corrections (criterion 10). */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { processDueJobs } from '../../src/server/domain/jobs';
import { markStopped, registerInstance, watchPeer } from '../../src/server/domain/recovery';
import { startWorker } from '../../src/server/worker';
import { bidNext, createTestCtx, expireLot, freshApiHeartbeat, lotState, resetDb, run, seedAuction, startNext } from '../helpers/ctx';
import { waitFor } from '../helpers/http';

const ctx = createTestCtx({ RECOVERY_MIN_RESUME_SEC: '10' });
afterAll(() => ctx.close());
beforeEach(() => resetDb(ctx));

async function staleInstance(service: 'api' | 'worker', id: string) {
  await ctx.db.$executeRaw`
    INSERT INTO "ServiceInstance" (id, service, status, hostname, pid, "appVersion", "startedAt", "lastBeatAt")
    VALUES (${id}, ${service}, 'RUNNING', 'old-host', 1, 'old', clock_timestamp() - interval '1 hour', clock_timestamp() - interval '30 seconds')`;
}

describe('crash recovery (criterion 14)', () => {
  it('an unclean API restart recovery-pauses live auctions before anything else; admin resumes safely', async () => {
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lotId);
    await staleInstance('api', 'api-crashed');
    // The API was down long enough for the deadline to pass.
    await expireLot(ctx, lotId, 5000);

    const reg = await registerInstance(ctx, 'api', 'api-new');
    expect(reg.crashedInstances).toBe(1);
    expect(reg.pausedAuctions).toEqual([f.auctionId]);
    const auction = await ctx.db.auction.findUniqueOrThrow({ where: { id: f.auctionId } });
    expect(auction.status).toBe('PAUSED');
    expect(auction.recoveryRequired).toBe(true);
    const lot = await lotState(ctx, lotId);
    expect(lot.status).toBe('PAUSED');
    expect(lot.remainingMs).toBe(0);
    expect(lot.leadingTeamId).toBe(f.teamIds[0]); // committed leader preserved
    expect((await ctx.db.serviceInstance.findUniqueOrThrow({ where: { id: 'api-crashed' } })).status).toBe('CRASHED');

    // The worker must not sell the overdue player.
    await processDueJobs(ctx, 'w', { requireApiHeartbeat: false });
    expect((await lotState(ctx, lotId)).status).toBe('PAUSED');
    expect(await ctx.db.sale.count()).toBe(0);
    // Bids are refused during recovery.
    expect((await bidNext(ctx, f, f.captains[1]!, lotId)).error?.reason).toBe('RECOVERY');

    // Admin reviews and resumes: a fresh deadline of at least RECOVERY_MIN_RESUME_SEC.
    const resume = await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_RESUME' });
    expect(resume.ok).toBe(true);
    const resumed = await lotState(ctx, lotId);
    expect(resumed.status).toBe('LIVE');
    expect(resumed.deadlineAt!.getTime() - Date.now()).toBeGreaterThan(9_000);
    expect((await ctx.db.auction.findUniqueOrThrow({ where: { id: f.auctionId } })).recoveryRequired).toBe(false);
    expect((await bidNext(ctx, f, f.captains[1]!, lotId)).ok).toBe(true);
    await expireLot(ctx, lotId);
    await processDueJobs(ctx, 'w', { requireApiHeartbeat: false });
    const sale = await ctx.db.sale.findUniqueOrThrow({ where: { appearanceId: lotId } });
    expect(sale.teamId).toBe(f.teamIds[1]);
  });

  it('an unclean worker restart also pauses before processing deadlines', async () => {
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lotId);
    await staleInstance('worker', 'worker-crashed');
    await expireLot(ctx, lotId, 3000);
    await freshApiHeartbeat(ctx);
    const worker = await startWorker(ctx, { instanceId: 'worker-new', requireApiHeartbeat: true, watchApi: false });
    try {
      await new Promise((r) => setTimeout(r, 800));
      const auction = await ctx.db.auction.findUniqueOrThrow({ where: { id: f.auctionId } });
      expect(auction.status).toBe('PAUSED');
      expect(auction.recoveryRequired).toBe(true);
      expect(await ctx.db.sale.count()).toBe(0);
    } finally {
      await worker.stop({ graceful: false });
    }
  });

  it('the worker does not settle when the API was down at the deadline, and the watchdog pauses', async () => {
    const f = await seedAuction(ctx, { rules: { antiSnipeEnabled: false } });
    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lotId);
    // API heartbeat stopped 30s ago (crashed, not yet restarted).
    await staleInstance('api', 'api-dead');
    await expireLot(ctx, lotId);
    await processDueJobs(ctx, 'w', { requireApiHeartbeat: true });
    expect((await lotState(ctx, lotId)).status).toBe('LIVE');
    const job = await ctx.db.job.findFirstOrThrow({ where: { appearanceId: lotId, status: 'PENDING' } });
    expect(job.result).toBe('waiting for API heartbeat');
    const paused = await watchPeer(ctx, 'api', new Date(Date.now() - 60_000));
    expect(paused).toEqual([f.auctionId]);
    expect((await lotState(ctx, lotId)).status).toBe('PAUSED');
    expect(await ctx.db.sale.count()).toBe(0);
  });

  it('a graceful stop pauses live auctions for review', async () => {
    const f = await seedAuction(ctx);
    await startNext(ctx, f);
    await registerInstance(ctx, 'api', 'api-1');
    await markStopped(ctx, 'api', 'api-1');
    const auction = await ctx.db.auction.findUniqueOrThrow({ where: { id: f.auctionId } });
    expect(auction.status).toBe('PAUSED');
    expect(auction.recoveryRequired).toBe(true);
    // A clean restart afterwards does not report a crash.
    expect((await registerInstance(ctx, 'api', 'api-2')).crashedInstances).toBe(0);
  });

  it('the real worker loop settles an expired lot exactly once when healthy', async () => {
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[2]!, lotId);
    await freshApiHeartbeat(ctx);
    const worker = await startWorker(ctx, { instanceId: 'worker-ok', watchApi: false });
    try {
      await expireLot(ctx, lotId);
      await waitFor(async () => false, 10).catch(() => {});
      await new Promise((r) => setTimeout(r, 1500));
      expect((await lotState(ctx, lotId)).status).toBe('SOLD');
      expect(await ctx.db.ledgerEntry.count({ where: { type: 'PURCHASE' } })).toBe(1);
    } finally {
      await worker.stop({ graceful: false });
    }
  });
});

describe('sale correction (criterion 10)', () => {
  it('reverses a sale exactly once, keeps history and blocks invalid follow-ups', async () => {
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lotId);
    await bidNext(ctx, f, f.captains[1]!, lotId);
    const lot = await lotState(ctx, lotId);
    await run(ctx, f.admin, f.auctionId, { type: 'LOT_CLOSE', appearanceId: lotId, expectedLotVersion: lot.version });
    const sale = await ctx.db.sale.findUniqueOrThrow({ where: { appearanceId: lotId } });

    // Requires a pause.
    const live = await run(ctx, f.admin, f.auctionId, { type: 'SALE_REVERSE', saleId: sale.id, reason: 'Wrong team clicked', requeue: true });
    expect(live.error?.reason).toBe('NOT_PAUSED');

    await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_PAUSE' });
    const rev = await run(ctx, f.admin, f.auctionId, { type: 'SALE_REVERSE', saleId: sale.id, reason: 'Wrong team clicked', requeue: true });
    expect(rev.ok).toBe(true);
    const again = await run(ctx, f.admin, f.auctionId, { type: 'SALE_REVERSE', saleId: sale.id, reason: 'Wrong team clicked', requeue: true });
    expect(again.error?.reason).toBe('ALREADY_REVERSED');

    const team = await ctx.db.team.findUniqueOrThrow({ where: { id: f.teamIds[1] } });
    expect(team.spent).toBe(0);
    expect(team.squadCount).toBe(0);
    const ledger = await ctx.db.ledgerEntry.findMany({ where: { saleId: sale.id }, orderBy: { createdAt: 'asc' } });
    expect(ledger.map((l) => [l.type, l.amount])).toEqual([
      ['PURCHASE', -150],
      ['REVERSAL', 150],
    ]);
    // Original sale, bids and appearance remain as history.
    expect((await ctx.db.sale.findUniqueOrThrow({ where: { id: sale.id } })).reversedAt).not.toBeNull();
    expect(await ctx.db.bid.count({ where: { appearanceId: lotId } })).toBe(2);
    expect((await lotState(ctx, lotId)).status).toBe('REVERSED');
    expect(await ctx.db.correction.count({ where: { saleId: sale.id } })).toBe(1);
    expect(await ctx.db.auditLog.count({ where: { action: 'sale.reverse', entityId: sale.id } })).toBe(1);
    // Player is requeued once; bidding on the reversed lot is impossible.
    const requeued = await ctx.db.appearance.findMany({ where: { playerId: sale.playerId, status: 'QUEUED' } });
    expect(requeued).toHaveLength(1);
    await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_RESUME' });
    expect((await bidNext(ctx, f, f.captains[2]!, lotId)).error?.reason).toBe('WRONG_LOT');
    // Re-selling the requeued player works and ownership stays unique.
    const start = await run(ctx, f.admin, f.auctionId, { type: 'LOT_START', appearanceId: requeued[0]!.id });
    expect(start.ok).toBe(true);
    await bidNext(ctx, f, f.captains[2]!, requeued[0]!.id);
    const l2 = await lotState(ctx, requeued[0]!.id);
    await run(ctx, f.admin, f.auctionId, { type: 'LOT_CLOSE', appearanceId: l2.id, expectedLotVersion: l2.version });
    expect(await ctx.db.rosterEntry.count({ where: { playerId: sale.playerId, releasedAt: null } })).toBe(1);
  });

  it('budget adjustments cannot go negative or invalidate the leading bid', async () => {
    const f = await seedAuction(ctx, { budget: 1000 });
    const lotId = await startNext(ctx, f);
    for (let i = 0; i < 6; i++) await bidNext(ctx, f, f.captains[i % 2]!, lotId); // highest 350 by captain 1
    await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_PAUSE' });
    const neg = await run(ctx, f.admin, f.auctionId, { type: 'TEAM_ADJUST_BUDGET', teamId: f.teamIds[2]!, delta: -1001, reason: 'Penalty' });
    expect(neg.ok).toBe(false);
    const breaks = await run(ctx, f.admin, f.auctionId, { type: 'TEAM_ADJUST_BUDGET', teamId: f.teamIds[1]!, delta: -700, reason: 'Penalty' });
    expect(breaks.ok).toBe(false);
    const ok = await run(ctx, f.admin, f.auctionId, { type: 'TEAM_ADJUST_BUDGET', teamId: f.teamIds[1]!, delta: -500, reason: 'Penalty' });
    expect(ok.ok).toBe(true);
    const t = await ctx.db.team.findUniqueOrThrow({ where: { id: f.teamIds[1] } });
    expect(t.budgetTotal).toBe(500);
  });
});
