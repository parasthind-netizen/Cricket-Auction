/**
 * Audience links: a per-event bearer capability (/live/<token>) for read-only
 * viewing. Tokens have 256 bits of entropy, are looked up by SHA-256 hash, and
 * an AES-GCM encrypted copy (key from APP_ENCRYPTION_KEY) lets admins re-copy
 * the link/QR. Rotating or revoking invalidates existing audience sessions and
 * live sockets. Optional PIN adds a second factor shared out of band.
 */
import argon2 from 'argon2';
import QRCode from 'qrcode';
import type { Db, Tx } from '../db';
import { AppError, invalidState, notFound } from '../errors';
import { decryptSecret, encryptSecret, randomToken, sha256Hex } from '../crypto';
import { writeAudit } from '../domain/audit';
import type { Actor, Ctx } from '../domain/context';
import { bus } from '../realtime/bus';
import { checkThrottle, clearThrottle, recordFailure } from '../auth/throttle';

export const AUDIENCE_SESSION_TTL_MS = 24 * 3600_000;

export async function createAudienceLinkInTx(tx: Tx, ctx: Ctx, auctionId: string, actor: Actor) {
  const token = randomToken(32);
  const link = await tx.audienceLink.create({
    data: {
      auctionId,
      tokenHash: sha256Hex(token),
      tokenEncrypted: encryptSecret(token, ctx.config.encryptionKey),
      tokenHint: token.slice(-4),
      createdById: actor.userId,
    },
  });
  return { link, token };
}

export function audienceUrl(ctx: Ctx, token: string) {
  return `${ctx.config.baseUrl}/live/${token}`;
}

export async function getAudienceLinkForAdmin(ctx: Ctx, auctionId: string) {
  const link = await ctx.db.audienceLink.findFirst({ where: { auctionId, revokedAt: null }, orderBy: { createdAt: 'desc' } });
  const auction = await ctx.db.auction.findUnique({ where: { id: auctionId }, select: { audiencePinHash: true } });
  if (!auction) throw notFound('Auction');
  if (!link) return { active: false as const, pinEnabled: !!auction.audiencePinHash };
  let token: string;
  try {
    token = decryptSecret(link.tokenEncrypted, ctx.config.encryptionKey);
  } catch {
    throw new AppError('INTERNAL', 'Audience link cannot be decrypted (APP_ENCRYPTION_KEY changed). Rotate the link.');
  }
  const url = audienceUrl(ctx, token);
  const qrSvg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  return {
    active: true as const,
    linkId: link.id,
    url,
    qrSvg,
    createdAt: link.createdAt,
    hint: link.tokenHint,
    pinEnabled: !!auction.audiencePinHash,
  };
}

export async function rotateAudienceLink(ctx: Ctx, actor: Actor, auctionId: string, opts: { revokeOnly?: boolean } = {}) {
  const result = await ctx.db.$transaction(async (tx) => {
    const auction = await tx.auction.findUnique({ where: { id: auctionId } });
    if (!auction) throw notFound('Auction');
    const now = new Date();
    const old = await tx.audienceLink.findMany({ where: { auctionId, revokedAt: null } });
    await tx.audienceLink.updateMany({ where: { auctionId, revokedAt: null }, data: { revokedAt: now } });
    await tx.audienceSession.deleteMany({ where: { linkId: { in: old.map((l) => l.id) } } });
    let created: { link: { id: string } } | null = null;
    if (!opts.revokeOnly) {
      if (auction.status === 'ARCHIVED') throw invalidState('Archived auctions cannot get a new audience link');
      created = await createAudienceLinkInTx(tx, ctx, auctionId, actor);
    }
    await writeAudit(tx, actor, {
      action: opts.revokeOnly ? 'audience.revoke' : 'audience.rotate',
      auctionId,
      entityType: 'AudienceLink',
      entityId: created?.link.id ?? null,
      after: { revokedLinks: old.length },
    });
    return created;
  });
  bus.emitTyped('audience-access-changed', { auctionId });
  return result;
}

export async function setAudiencePin(ctx: Ctx, actor: Actor, auctionId: string, pin: string | null) {
  if (pin !== null && !/^[0-9]{4,8}$/.test(pin)) throw new AppError('VALIDATION', 'PIN must be 4–8 digits');
  const hash = pin ? await argon2.hash(pin, { type: argon2.argon2id }) : null;
  await ctx.db.$transaction(async (tx) => {
    await tx.auction.update({ where: { id: auctionId }, data: { audiencePinHash: hash } });
    // Changing the PIN requires every viewer to re-enter it.
    const links = await tx.audienceLink.findMany({ where: { auctionId }, select: { id: true } });
    await tx.audienceSession.deleteMany({ where: { linkId: { in: links.map((l) => l.id) } } });
    await writeAudit(tx, actor, { action: pin ? 'audience.setPin' : 'audience.clearPin', auctionId, entityType: 'Auction', entityId: auctionId });
  });
  bus.emitTyped('audience-access-changed', { auctionId });
}

/** Exchange a link token (+ optional PIN) for an audience session cookie value. */
export async function openAudienceSession(ctx: Ctx, token: string, pin: string | undefined, ip: string) {
  const link = await ctx.db.audienceLink.findUnique({ where: { tokenHash: sha256Hex(token) } });
  if (!link || link.revokedAt) throw new AppError('NOT_FOUND', 'This audience link is not valid. Ask the organiser for the current link.');
  const auction = await ctx.db.auction.findUnique({ where: { id: link.auctionId } });
  if (!auction || auction.status === 'ARCHIVED') throw new AppError('NOT_FOUND', 'This auction is not available.');
  if (auction.audiencePinHash) {
    const key = `pin:${auction.id}:${ip}`;
    await checkThrottle(ctx.db, key);
    if (!pin) throw new AppError('PIN_REQUIRED', 'Enter the PIN shown by the organiser');
    const ok = await argon2.verify(auction.audiencePinHash, pin).catch(() => false);
    if (!ok) {
      await recordFailure(ctx.db, key);
      throw new AppError('PIN_REQUIRED', 'Incorrect PIN', { reason: 'BAD_PIN' });
    }
    await clearThrottle(ctx.db, key);
  }
  const sessionToken = randomToken(32);
  await ctx.db.audienceSession.create({
    data: {
      id: sha256Hex(sessionToken),
      auctionId: auction.id,
      linkId: link.id,
      expiresAt: new Date(Date.now() + AUDIENCE_SESSION_TTL_MS),
    },
  });
  return { auctionId: auction.id, sessionToken, linkId: link.id };
}

export async function resolveAudienceSession(db: Db, sessionToken: string | undefined, auctionId?: string) {
  if (!sessionToken) return null;
  const s = await db.audienceSession.findUnique({ where: { id: sha256Hex(sessionToken) } });
  if (!s || s.expiresAt.getTime() < Date.now()) return null;
  if (auctionId && s.auctionId !== auctionId) return null;
  const link = await db.audienceLink.findUnique({ where: { id: s.linkId } });
  if (!link || link.revokedAt) return null;
  return s;
}

export const audienceCookieName = (auctionId: string) => `tsa_aud_${auctionId.replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}`;
