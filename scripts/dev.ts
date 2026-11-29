/**
 * One-command local development:  npm run dev
 *  1. starts a local PostgreSQL (embedded binaries, ./.data/pg) unless DATABASE_URL is set
 *  2. applies migrations, loads demo data on an empty database
 *  3. runs API (:3000), worker and Vite (:5173) with hot reload
 */
import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { startLocalPostgres } from './lib/embedded-pg';
import { seedDemo } from './seed-demo';

const external = process.env.DATABASE_URL;
const pg = external ? null : await startLocalPostgres({ dataDir: '.data/pg', port: Number(process.env.LOCAL_PG_PORT ?? 54329), databases: ['auction_dev'], quiet: true });
const databaseUrl = external ?? pg!.url('auction_dev');
console.log(`[dev] PostgreSQL: ${databaseUrl.replace(/:[^:@/]+@/, ':****@')}`);

execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'inherit' });
await seedDemo(databaseUrl, (m) => console.log(`[seed] ${m}`));

const env = {
  ...process.env,
  NODE_ENV: 'development',
  DATABASE_URL: databaseUrl,
  APP_BASE_URL: process.env.APP_BASE_URL ?? 'http://localhost:5173',
  SERVE_CLIENT: 'false',
  PORT: '3000',
  LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
  UPLOAD_DIR: process.env.UPLOAD_DIR ?? './.data/uploads',
  // Local runs don't send real email: captains' sign-in codes are printed in this console.
  // Set MAIL_TRANSPORT=smtp to try the real SMTP settings from the dashboard.
  MAIL_TRANSPORT: process.env.MAIL_TRANSPORT ?? 'log',
};

const children: ChildProcess[] = [];
function run(name: string, args: string[], color: string) {
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const prefix = `\x1b[${color}m[${name}]\x1b[0m `;
  const pipe = (stream: NodeJS.ReadableStream, out: NodeJS.WriteStream) => {
    let buf = '';
    stream.on('data', (d: Buffer) => {
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const l of lines) out.write(prefix + l + '\n');
    });
  };
  pipe(child.stdout!, process.stdout);
  pipe(child.stderr!, process.stderr);
  child.on('exit', (code) => console.log(`${prefix}exited (${code})`));
  children.push(child);
}

const tsx = 'node_modules/tsx/dist/cli.mjs';
run('api', [tsx, 'watch', '--clear-screen=false', 'src/server/main.ts'], '36');
run('worker', [tsx, 'watch', '--clear-screen=false', 'src/server/worker-main.ts'], '35');
run('web', ['node_modules/vite/bin/vite.js', '--config', 'vite.config.ts'], '32');

console.log('\n[dev] Open http://localhost:5173  (admin: admin@techsarasolutions.com / DemoAdmin2026, captains: captain1..6 / DemoCaptain2026)\n');

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  for (const c of children) c.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 1500));
  if (pg?.startedHere) await pg.stop();
  process.exit(0);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
