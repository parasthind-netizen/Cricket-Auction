/**
 * Database-backed job queue processed by the worker. Claiming uses
 * FOR UPDATE SKIP LOCKED; stuck RUNNING jobs are reclaimed; failures retry
 * with bounded attempts. Settlement jobs carry the lot's deadlineVersion, so a
 * job for an older deadline (after an extension, pause or player change) is a
 * harmless no-op.
 */
import { SYSTEM_ACTOR, type Ctx } from './context';
import { readAuction, startLotInTx } from './commands';
import { settleLot } from './lots';
import { apiAliveAtDeadline } from './recovery';
import { dbNow, lockAppearanceRow, withAuctionTx } from './tx';

export interface ClaimedJob {
  id: string;
  type: string;
  auctionId: string | null;
  appearanceId: string | null;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
}

type JobOutcome =
  | { status: 'DONE'; result: string }
  | { status: 'SKIPPED'; result: string }
  | { status: 'RETRY'; result: string; runAt: Date };

export async function claimDueJobs(ctx: Ctx, workerId: string, limit = 10): Promise<ClaimedJob[]> {
  await ctx.db.$executeRaw`
    UPDATE "Job" SET status = 'PENDING', "lockedBy" = NULL
    WHERE status = 'RUNNING' AND "lockedAt" < clock_timestamp() - interval '30 seconds'`;
  const rows = await ctx.db.$queryRaw<Array<ClaimedJob & { payload: unknown }>>`
    UPDATE "Job" SET status = 'RUNNING', "lockedBy" = ${workerId}, "lockedAt" = clock_timestamp(), attempts = attempts + 1
    WHERE id IN (
      SELECT id FROM "Job"
      WHERE status = 'PENDING' AND "runAt" <= clock_timestamp()
      ORDER BY "runAt" ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, type, "auctionId", "appearanceId", payload, attempts, "maxAttempts"`;
  return rows.map((r) => ({
    ...r,
    payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : ((r.payload ?? {}) as Record<string, unknown>),
  }));
}

/** Defensive sweep: make sure every overdue LIVE lot has a settlement job. */
export async function ensureOverdueJobs(ctx: Ctx): Promise<number> {
  return ctx.db.$executeRaw`
    INSERT INTO "Job" (id, type, "auctionId", "appearanceId", "dedupeKey", payload, "runAt", status, attempts, "maxAttempts", "createdAt")
    SELECT gen_random_uuid()::text, 'SETTLE_LOT', a."auctionId", a.id,
           'settle:' || a.id || ':' || a."deadlineVersion",
           jsonb_build_object('deadlineVersion', a."deadlineVersion"),
           a."deadlineAt", 'PENDING', 0, 5, clock_timestamp()
    FROM "Appearance" a
    WHERE a.status = 'LIVE' AND a."deadlineAt" <= clock_timestamp() - interval '500 milliseconds'
    ON CONFLICT ("dedupeKey") DO NOTHING`;
}

export interface RunOptions {
  /** Require a fresh API heartbeat at the deadline before selling (production default). */
  requireApiHeartbeat: boolean;
}

async function runSettle(ctx: Ctx, job: ClaimedJob, opts: RunOptions): Promise<JobOutcome> {
  if (!job.auctionId || !job.appearanceId) return { status: 'SKIPPED', result: 'malformed job' };
  const expectedDeadlineVersion = Number(job.payload.deadlineVersion);
  return withAuctionTx(ctx, job.auctionId, async (tx) => {
    const auction = await readAuction(tx, job.auctionId!);
    if (auction.status !== 'LIVE') return { status: 'SKIPPED', result: `auction ${auction.status}` };
    if (auction.recoveryRequired) return { status: 'SKIPPED', result: 'recovery pause' };
    if (auction.activeAppearanceId !== job.appearanceId) return { status: 'SKIPPED', result: 'not the active lot' };
    await lockAppearanceRow(tx, job.appearanceId!);
    const lot = await tx.appearance.findUniqueOrThrow({ where: { id: job.appearanceId! } });
    if (lot.status !== 'LIVE' || !lot.deadlineAt) return { status: 'SKIPPED', result: `lot ${lot.status}` };
    if (lot.deadlineVersion !== expectedDeadlineVersion) {
      return { status: 'SKIPPED', result: `stale deadline v${expectedDeadlineVersion} (current v${lot.deadlineVersion})` };
    }
    const now = await dbNow(tx);
    if (lot.deadlineAt.getTime() > now.getTime()) {
      return { status: 'RETRY', result: 'not yet due', runAt: lot.deadlineAt };
    }
    // The event waits for the auctioneer: bids are already refused after the deadline, and
    // the lot stays open until the admin sells it (to the leader or any team) or marks it unsold.
    if (auction.holdAtTimerEnd) return { status: 'DONE', result: 'time up: waiting for the auctioneer' };
    if (opts.requireApiHeartbeat && !(await apiAliveAtDeadline(ctx, lot.deadlineAt))) {
      return { status: 'RETRY', result: 'waiting for API heartbeat', runAt: new Date(now.getTime() + 250) };
    }
    const outcome = await settleLot(tx, auction, lot.id, 'TIMER', SYSTEM_ACTOR);
    return { status: 'DONE', result: `${outcome.outcome}${outcome.amount ? ` ${outcome.amount}` : ''}` };
  });
}

async function runAutoAdvance(ctx: Ctx, job: ClaimedJob): Promise<JobOutcome> {
  if (!job.auctionId) return { status: 'SKIPPED', result: 'malformed job' };
  return withAuctionTx(ctx, job.auctionId, async (tx) => {
    const auction = await readAuction(tx, job.auctionId!);
    if (auction.status !== 'LIVE' || auction.recoveryRequired) return { status: 'SKIPPED', result: `auction ${auction.status}` };
    if (auction.advanceMode !== 'AUTO') return { status: 'SKIPPED', result: 'manual advance mode' };
    if (auction.activeAppearanceId) return { status: 'SKIPPED', result: 'a lot is already active' };
    if (auction.lastResultAppearanceId !== job.payload.afterAppearanceId) return { status: 'SKIPPED', result: 'already advanced' };
    const now = await dbNow(tx);
    if (auction.resultUntil && auction.resultUntil.getTime() > now.getTime()) {
      return { status: 'RETRY', result: 'result still showing', runAt: auction.resultUntil };
    }
    let nextId: string | null = null;
    if (auction.onDeckAppearanceId) {
      const onDeck = await tx.appearance.findUnique({ where: { id: auction.onDeckAppearanceId } });
      if (onDeck?.status === 'QUEUED') nextId = onDeck.id;
    }
    if (!nextId) {
      const next = await tx.appearance.findFirst({
        where: { auctionId: auction.id, status: 'QUEUED' },
        orderBy: [{ queuePosition: 'asc' }, { createdAt: 'asc' }],
      });
      nextId = next?.id ?? null;
    }
    if (!nextId) return { status: 'SKIPPED', result: 'queue empty' };
    await startLotInTx(tx, ctx, auction, SYSTEM_ACTOR, nextId);
    return { status: 'DONE', result: `started ${nextId}` };
  });
}

export async function runJob(ctx: Ctx, job: ClaimedJob, opts: RunOptions): Promise<JobOutcome> {
  switch (job.type) {
    case 'SETTLE_LOT':
      return runSettle(ctx, job, opts);
    case 'AUTO_ADVANCE':
      return runAutoAdvance(ctx, job);
    default:
      return { status: 'SKIPPED', result: `unknown job type ${job.type}` };
  }
}

export async function processJob(ctx: Ctx, job: ClaimedJob, opts: RunOptions): Promise<JobOutcome | { status: 'FAILED' | 'RETRY_ERROR'; result: string }> {
  try {
    const outcome = await runJob(ctx, job, opts);
    if (outcome.status === 'RETRY') {
      // Waiting is not a failed attempt.
      await ctx.db.job.update({
        where: { id: job.id },
        data: { status: 'PENDING', runAt: outcome.runAt, attempts: { decrement: 1 }, lockedBy: null, result: outcome.result },
      });
    } else {
      await ctx.db.job.update({
        where: { id: job.id },
        data: { status: outcome.status, result: outcome.result, finishedAt: new Date(), lockedBy: null },
      });
    }
    return outcome;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const exhausted = job.attempts >= job.maxAttempts;
    await ctx.db.job.update({
      where: { id: job.id },
      data: exhausted
        ? { status: 'FAILED', lastError: message.slice(0, 1000), finishedAt: new Date(), lockedBy: null }
        : { status: 'PENDING', lastError: message.slice(0, 1000), runAt: new Date(Date.now() + 500 * 2 ** job.attempts), lockedBy: null },
    });
    ctx.log.error({ err, jobId: job.id, type: job.type, attempts: job.attempts }, 'job failed');
    return { status: exhausted ? 'FAILED' : 'RETRY_ERROR', result: message };
  }
}

/** Process all currently due jobs once. Used by the worker loop and by tests. */
export async function processDueJobs(ctx: Ctx, workerId: string, opts: RunOptions): Promise<number> {
  let total = 0;
  for (let i = 0; i < 20; i++) {
    const jobs = await claimDueJobs(ctx, workerId, 10);
    if (jobs.length === 0) break;
    for (const job of jobs) {
      await processJob(ctx, job, opts);
      total++;
    }
  }
  return total;
}

/** Housekeeping: prune finished jobs, idempotency records and expired sessions. */
export async function housekeeping(ctx: Ctx) {
  await ctx.db.$executeRaw`DELETE FROM "Job" WHERE status IN ('DONE','SKIPPED') AND "finishedAt" < clock_timestamp() - interval '7 days'`;
  await ctx.db.$executeRaw`DELETE FROM "IdempotencyRecord" WHERE "createdAt" < clock_timestamp() - interval '3 days'`;
  await ctx.db.$executeRaw`DELETE FROM "Session" WHERE "expiresAt" < clock_timestamp() - interval '1 day'`;
  await ctx.db.$executeRaw`DELETE FROM "AudienceSession" WHERE "expiresAt" < clock_timestamp() - interval '1 day'`;
  await ctx.db.$executeRaw`DELETE FROM "LoginThrottle" WHERE "windowStart" < clock_timestamp() - interval '1 day'`;
  await ctx.db.$executeRaw`DELETE FROM "ServiceInstance" WHERE status IN ('STOPPED','CRASHED') AND "stoppedAt" < clock_timestamp() - interval '30 days'`;
}
