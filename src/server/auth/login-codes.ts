/**
 * Passwordless sign-in for captains.
 *
 *  - requestLoginCode: emails a 6-digit code (valid 10 minutes, one use). Earlier
 *    codes are cancelled; a new code can be sent every 30 seconds, at most 8 an
 *    hour. The HTTP response never says whether the email belongs to a captain.
 *  - verifyLoginCode: 5 wrong tries cancel the code; failures are throttled per
 *    address (not per IP: at an office event everyone shares one Wi-Fi address).
 *  - issueSignInLink / consumeSignInLink: the admin's fallback if email is down —
 *    a one-time link (valid 12 hours) to share privately.
 *
 * Only an HMAC (keyed with APP_ENCRYPTION_KEY) of a code or link is stored.
 */
import crypto from 'node:crypto';
import type { User } from '../generated/prisma/client';
import { randomToken, timingSafeEqualStr } from '../crypto';
import { writeAudit } from '../domain/audit';
import type { Actor, Ctx } from '../domain/context';
import { AppError, notFound, validation } from '../errors';
import { captainEmailOf, loginCodeEmail, sendMail } from '../services/email';
import { checkThrottle, clearThrottle, recordFailure } from './throttle';

export const CODE_TTL_MIN = 10;
export const CODE_MAX_ATTEMPTS = 5;
export const CODE_RESEND_MS = 30_000;
export const CODE_MAX_PER_HOUR = 8;
export const LINK_TTL_HOURS = 12;

const hmac = (ctx: Ctx, value: string) => crypto.createHmac('sha256', ctx.config.encryptionKey).update(value).digest('hex');

/** An active captain whose email (or email-shaped login ID) matches. */
export async function findCaptainByEmail(ctx: Ctx, emailRaw: string): Promise<User | null> {
  const email = emailRaw.trim().toLowerCase();
  if (!email || email.length > 200 || !email.includes('@')) return null;
  return ctx.db.user.findFirst({
    where: { role: 'CAPTAIN', isActive: true, OR: [{ email: { equals: email, mode: 'insensitive' } }, { username: email }] },
    orderBy: { createdAt: 'asc' },
  });
}

export async function requestLoginCode(ctx: Ctx, emailRaw: string, meta: { ip?: string }): Promise<void> {
  const user = await findCaptainByEmail(ctx, emailRaw);
  if (!user) {
    ctx.log.info({ ip: meta.ip }, 'sign-in code requested for an unknown address');
    return; // same response as success: the page never reveals who is a captain
  }
  const now = Date.now();
  const recent = await ctx.db.loginCode.findMany({
    where: { userId: user.id, kind: 'CODE', createdAt: { gt: new Date(now - 3600_000) } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  if (recent[0] && now - recent[0].createdAt.getTime() < CODE_RESEND_MS) return; // the last code is still on its way
  if (recent.length >= CODE_MAX_PER_HOUR) throw new AppError('RATE_LIMITED', 'Too many codes requested. Wait a few minutes, then try again.');

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await ctx.db.loginCode.updateMany({ where: { userId: user.id, kind: 'CODE', consumedAt: null }, data: { consumedAt: new Date(now) } });
  const row = await ctx.db.loginCode.create({
    data: { userId: user.id, kind: 'CODE', codeHash: hmac(ctx, `code:${user.id}:${code}`), expiresAt: new Date(now + CODE_TTL_MIN * 60_000) },
  });
  const app = await ctx.db.appSettings.findUnique({ where: { id: 1 } });
  try {
    await sendMail(ctx, { to: captainEmailOf(user)!, ...loginCodeEmail({ name: user.displayName, code, minutes: CODE_TTL_MIN, product: app?.productName ?? 'Techsara Premier League' }) });
  } catch (err) {
    await ctx.db.loginCode.delete({ where: { id: row.id } });
    if (err instanceof AppError && err.code === 'EMAIL_FAILED') {
      ctx.log.warn({ userId: user.id, reason: err.reason }, 'sign-in code email failed');
      throw new AppError('EMAIL_FAILED', "We couldn't send your code right now. Please ask the organiser for a sign-in link.", { reason: err.reason });
    }
    throw err;
  }
  await writeAudit(ctx.db, { userId: user.id, role: 'CAPTAIN', label: user.username, ip: meta.ip }, { action: 'auth.codeSent', entityType: 'User', entityId: user.id });
}

export async function verifyLoginCode(ctx: Ctx, emailRaw: string, codeRaw: string, meta: { ip?: string }): Promise<User> {
  const email = emailRaw.trim().toLowerCase();
  const code = codeRaw.replace(/\D/g, '');
  // Throttled per address, not per IP: at an office event every captain shares one
  // Wi-Fi address, so a per-IP lock would lock everyone out. Guessing stays hopeless:
  // 5 tries per code and at most 8 codes an hour against a million combinations.
  void meta;
  const keys = [`code:email:${email}`];
  for (const k of keys) await checkThrottle(ctx.db, k);
  const fail = async (message: string): Promise<never> => {
    for (const k of keys) await recordFailure(ctx.db, k);
    throw new AppError('UNAUTHENTICATED', message);
  };

  const user = await findCaptainByEmail(ctx, email);
  const row = user
    ? await ctx.db.loginCode.findFirst({ where: { userId: user.id, kind: 'CODE', consumedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' } })
    : null;
  if (!user || !row || code.length !== 6) return fail('That code is wrong or has expired. Check the latest email, or send a new code.');

  if (!timingSafeEqualStr(row.codeHash, hmac(ctx, `code:${user.id}:${code}`))) {
    const attempts = row.attempts + 1;
    const exhausted = attempts >= CODE_MAX_ATTEMPTS;
    await ctx.db.loginCode.update({ where: { id: row.id }, data: { attempts, ...(exhausted ? { consumedAt: new Date() } : {}) } });
    return fail(exhausted ? 'Too many wrong tries. Send yourself a new code.' : 'That code is not right. Check the latest email and try again.');
  }
  const claimed = await ctx.db.loginCode.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: new Date() } });
  if (claimed.count !== 1) return fail('That code was already used. Send yourself a new code.');
  await clearThrottle(ctx.db, keys[0]!);
  return user;
}

/** Admin fallback when email is not available: a one-time sign-in link for a captain. */
export async function issueSignInLink(ctx: Ctx, actor: Actor, userId: string): Promise<{ url: string; expiresAt: string }> {
  const user = await ctx.db.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound('User');
  if (user.role !== 'CAPTAIN') throw validation('Sign-in links are for captain accounts');
  if (!user.isActive) throw validation(`${user.displayName} is deactivated. Reactivate the account first.`);
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + LINK_TTL_HOURS * 3600_000);
  await ctx.db.loginCode.create({ data: { userId, kind: 'LINK', codeHash: hmac(ctx, `link:${token}`), expiresAt } });
  await writeAudit(ctx.db, actor, { action: 'user.signInLink', entityType: 'User', entityId: userId, after: { expiresAt } });
  // The token travels in the URL fragment, so it never reaches server or proxy logs.
  return { url: `${ctx.config.baseUrl}/login/link#${token}`, expiresAt: expiresAt.toISOString() };
}

export async function consumeSignInLink(ctx: Ctx, token: string): Promise<User> {
  const invalid = () => new AppError('NOT_FOUND', 'This sign-in link is invalid, already used or expired. Ask the organiser for a new one.');
  const row = await ctx.db.loginCode.findFirst({ where: { kind: 'LINK', codeHash: hmac(ctx, `link:${token}`) }, include: { user: true } });
  if (!row || row.consumedAt || row.expiresAt.getTime() <= Date.now() || !row.user.isActive || row.user.role !== 'CAPTAIN') throw invalid();
  const claimed = await ctx.db.loginCode.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: new Date() } });
  if (claimed.count !== 1) throw invalid();
  return row.user;
}
