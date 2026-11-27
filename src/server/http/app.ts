import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Ctx } from '../domain/context';
import { redactUrl } from '../logger';
import { csrfCheck, errorHandler, loadSession, noStore, originCheck, requestId } from './middleware';
import { adminRouter, type RealtimeInfo } from './routes/admin';
import { authRouter } from './routes/auth';
import { captainRouter } from './routes/captain';
import { mediaHandler } from './routes/media';
import { publicHeaders, publicRouter } from './routes/public';

function trustProxyValue(v: string): boolean | number | string {
  if (/^\d+$/.test(v)) return Number(v);
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v;
}

export function createApp(ctx: Ctx, realtime: RealtimeInfo) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxyValue(ctx.config.trustProxy));
  app.set('etag', false);

  app.use(requestId());
  app.use(
    pinoHttp({
      logger: ctx.log,
      genReqId: (req) => (req as express.Request).requestId,
      autoLogging: { ignore: (req) => req.url === '/api/health' || req.url?.startsWith('/assets/') === true },
      serializers: {
        req: (req) => ({ id: req.id, method: req.method, url: redactUrl(req.url), remoteAddress: req.remoteAddress }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    }),
  );

  const host = new URL(ctx.config.baseUrl).host;
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          mediaSrc: ["'self'", 'blob:', 'data:'],
          fontSrc: ["'self'", 'data:'],
          connectSrc: ["'self'", `wss://${host}`, ...(ctx.config.isProd ? [] : [`ws://${host}`])],
          frameAncestors: ["'none'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          ...(ctx.config.isProd ? { upgradeInsecureRequests: [] } : {}),
        },
      },
      referrerPolicy: { policy: 'no-referrer' },
      crossOriginEmbedderPolicy: false,
      hsts: ctx.config.isProd ? { maxAge: 31536000, includeSubDomains: false } : false,
    }),
  );
  app.use((_req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  app.use(loadSession(ctx));

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ status: 'ok' });
  });
  app.get('/api/ready', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      await ctx.db.$queryRaw`SELECT 1`;
      const pending = await ctx.db.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM "_prisma_migrations" WHERE finished_at IS NULL`;
      if (Number(pending[0]?.n ?? 0) > 0) return void res.status(503).json({ status: 'migrating' });
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'database unavailable' });
    }
  });

  app.use('/api', noStore(), originCheck(ctx));
  app.use('/api/auth', (req, res, next) => (req.path === '/login' || req.path.startsWith('/reset/') ? next() : csrfCheck()(req, res, next)), authRouter(ctx));
  app.use('/api/admin', csrfCheck(), adminRouter(ctx, realtime));
  app.use('/api/captain', csrfCheck(), captainRouter(ctx));
  app.use('/api/public', publicRouter(ctx));
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Unknown API endpoint' } });
  });
  app.get('/media/:id', mediaHandler(ctx));

  if (ctx.config.serveClient) {
    const dist = ctx.config.clientDistDir;
    const indexFile = path.join(dist, 'index.html');
    app.use(
      '/assets',
      express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '365d', index: false, fallthrough: false }),
    );
    app.use(express.static(dist, { index: false, maxAge: '1d' }));
    app.get('/live/{*rest}', publicHeaders, (_req, res) => {
      res.sendFile(indexFile);
    });
    app.get('/{*rest}', (_req, res) => {
      if (!fs.existsSync(indexFile)) return void res.status(503).send('Client build missing. Run npm run build.');
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(indexFile);
    });
  }

  app.use(errorHandler(ctx));
  return app;
}
