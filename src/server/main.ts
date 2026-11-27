/** API + Socket.IO process entry point. */
import { loadConfig } from './config';
import { createDb } from './db';
import { createLogger } from './logger';
import { startApiServer } from './server';

const config = loadConfig();
const log = createLogger(config.logLevel, 'api');
const { db, pool } = createDb(config.databaseUrl, config.databasePoolMax);
const ctx = { db, log, config };

const api = await startApiServer(ctx, { port: config.port, host: config.host, instanceId: config.instanceId });
log.info({ port: api.port, instanceId: api.instanceId, version: config.appVersion, baseUrl: config.baseUrl }, 'API listening');

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, 'shutting down: live auctions will be recovery-paused');
  const force = setTimeout(() => process.exit(1), 15_000);
  force.unref();
  try {
    await api.stop({ graceful: true });
    await db.$disconnect();
    await pool.end();
  } finally {
    process.exit(0);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => log.error({ err }, 'unhandled rejection'));
