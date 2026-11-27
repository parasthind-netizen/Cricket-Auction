import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { Prisma, PrismaClient } from './generated/prisma/client';

export type Db = PrismaClient;
export type Tx = Prisma.TransactionClient;
export { Prisma };

export function createDb(databaseUrl: string, poolMax = 20): { db: Db; pool: pg.Pool } {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: poolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    // Every connection uses UTC for timestamps.
    options: '-c timezone=UTC',
  });
  const adapter = new PrismaPg(pool);
  const db = new PrismaClient({ adapter });
  return { db, pool };
}

/** PostgreSQL error codes treated as transient and retried with the same intent. */
export const TRANSIENT_PG_CODES = new Set(['40001', '40P01', '55P03']);

export function pgErrorCode(err: unknown): string | undefined {
  let e: any = err;
  for (let i = 0; i < 6 && e; i++) {
    if (typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) return e.code;
    const metaCode = e.meta?.code ?? e.meta?.driverAdapterError?.cause?.originalCode;
    if (typeof metaCode === 'string' && /^[0-9A-Z]{5}$/.test(metaCode)) return metaCode;
    if (e.cause?.originalCode) return e.cause.originalCode;
    e = e.cause;
  }
  return undefined;
}

export function isUniqueViolation(err: unknown): boolean {
  const code = pgErrorCode(err);
  if (code === '23505') return true;
  return (err as any)?.code === 'P2002';
}

export function isTransient(err: unknown): boolean {
  const code = pgErrorCode(err);
  if (code && TRANSIENT_PG_CODES.has(code)) return true;
  // Prisma wraps write conflicts/deadlocks as P2034.
  return (err as any)?.code === 'P2034';
}
