import crypto from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError, type ZodType } from 'zod';
import type { ApiErrorBody } from '@shared/types';
import { resolveSession, sessionCookieName, type AuthedSession } from '../auth/sessions';
import type { Actor, Ctx } from '../domain/context';
import { AppError, forbidden } from '../errors';
import { timingSafeEqualStr } from '../crypto';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      requestId: string;
      cookies: Record<string, string>;
      auth: AuthedSession | null;
    }
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k || k in out) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function requestId(): RequestHandler {
  return (req, res, next) => {
    const incoming = req.header('x-request-id');
    req.requestId = incoming && /^[A-Za-z0-9-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    next();
  };
}

export function loadSession(ctx: Ctx): RequestHandler {
  return async (req, _res, next) => {
    req.cookies = parseCookies(req.headers.cookie);
    req.auth = await resolveSession(ctx.db, ctx.config, req.cookies[sessionCookieName(ctx.config)]);
    next();
  };
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Reject cross-origin mutations (defence in depth with SameSite cookies and CSRF tokens). */
export function originCheck(ctx: Ctx): RequestHandler {
  return (req, _res, next) => {
    if (!MUTATING.has(req.method)) return next();
    const origin = req.header('origin');
    if (origin) {
      if (!ctx.config.allowedOrigins.includes(origin) && !(!ctx.config.isProd && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) {
        throw new AppError('CSRF', 'Cross-origin request blocked');
      }
    } else if (ctx.config.isProd && req.cookies && Object.keys(req.cookies).length > 0) {
      const referer = req.header('referer');
      if (!referer || !ctx.config.allowedOrigins.some((o) => referer.startsWith(o + '/'))) {
        throw new AppError('CSRF', 'Missing request origin');
      }
    }
    next();
  };
}

/** Double-submit style CSRF token bound to the server-side session. */
export function csrfCheck(): RequestHandler {
  return (req, _res, next) => {
    if (!MUTATING.has(req.method) || !req.auth) return next();
    const token = req.header('x-csrf-token') ?? '';
    if (!timingSafeEqualStr(token, req.auth.csrfToken)) throw new AppError('CSRF', 'Security token missing or expired. Reload the page.');
    next();
  };
}

const PASSWORD_CHANGE_ALLOWED = ['/api/auth/me', '/api/auth/change-password', '/api/auth/logout'];

export function requireUser(...roles: Array<'ADMIN' | 'CAPTAIN'>): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) throw new AppError('UNAUTHENTICATED', 'Please sign in');
    if (roles.length && !roles.includes(req.auth.user.role)) throw forbidden();
    // Captains have no password (they sign in with emailed codes), so only admins can be held here.
    if (req.auth.user.mustChangePassword && req.auth.user.role !== 'CAPTAIN' && !PASSWORD_CHANGE_ALLOWED.includes(req.originalUrl.split('?')[0]!)) {
      throw new AppError('PASSWORD_CHANGE_REQUIRED', 'Change your temporary password to continue');
    }
    next();
  };
}

export function actorOf(req: Request): Actor {
  if (!req.auth) throw new AppError('UNAUTHENTICATED', 'Please sign in');
  return {
    userId: req.auth.user.id,
    role: req.auth.user.role,
    label: req.auth.user.username,
    ip: req.ip ?? null,
    requestId: req.requestId,
  };
}

export function body<T>(schema: ZodType<T>, req: Request): T {
  const r = schema.safeParse(req.body);
  if (!r.success) throw new AppError('VALIDATION', r.error.issues[0]?.message ?? 'Invalid request', { details: r.error.issues });
  return r.data;
}

export function noStore(): RequestHandler {
  return (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };
}

export function errorHandler(ctx: Ctx) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    let e: AppError;
    if (err instanceof AppError) e = err;
    else if (err instanceof ZodError) e = new AppError('VALIDATION', err.issues[0]?.message ?? 'Invalid request', { details: err.issues });
    else if ((err as { type?: string })?.type === 'entity.too.large') e = new AppError('VALIDATION', 'Request body too large');
    else if ((err as { code?: string })?.code === 'LIMIT_FILE_SIZE') e = new AppError('VALIDATION', 'File is too large');
    else if ((err as { type?: string })?.type === 'entity.parse.failed') e = new AppError('VALIDATION', 'Malformed JSON body');
    else {
      ctx.log.error({ err, requestId: req.requestId, path: req.path }, 'unhandled error');
      e = new AppError('INTERNAL', 'Something went wrong. Please try again.');
    }
    if (e.status >= 500) ctx.log.error({ code: e.code, requestId: req.requestId }, e.message);
    const payload: ApiErrorBody = {
      error: { code: e.code, message: e.message, reason: e.reason, details: ctx.config.isProd && e.status >= 500 ? undefined : e.details, requestId: req.requestId },
    };
    if (!res.headersSent) res.status(e.status).json(payload);
  };
}
