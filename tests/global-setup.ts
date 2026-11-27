/**
 * Starts a real PostgreSQL for integration tests (embedded binaries on port
 * 54330) and applies migrations. Set TEST_DATABASE_URL to use an existing
 * server instead (e.g. a Docker postgres in CI).
 */
import { execSync } from 'node:child_process';
import type { TestProject } from 'vitest/node';
import { startLocalPostgres, type LocalPgHandle } from '../scripts/lib/embedded-pg';

let handle: LocalPgHandle | null = null;

export default async function setup(project: TestProject) {
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    handle = await startLocalPostgres({
      dataDir: '.data/pg-test',
      port: Number(process.env.TEST_PG_PORT ?? 54330),
      databases: ['auction_test'],
      quiet: true,
    });
    url = handle.url('auction_test');
  }
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
  project.provide('databaseUrl', url);
  process.env.TEST_DATABASE_URL_RESOLVED = url;
  return async () => {
    if (handle?.startedHere) await handle.stop();
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}
