/** Wire types shared by server and client. */
import type { IncrementBand, IncrementMode } from './rules';

export type UserRole = 'ADMIN' | 'CAPTAIN';
export type AuctionStatus = 'DRAFT' | 'READY' | 'LIVE' | 'PAUSED' | 'COMPLETED' | 'ARCHIVED';
export type AppearanceStatus = 'QUEUED' | 'LIVE' | 'PAUSED' | 'SOLD' | 'UNSOLD' | 'CANCELLED' | 'REVERSED';
export type EnrollmentStatus = 'PENDING' | 'ACTIVE' | 'SOLD' | 'UNSOLD' | 'UNAVAILABLE' | 'WITHDRAWN';
export type PlayerRole = 'BATSMAN' | 'BOWLER' | 'ALL_ROUNDER' | 'WICKETKEEPER';
export type Availability = 'AVAILABLE' | 'UNAVAILABLE' | 'WITHDRAWN';
export type Gender = 'FEMALE' | 'MALE';
export type CurrencyMode = 'POINTS' | 'INR';
export type AudioSlot = 'INTRO_MUSIC' | 'PLAYER_INTRO' | 'BID' | 'SOLD' | 'UNSOLD' | 'TICK' | 'CLICK';

export const AUDIO_SLOTS: AudioSlot[] = ['INTRO_MUSIC', 'PLAYER_INTRO', 'BID', 'SOLD', 'UNSOLD', 'TICK', 'CLICK'];
export const PLAYER_ROLES: PlayerRole[] = ['BATSMAN', 'BOWLER', 'ALL_ROUNDER', 'WICKETKEEPER'];

export const ROLE_LABELS: Record<PlayerRole, string> = {
  BATSMAN: 'Batsman',
  BOWLER: 'Bowler',
  ALL_ROUNDER: 'All-rounder',
  WICKETKEEPER: 'Wicketkeeper',
};

export interface Theme {
  primary: string;
  accent: string;
  highlight: string;
}

/** Fields the public projection may include. Hidden fields are never sent. */
export interface DisplaySettings {
  layout: 'broadcast' | 'compact';
  showDepartment: boolean;
  showProfile: boolean;
  showBudgets: boolean;
  showRosters: boolean;
  showRecentBids: boolean;
  showUpNext: boolean;
  showCaptainNames: boolean;
  showSalesTicker: boolean;
  showFinalSquads: boolean;
  /** How much to darken an uploaded background image (0–90 %) so text stays readable. */
  backgroundDim: number;
}

export interface AudioSettings {
  masterVolume: number;
  musicVolume: number;
  effectsVolume: number;
  duckMusic: boolean;
}

export interface AudioSlotState {
  slot: AudioSlot;
  url: string;
  isDefault: boolean;
  enabled: boolean;
  volume: number;
}

export interface PublicTeam {
  id: string;
  name: string;
  shortName: string;
  primaryColor: string;
  secondaryColor: string;
  logoUrl: string | null;
  captainName: string | null;
  initialBudget: number | null;
  budgetTotal: number | null;
  spent: number | null;
  remaining: number | null;
  /** Total squad including the playing captain when counted. */
  squadCount: number;
  /** True when the team's captain is counted as one squad member. */
  captainCounted: boolean;
  minSquadSize: number;
  maxSquadSize: number;
  maxBid: number | null;
  /** Current leading bid on the active lot (a commitment, not yet deducted). */
  commitment: number;
}

export interface LotBid {
  teamId: string;
  amount: number;
  at: string;
  sequence: number;
}

export interface PublicLot {
  appearanceId: string;
  playerName: string;
  role: PlayerRole;
  department: string | null;
  profile: string | null;
  battingStyle: string | null;
  bowlingStyle: string | null;
  category: string | null;
  photoUrl: string | null;
  status: AppearanceStatus;
  basePrice: number;
  highestAmount: number | null;
  leadingTeamId: string | null;
  nextBidAmount: number;
  bidCount: number;
  lotVersion: number;
  deadlineAt: string | null;
  /** Remaining ms computed by the database clock at snapshot time (or frozen value when paused). */
  remainingMs: number | null;
  roundNumber: number;
  recentBids: LotBid[];
}

export interface LotResult {
  appearanceId: string;
  playerName: string;
  role: PlayerRole;
  photoUrl: string | null;
  outcome: 'SOLD' | 'UNSOLD' | 'CANCELLED';
  teamId: string | null;
  amount: number | null;
  at: string;
  showUntil: string | null;
}

export interface SaleTickerItem {
  playerName: string;
  teamId: string;
  amount: number;
  at: string;
}

export interface Progress {
  total: number;
  sold: number;
  unsold: number;
  pending: number;
  live: number;
}

export interface LiveSnapshot {
  auctionId: string;
  version: number;
  rostersVersion: number;
  serverNow: string;
  audience: 'public' | 'captain' | 'admin';
  auction: {
    name: string;
    season: string | null;
    productName: string;
    companyName: string;
    companyLogoUrl: string | null;
    backgroundUrl: string | null;
    sponsorText: string | null;
    status: AuctionStatus;
    theme: Theme;
    timezone: string;
    currencyMode: CurrencyMode;
    inrPerPoint: number;
    currentRound: number;
    recoveryRequired: boolean;
    pauseReason: string | null;
    musicPlaying: boolean;
    musicChangedAt: string | null;
    /** Start countdown still to run (ms, at serverNow); null when none is running. */
    countdownMs: number | null;
  };
  rules: {
    incrementMode: IncrementMode;
    fixedIncrement: number;
    incrementBands: IncrementBand[];
    allowJumpBids: boolean;
    antiSnipeEnabled: boolean;
    antiSnipeWindowSec: number;
    antiSnipeResetSec: number;
    playerTimerSec: number;
    minSquadSize: number;
    maxSquadSize: number;
    reserveForMinSquad: boolean;
    reservePerSlot: number;
    advanceMode: 'MANUAL' | 'AUTO';
    /** When the timer runs out, bidding closes and the lot waits for the auctioneer (no automatic sale or unsold). */
    holdAtTimerEnd: boolean;
  };
  lot: PublicLot | null;
  onDeck: { appearanceId: string; playerName: string; role: PlayerRole; photoUrl: string | null; basePrice: number } | null;
  lastResult: LotResult | null;
  teams: PublicTeam[];
  progress: Progress;
  recentSales: SaleTickerItem[];
  display: DisplaySettings;
  audio: AudioSettings & { slots: AudioSlotState[] };
  /** Results reveal after the event ends: only the slide currently shown (never the ones still to come). */
  reveal: RevealState | null;
}

// ---------------------------------------------------------------------------
// Results reveal (after the event ends; the admin steps through the slides)
// ---------------------------------------------------------------------------

export interface RevealPlayer {
  name: string;
  role: PlayerRole | null;
  photoUrl: string | null;
}

export interface RevealTeam {
  teamId: string;
  /** 1 = most valuable squad. Teams with equal squad value share a rank. */
  rank: number;
  /** Total paid for bought players (non-reversed sales). */
  squadValue: number;
  /** Squad size including a playing captain. */
  squadCount: number;
  /** Budget left; null when budgets are hidden from the audience. */
  remaining: number | null;
  topBuy: { playerName: string; amount: number } | null;
  players: Array<{ name: string; role: PlayerRole | null; amount: number; isCaptain: boolean }>;
}

export type RevealSlide =
  | { kind: 'INTRO'; playersSold: number; unsold: number; totalSpent: number; teamCount: number; highestSale: number | null }
  | { kind: 'BIDDING_WAR'; player: RevealPlayer; teamId: string; amount: number; bidCount: number; basePrice: number }
  | { kind: 'TOP_BUY'; player: RevealPlayer; teamId: string; amount: number; basePrice: number }
  | { kind: 'TEAM'; teamCount: number; team: RevealTeam }
  | { kind: 'STANDINGS'; teams: RevealTeam[] };

export type RevealKind = RevealSlide['kind'];

export interface RevealState {
  step: number;
  total: number;
  slide: RevealSlide;
}

/** Admin-only list of every slide (with spoilers) for the reveal controls. */
export interface RevealOutlineItem {
  step: number;
  kind: RevealKind;
  label: string;
}

export interface RosterPlayer {
  name: string;
  /** null for the playing captain (not an auctioned player). */
  role: PlayerRole | null;
  isCaptain?: boolean;
  department: string | null;
  photoUrl: string | null;
  amount: number;
  acquiredAt: string;
  employeeId?: string;
}

export interface TeamRoster {
  teamId: string;
  players: RosterPlayer[];
}

export interface RostersPayload {
  auctionId: string;
  rostersVersion: number;
  rosters: TeamRoster[];
}

export interface QueueItem {
  appearanceId: string;
  playerId: string;
  playerName: string;
  employeeId: string;
  role: PlayerRole;
  department: string | null;
  basePrice: number;
  roundNumber: number;
  queuePosition: number;
  status: AppearanceStatus;
  photoUrl: string | null;
  /** Female player (admin queue only): shown with a badge when female players go first. */
  female: boolean;
}

export interface AdminLotBid extends LotBid {
  id: string;
  teamName: string;
  captainName: string;
  /** Recorded by an administrator for a bid called out in the room. */
  enteredByAdmin: boolean;
}

export interface ConnectionInfo {
  audienceCount: number;
  adminCount: number;
  captains: Array<{ userId: string; displayName: string; teamId: string; teamName: string; connected: boolean }>;
}

export interface AdminSnapshot extends LiveSnapshot {
  audience: 'admin';
  queue: QueueItem[];
  /** Event setting: female players always first in the queue. */
  femaleFirst: boolean;
  lotBids: AdminLotBid[];
  connections: ConnectionInfo;
  recoveryAt: string | null;
  recoveryReason: string | null;
  completedSales: Array<{ saleId: string; playerName: string; teamName: string; amount: number; at: string; reversed: boolean }>;
  /** Every reveal slide in order (empty until the event is completed). */
  revealOutline: RevealOutlineItem[];
}

export type AuctionEventType =
  | 'AUCTION_UPDATED'
  | 'AUCTION_STATUS'
  | 'LOT_ON_DECK'
  | 'LOT_STARTED'
  | 'BID_ACCEPTED'
  | 'TIMER_CHANGED'
  | 'LOT_SOLD'
  | 'PLAYER_ASSIGNED'
  | 'LOT_UNSOLD'
  | 'LOT_CANCELLED'
  | 'QUEUE_CHANGED'
  | 'ROUND_CREATED'
  | 'TEAM_UPDATED'
  | 'BUDGET_ADJUSTED'
  | 'SALE_REVERSED'
  | 'MUSIC_CUE'
  | 'RECOVERY_PAUSE'
  | 'AUDIO_UPDATED'
  | 'RESULTS_REVEAL';

export interface AuctionEventMessage<S extends LiveSnapshot = LiveSnapshot> {
  auctionId: string;
  eventId: number;
  version: number;
  type: AuctionEventType;
  data: Record<string, unknown>;
  createdAt: string;
  snapshot: S;
}

export type ErrorCode =
  | 'UNAUTHENTICATED'
  | 'PASSWORD_CHANGE_REQUIRED'
  | 'FORBIDDEN'
  | 'CSRF'
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INVALID_STATE'
  | 'STALE'
  | 'BID_REJECTED'
  | 'IDEMPOTENCY_MISMATCH'
  | 'RATE_LIMITED'
  | 'PIN_REQUIRED'
  | 'EMAIL_FAILED'
  | 'INTERNAL';

export type BidRejectReason =
  | 'WRONG_LOT'
  | 'LOT_NOT_LIVE'
  | 'AUCTION_PAUSED'
  | 'RECOVERY'
  | 'EXPIRED'
  | 'STALE_AMOUNT'
  | 'INVALID_AMOUNT'
  | 'STALE_VERSION'
  | 'ALREADY_LEADING'
  | 'SQUAD_FULL'
  | 'INSUFFICIENT_FUNDS'
  | 'NOT_CAPTAIN'
  | 'PLAYER_UNAVAILABLE';

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    reason?: string;
    details?: unknown;
    requestId?: string;
  };
}

export interface CommandResult {
  ok: boolean;
  version: number;
  result?: Record<string, unknown>;
  error?: { code: ErrorCode; message: string; reason?: string };
  replayed?: boolean;
}

export interface SessionUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  mustChangePassword: boolean;
}

export interface MeResponse {
  user: SessionUser;
  csrfToken: string;
  captainTeams: Array<{ auctionId: string; auctionName: string; auctionStatus: AuctionStatus; teamId: string; teamName: string }>;
}

export const DEFAULT_DISPLAY: DisplaySettings = {
  layout: 'broadcast',
  showDepartment: true,
  showProfile: true,
  showBudgets: true,
  showRosters: true,
  showRecentBids: true,
  showUpNext: true,
  showCaptainNames: true,
  showSalesTicker: true,
  showFinalSquads: true,
  backgroundDim: 60,
};

export const DEFAULT_AUDIO: AudioSettings = {
  masterVolume: 80,
  musicVolume: 55,
  effectsVolume: 85,
  duckMusic: true,
};

export const DEFAULT_THEME: Theme = {
  primary: '#0a1931',
  accent: '#10b981',
  highlight: '#f5c542',
};
