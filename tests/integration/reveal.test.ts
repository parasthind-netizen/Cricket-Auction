/** Results reveal after the event ends: slide order, privacy, bounds and broadcast. */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_DISPLAY } from '../../src/shared/types';
import { buildSnapshot } from '../../src/server/domain/snapshot';
import { filterEventData } from '../../src/server/realtime/publisher';
import { bidNext, createTestCtx, lotState, resetDb, run, seedAuction, startNext, type Fixture } from '../helpers/ctx';

const ctx = createTestCtx();
afterAll(() => ctx.close());
beforeEach(() => resetDb(ctx));

/** Start the next player; each entry is [captain index, optional jump amount]; the last bidder buys. */
async function sell(f: Fixture, bids: Array<[number, number?]>) {
  const lotId = await startNext(ctx, f);
  for (const [i, amount] of bids) {
    const r = await bidNext(ctx, f, f.captains[i]!, lotId, { amount });
    if (!r.ok) throw new Error(JSON.stringify(r));
  }
  const lot = await lotState(ctx, lotId);
  const r = await run(ctx, f.admin, f.auctionId, { type: 'LOT_CLOSE', appearanceId: lotId, expectedLotVersion: lot.version });
  if (!r.ok) throw new Error(JSON.stringify(r));
  return lotId;
}

/**
 * Team 1 buys one player at base (100). Team 2 wins a 5-bid war (300).
 * Team 3 buys at 200 and makes the top buy (jump to 1,000). One player unsold.
 * Squad values: Team 3 = 1,200 (#1), Team 2 = 300 (#2), Team 1 = 100 (#3).
 */
async function finishedAuction(opts: { display?: Record<string, unknown> } = {}) {
  const f = await seedAuction(ctx, { rules: { minSquadSize: 0 } });
  if (opts.display) await ctx.db.auction.update({ where: { id: f.auctionId }, data: { display: { ...DEFAULT_DISPLAY, ...opts.display } } });
  await sell(f, [[0]]);
  await sell(f, [[1], [2], [1], [2], [1]]);
  await sell(f, [[2], [0], [2]]);
  const topLot = await sell(f, [[0], [2, 1000]]);
  const unsoldLot = await startNext(ctx, f);
  const u = await lotState(ctx, unsoldLot);
  await run(ctx, f.admin, f.auctionId, { type: 'LOT_MARK_UNSOLD', appearanceId: unsoldLot, expectedLotVersion: u.version });
  return { f, topLot };
}

const reveal = (f: Fixture, step: number | null) => run(ctx, f.admin, f.auctionId, { type: 'RESULTS_REVEAL', step });

describe('results reveal', () => {
  it('is only available once the event has ended', async () => {
    const { f } = await finishedAuction();
    const early = await reveal(f, 0);
    expect(early.ok).toBe(false);
    expect(early.error?.code).toBe('INVALID_STATE');
    expect((await buildSnapshot(ctx, f.auctionId, 'admin')).revealOutline).toEqual([]);
  });

  it('builds suspense: numbers, awards, then teams from last place to #1, then standings', async () => {
    const { f } = await finishedAuction();
    expect((await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_COMPLETE' })).ok).toBe(true);

    const admin = await buildSnapshot(ctx, f.auctionId, 'admin');
    expect(admin.reveal).toBeNull();
    expect(admin.revealOutline.map((o) => o.label)).toEqual([
      'The auction in numbers',
      expect.stringMatching(/^Biggest bidding war — .* \(5 bids\)$/),
      expect.stringMatching(/^Most expensive player — /),
      '#3 Team 1',
      '#2 Team 2',
      '#1 Team 3 — most valuable squad',
      'Final standings — all teams',
    ]);
    expect((await buildSnapshot(ctx, f.auctionId, 'public')).reveal).toBeNull();

    // Step through every slide; each step is a versioned, broadcast state change.
    const seen: unknown[] = [];
    let version = admin.version;
    for (let step = 0; step < admin.revealOutline.length; step++) {
      const r = await reveal(f, step);
      expect(r.ok).toBe(true);
      expect(r.version).toBeGreaterThan(version);
      version = r.version;
      const pub = await buildSnapshot(ctx, f.auctionId, 'public');
      expect(pub.reveal).toMatchObject({ step, total: 7 });
      seen.push(pub.reveal!.slide);
    }
    expect(seen[0]).toEqual({ kind: 'INTRO', playersSold: 4, unsold: 1, totalSpent: 1600, teamCount: 3, highestSale: 1000 });
    expect(seen[1]).toMatchObject({ kind: 'BIDDING_WAR', teamId: f.teamIds[1], amount: 300, bidCount: 5 });
    expect(seen[2]).toMatchObject({ kind: 'TOP_BUY', teamId: f.teamIds[2], amount: 1000, basePrice: 100 });
    expect(seen.slice(3, 6)).toMatchObject([
      { kind: 'TEAM', teamCount: 3, team: { teamId: f.teamIds[0], rank: 3, squadValue: 100, squadCount: 2 } },
      { kind: 'TEAM', team: { teamId: f.teamIds[1], rank: 2, squadValue: 300, topBuy: { amount: 300 } } },
      { kind: 'TEAM', team: { teamId: f.teamIds[2], rank: 1, squadValue: 1200, squadCount: 3, topBuy: { amount: 1000 } } },
    ]);
    // The squad list starts with the playing captain, then purchases by price.
    expect((seen[5] as { team: { players: Array<{ isCaptain: boolean; amount: number }> } }).team.players.map((p) => [p.isCaptain, p.amount])).toEqual([
      [true, 0],
      [false, 1000],
      [false, 200],
    ]);
    expect((seen[6] as { teams: Array<{ teamId: string; rank: number }> }).teams.map((t) => [t.teamId, t.rank])).toEqual([
      [f.teamIds[2], 1],
      [f.teamIds[1], 2],
      [f.teamIds[0], 3],
    ]);

    // The event carries only non-spoiler facts, and they pass the public filter.
    const ev = await ctx.db.auctionEvent.findFirstOrThrow({ where: { auctionId: f.auctionId, type: 'RESULTS_REVEAL' }, orderBy: { id: 'desc' } });
    expect(filterEventData(ev.data as Record<string, unknown>, 'public')).toEqual({ step: 6, kind: 'STANDINGS', rank: null });

    // Out of range is rejected; null takes the reveal off the screens.
    const bad = await reveal(f, 7);
    expect(bad.error?.code).toBe('INVALID_STATE');
    expect((await reveal(f, null)).ok).toBe(true);
    expect((await buildSnapshot(ctx, f.auctionId, 'public')).reveal).toBeNull();
  });

  it('never sends upcoming slides, outlines or private data to the public', async () => {
    const { f } = await finishedAuction({ display: { showCaptainNames: false } });
    await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_COMPLETE' });
    await reveal(f, 5); // #1 team
    const pub = await buildSnapshot(ctx, f.auctionId, 'public');
    expect('revealOutline' in pub).toBe(false);
    const json = JSON.stringify(pub);
    expect(json).not.toMatch(/EMP-|@example\.test|secret note|Biggest bidding war/);
    const slide = pub.reveal!.slide as { kind: string; team: { players: Array<{ name: string; isCaptain: boolean }> } };
    expect(slide.kind).toBe('TEAM');
    expect(slide.team.players[0]).toMatchObject({ isCaptain: true, name: 'Team captain' });
    // Captains and admins still see the real captain name.
    const cap = await buildSnapshot(ctx, f.auctionId, 'captain');
    expect((cap.reveal!.slide as typeof slide).team.players[0]!.name).toBe('Captain 3');
  });

  it('follows sale corrections made after the event', async () => {
    const { f, topLot } = await finishedAuction();
    await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_COMPLETE' });
    const sale = await ctx.db.sale.findUniqueOrThrow({ where: { appearanceId: topLot } });
    const rev = await run(ctx, f.admin, f.auctionId, { type: 'SALE_REVERSE', saleId: sale.id, reason: 'Recorded for the wrong team', requeue: false });
    expect(rev.ok).toBe(true);
    await reveal(f, 2);
    const pub = await buildSnapshot(ctx, f.auctionId, 'public');
    // With the 1,000 sale reversed the 5-bid war (300) is now the top buy.
    expect(pub.reveal!.slide).toMatchObject({ kind: 'TOP_BUY', amount: 300, teamId: f.teamIds[1] });
  });
});
