/**
 * Auction business rules shared by the server (authoritative) and the client
 * (display only). All money values are integer auction points.
 *
 * Increment bands: the band whose `fromAmount` is the greatest value <= the
 * current highest bid decides the increment. Below the first band, the fixed
 * increment applies.
 *
 * Reservation rule (OFF by default): when enabled, a team must keep enough
 * funds to buy a base-price player for every remaining minimum-squad slot
 * after the current purchase:
 *
 *   reserved = max(0, minSquad - (squadTotal + 1)) * reservePerSlot
 *   (squadTotal = bought players + the playing captain when counted)
 *   maxLegalBid = remaining - reserved            (0 when the squad is full)
 *
 * where reservePerSlot is the event default base price.
 */

export type IncrementMode = 'FIXED' | 'BANDS';

export interface IncrementBand {
  fromAmount: number;
  increment: number;
}

export interface BidRules {
  incrementMode: IncrementMode;
  fixedIncrement: number;
  incrementBands: IncrementBand[];
  /** When true, captains may bid any amount above the next legal bid, in steps of fixedIncrement. */
  allowJumpBids?: boolean;
}

export interface SquadRules {
  minSquadSize: number;
  maxSquadSize: number;
  reserveForMinSquad: boolean;
  reservePerSlot: number;
}

export interface TeamFunds {
  budgetTotal: number;
  spent: number;
  /** Players bought in this auction. */
  squadCount: number;
  /** Members who are not bought, e.g. the playing captain (counts toward squad limits). */
  fixedMembers?: number | null;
  minSquadSize?: number | null;
  maxSquadSize?: number | null;
}

export interface LotPriceState {
  basePrice: number;
  highestAmount: number | null;
}

export function assertInt(value: number, name: string): void {
  if (!Number.isSafeInteger(value)) throw new Error(`${name} must be an integer`);
}

export function sortedBands(bands: IncrementBand[]): IncrementBand[] {
  return [...bands].sort((a, b) => a.fromAmount - b.fromAmount);
}

export function incrementFor(currentAmount: number, rules: BidRules): number {
  let increment = rules.fixedIncrement;
  if (rules.incrementMode === 'BANDS') {
    for (const band of sortedBands(rules.incrementBands)) {
      if (currentAmount >= band.fromAmount) increment = band.increment;
    }
  }
  return increment;
}

/** The single legal next bid amount: base price first, then highest + increment. */
export function nextBidAmount(lot: LotPriceState, rules: BidRules): number {
  if (lot.highestAmount === null || lot.highestAmount === undefined) return lot.basePrice;
  return lot.highestAmount + incrementFor(lot.highestAmount, rules);
}

/**
 * Validate a submitted bid amount against the next legal amount.
 *  - Jump bids OFF: only the exact next amount is accepted.
 *  - Jump bids ON:  the next amount, or any higher multiple of the fixed
 *    increment (e.g. next 250 → 300, 400, 1000…), up to the team's max bid.
 */
export type AmountCheck = { ok: true } | { ok: false; reason: 'STALE_AMOUNT' | 'INVALID_AMOUNT' | 'INSUFFICIENT_FUNDS' };

export function checkBidAmount(amount: number, next: number, maxBid: number, rules: BidRules): AmountCheck {
  if (!Number.isSafeInteger(amount)) return { ok: false, reason: 'INVALID_AMOUNT' };
  if (!rules.allowJumpBids) return amount === next ? { ok: true } : { ok: false, reason: 'STALE_AMOUNT' };
  if (amount < next) return { ok: false, reason: 'STALE_AMOUNT' };
  if (amount !== next && amount % rules.fixedIncrement !== 0) return { ok: false, reason: 'INVALID_AMOUNT' };
  if (amount > maxBid) return { ok: false, reason: 'INSUFFICIENT_FUNDS' };
  return { ok: true };
}

/** Quick-bid suggestions for captains: the next amount plus a few jumps (e.g. 250, 300, 400, 500). */
export function quickBidAmounts(next: number, maxBid: number, rules: BidRules): number[] {
  if (!rules.allowJumpBids) return next <= maxBid ? [next] : [];
  const step = rules.fixedIncrement;
  const base = Math.ceil(next / step) * step;
  const out = new Set<number>([next, base + step, base + 3 * step, base + 5 * step]);
  return [...out].filter((v) => v >= next && v <= maxBid).sort((a, b) => a - b);
}

export function teamRemaining(team: TeamFunds): number {
  return team.budgetTotal - team.spent;
}

export function effectiveMinSquad(team: TeamFunds, rules: SquadRules): number {
  return team.minSquadSize ?? rules.minSquadSize;
}

export function effectiveMaxSquad(team: TeamFunds, rules: SquadRules): number {
  return team.maxSquadSize ?? rules.maxSquadSize;
}

/** Total squad size: bought players plus fixed members such as the playing captain. */
export function squadTotal(team: TeamFunds): number {
  return team.squadCount + (team.fixedMembers ?? 0);
}

export function isSquadFull(team: TeamFunds, rules: SquadRules): boolean {
  return squadTotal(team) >= effectiveMaxSquad(team, rules);
}

export function reservedFunds(team: TeamFunds, rules: SquadRules): number {
  if (!rules.reserveForMinSquad) return 0;
  const slotsAfterThisPurchase = Math.max(0, effectiveMinSquad(team, rules) - (squadTotal(team) + 1));
  return slotsAfterThisPurchase * rules.reservePerSlot;
}

/** Maximum amount this team may legally bid on the current player. */
export function maxLegalBid(team: TeamFunds, rules: SquadRules): number {
  if (isSquadFull(team, rules)) return 0;
  return Math.max(0, teamRemaining(team) - reservedFunds(team, rules));
}

export type BidBlockReason =
  | 'NO_LOT'
  | 'NOT_LIVE'
  | 'PAUSED'
  | 'RECOVERY'
  | 'EXPIRED'
  | 'ALREADY_LEADING'
  | 'SQUAD_FULL'
  | 'INSUFFICIENT_FUNDS'
  | 'NO_TEAM';

export const BID_BLOCK_MESSAGES: Record<BidBlockReason | 'OFFLINE' | 'SYNCING' | 'IN_FLIGHT', string> = {
  NO_LOT: 'Waiting for the next player',
  NOT_LIVE: 'Bidding is not open',
  PAUSED: 'Auction is paused',
  RECOVERY: 'Auction is paused for recovery review',
  EXPIRED: 'Time is up',
  ALREADY_LEADING: 'You are the highest bidder',
  SQUAD_FULL: 'Your squad is full',
  INSUFFICIENT_FUNDS: 'Not enough funds for the next bid',
  NO_TEAM: 'You are not assigned to a team in this auction',
  OFFLINE: 'Offline — reconnecting',
  SYNCING: 'Synchronising with the server',
  IN_FLIGHT: 'Submitting bid…',
};

export interface EligibilityInput {
  auctionStatus: string;
  recoveryRequired: boolean;
  lot: (LotPriceState & { status: string; leadingTeamId: string | null }) | null;
  team: (TeamFunds & { id: string }) | null;
  bidRules: BidRules;
  squadRules: SquadRules;
  /** Remaining milliseconds; when provided and <= 0, the lot is treated as expired. */
  remainingMs?: number | null;
}

export type Eligibility =
  | { ok: true; amount: number; maxBid: number }
  | { ok: false; reason: BidBlockReason; amount: number | null; maxBid: number };

export function bidEligibility(input: EligibilityInput): Eligibility {
  const maxBid = input.team ? maxLegalBid(input.team, input.squadRules) : 0;
  if (!input.team) return { ok: false, reason: 'NO_TEAM', amount: null, maxBid };
  if (!input.lot) return { ok: false, reason: 'NO_LOT', amount: null, maxBid };
  const amount = nextBidAmount(input.lot, input.bidRules);
  if (input.recoveryRequired) return { ok: false, reason: 'RECOVERY', amount, maxBid };
  if (input.auctionStatus === 'PAUSED' || input.lot.status === 'PAUSED')
    return { ok: false, reason: 'PAUSED', amount, maxBid };
  if (input.auctionStatus !== 'LIVE' || input.lot.status !== 'LIVE')
    return { ok: false, reason: 'NOT_LIVE', amount, maxBid };
  if (input.remainingMs !== undefined && input.remainingMs !== null && input.remainingMs <= 0)
    return { ok: false, reason: 'EXPIRED', amount, maxBid };
  if (input.lot.leadingTeamId === input.team.id) return { ok: false, reason: 'ALREADY_LEADING', amount, maxBid };
  if (isSquadFull(input.team, input.squadRules)) return { ok: false, reason: 'SQUAD_FULL', amount, maxBid };
  if (amount > maxBid) return { ok: false, reason: 'INSUFFICIENT_FUNDS', amount, maxBid };
  return { ok: true, amount, maxBid };
}

/** Anti-sniping: a valid bid with <= window seconds remaining resets remaining time to `resetSec`. */
export function antiSnipeDeadline(
  nowMs: number,
  deadlineMs: number,
  opts: { enabled: boolean; windowSec: number; resetSec: number },
): number {
  if (!opts.enabled) return deadlineMs;
  const remaining = deadlineMs - nowMs;
  if (remaining <= opts.windowSec * 1000) {
    return Math.max(deadlineMs, nowMs + opts.resetSec * 1000);
  }
  return deadlineMs;
}

export interface SetupWarning {
  level: 'error' | 'warning' | 'info';
  code: string;
  message: string;
}

export interface FeasibilityInput {
  teams: Array<TeamFunds & { name: string; hasCaptain: boolean }>;
  availablePlayers: number;
  minBasePrice: number;
  squadRules: SquadRules;
}

/** Setup warnings for infeasible budgets, squad targets or player counts. */
export function feasibilityWarnings(input: FeasibilityInput): SetupWarning[] {
  const out: SetupWarning[] = [];
  const { teams, squadRules } = input;
  if (teams.length < 2) out.push({ level: 'error', code: 'TEAMS', message: 'At least two teams are required.' });
  if (input.availablePlayers === 0)
    out.push({ level: 'error', code: 'PLAYERS', message: 'No available players are enrolled.' });
  // Slots that must/can be filled by auction purchases (the playing captain already fills one).
  const minSlots = teams.reduce((s, t) => s + Math.max(0, effectiveMinSquad(t, squadRules) - (t.fixedMembers ?? 0)), 0);
  const maxSlots = teams.reduce((s, t) => s + Math.max(0, effectiveMaxSquad(t, squadRules) - (t.fixedMembers ?? 0)), 0);
  if (minSlots > input.availablePlayers)
    out.push({
      level: 'warning',
      code: 'MIN_SQUAD_UNREACHABLE',
      message: `Teams need ${minSlots} players to reach minimum squads, but only ${input.availablePlayers} available players are enrolled.`,
    });
  if (input.availablePlayers > maxSlots && teams.length > 0)
    out.push({
      level: 'info',
      code: 'PLAYERS_EXCEED_SLOTS',
      message: `${input.availablePlayers - maxSlots} players cannot be bought even if every squad fills (${maxSlots} total slots).`,
    });
  for (const t of teams) {
    const need = Math.max(0, effectiveMinSquad(t, squadRules) - squadTotal(t)) * input.minBasePrice;
    if (need > teamRemaining(t))
      out.push({
        level: 'warning',
        code: 'BUDGET_BELOW_MINIMUM',
        message: `${t.name} cannot afford its minimum squad at base price (needs ${need}, has ${teamRemaining(t)}).`,
      });
    if (!t.hasCaptain)
      out.push({ level: 'warning', code: 'NO_CAPTAIN', message: `${t.name} has no captain assigned.` });
  }
  return out;
}
