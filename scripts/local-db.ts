/**
 * Starts a persistent local PostgreSQL (port 54329, data in ./.data/pg) and keeps
 * it running until Ctrl+C. Creates the `auction_dev` database.
 *
 *   npm run db:start
 */
import { startLocalPostgres } from './lib/embedded-pg.js';

const port = Number(process.env.LOCAL_PG_PORT ?? 54329);
const handle = await startLocalPostgres({
  dataDir: '.data/pg',
  port,
  databases: ['auction_dev'],
  quiet: true,
});

console.log(`PostgreSQL ready: ${handle.url('auction_dev')}`);
if (!handle.startedHere) {
  console.log('(it was already running in another process)');
  process.exit(0);
}

const shutdown = async () => {
  console.log('\nStopping PostgreSQL…');
  await handle.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
setInterval(() => {}, 1 << 30);
