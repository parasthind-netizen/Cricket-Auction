import { EventEmitter } from 'node:events';

/**
 * In-process notifications from admin mutations to the realtime layer
 * (e.g. disconnect sockets immediately when access is revoked).
 * Persistent state changes are always committed to PostgreSQL first.
 */
export interface BusEvents {
  'captain-access-changed': { auctionId: string; userIds: string[] };
  'user-sessions-revoked': { userId: string };
  'audience-access-changed': { auctionId: string };
}

class TypedBus extends EventEmitter {
  emitTyped<K extends keyof BusEvents>(event: K, payload: BusEvents[K]) {
    this.emit(event, payload);
  }
  onTyped<K extends keyof BusEvents>(event: K, listener: (p: BusEvents[K]) => void) {
    this.on(event, listener);
    return () => this.off(event, listener);
  }
}

export const bus = new TypedBus();
bus.setMaxListeners(50);
