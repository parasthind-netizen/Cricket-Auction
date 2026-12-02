/**
 * Enrollment links master player records to an auction. Each time a player is
 * put up for bidding is a separate Appearance, so unsold history survives
 * new rounds and profile edits never rewrite past results.
 */
import { z } from 'zod';
import type { Tx } from '../db';
import { invalidState, notFound, REOPEN_HINT } from '../errors';
import type { Auction, Player } from '../generated/prisma/client';
import { writeAudit } from '../domain/audit';
import type { Actor, Ctx } from '../domain/context';
import { applyFemaleFirst, basePriceFor, queueAppearance } from '../domain/lots';
import { emitEvent, withAuctionTx } from '../domain/tx';

const CLOSED = ['COMPLETED', 'ARCHIVED'];

function statusForAvailability(p: Player) {
  return p.availability === 'AVAILABLE' ? 'PENDING' : p.availability === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'WITHDRAWN';
}

export async function enrollPlayers(ctx: Ctx, actor: Actor, auctionId: string, playerIds: string[], opts: { basePriceOverride?: number | null } = {}) {
  return withAuctionTx(ctx, auctionId, async (tx) => {
    const auction = await tx.auction.findUniqueOrThrow({ where: { id: auctionId } });
    if (CLOSED.includes(auction.status)) throw invalidState(auction.status === 'COMPLETED' ? REOPEN_HINT : 'Archived events are read-only');
    const players = await tx.player.findMany({ where: { id: { in: playerIds }, archivedAt: null } });
    const existing = await tx.enrollment.findMany({ where: { auctionId, playerId: { in: playerIds } }, select: { playerId: true } });
    const skip = new Set(existing.map((e) => e.playerId));
    let added = 0;
    for (const p of players) {
      if (skip.has(p.id)) continue;
      const enrollment = await tx.enrollment.create({
        data: { auctionId, playerId: p.id, status: statusForAvailability(p), basePriceOverride: opts.basePriceOverride ?? null, category: p.category },
      });
      if (p.availability === 'AVAILABLE') await queueAppearance(tx, auction, enrollment, p);
      added++;
    }
    if (added) {
      await writeAudit(tx, actor, { action: 'enrollment.add', auctionId, entityType: 'Enrollment', after: { added, requested: playerIds.length } });
      await emitEvent(tx, auctionId, 'QUEUE_CHANGED', { added }, actor.userId);
    }
    return { added, skipped: playerIds.length - added };
  });
}

export const enrollmentUpdateSchema = z.object({
  basePriceOverride: z.number().int().min(1).max(1_000_000_000).nullable().optional(),
  category: z.string().trim().max(40).nullable().optional(),
});

export async function updateEnrollment(ctx: Ctx, actor: Actor, enrollmentId: string, input: unknown) {
  const data = enrollmentUpdateSchema.parse(input);
  const enrollment = await ctx.db.enrollment.findUnique({ where: { id: enrollmentId } });
  if (!enrollment) throw notFound('Enrollment');
  return withAuctionTx(ctx, enrollment.auctionId, async (tx) => {
    const auction = await tx.auction.findUniqueOrThrow({ where: { id: enrollment.auctionId } });
    const updated = await tx.enrollment.update({ where: { id: enrollmentId }, data });
    if (data.basePriceOverride !== undefined) {
      // Only queued (not yet started) appearances take the new base price; live/past lots keep theirs.
      const player = await tx.player.findUniqueOrThrow({ where: { id: enrollment.playerId } });
      await tx.appearance.updateMany({
        where: { enrollmentId, status: 'QUEUED' },
        data: { basePrice: basePriceFor(auction, updated, player) },
      });
    }
    await writeAudit(tx, actor, { action: 'enrollment.update', auctionId: auction.id, entityType: 'Enrollment', entityId: enrollmentId, before: enrollment, after: data });
    await emitEvent(tx, auction.id, 'QUEUE_CHANGED', { enrollmentId }, actor.userId);
    return updated;
  });
}

async function cancelQueued(tx: Tx, enrollmentId: string, reason: string) {
  await tx.appearance.updateMany({
    where: { enrollmentId, status: 'QUEUED' },
    data: { status: 'CANCELLED', cancelReason: reason, settleReason: 'CANCELLED', settledAt: new Date() },
  });
}

/** Set enrollment state from the player's availability across all open auctions. */
export async function syncAvailability(ctx: Ctx, actor: Actor, player: Player) {
  const enrollments = await ctx.db.enrollment.findMany({
    where: { playerId: player.id, auction: { status: { notIn: ['COMPLETED', 'ARCHIVED'] } } },
  });
  for (const e of enrollments) {
    await withAuctionTx(ctx, e.auctionId, async (tx) => {
      const auction = await tx.auction.findUniqueOrThrow({ where: { id: e.auctionId } });
      const current = await tx.enrollment.findUniqueOrThrow({ where: { id: e.id } });
      if (current.status === 'SOLD' || current.status === 'ACTIVE') return;
      if (player.availability === 'AVAILABLE') {
        if (current.status === 'UNAVAILABLE' || current.status === 'WITHDRAWN') {
          await tx.enrollment.update({ where: { id: e.id }, data: { status: 'PENDING' } });
          await queueAppearance(tx, auction, current, player);
        } else return;
      } else {
        const status = player.availability === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'WITHDRAWN';
        if (current.status === status) return;
        await cancelQueued(tx, e.id, `Player marked ${status.toLowerCase()}`);
        await tx.enrollment.update({ where: { id: e.id }, data: { status } });
        if (auction.onDeckAppearanceId) {
          const od = await tx.appearance.findUnique({ where: { id: auction.onDeckAppearanceId } });
          if (od?.enrollmentId === e.id) await tx.auction.update({ where: { id: auction.id }, data: { onDeckAppearanceId: null } });
        }
      }
      await writeAudit(tx, actor, { action: 'enrollment.availability', auctionId: e.auctionId, entityType: 'Enrollment', entityId: e.id, after: { availability: player.availability } });
      await emitEvent(tx, e.auctionId, 'QUEUE_CHANGED', { enrollmentId: e.id }, actor.userId);
    });
  }
}

/** Players' genders changed: re-apply "female players first" in every event where they are queued. */
export async function reapplyFemaleFirst(ctx: Ctx, actor: Actor, playerIds: string[]) {
  if (!playerIds.length) return;
  const rows = await ctx.db.appearance.findMany({ where: { playerId: { in: playerIds }, status: 'QUEUED' }, select: { auctionId: true }, distinct: ['auctionId'] });
  for (const { auctionId } of rows) {
    await withAuctionTx(ctx, auctionId, async (tx) => {
      const auction = await tx.auction.findUniqueOrThrow({ where: { id: auctionId } });
      if (await applyFemaleFirst(tx, auction)) await emitEvent(tx, auctionId, 'QUEUE_CHANGED', { femaleFirst: true }, actor.userId);
    });
  }
}

export async function assertNotActiveLot(ctx: Ctx, playerId: string) {
  const live = await ctx.db.appearance.findFirst({ where: { playerId, status: { in: ['LIVE', 'PAUSED'] } } });
  if (live) throw invalidState('This player is currently up for bidding. Settle or cancel the lot first.', 'ACTIVE_LOT');
}

export async function withdrawEnrollment(ctx: Ctx, actor: Actor, enrollmentId: string, reason: string) {
  const enrollment = await ctx.db.enrollment.findUnique({ where: { id: enrollmentId } });
  if (!enrollment) throw notFound('Enrollment');
  return withAuctionTx(ctx, enrollment.auctionId, async (tx) => {
    const current = await tx.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } });
    if (current.status === 'ACTIVE') throw invalidState('This player is up for bidding. Cancel the lot first.');
    if (current.status === 'SOLD') throw invalidState('This player has been sold. Use a sale correction instead.');
    await cancelQueued(tx, enrollmentId, `Withdrawn: ${reason}`);
    await tx.enrollment.update({ where: { id: enrollmentId }, data: { status: 'WITHDRAWN' } });
    const auction = await tx.auction.findUniqueOrThrow({ where: { id: current.auctionId } });
    if (auction.onDeckAppearanceId) {
      const od = await tx.appearance.findUnique({ where: { id: auction.onDeckAppearanceId } });
      if (od?.enrollmentId === enrollmentId) await tx.auction.update({ where: { id: auction.id }, data: { onDeckAppearanceId: null } });
    }
    await writeAudit(tx, actor, { action: 'enrollment.withdraw', auctionId: current.auctionId, entityType: 'Enrollment', entityId: enrollmentId, reason });
    await emitEvent(tx, current.auctionId, 'QUEUE_CHANGED', { enrollmentId }, actor.userId);
  });
}

export async function restoreEnrollment(ctx: Ctx, actor: Actor, enrollmentId: string) {
  const enrollment = await ctx.db.enrollment.findUnique({ where: { id: enrollmentId }, include: { player: true } });
  if (!enrollment) throw notFound('Enrollment');
  return withAuctionTx(ctx, enrollment.auctionId, async (tx) => {
    const auction = await tx.auction.findUniqueOrThrow({ where: { id: enrollment.auctionId } });
    if (CLOSED.includes(auction.status)) throw invalidState(auction.status === 'COMPLETED' ? REOPEN_HINT : 'Archived events are read-only');
    const current = await tx.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } });
    if (current.status !== 'WITHDRAWN' && current.status !== 'UNAVAILABLE') throw invalidState('Only withdrawn or unavailable players can be restored');
    if (enrollment.player.availability !== 'AVAILABLE') throw invalidState('Mark the player available first');
    await tx.enrollment.update({ where: { id: enrollmentId }, data: { status: 'PENDING' } });
    await queueAppearance(tx, auction, current, enrollment.player);
    await writeAudit(tx, actor, { action: 'enrollment.restore', auctionId: auction.id, entityType: 'Enrollment', entityId: enrollmentId });
    await emitEvent(tx, auction.id, 'QUEUE_CHANGED', { enrollmentId }, actor.userId);
  });
}

/** Remove an enrollment that never went to bidding (draft/ready only). */
export async function removeEnrollment(ctx: Ctx, actor: Actor, enrollmentId: string) {
  const enrollment = await ctx.db.enrollment.findUnique({ where: { id: enrollmentId } });
  if (!enrollment) throw notFound('Enrollment');
  return withAuctionTx(ctx, enrollment.auctionId, async (tx) => {
    const auction: Auction = await tx.auction.findUniqueOrThrow({ where: { id: enrollment.auctionId } });
    if (!['DRAFT', 'READY'].includes(auction.status)) throw invalidState('After the event starts, withdraw the player instead');
    const started = await tx.appearance.count({ where: { enrollmentId, status: { notIn: ['QUEUED', 'CANCELLED'] } } });
    if (started > 0) throw invalidState('This player already has auction history; withdraw instead');
    if (auction.onDeckAppearanceId) {
      const od = await tx.appearance.findUnique({ where: { id: auction.onDeckAppearanceId } });
      if (od?.enrollmentId === enrollmentId) await tx.auction.update({ where: { id: auction.id }, data: { onDeckAppearanceId: null } });
    }
    await tx.appearance.deleteMany({ where: { enrollmentId } });
    await tx.enrollment.delete({ where: { id: enrollmentId } });
    await writeAudit(tx, actor, { action: 'enrollment.remove', auctionId: auction.id, entityType: 'Enrollment', entityId: enrollmentId });
    await emitEvent(tx, auction.id, 'QUEUE_CHANGED', { removed: enrollmentId }, actor.userId);
  });
}

export async function listEnrollments(ctx: Ctx, auctionId: string, opts: { status?: string; search?: string } = {}) {
  const rows = await ctx.db.enrollment.findMany({
    where: {
      auctionId,
      ...(opts.status ? { status: opts.status as never } : {}),
      ...(opts.search ? { player: { OR: [{ fullName: { contains: opts.search, mode: 'insensitive' } }, { employeeId: { contains: opts.search, mode: 'insensitive' } }] } } : {}),
    },
    include: {
      player: { select: { id: true, fullName: true, employeeId: true, department: true, role: true, availability: true, photoId: true, defaultBasePrice: true } },
      appearances: { orderBy: { createdAt: 'asc' }, include: { round: { select: { number: true } } } },
    },
    orderBy: { createdAt: 'asc' },
  });
  const auction = await ctx.db.auction.findUniqueOrThrow({ where: { id: auctionId } });
  const sales = await ctx.db.sale.findMany({ where: { auctionId, reversedAt: null } });
  const saleByPlayer = new Map(sales.map((s) => [s.playerId, s]));
  return rows.map((e) => ({
    id: e.id,
    status: e.status,
    basePriceOverride: e.basePriceOverride,
    effectiveBasePrice: e.basePriceOverride ?? e.player.defaultBasePrice ?? auction.defaultBasePrice,
    category: e.category,
    player: e.player,
    sale: saleByPlayer.get(e.playerId) ?? null,
    appearances: e.appearances.map((a) => ({
      id: a.id,
      status: a.status,
      round: a.round.number,
      basePrice: a.basePrice,
      highestAmount: a.highestAmount,
      bidCount: a.bidCount,
      queuePosition: a.queuePosition,
      settledAt: a.settledAt,
      cancelReason: a.cancelReason,
    })),
  }));
}
