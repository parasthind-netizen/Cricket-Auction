/**
 * Live auction connection: Socket.IO subscription + authoritative snapshots.
 * See shared/sync.ts for the convergence rules. Bidding is disabled unless the
 * connection is `live` and synchronised; nothing is queued while offline.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { AnyCommand } from '@shared/schemas';
import { applyEvent, applySnapshot, initialSync, type Effect, type SyncState } from '@shared/sync';
import type { AuctionEventMessage, CommandResult, ConnectionInfo, LiveSnapshot, PublicLot, RostersPayload } from '@shared/types';
import { api } from './api';
import { newKey } from './keys';

export type LiveMode = 'admin' | 'captain' | 'audience';
export type ConnState = 'connecting' | 'live' | 'reconnecting' | 'offline' | 'error' | 'revoked';

export interface LiveState<S extends LiveSnapshot> {
  conn: ConnState;
  synced: boolean;
  snapshot: S | null;
  receivedAt: number;
  rtt: number;
  myTeamId: string | null;
  error: string | null;
}

const FATAL = new Set(['UNAUTHENTICATED', 'AUDIENCE_SESSION', 'PASSWORD_CHANGE_REQUIRED', 'HANDSHAKE_FAILED']);

function waitConnected(socket: Socket, ms: number) {
  return new Promise<void>((resolve, reject) => {
    if (socket.connected) return resolve();
    const t = setTimeout(() => reject(new Error('offline')), ms);
    socket.once('connect', () => {
      clearTimeout(t);
      resolve();
    });
  });
}

export function useLiveAuction<S extends LiveSnapshot = LiveSnapshot>(
  auctionId: string | null,
  mode: LiveMode,
  opts: { onEffect?: (effect: Effect, snapshot: S) => void; onSnapshot?: (s: S) => void } = {},
) {
  const [state, setState] = useState<LiveState<S>>({ conn: 'connecting', synced: false, snapshot: null, receivedAt: 0, rtt: 0, myTeamId: null, error: null });
  const syncRef = useRef<SyncState<S>>(initialSync<S>());
  const socketRef = useRef<Socket | null>(null);
  const effectRef = useRef(opts.onEffect);
  const snapRef = useRef(opts.onSnapshot);
  effectRef.current = opts.onEffect;
  snapRef.current = opts.onSnapshot;

  const resync = useCallback(() => {
    const socket = socketRef.current;
    if (!socket?.connected || !auctionId) return;
    socket.timeout(8000).emit('snapshot', { auctionId }, (err: unknown, res: { ok: boolean; snapshot?: S }) => {
      if (err || !res?.ok || !res.snapshot) return;
      const before = syncRef.current.version;
      syncRef.current = applySnapshot(syncRef.current, res.snapshot);
      if (syncRef.current.version >= before) {
        setState((s) => ({ ...s, snapshot: syncRef.current.snapshot, receivedAt: performance.now() }));
        snapRef.current?.(syncRef.current.snapshot!);
      }
    });
  }, [auctionId]);

  useEffect(() => {
    if (!auctionId) return;
    syncRef.current = initialSync<S>();
    setState({ conn: 'connecting', synced: false, snapshot: null, receivedAt: 0, rtt: 0, myTeamId: null, error: null });
    const socket = io({
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      withCredentials: true,
      auth: { mode, auctionId },
      reconnectionDelay: 400,
      reconnectionDelayMax: 4000,
      timeout: 10_000,
    });
    socketRef.current = socket;

    const subscribe = () => {
      socket.timeout(10_000).emit('subscribe', { auctionId }, (err: unknown, res: { ok: boolean; snapshot?: S; myTeamId?: string; error?: { message: string; code: string } }) => {
        if (err) return setState((s) => ({ ...s, conn: 'reconnecting', synced: false }));
        if (!res.ok || !res.snapshot) {
          return setState((s) => ({ ...s, conn: 'error', synced: false, error: res.error?.message ?? 'Unable to subscribe' }));
        }
        syncRef.current = applySnapshot(syncRef.current, res.snapshot);
        setState((s) => ({ ...s, conn: 'live', synced: true, error: null, snapshot: syncRef.current.snapshot, receivedAt: performance.now(), myTeamId: res.myTeamId ?? s.myTeamId }));
        snapRef.current?.(syncRef.current.snapshot!);
      });
    };

    const ping = () => {
      if (!socket.connected) return;
      const t0 = performance.now();
      socket.timeout(5000).emit('time:ping', Date.now(), (err: unknown) => {
        if (!err) setState((s) => ({ ...s, rtt: Math.round(performance.now() - t0) }));
      });
    };

    socket.on('connect', () => {
      setState((s) => ({ ...s, conn: 'connecting', synced: false }));
      subscribe();
      ping();
    });
    socket.on('disconnect', () => setState((s) => (s.conn === 'revoked' || s.conn === 'error' ? s : { ...s, conn: navigator.onLine ? 'reconnecting' : 'offline', synced: false })));
    socket.on('connect_error', (err: Error) => {
      if (FATAL.has(err.message)) {
        socket.disconnect();
        setState((s) => ({ ...s, conn: 'error', synced: false, error: err.message }));
      } else {
        setState((s) => ({ ...s, conn: navigator.onLine ? 'reconnecting' : 'offline', synced: false }));
      }
    });
    socket.on('auction:event', (msg: AuctionEventMessage<S>) => {
      const before = syncRef.current.version;
      const r = applyEvent(syncRef.current, msg);
      syncRef.current = r.state;
      if (r.state.version > before) {
        setState((s) => ({ ...s, snapshot: r.state.snapshot, receivedAt: performance.now() }));
        snapRef.current?.(r.state.snapshot!);
      }
      if (r.effect && r.state.snapshot) effectRef.current?.(r.effect, r.state.snapshot);
    });
    socket.on('presence', (p: { auctionId: string; connections: ConnectionInfo }) => {
      if (p.auctionId !== auctionId) return;
      setState((s) => (s.snapshot && 'connections' in s.snapshot ? { ...s, snapshot: { ...s.snapshot, connections: p.connections } } : s));
    });
    socket.on('access:revoked', (p: { reason: string }) => {
      setState((s) => ({ ...s, conn: 'revoked', synced: false, error: p?.reason ?? 'Access revoked' }));
    });

    const pingTimer = setInterval(ping, 10_000);
    const resyncTimer = setInterval(() => resync(), 20_000);
    // Phones pause background tabs: catch up the moment the screen is back (tab shown,
    // window focused, page restored from the back/forward cache) and on reconnect.
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (!socket.connected) socket.connect();
      resync();
    };
    const onOffline = () => setState((s) => ({ ...s, conn: 'offline', synced: false }));
    const onOnline = () => {
      if (!socket.connected) socket.connect();
      resync();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    window.addEventListener('pageshow', onVisible);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      clearInterval(pingTimer);
      clearInterval(resyncTimer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('pageshow', onVisible);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      socket.removeAllListeners();
      socket.close();
      socketRef.current = null;
    };
  }, [auctionId, mode, resync]);

  /**
   * Send a command over the socket. The same idempotency key is reused if the
   * acknowledgement is lost, so a retry can never duplicate a bid or sale.
   */
  const command = useCallback(
    async (command: AnyCommand, o: { idempotencyKey?: string; expectedVersion?: number } = {}): Promise<CommandResult & { snapshot?: S }> => {
      const socket = socketRef.current;
      if (!socket?.connected || !auctionId) throw new Error('You are offline. Reconnect before trying again.');
      const envelope = { idempotencyKey: o.idempotencyKey ?? newKey(), auctionId, expectedVersion: o.expectedVersion, command };
      const send = () =>
        new Promise<CommandResult & { snapshot?: S }>((resolve, reject) =>
          socket.timeout(8000).emit('command', envelope, (err: unknown, res: CommandResult & { snapshot?: S }) => (err ? reject(err) : resolve(res))),
        );
      let res: CommandResult & { snapshot?: S };
      try {
        res = await send();
      } catch {
        await waitConnected(socket, 8000);
        res = await send();
      }
      if (res.snapshot) {
        syncRef.current = applySnapshot(syncRef.current, res.snapshot);
        setState((s) => ({ ...s, snapshot: syncRef.current.snapshot, receivedAt: performance.now() }));
      }
      return res;
    },
    [auctionId],
  );

  return { ...state, command, resync };
}

/** Countdown in ms, from the snapshot's remaining time and local monotonic time. */
export function useCountdown(lot: PublicLot | null | undefined, receivedAt: number, rtt: number): number | null {
  const [now, setNow] = useState(() => performance.now());
  const live = lot?.status === 'LIVE';
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => setNow(performance.now()), 100);
    return () => clearInterval(id);
  }, [live]);
  if (!lot || lot.remainingMs === null) return null;
  if (lot.status !== 'LIVE') return lot.remainingMs;
  return Math.max(0, lot.remainingMs - elapsedSince(now, receivedAt) - rtt / 2);
}

/**
 * Time since the snapshot arrived. `now` only ticks while a timer runs, so when a
 * new timer starts it still holds the moment the previous one stopped (or the
 * page loaded); counting from that stale value would add the idle gap to the
 * clock and flash a far too large number ("starts in 312") for the first frame.
 */
function elapsedSince(now: number, receivedAt: number) {
  return Math.max(0, now - receivedAt);
}

export function useRosters(auctionId: string | null, rostersVersion: number | undefined, mode: LiveMode) {
  const [data, setData] = useState<RostersPayload | null>(null);
  useEffect(() => {
    if (!auctionId || rostersVersion === undefined) return;
    const url =
      mode === 'admin' ? `/api/admin/auctions/${auctionId}/rosters` : mode === 'captain' ? `/api/captain/auctions/${auctionId}/rosters` : `/api/public/auctions/${auctionId}/rosters`;
    let cancelled = false;
    api
      .get<RostersPayload>(url)
      .then((r) => !cancelled && setData(r))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [auctionId, rostersVersion, mode]);
  return data;
}

/**
 * Remaining ms of the event's start countdown, ticking locally from the moment
 * the snapshot arrived (same clock handling as the lot timer). null when none.
 */
export function useStartCountdown(countdownMs: number | null | undefined, receivedAt: number, rtt: number): number | null {
  const [now, setNow] = useState(() => performance.now());
  const left = countdownMs ? countdownMs - elapsedSince(now, receivedAt) - rtt / 2 : 0;
  const running = left > 0;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(performance.now()), 100);
    return () => clearInterval(id);
  }, [running]);
  return running ? left : null;
}
