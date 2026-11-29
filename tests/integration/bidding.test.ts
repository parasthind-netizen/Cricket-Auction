/**
 * Bidding engine correctness against a real PostgreSQL database.
 * Covers acceptance criteria 1–9 and 13.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { processDueJobs } from '../../src/server/domain/jobs';
import { buildSnapshot } from '../../src/server/domain/snapshot';
import { activateAuction } from '../../src/server/services/auctions';
import {
  bidNext,
  createTestCtx,
  expireLot,
  freshApiHeartbeat,
  key,
  lotState,
  queued,
  resetDb,
  run,
  seedAuction,
  startNext,
} from '../helpers/ctx';

const ctx = createTestCtx();
afterAll(() => ctx.close());
beforeEach(() => resetDb(ctx));

const WORKER = { requireApiHeartbeat: false };

describe('start countdown', () => {
  it('starts the event with an optional countdown that every snapshot carries', async () => {
    const f = await seedAuction(ctx, { start: false });
    await activateAuction(ctx, f.admin, f.auctionId);
    const r = await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_START', countdownSec: 10 });
    expect(r.ok).toBe(true);
    const snap = await buildSnapshot(ctx, f.auctionId, 'public');
    expect(snap.auction.status).toBe('LIVE');
    expect(snap.auction.countdownMs).toBeGreaterThan(9000);
    expect(snap.auction.countdownMs).toBeLessThanOrEqual(10_000);
    // Once the moment has passed, snapshots carry no countdown.
    await ctx.db.auction.update({ where: { id: f.auctionId }, data: { startCountdownUntil: new Date(Date.now() - 1000) } });
    expect((await buildSnapshot(ctx, f.auctionId, 'public')).auction.countdownMs).toBeNull();
    // Starting without one (or with 0) shows none.
    const g = await seedAuction(ctx, { start: false });
    await activateAuction(ctx, g.admin, g.auctionId);
    expect((await run(ctx, g.admin, g.auctionId, { type: 'AUCTION_START' })).ok).toBe(true);
    expect((await buildSnapshot(ctx, g.auctionId, 'public')).auction.countdownMs).toBeNull();
  });
});

describe('bid amounts (criterion 1)', () => {
  it('first bid equals base price and later bids add the fixed increment', async () => {
    const f = await seedAuction(ctx, { rules: { allowJumpBids: false } });
    const lotId = await startNext(ctx, f);
    const lot = await lotState(ctx, lotId);
    expect(lot.basePrice).toBe(100);

    const wrongFirst = await run(ctx, f.captains[0]!, f.auctionId, { type: 'BID', appearanceId: lotId, amount: 150, expectedLotVersion: lot.version });
    expect(wrongFirst.ok).toBe(false);
    expect(wrongFirst.error?.reason).toBe('STALE_AMOUNT');

    const first = await bidNext(ctx, f, f.captains[0]!, lotId, { amount: 100 });
    expect(first.ok).toBe(true);
    expect(first.result?.amount).toBe(100);

    const second = await bidNext(ctx, f, f.captains[1]!, lotId, { amount: 150 });
    expect(second.ok).toBe(true);
    const jump = await bidNext(ctx, f, f.captains[2]!, lotId, { amount: 300 });
    expect(jump.ok).toBe(false);
    expect(jump.error?.reason).toBe('STALE_AMOUNT');
  });

  it('increment bands apply by the current highest bid', async () => {
    const f = await seedAuction(ctx, {
      rules: { incrementMode: 'BANDS', fixedIncrement: 50, incrementBands: [{ fromAmount: 200, increment: 100 }, { fromAmount: 500, increment: 250 }] },
    });
    const lotId = await startNext(ctx, f);
    const expected = [100, 150, 200, 300, 400, 500, 750, 1000];
    for (let i = 0; i < expected.length; i++) {
      const r = await bidNext(ctx, f, f.captains[i % 2]!, lotId, { amount: expected[i] });
      expect(r.ok, `bid ${expected[i]}: ${JSON.stringify(r.error)}`).toBe(true);
    }
  });
});

describe('jump bids (captains choose a higher amount)', () => {
  it('accepts higher amounts on the increment grid within budget and rejects the rest', async () => {
    const f = await seedAuction(ctx, { budget: 2000 });
    const lotId = await startNext(ctx, f);
    // Opening jump straight to 300 (base 100, step 50).
    expect((await bidNext(ctx, f, f.captains[0]!, lotId, { amount: 300 })).ok).toBe(true);
    // Below the next legal amount (350).
    expect((await bidNext(ctx, f, f.captains[1]!, lotId, { amount: 300 })).error?.reason).toBe('STALE_AMOUNT');
    // Not a multiple of the 50-point step.
    expect((await bidNext(ctx, f, f.captains[1]!, lotId, { amount: 375 })).error?.reason).toBe('INVALID_AMOUNT');
    // More than the team can afford (purse 2000).
    expect((await bidNext(ctx, f, f.captains[1]!, lotId, { amount: 2050 })).error?.reason).toBe('INSUFFICIENT_FUNDS');
    // A valid jump to 1000.
    const ok = await bidNext(ctx, f, f.captains[1]!, lotId, { amount: 1000 });
    expect(ok.ok).toBe(true);
    const lot = await lotState(ctx, lotId);
    expect(lot.highestAmount).toBe(1000);
    expect(lot.leadingTeamId).toBe(f.teamIds[1]);
    const close = await run(ctx, f.admin, f.auctionId, { type: 'LOT_CLOSE', appearanceId: lotId, expectedLotVersion: lot.version });
    expect(close.result?.amount).toBe(1000);
    expect((await ctx.db.team.findUniqueOrThrow({ where: { id: f.teamIds[1] } })).spent).toBe(1000);
  });

  it('concurrent jump bids at the same price state still produce one leader', async () => {
    const f = await seedAuction(ctx, { teams: 4 });
    const lotId = await startNext(ctx, f);
    const lot = await lotState(ctx, lotId);
    const results = await Promise.all(
      [300, 400, 500, 600].map((amount, i) => run(ctx, f.captains[i]!, f.auctionId, { type: 'BID', appearanceId: lotId, amount, expectedLotVersion: lot.version })),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await ctx.db.bid.count({ where: { appearanceId: lotId } })).toBe(1);
  });
});

describe('bids recorded by the admin (called out in the room)', () => {
  it('records 500, 1000, 2000 for teams with the same rules as captain bids, and audits them', async () => {
    const f = await seedAuction(ctx, { budget: 5000 });
    const other = await seedAuction(ctx, { adminActor: f.admin });
    const lotId = await startNext(ctx, f);
    const rec = async (teamIdx: number, amount: number, teamId = f.teamIds[teamIdx]!) =>
      run(ctx, f.admin, f.auctionId, { type: 'ADMIN_BID', appearanceId: lotId, teamId, amount, expectedLotVersion: (await lotState(ctx, lotId)).version });

    expect((await rec(0, 500)).ok).toBe(true);
    expect((await rec(0, 1000)).error?.reason).toBe('ALREADY_LEADING');
    expect((await rec(1, 1000)).ok).toBe(true);
    expect((await rec(2, 1500)).ok).toBe(true);
    expect((await rec(0, 1700 + 25)).error?.reason).toBe('INVALID_AMOUNT');
    expect((await rec(0, 1200)).error?.reason).toBe('STALE_AMOUNT');
    expect((await rec(0, 5050)).error?.reason).toBe('INSUFFICIENT_FUNDS');
    expect((await rec(0, 2000)).ok).toBe(true);
    // A team from a different event is refused.
    await expect(rec(0, 2500, other.teamIds[0]!)).rejects.toThrow(/Team not found/);
    // Captains cannot use the admin command.
    await expect(run(ctx, f.captains[1]!, f.auctionId, { type: 'ADMIN_BID', appearanceId: lotId, teamId: f.teamIds[1]!, amount: 2500, expectedLotVersion: 0 })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const lot = await lotState(ctx, lotId);
    expect(lot.highestAmount).toBe(2000);
    expect(lot.leadingTeamId).toBe(f.teamIds[0]);
    const bids = await ctx.db.bid.findMany({ where: { appearanceId: lotId }, orderBy: { sequence: 'asc' } });
    expect(bids.map((b) => b.amount)).toEqual([500, 1000, 1500, 2000]);
    expect(bids.every((b) => b.userId === f.admin.userId)).toBe(true);
    expect(await ctx.db.auditLog.count({ where: { action: 'bid.recordedByAdmin', auctionId: f.auctionId } })).toBe(4);
    // Captains can keep bidding on top of an admin-recorded bid.
    expect((await bidNext(ctx, f, f.captains[1]!, lotId, { amount: 2050 })).ok).toBe(true);
  });
});

describe('concurrency (criteria 2, 4)', () => {
  it('equal concurrent bids produce exactly one accepted leader', async () => {
    const f = await seedAuction(ctx, { teams: 4 });
    const lotId = await startNext(ctx, f);
    for (let round = 0; round < 8; round++) {
      const lot = await lotState(ctx, lotId);
      const amount = lot.highestAmount === null ? lot.basePrice : lot.highestAmount + 50;
      const bidders = f.captains.filter((_, i) => f.teamIds[i] !== lot.leadingTeamId);
      const results = await Promise.all(
        bidders.map((c) => run(ctx, c, f.auctionId, { type: 'BID', appearanceId: lotId, amount, expectedLotVersion: lot.version })),
      );
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      for (const r of results.filter((x) => !x.ok)) expect(['STALE_VERSION', 'STALE_AMOUNT']).toContain(r.error?.reason);
    }
    const bids = await ctx.db.bid.findMany({ where: { appearanceId: lotId }, orderBy: { sequence: 'asc' } });
    expect(bids).toHaveLength(8);
    expect(new Set(bids.map((b) => b.amount)).size).toBe(8);
    bids.forEach((b, i) => expect(b.sequence).toBe(i + 1));
  });

  it('a bid racing timer expiry has one serialized outcome and no post-close bid', async () => {
    await freshApiHeartbeat(ctx);
    for (let i = 0; i < 6; i++) {
      await resetDb(ctx);
      const f = await seedAuction(ctx, { rules: { antiSnipeEnabled: i % 2 === 0 } });
      const lotId = await startNext(ctx, f);
      await bidNext(ctx, f, f.captains[0]!, lotId);
      // Deadline is just about now: bid and settlement race.
      await ctx.db.$executeRaw`UPDATE "Appearance" SET "deadlineAt" = clock_timestamp() + interval '15 milliseconds' WHERE id = ${lotId}`;
      await ctx.db.$executeRaw`UPDATE "Job" SET "runAt" = clock_timestamp() WHERE "appearanceId" = ${lotId} AND status = 'PENDING'`;
      const lot = await lotState(ctx, lotId);
      // The job carries the current deadline version.
      await ctx.db.job.updateMany({ where: { appearanceId: lotId, status: 'PENDING' }, data: { payload: { deadlineVersion: lot.deadlineVersion } } });
      await new Promise((r) => setTimeout(r, 10));
      const [bid] = await Promise.all([
        run(ctx, f.captains[1]!, f.auctionId, { type: 'BID', appearanceId: lotId, amount: 150, expectedLotVersion: lot.version }),
        processDueJobs(ctx, 'w1', WORKER),
      ]);
      const after = await lotState(ctx, lotId);
      const sales = await ctx.db.sale.findMany({ where: { appearanceId: lotId } });
      if (after.status === 'SOLD') {
        expect(sales).toHaveLength(1);
        const lastBid = await ctx.db.bid.findFirst({ where: { appearanceId: lotId }, orderBy: { sequence: 'desc' } });
        expect(sales[0]!.bidId).toBe(lastBid!.id);
        expect(sales[0]!.amount).toBe(lastBid!.amount);
        expect(lastBid!.createdAt.getTime()).toBeLessThanOrEqual(after.settledAt!.getTime());
        if (bid.ok) expect(sales[0]!.amount).toBe(150);
      } else {
        expect(after.status).toBe('LIVE');
        expect(sales).toHaveLength(0);
        if (!bid.ok) {
          // On a slow machine the deadline can pass before the bid is processed while the
          // worker has not settled yet: the late bid must be refused (never accepted after
          // the deadline) and nothing is recorded; the lot settles on the worker's next tick.
          expect(bid.error?.reason).toBe('EXPIRED');
          expect(await ctx.db.bid.count({ where: { appearanceId: lotId } })).toBe(1);
        }
      }
    }
  });

  it('a bid racing a manual close never produces an accepted bid after the sale', async () => {
    for (let i = 0; i < 6; i++) {
      await resetDb(ctx);
      const f = await seedAuction(ctx);
      const lotId = await startNext(ctx, f);
      await bidNext(ctx, f, f.captains[0]!, lotId);
      const lot = await lotState(ctx, lotId);
      const [close, bid] = await Promise.all([
        run(ctx, f.admin, f.auctionId, { type: 'LOT_CLOSE', appearanceId: lotId, expectedLotVersion: lot.version }),
        run(ctx, f.captains[1]!, f.auctionId, { type: 'BID', appearanceId: lotId, amount: 150, expectedLotVersion: lot.version }),
      ]);
      expect(close.ok && bid.ok).toBe(false);
      expect(close.ok || bid.ok).toBe(true);
      const sale = await ctx.db.sale.findUnique({ where: { appearanceId: lotId } });
      if (close.ok) {
        expect(sale?.amount).toBe(100);
        expect(['WRONG_LOT', 'LOT_NOT_LIVE']).toContain(bid.error?.reason);
      } else {
        expect(close.error?.code).toBe('STALE');
        expect(sale).toBeNull();
      }
    }
  });
});

describe('rejections (criterion 3)', () => {
  it('rejects stale, wrong-lot, unauthorised, paused, full-squad and unaffordable bids', async () => {
    // Max squad 2 with the playing captain counted: each team can buy exactly one player.
    const f = await seedAuction(ctx, { budget: 1000, rules: { maxSquadSize: 2, minSquadSize: 0 } });
    const other = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    const lot = await lotState(ctx, lotId);

    // stale version
    const stale = await run(ctx, f.captains[0]!, f.auctionId, { type: 'BID', appearanceId: lotId, amount: 100, expectedLotVersion: lot.version - 1 });
    expect(stale.error?.reason).toBe('STALE_VERSION');

    // wrong lot
    const [nextQueued] = await queued(ctx, f.auctionId);
    const wrong = await run(ctx, f.captains[0]!, f.auctionId, { type: 'BID', appearanceId: nextQueued!.id, amount: 100, expectedLotVersion: 0 });
    expect(wrong.error?.reason).toBe('WRONG_LOT');

    // captain of a different auction cannot bid here
    const unauth = await run(ctx, other.captains[0]!, f.auctionId, { type: 'BID', appearanceId: lotId, amount: 100, expectedLotVersion: lot.version });
    expect(unauth.error?.reason).toBe('NOT_CAPTAIN');

    // admin cannot bid
    await expect(run(ctx, f.admin, f.auctionId, { type: 'BID', appearanceId: lotId, amount: 100, expectedLotVersion: lot.version })).rejects.toThrow();

    // already leading
    expect((await bidNext(ctx, f, f.captains[0]!, lotId)).ok).toBe(true);
    const again = await bidNext(ctx, f, f.captains[0]!, lotId);
    expect(again.error?.reason).toBe('ALREADY_LEADING');

    // paused
    expect((await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_PAUSE' })).ok).toBe(true);
    const paused = await bidNext(ctx, f, f.captains[1]!, lotId);
    expect(paused.error?.reason).toBe('AUCTION_PAUSED');
    expect((await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_RESUME' })).ok).toBe(true);

    // insufficient budget: push the price beyond captain 2's 1000 purse
    let turn = 1;
    for (;;) {
      const l = await lotState(ctx, lotId);
      if ((l.highestAmount ?? 0) + 50 > 1000) break;
      const r = await bidNext(ctx, f, f.captains[turn]!, lotId);
      expect(r.ok).toBe(true);
      turn = turn === 1 ? 0 : 1;
    }
    const poor = await bidNext(ctx, f, f.captains[2]!, lotId);
    expect(poor.error?.reason).toBe('INSUFFICIENT_FUNDS');

    // full squad: sell this player, then the buyer (max squad 1) cannot bid on the next
    const l = await lotState(ctx, lotId);
    const close = await run(ctx, f.admin, f.auctionId, { type: 'LOT_CLOSE', appearanceId: lotId, expectedLotVersion: l.version });
    expect(close.ok).toBe(true);
    const buyerIdx = f.teamIds.indexOf(l.leadingTeamId!);
    const next = await startNext(ctx, f);
    const full = await bidNext(ctx, f, f.captains[buyerIdx]!, next);
    expect(full.error?.reason).toBe('SQUAD_FULL');
  });

  it('rejects bids for an unavailable player', async () => {
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    const lot = await lotState(ctx, lotId);
    await ctx.db.player.update({ where: { id: lot.playerId }, data: { availability: 'UNAVAILABLE' } });
    const r = await bidNext(ctx, f, f.captains[0]!, lotId);
    expect(r.error?.reason).toBe('PLAYER_UNAVAILABLE');
  });
});

describe('timers (criteria 5, 6)', () => {
  it('anti-sniping extends the persisted deadline and old timeout jobs are no-ops', async () => {
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    await ctx.db.$executeRaw`UPDATE "Appearance" SET "deadlineAt" = clock_timestamp() + interval '3 seconds' WHERE id = ${lotId}`;
    const before = await lotState(ctx, lotId);
    const oldJob = await ctx.db.job.findFirstOrThrow({ where: { appearanceId: lotId, type: 'SETTLE_LOT' } });
    expect(oldJob.payload).toEqual({ deadlineVersion: before.deadlineVersion });

    const r = await bidNext(ctx, f, f.captains[0]!, lotId);
    expect(r.ok).toBe(true);
    expect(r.result?.extended).toBe(true);
    const after = await lotState(ctx, lotId);
    expect(after.deadlineVersion).toBe(before.deadlineVersion + 1);
    const remaining = after.deadlineAt!.getTime() - Date.now();
    expect(remaining).toBeGreaterThan(8_500);
    expect(remaining).toBeLessThanOrEqual(10_500);

    // The old job fires (as if its time had come): it must not close the extended lot.
    await ctx.db.job.update({ where: { id: oldJob.id }, data: { runAt: new Date(Date.now() - 1000) } });
    await processDueJobs(ctx, 'w1', WORKER);
    expect((await ctx.db.job.findUniqueOrThrow({ where: { id: oldJob.id } })).status).toBe('SKIPPED');
    expect((await lotState(ctx, lotId)).status).toBe('LIVE');
    // The new job exists for the new deadline version.
    const newJob = await ctx.db.job.findFirst({ where: { appearanceId: lotId, status: 'PENDING' } });
    expect(newJob?.payload).toEqual({ deadlineVersion: after.deadlineVersion });
  });

  it('no extension when more time remains than the window', async () => {
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    const before = await lotState(ctx, lotId);
    const r = await bidNext(ctx, f, f.captains[0]!, lotId);
    expect(r.result?.extended).toBe(false);
    expect((await lotState(ctx, lotId)).deadlineAt!.getTime()).toBe(before.deadlineAt!.getTime());
  });

  it('pause/resume and add-time preserve the leader and the remaining duration', async () => {
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lotId);
    await ctx.db.$executeRaw`UPDATE "Appearance" SET "deadlineAt" = clock_timestamp() + interval '20 seconds' WHERE id = ${lotId}`;
    expect((await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_PAUSE', reason: 'Tea break' })).ok).toBe(true);
    const paused = await lotState(ctx, lotId);
    expect(paused.status).toBe('PAUSED');
    expect(paused.remainingMs!).toBeGreaterThan(19_000);
    expect(paused.remainingMs!).toBeLessThanOrEqual(20_000);
    expect(paused.leadingTeamId).toBe(f.teamIds[0]);

    // Time passes while paused; a fresh read (refresh) shows the same frozen duration.
    await new Promise((r) => setTimeout(r, 300));
    expect((await lotState(ctx, lotId)).remainingMs).toBe(paused.remainingMs);

    // Add time while paused.
    expect((await run(ctx, f.admin, f.auctionId, { type: 'LOT_ADD_TIME', appearanceId: lotId, seconds: 15 })).ok).toBe(true);
    expect((await lotState(ctx, lotId)).remainingMs).toBe(paused.remainingMs! + 15_000);

    // Old job for the pre-pause deadline is now stale.
    await ctx.db.$executeRaw`UPDATE "Job" SET "runAt" = clock_timestamp() - interval '1 second' WHERE "appearanceId" = ${lotId}`;
    await processDueJobs(ctx, 'w1', WORKER);
    expect((await lotState(ctx, lotId)).status).toBe('PAUSED');

    expect((await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_RESUME' })).ok).toBe(true);
    const resumed = await lotState(ctx, lotId);
    expect(resumed.status).toBe('LIVE');
    expect(resumed.leadingTeamId).toBe(f.teamIds[0]);
    const remaining = resumed.deadlineAt!.getTime() - Date.now();
    expect(remaining).toBeGreaterThan(paused.remainingMs! + 15_000 - 1500);
    expect(remaining).toBeLessThanOrEqual(paused.remainingMs! + 15_000 + 200);

    // Add time while live.
    const t0 = resumed.deadlineAt!.getTime();
    expect((await run(ctx, f.admin, f.auctionId, { type: 'LOT_ADD_TIME', appearanceId: lotId, seconds: 10 })).ok).toBe(true);
    expect((await lotState(ctx, lotId)).deadlineAt!.getTime()).toBe(t0 + 10_000);
  });
});

describe('settlement (criteria 7, 8)', () => {
  it('expiry with bids produces exactly one sale, roster entry and debit; repeats are harmless', async () => {
    await freshApiHeartbeat(ctx);
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lotId);
    await bidNext(ctx, f, f.captains[1]!, lotId);
    await expireLot(ctx, lotId);
    await processDueJobs(ctx, 'w1', { requireApiHeartbeat: true });
    await processDueJobs(ctx, 'w2', WORKER);

    const lot = await lotState(ctx, lotId);
    expect(lot.status).toBe('SOLD');
    const sales = await ctx.db.sale.findMany({ where: { appearanceId: lotId } });
    expect(sales).toHaveLength(1);
    expect(sales[0]!.amount).toBe(150);
    expect(sales[0]!.teamId).toBe(f.teamIds[1]);
    expect(await ctx.db.rosterEntry.count({ where: { saleId: sales[0]!.id } })).toBe(1);
    const ledger = await ctx.db.ledgerEntry.findMany({ where: { saleId: sales[0]!.id } });
    expect(ledger).toHaveLength(1);
    expect(ledger[0]!.amount).toBe(-150);
    const team = await ctx.db.team.findUniqueOrThrow({ where: { id: f.teamIds[1] } });
    expect(team.spent).toBe(150);
    expect(team.squadCount).toBe(1);

    // Re-running settlement: a new job for the same lot, and a manual close attempt.
    await ctx.db.job.create({ data: { type: 'SETTLE_LOT', auctionId: f.auctionId, appearanceId: lotId, dedupeKey: `again-${key()}`, payload: { deadlineVersion: lot.deadlineVersion }, runAt: new Date(0) } });
    await processDueJobs(ctx, 'w3', WORKER);
    const close = await run(ctx, f.admin, f.auctionId, { type: 'LOT_CLOSE', appearanceId: lotId, expectedLotVersion: lot.version });
    expect(close.ok).toBe(false);
    expect(await ctx.db.sale.count({ where: { appearanceId: lotId } })).toBe(1);
    expect(await ctx.db.ledgerEntry.count({ where: { type: 'PURCHASE', teamId: f.teamIds[1] } })).toBe(1);
    expect((await ctx.db.team.findUniqueOrThrow({ where: { id: f.teamIds[1] } })).spent).toBe(150);
  });

  it('expiry without bids marks UNSOLD with no debit; a new round preserves history', async () => {
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    await expireLot(ctx, lotId);
    await processDueJobs(ctx, 'w1', WORKER);
    const lot = await lotState(ctx, lotId);
    expect(lot.status).toBe('UNSOLD');
    expect(await ctx.db.ledgerEntry.count({ where: { auctionId: f.auctionId, type: 'PURCHASE' } })).toBe(0);
    const enrollment = await ctx.db.enrollment.findUniqueOrThrow({ where: { id: lot.enrollmentId } });
    expect(enrollment.status).toBe('UNSOLD');

    // Cannot create a round with a sold or pending player.
    const [pending] = await queued(ctx, f.auctionId);
    const bad = await run(ctx, f.admin, f.auctionId, { type: 'ROUND_CREATE', enrollmentIds: [pending!.enrollmentId] });
    expect(bad.ok).toBe(false);

    const round = await run(ctx, f.admin, f.auctionId, { type: 'ROUND_CREATE', enrollmentIds: [enrollment.id], basePrices: { [enrollment.id]: 80 } });
    expect(round.ok).toBe(true);
    const appearances = await ctx.db.appearance.findMany({ where: { enrollmentId: enrollment.id }, orderBy: { createdAt: 'asc' }, include: { round: true } });
    expect(appearances.map((a) => [a.status, a.round.number, a.basePrice])).toEqual([
      ['UNSOLD', 1, 100],
      ['QUEUED', 2, 80],
    ]);
    expect((await ctx.db.enrollment.findUniqueOrThrow({ where: { id: enrollment.id } })).status).toBe('PENDING');
  });

  it('mark-unsold overrides valid bids: no purchase, nobody charged, bids kept and the set-aside bid audited', async () => {
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lotId);
    const lot = await lotState(ctx, lotId);
    // A stale confirmation (the lot moved on) is still refused.
    const stale = await run(ctx, f.admin, f.auctionId, { type: 'LOT_MARK_UNSOLD', appearanceId: lotId, expectedLotVersion: lot.version - 1 });
    expect(stale.error?.reason).toBe('STALE_VERSION');
    const ledgerBefore = await ctx.db.ledgerEntry.count({ where: { auctionId: f.auctionId } });
    const unsold = await run(ctx, f.admin, f.auctionId, { type: 'LOT_MARK_UNSOLD', appearanceId: lotId, expectedLotVersion: lot.version });
    expect(unsold.ok).toBe(true);
    expect((await lotState(ctx, lotId)).status).toBe('UNSOLD');
    expect(await ctx.db.bid.count({ where: { appearanceId: lotId } })).toBe(1);
    expect(await ctx.db.sale.count({ where: { auctionId: f.auctionId } })).toBe(0);
    expect(await ctx.db.ledgerEntry.count({ where: { auctionId: f.auctionId } })).toBe(ledgerBefore);
    const audit = await ctx.db.auditLog.findFirstOrThrow({ where: { action: 'lot.markUnsold', entityId: lotId } });
    expect(audit.after).toMatchObject({ outcome: 'UNSOLD', setAsideBid: { teamId: lot.leadingTeamId, amount: lot.highestAmount, bidCount: 1 } });
    const snap = await buildSnapshot(ctx, f.auctionId, 'public');
    expect(snap.lastResult).toMatchObject({ outcome: 'UNSOLD', teamId: null, amount: null });
    expect((await ctx.db.team.findMany({ where: { auctionId: f.auctionId } })).every((t) => t.spent === 0)).toBe(true);
  });

  it('mark sold: sells straight to a chosen team, recording the final bid with the usual checks', async () => {
    const f = await seedAuction(ctx, { teams: 3, budget: 1000 });
    const sell = async (lotId: string, teamIdx: number, amount: number, expectedLotVersion?: number) =>
      run(ctx, f.admin, f.auctionId, { type: 'LOT_SELL', appearanceId: lotId, teamId: f.teamIds[teamIdx]!, amount, expectedLotVersion: expectedLotVersion ?? (await lotState(ctx, lotId)).version });

    // No bids yet: sold to team 2 at the base price in one step.
    const lot1 = await startNext(ctx, f);
    const base = (await lotState(ctx, lot1)).basePrice;
    expect((await sell(lot1, 1, base)).ok).toBe(true);
    expect(await lotState(ctx, lot1)).toMatchObject({ status: 'SOLD', leadingTeamId: f.teamIds[1], highestAmount: base, bidCount: 1 });
    expect(await ctx.db.sale.findUniqueOrThrow({ where: { appearanceId: lot1 } })).toMatchObject({ teamId: f.teamIds[1], amount: base });
    expect((await ctx.db.team.findUniqueOrThrow({ where: { id: f.teamIds[1] } })).spent).toBe(base);
    expect((await ctx.db.auditLog.findFirstOrThrow({ where: { action: 'lot.markSold', entityId: lot1 } })).after).toMatchObject({ outcome: 'SOLD', recordedFinalBid: true });

    // Current leader at their bid: sold without an extra bid.
    const lot2 = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lot2);
    const leading = await lotState(ctx, lot2);
    expect((await sell(lot2, 0, leading.highestAmount!)).ok).toBe(true);
    expect(await lotState(ctx, lot2)).toMatchObject({ status: 'SOLD', bidCount: 1, leadingTeamId: f.teamIds[0] });

    // Rejections leave the lot live: below the next bid, over budget, stale confirmation.
    const lot3 = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lot3);
    const l3 = await lotState(ctx, lot3);
    expect((await sell(lot3, 2, l3.highestAmount!)).error?.reason).toBe('STALE_AMOUNT');
    expect((await sell(lot3, 2, 5000)).error?.reason).toBe('INSUFFICIENT_FUNDS');
    expect((await sell(lot3, 2, l3.highestAmount! + 50, l3.version - 1)).error?.reason).toBe('STALE_VERSION');
    expect((await lotState(ctx, lot3)).status).toBe('LIVE');

    // While paused, only the current leader can be sold to (no new bids while paused).
    await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_PAUSE' });
    expect((await sell(lot3, 2, l3.highestAmount! + 50)).error?.reason).toBe('AUCTION_PAUSED');
    expect((await sell(lot3, 0, l3.highestAmount!)).ok).toBe(true);
    expect((await lotState(ctx, lot3)).status).toBe('SOLD');
  });

  it('cancel keeps bids and makes no purchase', async () => {
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lotId);
    const cancel = await run(ctx, f.admin, f.auctionId, { type: 'LOT_CANCEL', appearanceId: lotId, reason: 'Wrong player called', requeue: true });
    expect(cancel.ok).toBe(true);
    expect((await lotState(ctx, lotId)).status).toBe('CANCELLED');
    expect(await ctx.db.bid.count({ where: { appearanceId: lotId } })).toBe(1);
    expect(await ctx.db.sale.count({ where: { auctionId: f.auctionId } })).toBe(0);
    expect(await ctx.db.auditLog.count({ where: { action: 'lot.cancel', entityId: lotId } })).toBe(1);
    const requeued = await ctx.db.appearance.findUniqueOrThrow({ where: { id: cancel.result!.requeuedAppearanceId as string } });
    expect(requeued.status).toBe('QUEUED');
  });

  it('cannot end the event with an active lot', async () => {
    const f = await seedAuction(ctx);
    await startNext(ctx, f);
    const end = await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_COMPLETE' });
    expect(end.ok).toBe(false);
    expect(end.error?.reason).toBe('ACTIVE_LOT');
  });
});

describe('idempotency (criterion 9)', () => {
  it('replays duplicate keys, survives lost acks and rejects payload mismatch', async () => {
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    const lot = await lotState(ctx, lotId);
    const k = key();
    const cmd = { type: 'BID' as const, appearanceId: lotId, amount: 100, expectedLotVersion: lot.version };
    const first = await run(ctx, f.captains[0]!, f.auctionId, cmd, { idempotencyKey: k });
    expect(first.ok).toBe(true);
    // Lost acknowledgement: client retries the same key.
    const retry = await run(ctx, f.captains[0]!, f.auctionId, cmd, { idempotencyKey: k });
    expect(retry.ok).toBe(true);
    expect(retry.replayed).toBe(true);
    expect(retry.result?.bidId).toBe(first.result?.bidId);
    expect(await ctx.db.bid.count({ where: { appearanceId: lotId } })).toBe(1);

    // Same key, different payload.
    await expect(run(ctx, f.captains[0]!, f.auctionId, { ...cmd, amount: 150 }, { idempotencyKey: k })).rejects.toMatchObject({ code: 'IDEMPOTENCY_MISMATCH' });

    // Concurrent duplicate submissions of a fresh key create one bid.
    const lot2 = await lotState(ctx, lotId);
    const k2 = key();
    const cmd2 = { type: 'BID' as const, appearanceId: lotId, amount: 150, expectedLotVersion: lot2.version };
    const dup = await Promise.all([1, 2, 3, 4].map(() => run(ctx, f.captains[1]!, f.auctionId, cmd2, { idempotencyKey: k2 })));
    expect(dup.every((d) => d.ok)).toBe(true);
    expect(new Set(dup.map((d) => d.result?.bidId)).size).toBe(1);
    expect(await ctx.db.bid.count({ where: { appearanceId: lotId } })).toBe(2);

    // A rejected command replays as the same rejection.
    const k3 = key();
    const rej = await run(ctx, f.captains[1]!, f.auctionId, { type: 'BID', appearanceId: lotId, amount: 200, expectedLotVersion: lot2.version + 1 }, { idempotencyKey: k3 });
    expect(rej.ok).toBe(false);
    const rej2 = await run(ctx, f.captains[1]!, f.auctionId, { type: 'BID', appearanceId: lotId, amount: 200, expectedLotVersion: lot2.version + 1 }, { idempotencyKey: k3 });
    expect(rej2).toMatchObject({ ok: false, replayed: true, error: { reason: rej.error?.reason } });

    // The same key used by a different user is independent.
    const other = await run(ctx, f.captains[2]!, f.auctionId, { type: 'BID', appearanceId: lotId, amount: 200, expectedLotVersion: (await lotState(ctx, lotId)).version }, { idempotencyKey: k });
    expect(other.ok).toBe(true);
  });

  it('duplicate settlement commands cannot duplicate debits', async () => {
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lotId);
    const lot = await lotState(ctx, lotId);
    const k = key();
    const closes = await Promise.all([1, 2, 3].map(() => run(ctx, f.admin, f.auctionId, { type: 'LOT_CLOSE', appearanceId: lotId, expectedLotVersion: lot.version }, { idempotencyKey: k })));
    expect(closes.every((c) => c.ok)).toBe(true);
    expect(await ctx.db.ledgerEntry.count({ where: { type: 'PURCHASE', auctionId: f.auctionId } })).toBe(1);
  });
});

describe('isolation (criterion 13)', () => {
  it('two events run independently', async () => {
    const a = await seedAuction(ctx);
    const b = await seedAuction(ctx);
    const lotA = await startNext(ctx, a);
    const lotB = await startNext(ctx, b);
    expect((await bidNext(ctx, a, a.captains[0]!, lotA)).ok).toBe(true);
    expect((await run(ctx, b.admin, b.auctionId, { type: 'AUCTION_PAUSE' })).ok).toBe(true);
    expect((await lotState(ctx, lotA)).status).toBe('LIVE');
    expect((await bidNext(ctx, a, a.captains[1]!, lotA)).ok).toBe(true);
    // Captain of A cannot bid on B's lot even with the right ids.
    const cross = await run(ctx, a.captains[0]!, b.auctionId, { type: 'BID', appearanceId: lotB, amount: 100, expectedLotVersion: 1 });
    expect(cross.error?.reason).toBe('NOT_CAPTAIN');
    const versions = await ctx.db.auctionEvent.groupBy({ by: ['auctionId'], _max: { version: true } });
    expect(versions).toHaveLength(2);
  });

  it('the database rejects a second active lot in one event', async () => {
    const f = await seedAuction(ctx);
    await startNext(ctx, f);
    const [other] = await queued(ctx, f.auctionId);
    await expect(
      ctx.db.$executeRaw`UPDATE "Appearance" SET status = 'LIVE', "deadlineAt" = now() WHERE id = ${other!.id}`,
    ).rejects.toThrow();
    // And the command path refuses too.
    const r = await run(ctx, f.admin, f.auctionId, { type: 'LOT_START', appearanceId: other!.id });
    expect(r.error?.reason).toBe('ACTIVE_LOT');
  });
});
