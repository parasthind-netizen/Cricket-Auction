import type { AppConfig } from '../config';
import type { Db } from '../db';
import type { Logger } from '../logger';

export interface Ctx {
  db: Db;
  log: Logger;
  config: AppConfig;
}

export type ActorRole = 'ADMIN' | 'CAPTAIN' | 'SYSTEM';

export interface Actor {
  userId: string | null;
  role: ActorRole;
  label: string;
  ip?: string | null;
  requestId?: string | null;
}

export const SYSTEM_ACTOR: Actor = { userId: null, role: 'SYSTEM', label: 'system' };
