import { describe, expect, it } from 'vitest';
import { applyEvent, applySnapshot, initialSync, isRevealHighlight } from '../../src/shared/sync';
import type { AuctionEventMessage, LiveSnapshot } from '../../src/shared/types';
import { redactUrl } from '../../src/server/logger';
import { sanitizeForAudit } from '../../src/server/domain/audit';

const snap = (version: number, now = '2026-01-01T00:00:10.000Z') => ({ version, serverNow: now, auction: {} }) as unknown as LiveSnapshot;
const msg = (eventId: number, version: number, type: AuctionEventMessage['type'], createdAt = '2026-01-01T00:00:09.000Z', snapshotVersion = version): AuctionEventMessage => ({
  auctionId: 'a',
  eventId,
  version,
  type,
  data: { appearanceId: 'x', playing: true },
  createdAt,
  snapshot: snap(snapshotVersion),
});

describe('client sync', () => {
  it('never lets an older snapshot overwrite a newer one', () => {
    let s = applySnapshot(initialSync(), snap(5));
    s = applySnapshot(s, snap(3));
    expect(s.version).toBe(5);
    s = applySnapshot(s, snap(6));
    expect(s.version).toBe(6);
  });

  it('plays effects only for fresh, new, unseen events after the initial snapshot', () => {
    // Before the initial snapshot: state updates, but no effects.
    let r = applyEvent(initialSync(), msg(1, 1, 'BID_ACCEPTED'));
    expect(r.effect).toBeNull();
    let s = applySnapshot(r.state, snap(4));
    // Event already covered by the snapshot: silent.
    r = applyEvent(s, msg(4, 4, 'LOT_SOLD'));
    expect(r.effect).toBeNull();
    // New fresh event: effect.
    r = applyEvent(r.state, msg(5, 5, 'LOT_SOLD'));
    expect(r.effect?.kind).toBe('SOLD');
    s = r.state;
    // Duplicate delivery: silent.
    expect(applyEvent(s, msg(5, 5, 'LOT_SOLD')).effect).toBeNull();
    // Stale event replayed later (old createdAt): silent but state still converges.
    r = applyEvent(s, msg(6, 6, 'BID_ACCEPTED', '2025-12-31T23:00:00.000Z', 7));
    expect(r.effect).toBeNull();
    expect(r.state.version).toBe(7);
  });

  it('a snapshot newer than the event version still applies (gap-free state)', () => {
    const s = applySnapshot(initialSync(), snap(1));
    const r = applyEvent(s, msg(2, 2, 'BID_ACCEPTED', undefined, 9));
    expect(r.state.version).toBe(9);
    expect(r.effect?.kind).toBe('BID');
  });
});

describe('redaction', () => {
  it('removes audience and reset tokens from logged URLs', () => {
    expect(redactUrl('/live/abcdefghijklmnopqrstu?projector=1')).toBe('/live/[REDACTED]?projector=1');
    expect(redactUrl('/api/auth/reset/abcdefghijklmnop')).toBe('/api/auth/reset/[REDACTED]');
    expect(redactUrl('/x?token=secret&a=1')).toBe('/x?token=[REDACTED]&a=1');
  });
  it('plays a reveal effect for a fresh reveal step, but not for stopping or a replayed snapshot', () => {
    const reveal = (eventId: number, version: number, data: Record<string, unknown>) => ({ ...msg(eventId, version, 'RESULTS_REVEAL'), data });
    const s = applySnapshot(initialSync(), snap(10));
    const r = applyEvent(s, reveal(11, 11, { step: 5, kind: 'TEAM', rank: 1 }));
    expect(r.effect?.kind).toBe('REVEAL');
    expect(isRevealHighlight(r.effect!.data)).toBe(true);
    expect(isRevealHighlight({ step: 3, kind: 'TEAM', rank: 3 })).toBe(false);
    expect(applyEvent(r.state, reveal(12, 12, { step: null })).effect).toBeNull();
    // A reconnect snapshot that already includes the step stays silent.
    expect(applyEvent(applySnapshot(s, snap(11)), reveal(11, 11, { step: 5, kind: 'TEAM', rank: 1 })).effect).toBeNull();
  });

  it('strips secrets from audit snapshots', () => {
    expect(sanitizeForAudit({ name: 'x', passwordHash: 'h', nested: { tokenHash: 't', ok: 1 } })).toEqual({ name: 'x', passwordHash: '[redacted]', nested: { tokenHash: '[redacted]', ok: 1 } });
  });
});
