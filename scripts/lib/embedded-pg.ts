/**
 * Local PostgreSQL for development and tests, using the `embedded-postgres`
 * npm binaries (real PostgreSQL 18, no Docker or system install needed).
 * Production uses the official postgres Docker image instead.
 *
 * The server is started detached with `pg_ctl` and logs to a file in the data
 * directory (not a pipe), so a killed parent process can never leave a wedged
 * server behind. A server already listening on the port is reused if it
 * answers; otherwise it is restarted.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

/**
 * Run pg_ctl and wait for it to EXIT (not for its pipes to close): the postgres
 * server it launches would otherwise inherit the pipes and keep them open forever.
 */
function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32' });
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} exited with code ${code}`))));
  });
}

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

function platformPackage(): string {
  const arch = os.arch();
  switch (os.platform()) {
    case 'win32':
      return '@embedded-postgres/windows-x64';
    case 'darwin':
      return arch === 'arm64' ? '@embedded-postgres/darwin-arm64' : '@embedded-postgres/darwin-x64';
    default:
      return `@embedded-postgres/linux-${arch}`;
  }
}

async function pgCtlPath(): Promise<string> {
  const mod = (await import(platformPackage())) as { pg_ctl: string };
  return mod.pg_ctl;
}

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

function adminClient(port: number) {
  return new pg.Client({
    host: '127.0.0.1',
    port,
    user: LOCAL_PG_USER,
    password: LOCAL_PG_PASSWORD,
    database: 'postgres',
    connectionTimeoutMillis: 5000,
    query_timeout: 10_000,
  });
}

async function responsive(port: number): Promise<boolean> {
  const c = adminClient(port);
  try {
    await c.connect();
    await c.query('SELECT 1');
    return true;
  } catch {
    return false;
  } finally {
    await c.end().catch(() => {});
  }
}

async function ensureDatabases(port: number, databases: string[]) {
  const client = adminClient(port);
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
  const url = (database: string) => `postgresql://${LOCAL_PG_USER}:${LOCAL_PG_PASSWORD}@127.0.0.1:${opts.port}/${database}`;
  const pgCtl = await pgCtlPath();
  const stopServer = async () => {
    await run(pgCtl, ['stop', '-D', dataDir, '-m', 'fast', '-w', '-t', '30']).catch(() => {});
  };

  if (await isPortOpen(opts.port)) {
    if (await responsive(opts.port)) {
      await ensureDatabases(opts.port, opts.databases);
      return { port: opts.port, url, stop: async () => {}, startedHere: false };
    }
    // Something holds the port but does not answer (e.g. a server orphaned by a killed parent).
    if (!opts.quiet) console.warn(`[postgres] port ${opts.port} is not responding; restarting the local server`);
    await stopServer();
  }

  fs.mkdirSync(path.dirname(dataDir), { recursive: true });
  if (!fs.existsSync(path.join(dataDir, 'PG_VERSION'))) {
    const init = new EmbeddedPostgres({
      databaseDir: dataDir,
      port: opts.port,
      user: LOCAL_PG_USER,
      password: LOCAL_PG_PASSWORD,
      authMethod: 'scram-sha-256',
      persistent: true,
      initdbFlags: ['--encoding=UTF8', '--locale=C'],
      onLog: () => {},
      onError: (e) => process.stderr.write(`[postgres] ${String(e)}\n`),
    });
    await init.initialise();
  }
  const pidFile = path.join(dataDir, 'postmaster.pid');
  if (fs.existsSync(pidFile) && !(await isPortOpen(opts.port))) fs.rmSync(pidFile);

  const serverOpts = [`-p ${opts.port}`, '-c listen_addresses=127.0.0.1', '-c max_connections=200', '-c timezone=UTC'];
  if (os.platform() !== 'win32') serverOpts.push(`-k ${os.tmpdir()}`);
  await run(pgCtl, ['start', '-D', dataDir, '-l', path.join(dataDir, 'server.log'), '-w', '-t', '60', '-o', serverOpts.join(' ')]);
  await ensureDatabases(opts.port, opts.databases);
  return { port: opts.port, url, startedHere: true, stop: stopServer };
}
