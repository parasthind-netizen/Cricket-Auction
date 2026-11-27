/**
 * Transaction helpers for the authoritative auction command path.
 *
 * Lock order (always): Auction row -> Appearance row(s) -> Team rows (by id).
 * Every write to auction state, lots, bids, sales, roster or ledger happens
 * inside `withAuctionTx`, which locks the auction row first. That serialises
 * all commands of one event while leaving other events independent.
 */
import type { AuctionEventType } from '@shared/types';
import { isTransient, Prisma, type Tx } from '../db';
import { notFound } from '../errors';
import type { Ctx } from './context';

export function toDate(v: unknown): Date {
  if (v instanceof Date) return v;
  return new Date(String(v));
}

/** Current database time, evaluated at call time (not transaction start). */
export async function dbNow(tx: Tx): Promise<Date> {
  const rows = await tx.$queryRaw<Array<{ now: Date | string }>>`SELECT clock_timestamp() AS now`;
  return toDate(rows[0]!.now);
}

export async function lockAuctionRow(tx: Tx, auctionId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Auction" WHERE id = ${auctionId} FOR UPDATE`;
  if (rows.length === 0) throw notFound('Auction');
}

export async function lockAppearanceRow(tx: Tx, appearanceId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Appearance" WHERE id = ${appearanceId} FOR UPDATE`;
  return rows.length > 0;
}

export async function lockTeamRows(tx: Tx, teamIds: string[]): Promise<void> {
  const ids = [...new Set(teamIds)].sort();
  for (const id of ids) {
    await tx.$queryRaw`SELECT id FROM "Team" WHERE id = ${id} FOR UPDATE`;
  }
}

/**
 * Increment the auction version and write one durable outbox event, in the
 * caller's transaction. pg_notify is delivered only after commit.
 */
export async function emitEvent(
  tx: Tx,
  auctionId: string,
  type: AuctionEventType,
  data: Record<string, unknown>,
  actorUserId: string | null,
  extra: { rostersChanged?: boolean } = {},
): Promise<number> {
  const rows = extra.rostersChanged
    ? await tx.$queryRaw<Array<{ version: number }>>`
        UPDATE "Auction" SET version = version + 1, "rostersVersion" = "rostersVersion" + 1, "updatedAt" = clock_timestamp()
        WHERE id = ${auctionId} RETURNING version`
    : await tx.$queryRaw<Array<{ version: number }>>`
        UPDATE "Auction" SET version = version + 1, "updatedAt" = clock_timestamp()
        WHERE id = ${auctionId} RETURNING version`;
  const version = Number(rows[0]!.version);
  await tx.auctionEvent.create({
    data: { auctionId, version, type, data: data as Prisma.InputJsonValue, actorUserId },
  });
  await tx.$executeRaw`SELECT pg_notify('auction_outbox', ${auctionId})`;
  return version;
}

export interface JobSpec {
  type: 'SETTLE_LOT' | 'AUTO_ADVANCE';
  auctionId: string;
  appearanceId?: string | null;
  dedupeKey: string;
  runAt: Date;
  payload: Record<string, unknown>;
}

export async function scheduleJob(tx: Tx, job: JobSpec): Promise<void> {
  await tx.job.upsert({
    where: { dedupeKey: job.dedupeKey },
    create: {
      type: job.type,
      auctionId: job.auctionId,
      appearanceId: job.appearanceId ?? null,
      dedupeKey: job.dedupeKey,
      runAt: job.runAt,
      payload: job.payload as Prisma.InputJsonValue,
    },
    update: {},
  });
  await tx.$executeRaw`SELECT pg_notify('jobs', ${job.type})`;
}

export function settleJobKey(appearanceId: string, deadlineVersion: number): string {
  return `settle:${appearanceId}:${deadlineVersion}`;
}

export interface AuctionTxOptions {
  maxAttempts?: number;
}

/**
 * Run `fn` in a short READ COMMITTED transaction holding the auction row lock.
 * Transient conflicts (deadlock, serialization, lock timeout) are retried with
 * the same intent; the callback must be deterministic given database state.
 */
export async function withAuctionTx<T>(
  ctx: Ctx,
  auctionId: string,
  fn: (tx: Tx) => Promise<T>,
  opts: AuctionTxOptions = {},
): Promise<T> {
  const maxAttempts = opts.maxAttempts ?? 4;
  for (let attempt = 1; ; attempt++) {
    try {
      return await ctx.db.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '4s'`);
          await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '15s'`);
          await lockAuctionRow(tx, auctionId);
          return fn(tx);
        },
        { maxWait: 10_000, timeout: 20_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
    } catch (err) {
      if (attempt < maxAttempts && isTransient(err)) {
        ctx.log.warn({ err, attempt, auctionId }, 'transient transaction conflict, retrying');
        await new Promise((r) => setTimeout(r, 15 * attempt + Math.random() * 25));
        continue;
      }
      throw err;
    }
  }
}
