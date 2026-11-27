/**
 * Server-side sessions stored in PostgreSQL. The cookie holds a random token;
 * only its SHA-256 is stored. Sessions expire absolutely (SESSION_TTL_HOURS)
 * and on idle (SESSION_IDLE_MINUTES), and can be revoked.
 */
import type { Db } from '../db';
import { randomToken, sha256Hex } from '../crypto';
import type { AppConfig } from '../config';
import type { Session, User } from '../generated/prisma/client';
import { bus } from '../realtime/bus';

export function sessionCookieName(config: AppConfig) {
  // __Host- prefix requires Secure, Path=/ and no Domain: binds the cookie to this origin.
  return config.cookieSecure ? '__Host-tsa_session' : 'tsa_session';
}

export async function createSession(db: Db, config: AppConfig, userId: string, meta: { ip?: string; userAgent?: string }) {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  const session = await db.session.create({
    data: {
      id: sha256Hex(token),
      userId,
      csrfToken,
      expiresAt: new Date(Date.now() + config.sessionTtlMs),
      ip: meta.ip?.slice(0, 64) ?? null,
      userAgent: meta.userAgent?.slice(0, 300) ?? null,
    },
  });
  return { token, session };
}

export type AuthedSession = Session & { user: User };

export async function resolveSession(db: Db, config: AppConfig, token: string | undefined): Promise<AuthedSession | null> {
  if (!token || token.length > 200) return null;
  const session = await db.session.findUnique({ where: { id: sha256Hex(token) }, include: { user: true } });
  if (!session || session.revokedAt) return null;
  const now = Date.now();
  if (session.expiresAt.getTime() <= now) return null;
  if (session.lastSeenAt.getTime() + config.sessionIdleMs <= now) return null;
  if (!session.user.isActive) return null;
  if (now - session.lastSeenAt.getTime() > 60_000) {
    await db.session.update({ where: { id: session.id }, data: { lastSeenAt: new Date(now) } }).catch(() => {});
  }
  return session;
}

export async function revokeSession(db: Db, sessionId: string, reason: string) {
  await db.session.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: reason } });
}

export async function revokeUserSessions(db: Db, userId: string, reason: string, exceptSessionId?: string) {
  await db.session.updateMany({
    where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
  bus.emitTyped('user-sessions-revoked', { userId });
}

export const RESET_TOKEN_TTL_MS = 24 * 3600_000;

export async function createResetToken(db: Db, userId: string, createdById: string | null) {
  const token = randomToken(32);
  await db.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } });
  await db.passwordResetToken.create({
    data: { userId, tokenHash: sha256Hex(token), expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS), createdById },
  });
  return token;
}

export async function findValidResetToken(db: Db, token: string) {
  const row = await db.passwordResetToken.findUnique({ where: { tokenHash: sha256Hex(token) }, include: { user: true } });
  if (!row || row.usedAt || row.expiresAt.getTime() < Date.now() || !row.user.isActive) return null;
  return row;
}
