import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { passwordSchema } from '@shared/schemas';
import type { MeResponse } from '@shared/types';
import { z } from 'zod';
import { hashPassword, verifyPassword } from '../../auth/passwords';
import { createSession, findValidResetToken, revokeSession, revokeUserSessions, sessionCookieName } from '../../auth/sessions';
import { checkThrottle, clearThrottle, recordFailure } from '../../auth/throttle';
import { consumeSignInLink, requestLoginCode, verifyLoginCode } from '../../auth/login-codes';
import type { User } from '../../generated/prisma/client';
import { writeAudit } from '../../domain/audit';
import type { Ctx } from '../../domain/context';
import { AppError } from '../../errors';
import { changeOwnPassword } from '../../services/users';
import { actorOf, body, requireUser } from '../middleware';

const loginSchema = z.object({ username: z.string().trim().toLowerCase().min(1).max(120), password: z.string().min(1).max(200) });

export function setSessionCookie(ctx: Ctx, res: Response, token: string) {
  res.cookie(sessionCookieName(ctx.config), token, {
    httpOnly: true,
    secure: ctx.config.cookieSecure,
    sameSite: 'lax',
    path: '/',
    maxAge: ctx.config.sessionTtlMs,
  });
}

export async function meResponse(ctx: Ctx, auth: NonNullable<Express.Request['auth']>): Promise<MeResponse> {
  const teams = await ctx.db.team.findMany({
    where: { captainUserId: auth.user.id, archivedAt: null, auction: { status: { not: 'ARCHIVED' } } },
    include: { auction: { select: { id: true, name: true, status: true } } },
    orderBy: { createdAt: 'desc' },
  });
  return {
    user: {
      id: auth.user.id,
      username: auth.user.username,
      displayName: auth.user.displayName,
      role: auth.user.role,
      // Captains sign in with emailed codes and have no password to change.
      mustChangePassword: auth.user.role === 'CAPTAIN' ? false : auth.user.mustChangePassword,
    },
    csrfToken: auth.csrfToken,
    captainTeams: teams.map((t) => ({ auctionId: t.auction.id, auctionName: t.auction.name, auctionStatus: t.auction.status, teamId: t.id, teamName: t.name })),
  };
}

export function authRouter(ctx: Ctx) {
  const r = Router();
  const limiter = rateLimit({ windowMs: 60_000, limit: ctx.config.isTest ? 10_000 : 30, standardHeaders: 'draft-8', legacyHeaders: false });

  /** Start a signed-in session (after a password, an emailed code or a sign-in link). */
  const startSession = async (req: Request, res: Response, user: User, action: string) => {
    const ip = req.ip ?? 'unknown';
    const { token, session } = await createSession(ctx.db, ctx.config, user.id, { ip, userAgent: req.header('user-agent') });
    const updated = await ctx.db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date(), ...(user.role === 'CAPTAIN' ? { mustChangePassword: false } : {}) } });
    await writeAudit(ctx.db, { userId: user.id, role: user.role, label: user.username, ip, requestId: req.requestId }, { action, entityType: 'User', entityId: user.id });
    setSessionCookie(ctx, res, token);
    res.json(await meResponse(ctx, { ...session, user: updated }));
  };

  r.post('/login', limiter, async (req, res) => {
    const { username, password } = body(loginSchema, req);
    const ip = req.ip ?? 'unknown';
    const keys = [`login:user:${username}`, `login:ip:${ip}`];
    for (const k of keys) await checkThrottle(ctx.db, k);
    const user = await ctx.db.user.findUnique({ where: { username } });
    // Captains have no password: they sign in with a code sent to their email.
    if (user?.role === 'CAPTAIN') throw new AppError('UNAUTHENTICATED', 'Captains sign in with a code sent to their email. Use “Captain sign-in”.', { reason: 'USE_EMAIL_CODE' });
    const ok = await verifyPassword(user?.passwordHash ?? null, password);
    if (!user || !ok || !user.isActive) {
      for (const k of keys) await recordFailure(ctx.db, k);
      await writeAudit(ctx.db, { userId: null, role: 'SYSTEM', label: username, ip, requestId: req.requestId }, { action: 'auth.loginFailed', entityType: 'User', entityId: user?.id ?? null });
      throw new AppError('UNAUTHENTICATED', 'Incorrect username or password');
    }
    await clearThrottle(ctx.db, keys[0]!);
    const { token, session } = await createSession(ctx.db, ctx.config, user.id, { ip, userAgent: req.header('user-agent') });
    await ctx.db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await writeAudit(ctx.db, { userId: user.id, role: user.role, label: user.username, ip, requestId: req.requestId }, { action: 'auth.login', entityType: 'User', entityId: user.id });
    setSessionCookie(ctx, res, token);
    res.json(await meResponse(ctx, { ...session, user }));
  });

  // Captains: email me a code, then sign in with it.
  // Generous per IP: at an office event every captain shares one Wi-Fi address. Per-captain
  // limits (one code per 30 s, 8 an hour) are enforced in login-codes.ts.
  const codeLimiter = rateLimit({ windowMs: 60_000, limit: ctx.config.isTest ? 10_000 : 60, standardHeaders: 'draft-8', legacyHeaders: false });
  r.post('/code/request', codeLimiter, async (req, res) => {
    const { email } = body(z.object({ email: z.string().trim().toLowerCase().email('Enter your email address').max(200) }), req);
    await requestLoginCode(ctx, email, { ip: req.ip });
    res.json({ ok: true });
  });
  r.post('/code/verify', limiter, async (req, res) => {
    const { email, code } = body(z.object({ email: z.string().trim().toLowerCase().max(200), code: z.string().trim().min(1, 'Enter the 6-digit code').max(12) }), req);
    const user = await verifyLoginCode(ctx, email, code, { ip: req.ip });
    await startSession(req, res, user, 'auth.loginCode');
  });
  // Admin-issued one-time sign-in link (the fallback when email is not available).
  r.post('/link', limiter, async (req, res) => {
    const { token } = body(z.object({ token: z.string().trim().min(20).max(100) }), req);
    const user = await consumeSignInLink(ctx, token);
    await startSession(req, res, user, 'auth.loginLink');
  });

  r.post('/logout', async (req, res) => {
    if (req.auth) await revokeSession(ctx.db, req.auth.id, 'logout');
    res.clearCookie(sessionCookieName(ctx.config), { path: '/', httpOnly: true, secure: ctx.config.cookieSecure, sameSite: 'lax' });
    res.json({ ok: true });
  });

  r.get('/me', requireUser(), async (req, res) => {
    res.json(await meResponse(ctx, req.auth!));
  });

  r.post('/change-password', requireUser(), async (req, res) => {
    const { currentPassword, newPassword } = body(z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().max(200) }), req);
    await changeOwnPassword(ctx, req.auth!.user.id, req.auth!.id, currentPassword, newPassword);
    res.json({ ok: true });
  });

  // Admin-issued reset links: GET validates, POST consumes. No email service needed.
  r.get('/reset/:token', limiter, async (req, res) => {
    const row = await findValidResetToken(ctx.db, String(req.params.token));
    if (!row) throw new AppError('NOT_FOUND', 'This reset link is invalid or has expired');
    res.json({ username: row.user.username, displayName: row.user.displayName });
  });

  r.post('/reset/:token', limiter, async (req, res) => {
    const { newPassword } = body(z.object({ newPassword: passwordSchema }), req);
    const row = await findValidResetToken(ctx.db, String(req.params.token));
    if (!row) throw new AppError('NOT_FOUND', 'This reset link is invalid or has expired');
    const claimed = await ctx.db.passwordResetToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) throw new AppError('NOT_FOUND', 'This reset link was already used');
    await ctx.db.user.update({ where: { id: row.userId }, data: { passwordHash: await hashPassword(newPassword), mustChangePassword: false } });
    await revokeUserSessions(ctx.db, row.userId, 'password reset');
    await clearThrottle(ctx.db, `login:user:${row.user.username}`);
    await writeAudit(ctx.db, { userId: row.userId, role: row.user.role, label: row.user.username, ip: req.ip, requestId: req.requestId }, { action: 'auth.passwordReset', entityType: 'User', entityId: row.userId });
    res.json({ ok: true });
  });

  r.post('/revoke-other-sessions', requireUser(), async (req, res) => {
    const actor = actorOf(req);
    await revokeUserSessions(ctx.db, actor.userId!, 'user revoked other sessions', req.auth!.id);
    res.json({ ok: true });
  });

  return r;
}
