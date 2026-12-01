import crypto from 'node:crypto';
import { inject } from 'vitest';
import { loadConfig } from '../../src/server/config';
import { createDb } from '../../src/server/db';
import { executeCommand } from '../../src/server/domain/commands';
import type { Actor, Ctx } from '../../src/server/domain/context';
import { createLogger } from '../../src/server/logger';
import { activateAuction, createAuction, updateCosmeticSettings, updateRuleSettings } from '../../src/server/services/auctions';
import { enrollPlayers } from '../../src/server/services/enrollment';
import { createTeam } from '../../src/server/services/teams';
import { createUser } from '../../src/server/services/users';
import type { AnyCommand } from '../../src/shared/schemas';

export function testConfig(overrides: Record<string, string> = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: inject('databaseUrl'),
    LOG_LEVEL: 'silent',
    APP_BASE_URL: 'http://localhost:5173',
    UPLOAD_DIR: '.data/test-uploads',
    SERVE_CLIENT: 'false',
    HEARTBEAT_MS: '200',
    HEARTBEAT_STALE_MS: '1000',
    ...overrides,
  } as NodeJS.ProcessEnv);
}

export function createTestCtx(overrides: Record<string, string> = {}): Ctx & { close: () => Promise<void> } {
  const config = testConfig(overrides);
  const { db, pool } = createDb(config.databaseUrl, 30);
  const log = createLogger('silent', 'test');
  return {
    db,
    log,
    config,
    close: async () => {
      await db.$disconnect();
      await pool.end().catch(() => {});
    },
  };
}

export async function resetDb(ctx: Ctx) {
  const tables = await ctx.db.$queryRaw<Array<{ tablename: string }>>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const list = tables.map((t) => `"${t.tablename}"`).join(', ');
  await ctx.db.$executeRawUnsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
}

export const key = () => crypto.randomUUID().replace(/-/g, '');

export function actorOf(user: { id: string; username: string; role: string }): Actor {
  return { userId: user.id, role: user.role as Actor['role'], label: user.username };
}

export async function run(ctx: Ctx, actor: Actor, auctionId: string, command: AnyCommand, extra: { idempotencyKey?: string; expectedVersion?: number } = {}) {
  return executeCommand(ctx, actor, { idempotencyKey: extra.idempotencyKey ?? key(), auctionId, expectedVersion: extra.expectedVersion, command });
}

export interface Fixture {
  auctionId: string;
  admin: Actor;
  captains: Actor[];
  teamIds: string[];
  playerIds: string[];
}

let counter = 0;

export async function seedAuction(
  ctx: Ctx,
  opts: {
    teams?: number;
    players?: number;
    budget?: number;
    rules?: Record<string, unknown>;
    cosmetic?: Record<string, unknown>;
    start?: boolean;
    adminActor?: Actor;
  } = {},
): Promise<Fixture> {
  const n = ++counter;
  const tag = `${n}${crypto.randomBytes(2).toString('hex')}`;
  const admin =
    opts.adminActor ??
    actorOf((await createUser(ctx, { userId: null, role: 'SYSTEM', label: 'test' }, { username: `admin${tag}`, displayName: 'Admin', role: 'ADMIN', password: 'adminpass123' }, { mustChange: false })).user);
  const auction = await createAuction(ctx, admin, { name: `Test Auction ${tag}` });
  if (opts.rules) await updateRuleSettings(ctx, admin, auction.id, opts.rules);
  // Most tests cover automatic settlement at timer end; tests of "wait for the auctioneer" opt in.
  await updateCosmeticSettings(ctx, admin, auction.id, { holdAtTimerEnd: false, ...opts.cosmetic });
  const captains: Actor[] = [];
  const teamIds: string[] = [];
  for (let i = 0; i < (opts.teams ?? 3); i++) {
    const { user } = await createUser(ctx, admin, { username: `cap${tag}-${i}`, email: `cap${tag}-${i}@example.test`, displayName: `Captain ${i + 1}`, role: 'CAPTAIN' }, { mustChange: false });
    captains.push(actorOf(user));
    const team = await createTeam(ctx, admin, auction.id, {
      name: `Team ${i + 1}`,
      shortName: `T${i + 1}`,
      primaryColor: '#123456',
      secondaryColor: '#abcdef',
      initialBudget: opts.budget ?? 10_000,
      captainUserId: user.id,
    });
    teamIds.push(team.id);
  }
  const playerIds: string[] = [];
  for (let i = 0; i < (opts.players ?? 6); i++) {
    const p = await ctx.db.player.create({
      data: {
        employeeId: `EMP-${tag}-${i}`,
        fullName: `Player ${tag} ${i + 1}`,
        department: 'Engineering',
        email: `player${i}@example.test`,
        privateNotes: 'secret note',
        role: (['BATSMAN', 'BOWLER', 'ALL_ROUNDER', 'WICKETKEEPER'] as const)[i % 4],
      },
    });
    playerIds.push(p.id);
  }
  await enrollPlayers(ctx, admin, auction.id, playerIds);
  if (opts.start !== false) {
    await activateAuction(ctx, admin, auction.id);
    const r = await run(ctx, admin, auction.id, { type: 'AUCTION_START' });
    if (!r.ok) throw new Error(`start failed: ${JSON.stringify(r)}`);
  }
  return { auctionId: auction.id, admin, captains, teamIds, playerIds };
}

export async function queued(ctx: Ctx, auctionId: string) {
  return ctx.db.appearance.findMany({ where: { auctionId, status: 'QUEUED' }, orderBy: { queuePosition: 'asc' } });
}

/** Start the next queued lot and return its id. */
export async function startNext(ctx: Ctx, f: Fixture): Promise<string> {
  const [first] = await queued(ctx, f.auctionId);
  if (!first) throw new Error('queue empty');
  const r = await run(ctx, f.admin, f.auctionId, { type: 'LOT_START', appearanceId: first.id });
  if (!r.ok) throw new Error(`lot start failed: ${JSON.stringify(r)}`);
  return first.id;
}

export async function lotState(ctx: Ctx, appearanceId: string) {
  return ctx.db.appearance.findUniqueOrThrow({ where: { id: appearanceId } });
}

/** Place the next legal bid for a captain using fresh lot state. */
export async function bidNext(ctx: Ctx, f: Fixture, captain: Actor, appearanceId: string, opts: { amount?: number; idempotencyKey?: string } = {}) {
  const lot = await lotState(ctx, appearanceId);
  const auction = await ctx.db.auction.findUniqueOrThrow({ where: { id: f.auctionId } });
  const amount = opts.amount ?? (lot.highestAmount === null ? lot.basePrice : lot.highestAmount + auction.fixedIncrement);
  return run(ctx, captain, f.auctionId, { type: 'BID', appearanceId, amount, expectedLotVersion: lot.version }, { idempotencyKey: opts.idempotencyKey });
}

/** Force a LIVE lot's deadline into the past (simulates time passing). */
export async function expireLot(ctx: Ctx, appearanceId: string, msAgo = 100) {
  await ctx.db.$executeRaw`UPDATE "Appearance" SET "deadlineAt" = clock_timestamp() - (${msAgo} * interval '1 millisecond') WHERE id = ${appearanceId}`;
  await ctx.db.$executeRaw`UPDATE "Job" SET "runAt" = clock_timestamp() - interval '1 second' WHERE "appearanceId" = ${appearanceId} AND status = 'PENDING'`;
}

/** Register a fresh API heartbeat so the worker's liveness guard passes. */
export async function freshApiHeartbeat(ctx: Ctx, id = 'test-api') {
  await ctx.db.$executeRaw`
    INSERT INTO "ServiceInstance" (id, service, status, hostname, pid, "appVersion", "startedAt", "lastBeatAt")
    VALUES (${id}, 'api', 'RUNNING', 'test', 1, 'test', clock_timestamp(), clock_timestamp() + interval '10 seconds')
    ON CONFLICT (id) DO UPDATE SET "lastBeatAt" = clock_timestamp() + interval '10 seconds', status = 'RUNNING'`;
}
