/**
 * Dedicated worker: processes due settlement/auto-advance jobs from PostgreSQL.
 * Browser tabs never settle lots; deadlines live in the database, not in
 * in-memory timers. LISTEN 'jobs' wakes the loop early; polling covers the rest.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import pg from 'pg';
import type { Ctx } from './domain/context';
import { ensureOverdueJobs, housekeeping, processDueJobs } from './domain/jobs';
import { heartbeat, markRunning, markStopped, registerInstance, watchPeer } from './domain/recovery';

export interface WorkerOptions {
  instanceId?: string;
  requireApiHeartbeat?: boolean;
  watchApi?: boolean;
  heartbeatFile?: string;
}

export async function startWorker(ctx: Ctx, opts: WorkerOptions = {}) {
  const instanceId = opts.instanceId ?? `worker-${os.hostname()}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  // Recovery barrier BEFORE processing any deadline.
  const reg = await registerInstance(ctx, 'worker', instanceId);
  if (reg.crashedInstances > 0) {
    ctx.log.warn({ pausedAuctions: reg.pausedAuctions }, 'unclean worker restart detected; live auctions recovery-paused');
  }
  await markRunning(ctx, instanceId);

  let stopped = false;
  let wake: (() => void) | null = null;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(t);
        resolve();
      };
    });

  let listener: pg.Client | null = null;
  const connectListener = async () => {
    if (stopped) return;
    try {
      const c = new pg.Client({ connectionString: ctx.config.databaseUrl });
      c.on('notification', () => wake?.());
      c.on('error', () => {
        listener = null;
        setTimeout(() => void connectListener(), 1000);
      });
      await c.connect();
      await c.query('LISTEN jobs');
      listener = c;
    } catch {
      setTimeout(() => void connectListener(), 2000);
    }
  };
  await connectListener();

  const touch = () => {
    if (opts.heartbeatFile) fs.promises.writeFile(opts.heartbeatFile, String(Date.now())).catch(() => {});
  };
  const timers: NodeJS.Timeout[] = [
    setInterval(() => {
      void heartbeat(ctx, instanceId).catch(() => {});
      touch();
    }, ctx.config.heartbeatMs),
    setInterval(() => void ensureOverdueJobs(ctx).catch(() => {}), 1000),
    setInterval(() => void housekeeping(ctx).catch((err) => ctx.log.warn({ err }, 'housekeeping failed')), 10 * 60_000),
  ];
  if (opts.watchApi ?? true) {
    timers.push(
      setInterval(() => {
        void watchPeer(ctx, 'api', reg.startedAt)
          .then((paused) => paused.length && ctx.log.warn({ paused }, 'API heartbeat lost; live auctions recovery-paused'))
          .catch(() => {});
      }, ctx.config.heartbeatMs),
    );
  }
  touch();

  const loop = (async () => {
    while (!stopped) {
      try {
        await processDueJobs(ctx, instanceId, { requireApiHeartbeat: opts.requireApiHeartbeat ?? true });
      } catch (err) {
        ctx.log.error({ err }, 'job loop error');
      }
      if (!stopped) await sleep(ctx.config.workerPollMs);
    }
  })();

  ctx.log.info({ instanceId }, 'worker running');
  return {
    instanceId,
    stop: async ({ graceful = true } = {}) => {
      stopped = true;
      wake?.();
      timers.forEach(clearInterval);
      await loop;
      await listener?.end().catch(() => {});
      if (graceful) await markStopped(ctx, 'worker', instanceId).catch(() => {});
    },
  };
}
