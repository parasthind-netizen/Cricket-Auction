/**
 * Socket.IO server.
 *
 * Handshake: cookies carry either the user session (admin/captain) or the
 * per-auction audience session. Origins are validated before the upgrade.
 *
 * Subscription/snapshot handshake: the client emits `subscribe`; the server
 * JOINS THE ROOM FIRST and only then reads the snapshot and acknowledges it.
 * Any change committed after the join is broadcast to the socket; anything
 * committed before the read is in the snapshot. Clients keep the highest
 * version, so overlap is harmless and nothing is missed.
 */
import type http from 'node:http';
import { Server, type Socket } from 'socket.io';
import type { AnyCommand } from '@shared/schemas';
import type { AuctionEventMessage, CommandResult, ConnectionInfo, LiveSnapshot } from '@shared/types';
import { resolveSession, sessionCookieName } from '../auth/sessions';
import { executeCommand } from '../domain/commands';
import type { Actor, Ctx } from '../domain/context';
import { buildSnapshot, type Audience } from '../domain/snapshot';
import { AppError } from '../errors';
import { parseCookies } from '../http/middleware';
import { audienceCookieName, resolveAudienceSession } from '../services/audience';
import { bus } from './bus';

type SocketData =
  | { kind: 'admin' | 'captain'; userId: string; sessionId: string; displayName: string; username: string; auctionId?: string; teamId?: string }
  | { kind: 'audience'; auctionId: string; audienceSessionId: string; linkId: string };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AppSocket = Socket<any, any, any, SocketData>;

export const roomFor = (auctionId: string, audience: Audience) => `a:${auctionId}:${audience}`;

type Ack = (payload: unknown) => void;

function errPayload(err: unknown) {
  if (err instanceof AppError) return { ok: false, error: { code: err.code, message: err.message, reason: err.reason } };
  return { ok: false, error: { code: 'INTERNAL', message: 'Server error' } };
}

export interface Realtime {
  io: Server;
  connectionInfo(auctionId: string): Promise<ConnectionInfo>;
  socketCount(): number;
  roomSize(room: string): number;
  broadcast(auctionId: string, audience: Audience, message: AuctionEventMessage): void;
  close(): Promise<void>;
}

export function createRealtime(ctx: Ctx, server: http.Server): Realtime {
  const devOrigin = (o: string) => !ctx.config.isProd && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
  const io = new Server(server, {
    path: '/socket.io',
    serveClient: false,
    pingInterval: 15_000,
    pingTimeout: 20_000,
    maxHttpBufferSize: 64 * 1024,
    transports: ['websocket', 'polling'],
    allowRequest: (req, cb) => {
      const origin = req.headers.origin;
      if (!origin) return cb(null, !ctx.config.isProd); // non-browser clients (tests, load script) only outside production
      cb(null, ctx.config.allowedOrigins.includes(origin) || devOrigin(origin));
    },
    cors: ctx.config.isProd ? undefined : { origin: (o, cb) => cb(null, !o || devOrigin(o) || ctx.config.allowedOrigins.includes(o)), credentials: true },
  });

  io.use(async (socket, next) => {
    try {
      const cookies = parseCookies(socket.handshake.headers.cookie);
      const auth = (socket.handshake.auth ?? {}) as { mode?: string; auctionId?: string };
      if (auth.mode === 'audience') {
        const auctionId = String(auth.auctionId ?? '');
        const s = await resolveAudienceSession(ctx.db, cookies[audienceCookieName(auctionId)], auctionId);
        if (!s) return next(new Error('AUDIENCE_SESSION'));
        socket.data = { kind: 'audience', auctionId, audienceSessionId: s.id, linkId: s.linkId };
        return next();
      }
      const session = await resolveSession(ctx.db, ctx.config, cookies[sessionCookieName(ctx.config)]);
      if (!session) return next(new Error('UNAUTHENTICATED'));
      if (session.user.mustChangePassword) return next(new Error('PASSWORD_CHANGE_REQUIRED'));
      socket.data = {
        kind: session.user.role === 'ADMIN' ? 'admin' : 'captain',
        userId: session.user.id,
        sessionId: session.id,
        displayName: session.user.displayName,
        username: session.user.username,
      };
      next();
    } catch (err) {
      ctx.log.error({ err }, 'socket handshake failed');
      next(new Error('HANDSHAKE_FAILED'));
    }
  });

  const presenceChanged = (auctionId?: string) => {
    if (!auctionId) return;
    void connectionInfo(auctionId)
      .then((info) => io.to(roomFor(auctionId, 'admin')).emit('presence', { auctionId, connections: info }))
      .catch(() => {});
  };

  async function connectionInfo(auctionId: string): Promise<ConnectionInfo> {
    const teams = await ctx.db.team.findMany({
      where: { auctionId, archivedAt: null, captainUserId: { not: null } },
      include: { captain: { select: { id: true, displayName: true } } },
      orderBy: { sortOrder: 'asc' },
    });
    const captainSockets = await io.in(roomFor(auctionId, 'captain')).fetchSockets();
    const connected = new Set(captainSockets.map((s) => (s.data as SocketData & { userId?: string }).userId));
    return {
      audienceCount: io.sockets.adapter.rooms.get(roomFor(auctionId, 'public'))?.size ?? 0,
      adminCount: io.sockets.adapter.rooms.get(roomFor(auctionId, 'admin'))?.size ?? 0,
      captains: teams.map((t) => ({
        userId: t.captain!.id,
        displayName: t.captain!.displayName,
        teamId: t.id,
        teamName: t.name,
        connected: connected.has(t.captain!.id),
      })),
    };
  }

  async function snapshotFor(socket: AppSocket, auctionId: string): Promise<{ snapshot: LiveSnapshot; myTeamId?: string }> {
    const d = socket.data;
    if (d.kind === 'admin') {
      const snap = await buildSnapshot(ctx, auctionId, 'admin');
      snap.connections = await connectionInfo(auctionId);
      return { snapshot: snap };
    }
    if (d.kind === 'captain') return { snapshot: await buildSnapshot(ctx, auctionId, 'captain'), myTeamId: d.teamId };
    return { snapshot: await buildSnapshot(ctx, auctionId, 'public') };
  }

  /** Still allowed? Used for revocation checks and before commands. */
  async function stillValid(socket: AppSocket): Promise<boolean> {
    const d = socket.data;
    if (d.kind === 'audience') {
      const s = await ctx.db.audienceSession.findUnique({ where: { id: d.audienceSessionId } });
      if (!s || s.expiresAt.getTime() < Date.now()) return false;
      const link = await ctx.db.audienceLink.findUnique({ where: { id: s.linkId } });
      return !!link && !link.revokedAt;
    }
    const s = await ctx.db.session.findUnique({ where: { id: d.sessionId }, include: { user: true } });
    if (!s || s.revokedAt || s.expiresAt.getTime() < Date.now() || !s.user.isActive) return false;
    if (d.kind === 'captain' && d.auctionId) {
      const team = await ctx.db.team.findFirst({ where: { auctionId: d.auctionId, captainUserId: d.userId, archivedAt: null } });
      if (!team) return false;
    }
    return true;
  }

  function revoke(socket: AppSocket, reason: string) {
    socket.emit('access:revoked' , { reason });
    const auctionId = socket.data.auctionId;
    setTimeout(() => socket.disconnect(true), 50);
    presenceChanged(auctionId);
  }

  io.on('connection', (raw) => {
    const socket = raw as AppSocket;
    const d = socket.data;
    socket.join(d.kind === 'audience' ? `as:${d.audienceSessionId}` : `u:${d.userId}`);

    socket.on('subscribe' , async (payload: { auctionId?: string }, ack: Ack) => {
      if (typeof ack !== 'function') return;
      try {
        const auctionId = String(payload?.auctionId ?? '');
        if (!auctionId) throw new AppError('VALIDATION', 'auctionId required');
        let audience: Audience;
        if (d.kind === 'audience') {
          if (auctionId !== d.auctionId) throw new AppError('FORBIDDEN', 'Not allowed');
          audience = 'public';
        } else if (d.kind === 'captain') {
          const team = await ctx.db.team.findFirst({ where: { auctionId, captainUserId: d.userId, archivedAt: null } });
          if (!team) throw new AppError('FORBIDDEN', 'You are not a captain in this auction');
          d.teamId = team.id;
          audience = 'captain';
        } else {
          const exists = await ctx.db.auction.findUnique({ where: { id: auctionId }, select: { id: true } });
          if (!exists) throw new AppError('NOT_FOUND', 'Auction not found');
          audience = 'admin';
        }
        for (const room of socket.rooms) if (room.startsWith('a:') && room !== roomFor(auctionId, audience)) socket.leave(room);
        d.auctionId = auctionId;
        await socket.join(roomFor(auctionId, audience)); // join BEFORE reading the snapshot
        const result = await snapshotFor(socket, auctionId);
        ack({ ok: true, ...result });
        presenceChanged(auctionId);
      } catch (err) {
        ack(errPayload(err));
      }
    });

    socket.on('snapshot' , async (payload: { auctionId?: string }, ack: Ack) => {
      if (typeof ack !== 'function') return;
      try {
        if (!d.auctionId || payload?.auctionId !== d.auctionId) throw new AppError('FORBIDDEN', 'Subscribe first');
        ack({ ok: true, ...(await snapshotFor(socket, d.auctionId)) });
      } catch (err) {
        ack(errPayload(err));
      }
    });

    socket.on('command' , async (envelope: { auctionId?: string; command?: AnyCommand }, ack: Ack) => {
      if (typeof ack !== 'function') return;
      try {
        if (d.kind === 'audience') throw new AppError('FORBIDDEN', 'The audience view is read-only');
        if (!(await stillValid(socket))) {
          revoke(socket, 'Your session is no longer valid');
          throw new AppError('UNAUTHENTICATED', 'Session expired');
        }
        const actor: Actor = {
          userId: d.userId,
          role: d.kind === 'admin' ? 'ADMIN' : 'CAPTAIN',
          label: d.username,
          ip: socket.handshake.address,
          requestId: `sock-${socket.id}`,
        };
        const result: CommandResult = await executeCommand(ctx, actor, envelope);
        if (!result.ok && envelope?.auctionId && envelope.auctionId === d.auctionId) {
          // Rejections carry the latest authoritative state.
          const snap = await snapshotFor(socket, d.auctionId).catch(() => null);
          return ack({ ...result, ...(snap ?? {}) });
        }
        ack(result);
      } catch (err) {
        ack(errPayload(err));
      }
    });

    socket.on('time:ping' , (t: number, ack: Ack) => {
      if (typeof ack === 'function') ack({ t, serverNow: Date.now() });
    });

    socket.on('disconnect', () => presenceChanged(d.auctionId));
  });

  // Prompt revocation of live access.
  bus.onTyped('captain-access-changed', async ({ auctionId, userIds }) => {
    const sockets = await io.in(roomFor(auctionId, 'captain')).fetchSockets();
    for (const s of sockets) {
      const data = s.data as SocketData;
      if (data.kind === 'captain' && userIds.includes(data.userId)) {
        const team = await ctx.db.team.findFirst({ where: { auctionId, captainUserId: data.userId, archivedAt: null } });
        if (!team || team.id !== data.teamId) revoke(io.sockets.sockets.get(s.id) as AppSocket, 'Your captain access for this auction changed');
      }
    }
    presenceChanged(auctionId);
  });
  bus.onTyped('user-sessions-revoked', async ({ userId }) => {
    const sockets = await io.in(`u:${userId}`).fetchSockets();
    for (const s of sockets) {
      const socket = io.sockets.sockets.get(s.id) as AppSocket | undefined;
      if (socket && !(await stillValid(socket))) revoke(socket, 'Your session was signed out');
    }
  });
  bus.onTyped('audience-access-changed', async ({ auctionId }) => {
    const sockets = await io.in(roomFor(auctionId, 'public')).fetchSockets();
    for (const s of sockets) {
      const socket = io.sockets.sockets.get(s.id) as AppSocket | undefined;
      if (socket && !(await stillValid(socket))) revoke(socket, 'This audience link was changed by the organiser');
    }
  });

  // Safety net: periodically re-validate every socket.
  const sweep = setInterval(async () => {
    for (const socket of io.sockets.sockets.values()) {
      try {
        if (!(await stillValid(socket as AppSocket))) revoke(socket as AppSocket, 'Access expired');
      } catch {
        /* ignore transient DB errors */
      }
    }
  }, 30_000);
  sweep.unref();

  return {
    io,
    connectionInfo,
    socketCount: () => io.sockets.sockets.size,
    roomSize: (room) => io.sockets.adapter.rooms.get(room)?.size ?? 0,
    broadcast: (auctionId, audience, message) => {
      io.to(roomFor(auctionId, audience)).emit('auction:event', message);
    },
    close: async () => {
      clearInterval(sweep);
      await new Promise<void>((resolve) => io.close(() => resolve()));
    },
  };
}
