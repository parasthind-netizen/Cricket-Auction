/**
 * Server for browser tests: fresh database (embedded PostgreSQL), migrations,
 * demo seed, then the real API + Socket.IO + worker serving the production
 * client build (run `npm run build` first). Port 4173 by default.
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import pg from 'pg';
import { startLocalPostgres } from './lib/embedded-pg';
import { seedDemo } from './seed-demo';

const port = Number(process.env.E2E_PORT ?? 4173);
const pgPort = Number(process.env.E2E_PG_PORT ?? 54331);
const handle = await startLocalPostgres({ dataDir: '.data/pg-e2e', port: pgPort, databases: [], quiet: true });
const admin = new pg.Client({ connectionString: handle.url('postgres') });
await admin.connect();
await admin.query('DROP DATABASE IF EXISTS auction_e2e WITH (FORCE)');
await admin.query('CREATE DATABASE auction_e2e');
await admin.end();
const databaseUrl = handle.url('auction_e2e');
execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'inherit' });

fs.rmSync('.data/e2e-uploads', { recursive: true, force: true });
Object.assign(process.env, {
  NODE_ENV: 'development',
  DATABASE_URL: databaseUrl,
  APP_BASE_URL: `http://localhost:${port}`,
  SERVE_CLIENT: 'true',
  CLIENT_DIST_DIR: './dist/client',
  UPLOAD_DIR: './.data/e2e-uploads',
  LOG_LEVEL: process.env.LOG_LEVEL ?? 'warn',
  PORT: String(port),
  // Browser tests never send real email: messages are captured in memory.
  MAIL_TRANSPORT: 'log',
  // Browser tests read captains' sign-in codes from here.
  MAIL_LOG_FILE: './.data/e2e-mail.jsonl',
});
fs.rmSync('.data/e2e-mail.jsonl', { force: true });
await seedDemo(databaseUrl, (m) => console.log(`[seed] ${m}`));

const { loadConfig } = await import('../src/server/config');
const { createDb } = await import('../src/server/db');
const { createLogger } = await import('../src/server/logger');
const { startApiServer } = await import('../src/server/server');
const { startWorker } = await import('../src/server/worker');
const config = loadConfig();
const apiDb = createDb(config.databaseUrl, 20);
const workerDb = createDb(config.databaseUrl, 5);
const api = await startApiServer({ db: apiDb.db, log: createLogger(config.logLevel, 'api'), config }, { port, host: '127.0.0.1' });
const worker = await startWorker({ db: workerDb.db, log: createLogger(config.logLevel, 'worker'), config });
console.log(`[e2e] ready on http://localhost:${port}`);

const stop = async () => {
  await worker.stop({ graceful: false }).catch(() => {});
  await api.stop({ graceful: false }).catch(() => {});
  if (handle.startedHere) await handle.stop().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
