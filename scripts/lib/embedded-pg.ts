/**
 * Local PostgreSQL for development and tests, using the `embedded-postgres`
 * npm binaries (real PostgreSQL 18, no Docker or system install needed).
 * Production uses the official postgres Docker image instead.
 */
import EmbeddedPostgres from 'embedded-postgres';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import pg from 'pg';

export interface LocalPgOptions {
  dataDir: string;
  port: number;
  databases: string[];
  quiet?: boolean;
}

export interface LocalPgHandle {
  port: number;
  url(database: string): string;
  stop(): Promise<void>;
  startedHere: boolean;
}

export const LOCAL_PG_USER = 'postgres';
export const LOCAL_PG_PASSWORD = 'postgres';

function isPortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

async function ensureDatabases(port: number, databases: string[]) {
  const client = new pg.Client({
    host: '127.0.0.1',
    port,
    user: LOCAL_PG_USER,
    password: LOCAL_PG_PASSWORD,
    database: 'postgres',
  });
  await client.connect();
  try {
    for (const db of databases) {
      if (!/^[a-z0-9_]+$/.test(db)) throw new Error(`Invalid database name ${db}`);
      const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [db]);
      if (exists.rowCount === 0) await client.query(`CREATE DATABASE ${db}`);
    }
  } finally {
    await client.end();
  }
}

export async function startLocalPostgres(opts: LocalPgOptions): Promise<LocalPgHandle> {
  const dataDir = path.resolve(opts.dataDir);
  const url = (database: string) =>
    `postgresql://${LOCAL_PG_USER}:${LOCAL_PG_PASSWORD}@127.0.0.1:${opts.port}/${database}`;

  if (await isPortOpen(opts.port)) {
    // Someone (another dev script) already runs it; just make sure databases exist.
    await ensureDatabases(opts.port, opts.databases);
    return { port: opts.port, url, stop: async () => {}, startedHere: false };
  }

  fs.mkdirSync(path.dirname(dataDir), { recursive: true });
  const instance = new EmbeddedPostgres({
    databaseDir: dataDir,
    port: opts.port,
    user: LOCAL_PG_USER,
    password: LOCAL_PG_PASSWORD,
    authMethod: 'scram-sha-256',
    persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-c', 'max_connections=200', '-c', 'timezone=UTC'],
    onLog: opts.quiet ? () => {} : (m) => process.stdout.write(`[postgres] ${m}`),
    onError: (e) => {
      const msg = e instanceof Error ? e.message : String(e);
      if (!opts.quiet || /FATAL|PANIC/.test(msg)) process.stderr.write(`[postgres] ${msg}\n`);
    },
  });

  if (!fs.existsSync(path.join(dataDir, 'PG_VERSION'))) {
    await instance.initialise();
  }
  // A previous unclean stop can leave a stale lock file behind.
  const pidFile = path.join(dataDir, 'postmaster.pid');
  if (fs.existsSync(pidFile)) fs.rmSync(pidFile);

  await instance.start();
  await ensureDatabases(opts.port, opts.databases);
  return {
    port: opts.port,
    url,
    startedHere: true,
    stop: async () => {
      await instance.stop();
    },
  };
}
