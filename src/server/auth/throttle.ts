/** Database-backed login/PIN throttling: 5 failures in 15 minutes locks the key for 15 minutes. */
import type { Db } from '../db';
import { AppError } from '../errors';

export const MAX_FAILURES = 5;
export const WINDOW_MS = 15 * 60_000;
export const LOCK_MS = 15 * 60_000;

export async function checkThrottle(db: Db, key: string): Promise<void> {
  const row = await db.loginThrottle.findUnique({ where: { key } });
  if (row?.lockedUntil && row.lockedUntil.getTime() > Date.now()) {
    const minutes = Math.ceil((row.lockedUntil.getTime() - Date.now()) / 60_000);
    throw new AppError('RATE_LIMITED', `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
  }
}

export async function recordFailure(db: Db, key: string): Promise<void> {
  const now = new Date();
  const row = await db.loginThrottle.findUnique({ where: { key } });
  if (!row || now.getTime() - row.windowStart.getTime() > WINDOW_MS) {
    await db.loginThrottle.upsert({
      where: { key },
      create: { key, failures: 1, windowStart: now },
      update: { failures: 1, windowStart: now, lockedUntil: null },
    });
    return;
  }
  const failures = row.failures + 1;
  await db.loginThrottle.update({
    where: { key },
    data: { failures, lockedUntil: failures >= MAX_FAILURES ? new Date(now.getTime() + LOCK_MS) : row.lockedUntil },
  });
}

export async function clearThrottle(db: Db, key: string): Promise<void> {
  await db.loginThrottle.deleteMany({ where: { key } });
}
