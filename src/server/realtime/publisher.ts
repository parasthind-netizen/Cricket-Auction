/**
 * Durable outbox publisher. Commands write AuctionEvent rows in the same
 * transaction as the state change; pg_notify wakes this publisher after
 * commit, and a polling loop covers missed notifications. Rows are published
 * in id order (= version order per auction) and then marked published. A
 * crash between emit and mark re-emits on restart; clients ignore duplicates
 * by version/event id, and stale events never trigger sounds.
 */
import pg from 'pg';
import type { AuctionEventMessage, AuctionEventType, LiveSnapshot } from '@shared/types';
import type { Ctx } from '../domain/context';
import { buildSnapshot, type Audience } from '../domain/snapshot';
import { roomFor, type Realtime } from './io';

const PUBLIC_DATA_KEYS = new Set(['appearanceId', 'teamId', 'amount', 'sequence', 'extended', 'playerName', 'status', 'playing', 'requeued', 'roundNumber', 'basePrice', 'deadlineAt', 'addedSeconds', 'slot', 'step', 'kind', 'rank', 'countdownSec']);

/** Event payloads sent to non-admin audiences are filtered through an allowlist too. */
export function filterEventData(data: Record<string, unknown>, audience: Audience): Record<string, unknown> {
  if (audience === 'admin') return data;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data ?? {})) if (PUBLIC_DATA_KEYS.has(k)) out[k] = v;
  return out;
}

export class OutboxPublisher {
  private listener: pg.Client | null = null;
  private running = false;
  private pending = false;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  lastPublishedAt: Date | null = null;
  publishedCount = 0;

  constructor(
    private readonly ctx: Ctx,
    private readonly realtime: Realtime,
  ) {}

  async start() {
    this.timer = setInterval(() => this.kick(), 500);
    await this.connectListener();
    this.kick();
  }

  private async connectListener() {
    if (this.stopped) return;
    try {
      const client = new pg.Client({ connectionString: this.ctx.config.databaseUrl });
      client.on('notification', () => this.kick());
      client.on('error', (err) => {
        this.ctx.log.warn({ err }, 'outbox LISTEN connection lost; reconnecting');
        this.listener = null;
        setTimeout(() => void this.connectListener(), 1000);
      });
      await client.connect();
      await client.query('LISTEN auction_outbox');
      this.listener = client;
    } catch (err) {
      this.ctx.log.warn({ err }, 'outbox LISTEN failed; polling only, retrying');
      setTimeout(() => void this.connectListener(), 2000);
    }
  }

  kick() {
    if (this.stopped) return;
    if (this.running) {
      this.pending = true;
      return;
    }
    this.running = true;
    this.flush()
      .catch((err) => this.ctx.log.error({ err }, 'outbox flush failed'))
      .finally(() => {
        this.running = false;
        if (this.pending) {
          this.pending = false;
          this.kick();
        }
      });
  }

  private async flush() {
    for (let i = 0; i < 50; i++) {
      const rows = await this.ctx.db.auctionEvent.findMany({ where: { publishedAt: null }, orderBy: { id: 'asc' }, take: 200 });
      if (rows.length === 0) return;
      const byAuction = new Map<string, typeof rows>();
      for (const r of rows) {
        const list = byAuction.get(r.auctionId) ?? [];
        list.push(r);
        byAuction.set(r.auctionId, list);
      }
      for (const [auctionId, events] of byAuction) {
        const snapshots: Partial<Record<Audience, LiveSnapshot>> = {};
        for (const audience of ['public', 'captain', 'admin'] as Audience[]) {
          if (this.realtime.roomSize(roomFor(auctionId, audience)) === 0) continue;
          const snap = await buildSnapshot(this.ctx, auctionId, audience);
          if (audience === 'admin') (snap as LiveSnapshot & { connections?: unknown }).connections = await this.realtime.connectionInfo(auctionId);
          snapshots[audience] = snap;
        }
        for (const ev of events) {
          for (const audience of Object.keys(snapshots) as Audience[]) {
            const message: AuctionEventMessage = {
              auctionId,
              eventId: ev.id,
              version: ev.version,
              type: ev.type as AuctionEventType,
              data: filterEventData(ev.data as Record<string, unknown>, audience),
              createdAt: ev.createdAt.toISOString(),
              snapshot: snapshots[audience]!,
            };
            this.realtime.broadcast(auctionId, audience, message);
          }
        }
        await this.ctx.db.auctionEvent.updateMany({ where: { id: { in: events.map((e) => e.id) } }, data: { publishedAt: new Date() } });
        this.publishedCount += events.length;
        this.lastPublishedAt = new Date();
      }
    }
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.listener?.end().catch(() => {});
  }
}
