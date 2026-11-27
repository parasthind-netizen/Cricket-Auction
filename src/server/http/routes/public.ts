import { Router, type Request, type RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import type { Ctx } from '../../domain/context';
import { buildRosters, buildSnapshot } from '../../domain/snapshot';
import { AppError } from '../../errors';
import { AUDIENCE_SESSION_TTL_MS, audienceCookieName, openAudienceSession, resolveAudienceSession } from '../../services/audience';
import { body } from '../middleware';

export const publicHeaders: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
};

export async function audienceFor(ctx: Ctx, req: Request, auctionId: string) {
  const s = await resolveAudienceSession(ctx.db, req.cookies[audienceCookieName(auctionId)], auctionId);
  if (!s) throw new AppError('UNAUTHENTICATED', 'Open the audience link again', { reason: 'AUDIENCE_SESSION' });
  return s;
}

/** Read-only audience API. Payloads are the allowlisted public projection only. */
export function publicRouter(ctx: Ctx) {
  const r = Router();
  r.use(publicHeaders);
  const limiter = rateLimit({ windowMs: 60_000, limit: ctx.config.isTest ? 100_000 : 120, standardHeaders: 'draft-8', legacyHeaders: false });

  r.post('/access', limiter, async (req, res) => {
    const { token, pin } = body(z.object({ token: z.string().min(16).max(200), pin: z.string().max(12).optional() }), req);
    const s = await openAudienceSession(ctx, token, pin, req.ip ?? 'unknown');
    res.cookie(audienceCookieName(s.auctionId), s.sessionToken, {
      httpOnly: true,
      secure: ctx.config.cookieSecure,
      sameSite: 'lax',
      path: '/',
      maxAge: AUDIENCE_SESSION_TTL_MS,
    });
    res.json({ auctionId: s.auctionId });
  });

  r.get('/auctions/:id/snapshot', async (req, res) => {
    const auctionId = String(req.params.id);
    await audienceFor(ctx, req, auctionId);
    res.json(await buildSnapshot(ctx, auctionId, 'public'));
  });

  r.get('/auctions/:id/rosters', async (req, res) => {
    const auctionId = String(req.params.id);
    await audienceFor(ctx, req, auctionId);
    res.json(await buildRosters(ctx, auctionId, 'public'));
  });

  return r;
}
