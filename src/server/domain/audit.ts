import type { Db, Tx } from '../db';
import { Prisma } from '../db';
import type { Actor } from './context';

const SECRET_KEY_RE = /password|hash|token|secret|csrf|pin|cookie|encrypted/i;

/** Remove secrets recursively before persisting before/after snapshots. */
export function sanitizeForAudit(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (depth > 6) return '[truncated]';
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => sanitizeForAudit(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_RE.test(k) ? '[redacted]' : sanitizeForAudit(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 2000) return value.slice(0, 2000) + '…';
  return value;
}

export interface AuditEntry {
  action: string;
  auctionId?: string | null;
  entityType?: string;
  entityId?: string | null;
  reason?: string | null;
  before?: unknown;
  after?: unknown;
}

export async function writeAudit(db: Db | Tx, actor: Actor, entry: AuditEntry): Promise<void> {
  await db.auditLog.create({
    data: {
      actorUserId: actor.userId,
      actorLabel: actor.label,
      action: entry.action,
      auctionId: entry.auctionId ?? null,
      entityType: entry.entityType ?? null,
      entityId: entry.entityId ?? null,
      reason: entry.reason ?? null,
      before: entry.before === undefined ? Prisma.DbNull : (sanitizeForAudit(entry.before) as Prisma.InputJsonValue),
      after: entry.after === undefined ? Prisma.DbNull : (sanitizeForAudit(entry.after) as Prisma.InputJsonValue),
      ip: actor.ip ?? null,
      requestId: actor.requestId ?? null,
    },
  });
}
