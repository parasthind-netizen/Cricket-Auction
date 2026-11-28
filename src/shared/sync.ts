/**
 * Client state convergence, shared so it can be tested in Node.
 *
 *  - State only moves forward: a snapshot/event with version <= current is ignored
 *    for state purposes, so an older snapshot can never overwrite a newer one.
 *  - Every broadcast carries a full snapshot (version >= event version), so a
 *    missed event cannot leave the client inconsistent; clients also resync on
 *    reconnect and periodically.
 *  - Effects (sounds/celebrations) fire only for fresh, unseen events newer than
 *    anything already applied. Initial/reconnect snapshots and replays are silent.
 */
import type { AuctionEventMessage, AuctionEventType, LiveSnapshot } from './types';

export const EFFECT_FRESH_MS = 6000;

export type EffectKind = 'BID' | 'SOLD' | 'UNSOLD' | 'PLAYER_INTRO' | 'MUSIC_ON' | 'MUSIC_OFF' | 'CANCELLED' | 'PAUSED' | 'RESUMED' | 'REVEAL';

export interface Effect {
  kind: EffectKind;
  eventId: number;
  version: number;
  data: Record<string, unknown>;
}

export interface SyncState<S extends LiveSnapshot = LiveSnapshot> {
  snapshot: S | null;
  version: number;
  /** Highest version whose effects have been considered (fired or suppressed). */
  effectVersion: number;
  seen: number[];
}

export function initialSync<S extends LiveSnapshot>(): SyncState<S> {
  return { snapshot: null, version: -1, effectVersion: -1, seen: [] };
}

/** Apply an authoritative snapshot (initial load, reconnect, periodic resync). Never plays effects. */
export function applySnapshot<S extends LiveSnapshot>(state: SyncState<S>, snapshot: S): SyncState<S> {
  if (snapshot.version < state.version) return state;
  return {
    snapshot,
    version: snapshot.version,
    effectVersion: Math.max(state.effectVersion, snapshot.version),
    seen: state.seen,
  };
}

function effectFor(type: AuctionEventType, data: Record<string, unknown>): EffectKind | null {
  switch (type) {
    case 'BID_ACCEPTED':
      return 'BID';
    case 'LOT_SOLD':
      return 'SOLD';
    case 'LOT_UNSOLD':
      return 'UNSOLD';
    case 'LOT_CANCELLED':
      return 'CANCELLED';
    case 'LOT_ON_DECK':
      return data.appearanceId ? 'PLAYER_INTRO' : null;
    case 'LOT_STARTED':
      return 'PLAYER_INTRO';
    case 'MUSIC_CUE':
      return data.playing ? 'MUSIC_ON' : 'MUSIC_OFF';
    case 'RECOVERY_PAUSE':
      return 'PAUSED';
    case 'RESULTS_REVEAL':
      return data.step !== null && data.step !== undefined ? 'REVEAL' : null;
    case 'AUCTION_STATUS':
      return data.status === 'PAUSED' ? 'PAUSED' : data.status === 'LIVE' ? 'RESUMED' : null;
    default:
      return null;
  }
}

export function applyEvent<S extends LiveSnapshot>(state: SyncState<S>, msg: AuctionEventMessage<S>): { state: SyncState<S>; effect: Effect | null } {
  let next = state;
  if (msg.snapshot && msg.snapshot.version > state.version) {
    next = { ...next, snapshot: msg.snapshot, version: msg.snapshot.version };
  }
  let effect: Effect | null = null;
  const unseen = !state.seen.includes(msg.eventId);
  const armed = state.snapshot !== null; // effects only after the initial snapshot
  const age = Date.parse(msg.snapshot?.serverNow ?? msg.createdAt) - Date.parse(msg.createdAt);
  if (armed && unseen && msg.version > state.effectVersion && age < EFFECT_FRESH_MS) {
    const kind = effectFor(msg.type, msg.data);
    if (kind) effect = { kind, eventId: msg.eventId, version: msg.version, data: msg.data };
  }
  if (msg.version > next.effectVersion && armed) next = { ...next, effectVersion: msg.version };
  next = { ...next, seen: unseen ? [...state.seen.slice(-200), msg.eventId] : state.seen };
  return { state: next, effect };
}

/** Results-reveal moments that get the big sound and confetti: the top buy, the #1 squad and the final standings. */
export function isRevealHighlight(data: Record<string, unknown>): boolean {
  return data.kind === 'TOP_BUY' || data.kind === 'STANDINGS' || (data.kind === 'TEAM' && data.rank === 1);
}
