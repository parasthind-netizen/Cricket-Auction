/**
 * Startup recovery barrier and heartbeats shared by the API and the worker.
 *
 * Policy (documented in docs/OPERATIONS.md):
 *  1. Each process registers a ServiceInstance row on startup, under a global
 *     advisory lock. If an earlier instance of the same service is still marked
 *     STARTING/RUNNING, it died without a clean shutdown: every LIVE auction is
 *     put into a *recovery pause* (lot frozen, leader preserved) BEFORE this
 *     process accepts bids (API) or processes deadlines (worker).
 *  2. A graceful stop also recovery-pauses LIVE auctions, because the remaining
 *     process cannot complete the event alone.
 *  3. Each process watches the other's heartbeat. A stale peer heartbeat
 *     recovery-pauses LIVE auctions.
 *  4. The worker settles a due lot only when the API heartbeat was fresh at the
 *     deadline, so a player is never sold for an interval in which captains
 *     could not bid.
 *  5. Only an admin clears a recovery pause, by resuming (fresh deadline of at
 *     least RECOVERY_MIN_RESUME_SEC) or settling after review.
 */
import os from 'node:os';
import type { Tx } from '../db';
import { writeAudit } from './audit';
import { pauseAuctionInTx } from './commands';
import { SYSTEM_ACTOR, type Ctx } from './context';
import { dbNow } from './tx';

export type ServiceName = 'api' | 'worker';

async function advisoryLock(tx: Tx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('techsara-recovery-barrier'))`;
}

/** Recovery-pause every LIVE auction. Caller holds the advisory lock. */
export async function recoveryPauseAllInTx(tx: Tx, reason: string): Promise<string[]> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Auction" WHERE status = 'LIVE' ORDER BY id FOR UPDATE`;
  const paused: string[] = [];
  for (const { id } of rows) {
    const auction = await tx.auction.findUniqueOrThrow({ where: { id } });
    if (auction.status !== 'LIVE') continue;
    await pauseAuctionInTx(tx, auction, SYSTEM_ACTOR, { reason, recovery: true });
    await writeAudit(tx, SYSTEM_ACTOR, { action: 'auction.recoveryPause', auctionId: id, reason });
    paused.push(id);
  }
  return paused;
}

export interface RegisterResult {
  crashedInstances: number;
  pausedAuctions: string[];
  startedAt: Date;
}

export async function registerInstance(ctx: Ctx, service: ServiceName, instanceId: string): Promise<RegisterResult> {
  return ctx.db.$transaction(
    async (tx) => {
      await advisoryLock(tx);
      const now = await dbNow(tx);
      const stale = await tx.serviceInstance.findMany({
        where: { service, status: { in: ['STARTING', 'RUNNING'] }, id: { not: instanceId } },
      });
      let pausedAuctions: string[] = [];
      if (stale.length > 0) {
        await tx.serviceInstance.updateMany({
          where: { id: { in: stale.map((s) => s.id) } },
          data: { status: 'CRASHED', stoppedAt: now },
        });
        pausedAuctions = await recoveryPauseAllInTx(tx, `The ${service} restarted after an unexpected stop. Review before resuming.`);
      }
      await tx.serviceInstance.create({
        data: {
          id: instanceId,
          service,
          status: 'STARTING',
          hostname: os.hostname(),
          pid: process.pid,
          appVersion: ctx.config.appVersion,
          startedAt: now,
          lastBeatAt: now,
        },
      });
      return { crashedInstances: stale.length, pausedAuctions, startedAt: now };
    },
    { timeout: 30_000, maxWait: 15_000 },
  );
}

export async function markRunning(ctx: Ctx, instanceId: string) {
  await ctx.db.$executeRaw`UPDATE "ServiceInstance" SET status = 'RUNNING', "lastBeatAt" = clock_timestamp() WHERE id = ${instanceId}`;
}

export async function heartbeat(ctx: Ctx, instanceId: string) {
  await ctx.db.$executeRaw`UPDATE "ServiceInstance" SET "lastBeatAt" = clock_timestamp() WHERE id = ${instanceId} AND status IN ('STARTING','RUNNING')`;
}

/** Graceful stop: recovery-pause live auctions, then mark this instance STOPPED. */
export async function markStopped(ctx: Ctx, service: ServiceName, instanceId: string) {
  await ctx.db.$transaction(async (tx) => {
    await advisoryLock(tx);
    await recoveryPauseAllInTx(tx, `The ${service} was stopped for maintenance. Review before resuming.`);
    await tx.$executeRaw`UPDATE "ServiceInstance" SET status = 'STOPPED', "stoppedAt" = clock_timestamp() WHERE id = ${instanceId}`;
  });
}

export interface PeerHealth {
  healthy: boolean;
  lastBeatAt: Date | null;
  instanceId: string | null;
  ageMs: number | null;
}

export async function peerHealth(ctx: Ctx, peer: ServiceName): Promise<PeerHealth> {
  const latest = await ctx.db.serviceInstance.findFirst({
    where: { service: peer, status: { in: ['STARTING', 'RUNNING'] } },
    orderBy: { lastBeatAt: 'desc' },
  });
  const rows = await ctx.db.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
  const now = new Date(rows[0]!.now);
  if (!latest) return { healthy: false, lastBeatAt: null, instanceId: null, ageMs: null };
  const ageMs = now.getTime() - latest.lastBeatAt.getTime();
  return { healthy: ageMs < ctx.config.heartbeatStaleMs, lastBeatAt: latest.lastBeatAt, instanceId: latest.id, ageMs };
}

/**
 * Watchdog: if the peer heartbeat is stale (after our own start-up grace
 * period), recovery-pause LIVE auctions. Returns the paused auction ids.
 */
export async function watchPeer(ctx: Ctx, peer: ServiceName, selfStartedAt: Date): Promise<string[]> {
  const health = await peerHealth(ctx, peer);
  if (health.healthy) return [];
  if (Date.now() - selfStartedAt.getTime() < ctx.config.heartbeatStaleMs * 2) return [];
  const live = await ctx.db.auction.count({ where: { status: 'LIVE' } });
  if (live === 0) return [];
  return ctx.db.$transaction(async (tx) => {
    await advisoryLock(tx);
    const reason =
      peer === 'worker'
        ? 'The deadline worker is not responding. Bidding was paused so no lot closes unattended.'
        : 'The API server is not responding. Bidding was paused so captains are not locked out.';
    return recoveryPauseAllInTx(tx, reason);
  });
}

/** Rule 4: was the API alive up to (about) this deadline? */
export async function apiAliveAtDeadline(ctx: Ctx, deadlineAt: Date): Promise<boolean> {
  const health = await peerHealth(ctx, 'api');
  if (!health.healthy || !health.lastBeatAt) return false;
  return health.lastBeatAt.getTime() >= deadlineAt.getTime() - ctx.config.heartbeatMs * 1.5;
}
