import { Router, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { passwordSchema } from '@shared/schemas';
import type { MeResponse } from '@shared/types';
import { z } from 'zod';
import { hashPassword, verifyPassword } from '../../auth/passwords';
import { createSession, findValidResetToken, revokeSession, revokeUserSessions, sessionCookieName } from '../../auth/sessions';
import { checkThrottle, clearThrottle, recordFailure } from '../../auth/throttle';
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
      mustChangePassword: auth.user.mustChangePassword,
    },
    csrfToken: auth.csrfToken,
    captainTeams: teams.map((t) => ({ auctionId: t.auction.id, auctionName: t.auction.name, auctionStatus: t.auction.status, teamId: t.id, teamName: t.name })),
  };
}

export function authRouter(ctx: Ctx) {
  const r = Router();
  const limiter = rateLimit({ windowMs: 60_000, limit: ctx.config.isTest ? 10_000 : 30, standardHeaders: 'draft-8', legacyHeaders: false });

  r.post('/login', limiter, async (req, res) => {
    const { username, password } = body(loginSchema, req);
    const ip = req.ip ?? 'unknown';
    const keys = [`login:user:${username}`, `login:ip:${ip}`];
    for (const k of keys) await checkThrottle(ctx.db, k);
    const user = await ctx.db.user.findUnique({ where: { username } });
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
