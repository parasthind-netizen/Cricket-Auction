import type { BidRules, IncrementBand, SquadRules, TeamFunds } from '@shared/rules';
import type { AudioSettings, DisplaySettings, Theme } from '@shared/types';
import { DEFAULT_AUDIO, DEFAULT_DISPLAY, DEFAULT_THEME } from '@shared/types';
import type { Auction, Team } from '../generated/prisma/client';

export function parseBands(v: unknown): IncrementBand[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((b) => b && Number.isSafeInteger(b.fromAmount) && Number.isSafeInteger(b.increment) && b.increment > 0)
    .map((b) => ({ fromAmount: b.fromAmount, increment: b.increment }));
}

export function bidRulesOf(a: Pick<Auction, 'incrementMode' | 'fixedIncrement' | 'incrementBands' | 'allowJumpBids'>): BidRules & { allowJumpBids: boolean } {
  return { incrementMode: a.incrementMode, fixedIncrement: a.fixedIncrement, incrementBands: parseBands(a.incrementBands), allowJumpBids: a.allowJumpBids };
}

export function squadRulesOf(
  a: Pick<Auction, 'minSquadSize' | 'maxSquadSize' | 'reserveForMinSquad' | 'defaultBasePrice'>,
): SquadRules {
  return {
    minSquadSize: a.minSquadSize,
    maxSquadSize: a.maxSquadSize,
    reserveForMinSquad: a.reserveForMinSquad,
    reservePerSlot: a.defaultBasePrice,
  };
}

/**
 * Team funds/squad for the shared rules. When the event counts the playing
 * captain (captainInSquad) and the team has a captain, that is one fixed member.
 */
export function teamFundsOf(
  t: Pick<Team, 'budgetTotal' | 'spent' | 'squadCount' | 'minSquadSize' | 'maxSquadSize'> & { captainUserId?: string | null },
  opts: { captainInSquad?: boolean } = {},
): TeamFunds {
  return {
    budgetTotal: t.budgetTotal,
    spent: t.spent,
    squadCount: t.squadCount,
    fixedMembers: opts.captainInSquad && t.captainUserId ? 1 : 0,
    minSquadSize: t.minSquadSize,
    maxSquadSize: t.maxSquadSize,
  };
}

export function themeOf(v: unknown): Theme {
  return { ...DEFAULT_THEME, ...(typeof v === 'object' && v ? (v as Partial<Theme>) : {}) };
}

export function displayOf(v: unknown): DisplaySettings {
  return { ...DEFAULT_DISPLAY, ...(typeof v === 'object' && v ? (v as Partial<DisplaySettings>) : {}) };
}

export function audioOf(v: unknown): AudioSettings {
  return { ...DEFAULT_AUDIO, ...(typeof v === 'object' && v ? (v as Partial<AudioSettings>) : {}) };
}
