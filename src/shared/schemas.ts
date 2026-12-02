/** Zod schemas for commands and settings, shared by server validation and client forms. */
import { z } from 'zod';

export const MAX_POINTS = 1_000_000_000;

export const points = z.number().int().min(0).max(MAX_POINTS);
export const positivePoints = z.number().int().min(1).max(MAX_POINTS);
const id = z.string().min(1).max(64);
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a #RRGGBB colour');
export const idempotencyKey = z
  .string()
  .min(8)
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/, 'Idempotency key may contain letters, digits, - and _');

export const bandSchema = z.object({ fromAmount: points, increment: positivePoints });

export const bidCommandSchema = z.object({
  type: z.literal('BID'),
  appearanceId: id,
  amount: positivePoints,
  expectedLotVersion: z.number().int().min(0),
});

const reason = z.string().trim().min(3, 'Please give a reason').max(500);

export const adminCommandSchema = z.discriminatedUnion('type', [
  /** countdownSec: optional countdown shown on every live screen before the teams appear. */
  z.object({ type: z.literal('AUCTION_START'), countdownSec: z.number().int().min(0).max(300).optional() }),
  z.object({ type: z.literal('AUCTION_PAUSE'), reason: z.string().trim().max(200).optional() }),
  z.object({ type: z.literal('AUCTION_RESUME') }),
  z.object({ type: z.literal('AUCTION_COMPLETE') }),
  /** Completed event back to paused, to correct teams, captains, budgets or sales; then end it again. */
  z.object({ type: z.literal('AUCTION_REOPEN'), reason }),
  z.object({ type: z.literal('LOT_SELECT'), appearanceId: id.nullable() }),
  z.object({ type: z.literal('LOT_START'), appearanceId: id }),
  z.object({
    type: z.literal('ADMIN_BID'),
    appearanceId: id,
    teamId: id,
    amount: positivePoints,
    expectedLotVersion: z.number().int().min(0),
  }),
  z.object({ type: z.literal('LOT_ADD_TIME'), appearanceId: id, seconds: z.number().int().min(1).max(600) }),
  z.object({ type: z.literal('LOT_CLOSE'), appearanceId: id, expectedLotVersion: z.number().int().min(0) }),
  z.object({ type: z.literal('LOT_MARK_UNSOLD'), appearanceId: id, expectedLotVersion: z.number().int().min(0) }),
  /** Mark sold: sell now to the chosen team at this price (recorded as the final bid if the team is not already leading at it). */
  z.object({
    type: z.literal('LOT_SELL'),
    appearanceId: id,
    teamId: id,
    amount: positivePoints,
    expectedLotVersion: z.number().int().min(0),
  }),
  z.object({
    type: z.literal('LOT_CANCEL'),
    appearanceId: id,
    reason,
    requeue: z.boolean().default(false),
  }),
  z.object({ type: z.literal('ADVANCE_NEXT') }),
  z.object({ type: z.literal('QUEUE_REORDER'), appearanceIds: z.array(id).min(1).max(5000) }),
  z.object({ type: z.literal('QUEUE_SHUFFLE') }),
  z.object({
    type: z.literal('ROUND_CREATE'),
    enrollmentIds: z.array(id).min(1).max(5000),
    name: z.string().trim().min(1).max(80).optional(),
    basePrices: z.record(z.string(), positivePoints).optional(),
  }),
  z.object({ type: z.literal('SALE_REVERSE'), saleId: id, reason, requeue: z.boolean().default(false) }),
  /** Assign an unsold (or not yet auctioned) player straight to a team at a price, without bidding. */
  z.object({ type: z.literal('PLAYER_ASSIGN'), enrollmentId: id, teamId: id, amount: positivePoints }),
  z.object({
    type: z.literal('TEAM_ADJUST_BUDGET'),
    teamId: id,
    delta: z.number().int().min(-MAX_POINTS).max(MAX_POINTS).refine((v) => v !== 0, 'Delta cannot be zero'),
    reason,
  }),
  z.object({ type: z.literal('MUSIC_CUE'), playing: z.boolean() }),
  /** Results reveal after the event ends: show slide `step` on live screens, or null to stop. */
  z.object({ type: z.literal('RESULTS_REVEAL'), step: z.number().int().min(0).max(1000).nullable() }),
]);

export type AdminCommand = z.infer<typeof adminCommandSchema>;
export type BidCommand = z.infer<typeof bidCommandSchema>;
export type AnyCommand = AdminCommand | BidCommand;

export const commandEnvelopeSchema = z.object({
  idempotencyKey,
  auctionId: id,
  /** Optional optimistic check against the auction version. */
  expectedVersion: z.number().int().min(0).optional(),
  command: z.union([bidCommandSchema, adminCommandSchema]),
});

export type CommandEnvelope = z.infer<typeof commandEnvelopeSchema>;

export const themeSchema = z.object({ primary: hexColor, accent: hexColor, highlight: hexColor });

export const displaySchema = z.object({
  layout: z.enum(['broadcast', 'compact']),
  showDepartment: z.boolean(),
  showProfile: z.boolean(),
  showBudgets: z.boolean(),
  showRosters: z.boolean(),
  showRecentBids: z.boolean(),
  showUpNext: z.boolean(),
  showCaptainNames: z.boolean(),
  showSalesTicker: z.boolean(),
  showFinalSquads: z.boolean(),
  backgroundDim: z.number().int().min(0).max(90),
});

export const audioSettingsSchema = z.object({
  masterVolume: z.number().int().min(0).max(100),
  musicVolume: z.number().int().min(0).max(100),
  effectsVolume: z.number().int().min(0).max(100),
  duckMusic: z.boolean(),
});

/** Cosmetic event settings: may change at any time, including during bidding. */
export const cosmeticSettingsSchema = z.object({
  name: z.string().trim().min(1).max(120),
  season: z.string().trim().max(60).nullable(),
  description: z.string().trim().max(2000).nullable(),
  eventDate: z.string().datetime({ offset: true }).nullable(),
  timezone: z.string().trim().min(1).max(64),
  companyName: z.string().trim().max(120).nullable(),
  sponsorText: z.string().trim().max(200).nullable(),
  theme: themeSchema,
  display: displaySchema,
  audio: audioSettingsSchema,
  currencyMode: z.enum(['POINTS', 'INR']),
  inrPerPoint: z.number().int().min(1).max(10_000_000),
  resultDisplaySec: z.number().int().min(0).max(120),
  advanceMode: z.enum(['MANUAL', 'AUTO']),
  /** Timer runs out: bidding closes and the lot waits for the auctioneer's decision (off: settle automatically). */
  holdAtTimerEnd: z.boolean(),
  /** Female players always come first in the queue. */
  femaleFirst: z.boolean(),
});

/** Financial / rule settings: only while not LIVE (DRAFT, READY or PAUSED), validated server-side. */
export const ruleSettingsSchema = z
  .object({
    defaultBasePrice: positivePoints,
    defaultTeamBudget: points,
    incrementMode: z.enum(['FIXED', 'BANDS']),
    fixedIncrement: positivePoints,
    incrementBands: z.array(bandSchema).max(20),
    allowJumpBids: z.boolean(),
    playerTimerSec: z.number().int().min(5).max(600),
    antiSnipeEnabled: z.boolean(),
    antiSnipeWindowSec: z.number().int().min(0).max(120),
    antiSnipeResetSec: z.number().int().min(1).max(300),
    minSquadSize: z.number().int().min(0).max(100),
    maxSquadSize: z.number().int().min(1).max(100),
    reserveForMinSquad: z.boolean(),
    captainInSquad: z.boolean(),
    shuffleOrder: z.boolean(),
    roleTargets: z.record(z.string(), z.number().int().min(0).max(100)),
  })
  .refine((v) => v.minSquadSize <= v.maxSquadSize, {
    message: 'Minimum squad size cannot exceed maximum',
    path: ['minSquadSize'],
  })
  .refine((v) => new Set(v.incrementBands.map((b) => b.fromAmount)).size === v.incrementBands.length, {
    message: 'Increment bands must have distinct starting amounts',
    path: ['incrementBands'],
  });

export const createAuctionSchema = z.object({
  name: z.string().trim().min(1).max(120),
  season: z.string().trim().max(60).optional(),
  description: z.string().trim().max(2000).optional(),
  eventDate: z.string().datetime({ offset: true }).optional(),
  duplicateFromId: z.string().optional(),
});

export const passwordSchema = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(200)
  .refine((p) => /[A-Za-z]/.test(p) && /[0-9]/.test(p), 'Use letters and at least one number');

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(120)
  .regex(/^[a-z0-9._@+-]+$/, 'Use lowercase letters, digits, @, dot, dash or underscore (an email address works)');

export const playerInputSchema = z.object({
  employeeId: z.string().trim().min(1).max(40),
  fullName: z.string().trim().min(1).max(120),
  department: z.string().trim().max(80).nullable().optional(),
  email: z.string().trim().email().max(200).nullable().optional().or(z.literal('').transform(() => null)),
  role: z.enum(['BATSMAN', 'BOWLER', 'ALL_ROUNDER', 'WICKETKEEPER']),
  battingStyle: z.string().trim().max(60).nullable().optional(),
  bowlingStyle: z.string().trim().max(60).nullable().optional(),
  profile: z.string().trim().max(600).nullable().optional(),
  availability: z.enum(['AVAILABLE', 'UNAVAILABLE', 'WITHDRAWN']).default('AVAILABLE'),
  /** Optional; female players can be put first in an event's queue. */
  gender: z.enum(['FEMALE', 'MALE']).nullable().optional(),
  defaultBasePrice: positivePoints.nullable().optional(),
  category: z.string().trim().max(40).nullable().optional(),
  privateNotes: z.string().trim().max(1000).nullable().optional(),
});

export type PlayerInput = z.infer<typeof playerInputSchema>;

export const teamInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  shortName: z.string().trim().min(1).max(6),
  primaryColor: hexColor,
  secondaryColor: hexColor,
  initialBudget: points.optional(),
  minSquadSize: z.number().int().min(0).max(100).nullable().optional(),
  maxSquadSize: z.number().int().min(1).max(100).nullable().optional(),
  captainUserId: z.string().nullable().optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
});
