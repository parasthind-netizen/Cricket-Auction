import { describe, expect, it } from 'vitest';
import { antiSnipeDeadline, bidEligibility, checkBidAmount, feasibilityWarnings, incrementFor, maxLegalBid, nextBidAmount, quickBidAmounts, reservedFunds } from '../../src/shared/rules';

const fixed = { incrementMode: 'FIXED' as const, fixedIncrement: 50, incrementBands: [] };
const bands = { incrementMode: 'BANDS' as const, fixedIncrement: 50, incrementBands: [{ fromAmount: 500, increment: 250 }, { fromAmount: 200, increment: 100 }] };
const squad = { minSquadSize: 6, maxSquadSize: 10, reserveForMinSquad: false, reservePerSlot: 100 };

describe('bid amounts', () => {
  it('first bid is the base price, then highest + increment', () => {
    expect(nextBidAmount({ basePrice: 100, highestAmount: null }, fixed)).toBe(100);
    expect(nextBidAmount({ basePrice: 100, highestAmount: 100 }, fixed)).toBe(150);
  });
  it('bands use the band of the current highest bid (unordered input)', () => {
    expect(incrementFor(150, bands)).toBe(50);
    expect(incrementFor(200, bands)).toBe(100);
    expect(incrementFor(499, bands)).toBe(100);
    expect(incrementFor(500, bands)).toBe(250);
    expect(nextBidAmount({ basePrice: 100, highestAmount: 450 }, bands)).toBe(550);
  });
});

describe('funds and reservation', () => {
  const team = { budgetTotal: 1000, spent: 200, squadCount: 2 };
  it('max bid is remaining funds when reservation is off', () => {
    expect(maxLegalBid(team, squad)).toBe(800);
  });
  it('reservation keeps base-price funds for remaining minimum slots', () => {
    const r = { ...squad, reserveForMinSquad: true };
    // min 6, squad 2 → after this purchase 3 more slots needed × 100
    expect(reservedFunds(team, r)).toBe(300);
    expect(maxLegalBid(team, r)).toBe(500);
    expect(reservedFunds({ ...team, squadCount: 6 }, r)).toBe(0);
  });
  it('full squad means no bid', () => {
    expect(maxLegalBid({ ...team, squadCount: 10 }, squad)).toBe(0);
    expect(maxLegalBid({ ...team, squadCount: 3, maxSquadSize: 3 }, squad)).toBe(0);
  });
});

describe('eligibility', () => {
  const base = {
    auctionStatus: 'LIVE',
    recoveryRequired: false,
    lot: { status: 'LIVE', basePrice: 100, highestAmount: 100, leadingTeamId: 'b' },
    team: { id: 'a', budgetTotal: 1000, spent: 0, squadCount: 0 },
    bidRules: fixed,
    squadRules: squad,
  };
  it('allows a valid bid with the exact amount', () => {
    expect(bidEligibility(base)).toEqual({ ok: true, amount: 150, maxBid: 1000 });
  });
  it('explains every block reason', () => {
    expect(bidEligibility({ ...base, team: null }).ok).toBe(false);
    expect(bidEligibility({ ...base, lot: null })).toMatchObject({ reason: 'NO_LOT' });
    expect(bidEligibility({ ...base, auctionStatus: 'PAUSED' })).toMatchObject({ reason: 'PAUSED' });
    expect(bidEligibility({ ...base, recoveryRequired: true })).toMatchObject({ reason: 'RECOVERY' });
    expect(bidEligibility({ ...base, lot: { ...base.lot, leadingTeamId: 'a' } })).toMatchObject({ reason: 'ALREADY_LEADING' });
    expect(bidEligibility({ ...base, team: { ...base.team, squadCount: 10 } })).toMatchObject({ reason: 'SQUAD_FULL' });
    expect(bidEligibility({ ...base, team: { ...base.team, spent: 900 } })).toMatchObject({ reason: 'INSUFFICIENT_FUNDS' });
    expect(bidEligibility({ ...base, remainingMs: 0 })).toMatchObject({ reason: 'EXPIRED' });
  });
});

describe('anti-sniping', () => {
  const opts = { enabled: true, windowSec: 5, resetSec: 10 };
  it('resets to 10s when 5s or less remain', () => {
    expect(antiSnipeDeadline(0, 5000, opts)).toBe(10000);
    expect(antiSnipeDeadline(0, 1000, opts)).toBe(10000);
  });
  it('does nothing with more time left or when disabled', () => {
    expect(antiSnipeDeadline(0, 5001, opts)).toBe(5001);
    expect(antiSnipeDeadline(0, 1000, { ...opts, enabled: false })).toBe(1000);
  });
  it('never shortens a deadline', () => {
    expect(antiSnipeDeadline(0, 5000, { ...opts, resetSec: 2 })).toBe(5000);
  });
});

describe('setup feasibility', () => {
  it('warns about unreachable squads, budgets and missing captains', () => {
    const w = feasibilityWarnings({
      teams: [
        { name: 'A', budgetTotal: 300, spent: 0, squadCount: 0, hasCaptain: true },
        { name: 'B', budgetTotal: 10000, spent: 0, squadCount: 0, hasCaptain: false },
      ],
      availablePlayers: 5,
      minBasePrice: 100,
      squadRules: squad,
    });
    const codes = w.map((x) => x.code);
    expect(codes).toContain('MIN_SQUAD_UNREACHABLE');
    expect(codes).toContain('BUDGET_BELOW_MINIMUM');
    expect(codes).toContain('NO_CAPTAIN');
    expect(feasibilityWarnings({ teams: [], availablePlayers: 0, minBasePrice: 100, squadRules: squad }).filter((x) => x.level === 'error')).toHaveLength(2);
  });
});

describe('jump bid amounts', () => {
  const jump = { ...fixed, allowJumpBids: true };
  it('validates amounts against next, step and budget', () => {
    expect(checkBidAmount(250, 250, 1000, fixed)).toEqual({ ok: true });
    expect(checkBidAmount(300, 250, 1000, fixed)).toEqual({ ok: false, reason: 'STALE_AMOUNT' });
    expect(checkBidAmount(300, 250, 1000, jump)).toEqual({ ok: true });
    expect(checkBidAmount(200, 250, 1000, jump)).toEqual({ ok: false, reason: 'STALE_AMOUNT' });
    expect(checkBidAmount(325, 250, 1000, jump)).toEqual({ ok: false, reason: 'INVALID_AMOUNT' });
    expect(checkBidAmount(1050, 250, 1000, jump)).toEqual({ ok: false, reason: 'INSUFFICIENT_FUNDS' });
    expect(checkBidAmount(175, 175, 1000, jump)).toEqual({ ok: true });
  });
  it('suggests the next amount plus a few jumps within budget', () => {
    expect(quickBidAmounts(250, 10000, jump)).toEqual([250, 300, 400, 500]);
    expect(quickBidAmounts(175, 10000, jump)).toEqual([175, 250, 350, 450]);
    expect(quickBidAmounts(250, 320, jump)).toEqual([250, 300]);
    expect(quickBidAmounts(250, 10000, fixed)).toEqual([250]);
  });
});
