/**
 * Environment configuration. Infrastructure secrets live here (environment),
 * business settings live in the database and are edited from the dashboard.
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', 'yes', 'no'])
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_POOL_MAX: z.coerce.number().int().min(2).max(200).default(20),
  APP_BASE_URL: z.string().url().default('http://localhost:5173'),
  APP_ENCRYPTION_KEY: z.string().optional(),
  ALLOWED_ORIGINS: z.string().optional(),
  TRUST_PROXY: z.string().default('loopback'),
  COOKIE_SECURE: bool.optional(),
  UPLOAD_DIR: z.string().default('./uploads'),
  CLIENT_DIST_DIR: z.string().default('./dist/client'),
  SERVE_CLIENT: bool.default(true),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(12),
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(24 * 60).default(240),
  MAX_PHOTO_MB: z.coerce.number().min(0.1).max(50).default(8),
  MAX_MUSIC_MB: z.coerce.number().min(0.1).max(100).default(15),
  MAX_EFFECT_MB: z.coerce.number().min(0.1).max(20).default(3),
  WORKER_POLL_MS: z.coerce.number().int().min(50).max(5000).default(200),
  HEARTBEAT_MS: z.coerce.number().int().min(200).max(10000).default(1000),
  HEARTBEAT_STALE_MS: z.coerce.number().int().min(500).max(60000).default(4000),
  RECOVERY_MIN_RESUME_SEC: z.coerce.number().int().min(1).max(120).default(10),
  APP_VERSION: z.string().default('dev'),
  INSTANCE_ID: z.string().optional(),
  /** smtp = send for real; log = capture in memory (tests/local only, refused in production). */
  MAIL_TRANSPORT: z.enum(['smtp', 'log']).default('smtp'),
  /** With MAIL_TRANSPORT=log, also append each message to this file (browser tests read sign-in codes from it). */
  MAIL_LOG_FILE: z.string().optional(),
});

export type AppConfig = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const e = parsed.data;
  const isProd = e.NODE_ENV === 'production';
  const baseUrl = new URL(e.APP_BASE_URL);
  const problems: string[] = [];

  let encryptionKey: Buffer;
  if (e.APP_ENCRYPTION_KEY) {
    encryptionKey = Buffer.from(e.APP_ENCRYPTION_KEY, /^[0-9a-f]{64}$/i.test(e.APP_ENCRYPTION_KEY) ? 'hex' : 'base64');
    if (encryptionKey.length !== 32) problems.push('APP_ENCRYPTION_KEY must decode to 32 bytes (64 hex chars).');
  } else if (isProd) {
    problems.push('APP_ENCRYPTION_KEY is required in production (openssl rand -hex 32).');
    encryptionKey = Buffer.alloc(32);
  } else {
    // Development/test only: deterministic key so local links survive restarts.
    encryptionKey = crypto.createHash('sha256').update('techsara-dev-only-key').digest();
  }

  const cookieSecure = e.COOKIE_SECURE ?? isProd;
  if (isProd) {
    if (baseUrl.protocol !== 'https:') problems.push('APP_BASE_URL must use https:// in production.');
    if (!cookieSecure) problems.push('COOKIE_SECURE cannot be false in production.');
    if (/placeholder|changeme/i.test(e.DATABASE_URL)) problems.push('DATABASE_URL still contains a placeholder.');
    if (e.MAIL_TRANSPORT !== 'smtp') problems.push('MAIL_TRANSPORT must be smtp in production.');
  }
  if (problems.length) throw new Error(`Invalid production configuration:\n  - ${problems.join('\n  - ')}`);

  const allowedOrigins = (e.ALLOWED_ORIGINS ?? baseUrl.origin)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    env: e.NODE_ENV,
    isProd,
    isTest: e.NODE_ENV === 'test',
    host: e.HOST,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    databasePoolMax: e.DATABASE_POOL_MAX,
    baseUrl: baseUrl.origin,
    allowedOrigins,
    encryptionKey,
    trustProxy: e.TRUST_PROXY,
    cookieSecure,
    uploadDir: path.resolve(e.UPLOAD_DIR),
    clientDistDir: path.resolve(e.CLIENT_DIST_DIR),
    serveClient: e.SERVE_CLIENT,
    logLevel: e.LOG_LEVEL,
    sessionTtlMs: e.SESSION_TTL_HOURS * 3600_000,
    sessionIdleMs: e.SESSION_IDLE_MINUTES * 60_000,
    limits: {
      photoBytes: Math.round(e.MAX_PHOTO_MB * 1024 * 1024),
      musicBytes: Math.round(e.MAX_MUSIC_MB * 1024 * 1024),
      effectBytes: Math.round(e.MAX_EFFECT_MB * 1024 * 1024),
    },
    workerPollMs: e.WORKER_POLL_MS,
    heartbeatMs: e.HEARTBEAT_MS,
    heartbeatStaleMs: e.HEARTBEAT_STALE_MS,
    recoveryMinResumeSec: e.RECOVERY_MIN_RESUME_SEC,
    appVersion: e.APP_VERSION,
    instanceId: e.INSTANCE_ID,
    mailTransport: e.MAIL_TRANSPORT,
    mailLogFile: e.MAIL_TRANSPORT === 'log' && e.MAIL_LOG_FILE ? path.resolve(e.MAIL_LOG_FILE) : null,
  };
}
