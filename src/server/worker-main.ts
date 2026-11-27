/** Worker process entry point (same image as the API, different command). */
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from './config';
import { createDb } from './db';
import { createLogger } from './logger';
import { startWorker } from './worker';

const config = loadConfig();
const log = createLogger(config.logLevel, 'worker');
const { db, pool } = createDb(config.databaseUrl, 8);
const ctx = { db, log, config };

const heartbeatFile = process.env.WORKER_HEARTBEAT_FILE ?? path.join(os.tmpdir(), 'techsara-worker-heartbeat');
const worker = await startWorker(ctx, { instanceId: config.instanceId, heartbeatFile });

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, 'worker shutting down: live auctions will be recovery-paused');
  const force = setTimeout(() => process.exit(1), 15_000);
  force.unref();
  try {
    await worker.stop({ graceful: true });
    await db.$disconnect();
    await pool.end();
  } finally {
    process.exit(0);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => log.error({ err }, 'unhandled rejection'));
