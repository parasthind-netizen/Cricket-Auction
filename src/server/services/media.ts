/**
 * Upload validation and processing.
 *  - Type is decided from file signatures (magic bytes), never from the
 *    client-supplied name or MIME type.
 *  - Images are decoded, size/dimension-checked, re-encoded (metadata stripped)
 *    and only the re-encoded copy is kept. SVG and anything executable is refused.
 *  - Audio is restricted to MP3/WAV/OGG/M4A signatures and size limits.
 *  - Storage names are generated; originals are never served under their name.
 * No server-side URL fetching exists anywhere in the app.
 */
import crypto from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import sharp, { type Metadata } from 'sharp';
import type { Db } from '../db';
import { AppError } from '../errors';
import type { MediaKind } from '../generated/prisma/client';
import { getStorage } from '../storage/storage';
import type { Ctx } from '../domain/context';

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);
const AUDIO_TYPES: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/vnd.wave': 'wav',
  'audio/ogg': 'ogg',
  'audio/opus': 'ogg',
  'audio/x-m4a': 'm4a',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
};

const MIN_DIM = 64;
const MAX_DIM = 8000;

function sanitizeName(name: string | undefined) {
  return (name ?? 'upload').replace(/[^\w.\- ]+/g, '_').slice(0, 120);
}

export async function storeImage(
  ctx: Ctx,
  input: { buffer: Buffer; originalName?: string; kind: Extract<MediaKind, 'PLAYER_PHOTO' | 'TEAM_LOGO' | 'COMPANY_LOGO' | 'BACKGROUND'>; userId: string | null },
) {
  if (input.buffer.length > ctx.config.limits.photoBytes) {
    throw new AppError('VALIDATION', `Image is larger than ${Math.round(ctx.config.limits.photoBytes / 1024 / 1024)} MB`);
  }
  const type = await fileTypeFromBuffer(input.buffer);
  if (!type || !IMAGE_TYPES.has(type.mime)) {
    throw new AppError('VALIDATION', 'Upload a JPEG, PNG, WebP, GIF or AVIF image');
  }
  let meta: Metadata;
  try {
    meta = await sharp(input.buffer, { limitInputPixels: MAX_DIM * MAX_DIM, failOn: 'error' }).metadata();
  } catch {
    throw new AppError('VALIDATION', 'The image could not be decoded');
  }
  if (!meta.width || !meta.height || meta.width < MIN_DIM || meta.height < MIN_DIM) {
    throw new AppError('VALIDATION', `Image must be at least ${MIN_DIM}×${MIN_DIM} pixels`);
  }
  if (meta.width > MAX_DIM || meta.height > MAX_DIM) throw new AppError('VALIDATION', `Image must be at most ${MAX_DIM} pixels per side`);

  const pipeline = sharp(input.buffer, { limitInputPixels: MAX_DIM * MAX_DIM }).rotate();
  const out =
    input.kind === 'BACKGROUND'
      ? await pipeline.resize(2560, 1440, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer({ resolveWithObject: true })
      : input.kind === 'PLAYER_PHOTO'
      ? await pipeline.resize(640, 640, { fit: 'cover', position: 'attention' }).webp({ quality: 84 }).toBuffer({ resolveWithObject: true })
      : await pipeline.resize(512, 512, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 90, alphaQuality: 100 }).toBuffer({ resolveWithObject: true });

  const storageKey = `images/${crypto.randomUUID()}.webp`;
  await getStorage(ctx.config.uploadDir).put(storageKey, out.data);
  return ctx.db.mediaAsset.create({
    data: {
      kind: input.kind,
      storageKey,
      mimeType: 'image/webp',
      sizeBytes: out.data.length,
      width: out.info.width,
      height: out.info.height,
      sha256: crypto.createHash('sha256').update(out.data).digest('hex'),
      originalName: sanitizeName(input.originalName),
      createdById: input.userId,
    },
  });
}

export async function storeAudio(ctx: Ctx, input: { buffer: Buffer; originalName?: string; music: boolean; userId: string | null; license?: string | null; attribution?: string | null }) {
  const limit = input.music ? ctx.config.limits.musicBytes : ctx.config.limits.effectBytes;
  if (input.buffer.length > limit) throw new AppError('VALIDATION', `Audio file is larger than ${Math.round(limit / 1024 / 1024)} MB`);
  if (input.buffer.length < 512) throw new AppError('VALIDATION', 'Audio file is too small to be valid');
  const type = await fileTypeFromBuffer(input.buffer);
  const ext = type ? AUDIO_TYPES[type.mime] : undefined;
  if (!type || !ext) throw new AppError('VALIDATION', 'Upload an MP3, WAV, OGG or M4A audio file');
  const storageKey = `audio/${crypto.randomUUID()}.${ext}`;
  await getStorage(ctx.config.uploadDir).put(storageKey, input.buffer);
  const mime = ext === 'mp3' ? 'audio/mpeg' : ext === 'wav' ? 'audio/wav' : ext === 'ogg' ? 'audio/ogg' : ext === 'aac' ? 'audio/aac' : 'audio/mp4';
  return ctx.db.mediaAsset.create({
    data: {
      kind: 'AUDIO',
      storageKey,
      mimeType: mime,
      sizeBytes: input.buffer.length,
      sha256: crypto.createHash('sha256').update(input.buffer).digest('hex'),
      originalName: sanitizeName(input.originalName),
      license: input.license?.slice(0, 300) ?? null,
      attribution: input.attribution?.slice(0, 300) ?? null,
      createdById: input.userId,
    },
  });
}

export type MediaPrincipal = { kind: 'admin' } | { kind: 'captain'; userId: string } | { kind: 'audience'; auctionId: string };

/** Auctions whose public/captain views reference this asset. */
async function referencingAuctions(db: Db, assetId: string): Promise<{ auctionIds: Set<string>; global: boolean }> {
  const ids = new Set<string>();
  const [apps, teams, auctions, slots, app] = await Promise.all([
    db.appearance.findMany({ where: { photoId: assetId }, select: { auctionId: true }, distinct: ['auctionId'] }),
    db.team.findMany({ where: { logoId: assetId }, select: { auctionId: true } }),
    db.auction.findMany({ where: { OR: [{ companyLogoId: assetId }, { backgroundId: assetId }] }, select: { id: true } }),
    db.audioSlotConfig.findMany({ where: { assetId }, select: { auctionId: true } }),
    db.appSettings.findFirst({ where: { OR: [{ companyLogoId: assetId }, { backgroundId: assetId }] }, select: { id: true } }),
  ]);
  apps.forEach((a) => ids.add(a.auctionId));
  teams.forEach((t) => ids.add(t.auctionId));
  auctions.forEach((a) => ids.add(a.id));
  slots.forEach((s) => ids.add(s.auctionId));
  return { auctionIds: ids, global: !!app };
}

const accessCache = new Map<string, number>();

export async function canAccessAsset(db: Db, assetId: string, principal: MediaPrincipal): Promise<boolean> {
  if (principal.kind === 'admin') return true;
  const cacheKey = `${principal.kind}:${principal.kind === 'captain' ? principal.userId : principal.auctionId}:${assetId}`;
  const cached = accessCache.get(cacheKey);
  if (cached && cached > Date.now()) return true;
  const refs = await referencingAuctions(db, assetId);
  let ok = refs.global;
  if (!ok && principal.kind === 'audience') ok = refs.auctionIds.has(principal.auctionId);
  if (!ok && principal.kind === 'captain' && refs.auctionIds.size) {
    const team = await db.team.findFirst({ where: { captainUserId: principal.userId, archivedAt: null, auctionId: { in: [...refs.auctionIds] } } });
    ok = !!team;
  }
  if (ok) {
    if (accessCache.size > 20_000) accessCache.clear();
    accessCache.set(cacheKey, Date.now() + 60_000);
  }
  return ok;
}

export function clearMediaAccessCache() {
  accessCache.clear();
}
