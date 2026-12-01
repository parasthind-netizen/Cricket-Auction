/** Master player records: CRUD, photos, import (preview → atomic commit) and export. */
import { playerInputSchema, type PlayerInput } from '@shared/schemas';
import { ROLE_LABELS, type PlayerRole } from '@shared/types';
import { isUniqueViolation, Prisma } from '../db';
import { AppError, invalidState, notFound, validation } from '../errors';
import type { Player } from '../generated/prisma/client';
import { writeAudit } from '../domain/audit';
import type { Actor, Ctx } from '../domain/context';
import { withAuctionTx, emitEvent } from '../domain/tx';
import { assertNotActiveLot, enrollPlayers, reapplyFemaleFirst, syncAvailability } from './enrollment';
import { parseTable, type Sheet } from './spreadsheet';
import { getStorage } from '../storage/storage';

export function normalizeEmployeeId(id: string) {
  return id.trim().toUpperCase();
}

export interface PlayerQuery {
  q?: string;
  role?: string;
  availability?: string;
  department?: string;
  archived?: boolean;
  page?: number;
  pageSize?: number;
}

export async function listPlayers(ctx: Ctx, query: PlayerQuery) {
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(500, Math.max(1, query.pageSize ?? 50));
  const where: Prisma.PlayerWhereInput = {
    archivedAt: query.archived ? { not: null } : null,
    ...(query.role ? { role: query.role as PlayerRole } : {}),
    ...(query.availability ? { availability: query.availability as Player['availability'] } : {}),
    ...(query.department ? { department: { equals: query.department, mode: 'insensitive' } } : {}),
    ...(query.q
      ? {
          OR: [
            { fullName: { contains: query.q, mode: 'insensitive' } },
            { employeeId: { contains: query.q, mode: 'insensitive' } },
            { department: { contains: query.q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const [total, items, departments] = await Promise.all([
    ctx.db.player.count({ where }),
    ctx.db.player.findMany({ where, orderBy: { fullName: 'asc' }, skip: (page - 1) * pageSize, take: pageSize }),
    ctx.db.player.findMany({ where: { archivedAt: null, department: { not: null } }, select: { department: true }, distinct: ['department'] }),
  ]);
  return { total, page, pageSize, items, departments: departments.map((d) => d.department!).sort() };
}

function cleanInput(data: PlayerInput) {
  return {
    employeeId: normalizeEmployeeId(data.employeeId),
    fullName: data.fullName,
    department: data.department || null,
    email: data.email || null,
    role: data.role,
    battingStyle: data.battingStyle || null,
    bowlingStyle: data.bowlingStyle || null,
    profile: data.profile || null,
    availability: data.availability,
    // Left out when not given, so an import without a gender never clears one set by hand.
    ...(data.gender !== undefined ? { gender: data.gender } : {}),
    defaultBasePrice: data.defaultBasePrice ?? null,
    category: data.category || null,
    privateNotes: data.privateNotes || null,
  };
}

export async function createPlayer(ctx: Ctx, actor: Actor, input: unknown) {
  const data = cleanInput(playerInputSchema.parse(input));
  try {
    const player = await ctx.db.player.create({ data });
    await writeAudit(ctx.db, actor, { action: 'player.create', entityType: 'Player', entityId: player.id, after: { employeeId: data.employeeId, fullName: data.fullName } });
    return player;
  } catch (err) {
    if (isUniqueViolation(err)) throw validation(`Employee ID ${data.employeeId} already exists`);
    throw err;
  }
}

export async function updatePlayer(ctx: Ctx, actor: Actor, playerId: string, input: unknown) {
  const before = await ctx.db.player.findUnique({ where: { id: playerId } });
  if (!before) throw notFound('Player');
  const parsed = playerInputSchema.partial().parse(input);
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed)) data[k] = v === '' ? null : v;
  if (parsed.employeeId) data.employeeId = normalizeEmployeeId(parsed.employeeId);
  if (parsed.availability && parsed.availability !== before.availability) await assertNotActiveLot(ctx, playerId);
  try {
    const player = await ctx.db.player.update({ where: { id: playerId }, data });
    await writeAudit(ctx.db, actor, {
      action: 'player.update',
      entityType: 'Player',
      entityId: playerId,
      before: Object.fromEntries(Object.keys(data).map((k) => [k, (before as Record<string, unknown>)[k]])),
      after: data,
    });
    if (parsed.availability && parsed.availability !== before.availability) await syncAvailability(ctx, actor, player);
    if (parsed.gender !== undefined && parsed.gender !== before.gender) await reapplyFemaleFirst(ctx, actor, [playerId]);
    return player;
  } catch (err) {
    if (isUniqueViolation(err)) throw validation('That employee ID is already used by another player');
    throw err;
  }
}

export async function archivePlayer(ctx: Ctx, actor: Actor, playerId: string, archived: boolean) {
  const player = await ctx.db.player.findUnique({ where: { id: playerId } });
  if (!player) throw notFound('Player');
  if (archived) await assertNotActiveLot(ctx, playerId);
  const updated = await ctx.db.player.update({
    where: { id: playerId },
    data: archived ? { archivedAt: new Date(), availability: 'WITHDRAWN' } : { archivedAt: null },
  });
  await writeAudit(ctx.db, actor, { action: archived ? 'player.archive' : 'player.restore', entityType: 'Player', entityId: playerId });
  if (archived) await syncAvailability(ctx, actor, updated);
  return updated;
}

/** Replace a player's photo; queued (not yet started) appearances pick up the new photo. */
export async function setPlayerPhoto(ctx: Ctx, actor: Actor, playerId: string, assetId: string | null) {
  const player = await ctx.db.player.findUnique({ where: { id: playerId } });
  if (!player) throw notFound('Player');
  await ctx.db.player.update({ where: { id: playerId }, data: { photoId: assetId } });
  const queued = await ctx.db.appearance.findMany({ where: { playerId, status: 'QUEUED' }, select: { id: true, auctionId: true } });
  for (const auctionId of new Set(queued.map((q) => q.auctionId))) {
    await withAuctionTx(ctx, auctionId, async (tx) => {
      await tx.appearance.updateMany({ where: { playerId, auctionId, status: 'QUEUED' }, data: { photoId: assetId } });
      await emitEvent(tx, auctionId, 'QUEUE_CHANGED', { playerId, photo: true }, actor.userId);
    });
  }
  await writeAudit(ctx.db, actor, { action: assetId ? 'player.setPhoto' : 'player.removePhoto', entityType: 'Player', entityId: playerId });
}

// --- Import / export ---------------------------------------------------------

export const PLAYER_COLUMNS: Sheet['columns'] = [
  { key: 'employee_id', header: 'employee_id', width: 14 },
  { key: 'full_name', header: 'full_name', width: 26 },
  { key: 'department', header: 'department', width: 18 },
  { key: 'email', header: 'email', width: 28 },
  { key: 'role', header: 'role', width: 14 },
  { key: 'gender', header: 'gender', width: 10 },
  { key: 'batting_style', header: 'batting_style', width: 18 },
  { key: 'bowling_style', header: 'bowling_style', width: 20 },
  { key: 'profile', header: 'profile', width: 40 },
  { key: 'availability', header: 'availability', width: 13 },
  { key: 'default_base_price', header: 'default_base_price', width: 18 },
  { key: 'category', header: 'category', width: 12 },
];

export const TEMPLATE_EXAMPLE_ROWS = [
  { employee_id: 'TS-1001', full_name: 'Example Batter', department: 'Engineering', email: 'example.batter@yourcompany.example', role: 'Batsman', gender: 'Female', batting_style: 'Right-hand bat', bowling_style: '', profile: 'Opening batter, weekend league captain', availability: 'Available', default_base_price: '', category: 'A' },
  { employee_id: 'TS-1002', full_name: 'Example Bowler', department: 'Finance', email: '', role: 'Bowler', gender: 'Male', batting_style: 'Left-hand bat', bowling_style: 'Right-arm medium', profile: '', availability: 'Available', default_base_price: '150', category: 'B' },
];

const ROLE_ALIASES: Record<string, PlayerRole> = {
  batsman: 'BATSMAN', batter: 'BATSMAN', bat: 'BATSMAN', batting: 'BATSMAN',
  bowler: 'BOWLER', bowl: 'BOWLER', bowling: 'BOWLER',
  allrounder: 'ALL_ROUNDER', all_rounder: 'ALL_ROUNDER', ar: 'ALL_ROUNDER',
  wicketkeeper: 'WICKETKEEPER', wicket_keeper: 'WICKETKEEPER', keeper: 'WICKETKEEPER', wk: 'WICKETKEEPER',
};

function parseRole(v: string): PlayerRole | undefined {
  const k = v.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return ROLE_ALIASES[k] ?? ROLE_ALIASES[k.replace(/_/g, '')] ?? (['BATSMAN', 'BOWLER', 'ALL_ROUNDER', 'WICKETKEEPER'].includes(v.toUpperCase()) ? (v.toUpperCase() as PlayerRole) : undefined);
}

function parseAvailability(v: string) {
  const k = v.trim().toLowerCase();
  if (!k || k === 'available' || k === 'yes') return 'AVAILABLE';
  if (k === 'unavailable' || k === 'no') return 'UNAVAILABLE';
  if (k === 'withdrawn') return 'WITHDRAWN';
  return undefined;
}

/** Blank = not given (keeps what is set); null = not recognised. */
function parseGender(v: string): 'FEMALE' | 'MALE' | undefined | null {
  const k = v.trim().toLowerCase();
  if (!k) return undefined;
  if (['female', 'f', 'woman', 'women', 'girl'].includes(k)) return 'FEMALE';
  if (['male', 'm', 'man', 'men', 'boy'].includes(k)) return 'MALE';
  return null;
}

export interface ImportRow {
  row: number;
  action: 'create' | 'update' | 'unchanged';
  data: ReturnType<typeof cleanInput>;
  existingId?: string;
}

export interface ImportError {
  row: number;
  field?: string;
  message: string;
}

export async function previewImport(ctx: Ctx, actor: Actor, buffer: Buffer, fileName: string) {
  let records: Array<Record<string, string>>;
  try {
    records = await parseTable(buffer, fileName);
  } catch {
    throw new AppError('VALIDATION', 'The file could not be read. Use the CSV or XLSX template.');
  }
  if (records.length === 0) throw validation('The file has no data rows');
  if (records.length > 5000) throw validation('Import at most 5000 rows at a time');

  const errors: ImportError[] = [];
  const valid: Array<{ row: number; data: ReturnType<typeof cleanInput> }> = [];
  const seen = new Map<string, number>();
  records.forEach((r, i) => {
    const row = i + 2; // header is row 1
    const role = parseRole(r.role ?? '');
    const availability = parseAvailability(r.availability ?? '');
    if (!role) errors.push({ row, field: 'role', message: `Unknown role "${r.role ?? ''}" (use ${Object.values(ROLE_LABELS).join(', ')})` });
    if (!availability) errors.push({ row, field: 'availability', message: `Unknown availability "${r.availability}"` });
    const gender = parseGender(r.gender ?? '');
    if (gender === null) errors.push({ row, field: 'gender', message: `Unknown gender "${r.gender}" (use Female or Male, or leave it blank)` });
    const priceRaw = (r.default_base_price ?? '').replace(/[,\s]/g, '');
    const price = priceRaw === '' ? null : Number(priceRaw);
    if (price !== null && (!Number.isInteger(price) || price <= 0)) errors.push({ row, field: 'default_base_price', message: 'Base price must be a positive whole number' });
    if (!role || !availability || gender === null || (price !== null && (!Number.isInteger(price) || price <= 0))) return;
    const parsed = playerInputSchema.safeParse({
      employeeId: r.employee_id ?? '',
      fullName: r.full_name ?? '',
      department: r.department || null,
      email: r.email || null,
      role,
      battingStyle: r.batting_style || null,
      bowlingStyle: r.bowling_style || null,
      profile: r.profile || null,
      availability,
      gender,
      defaultBasePrice: price,
      category: r.category || null,
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) errors.push({ row, field: String(issue.path[0] ?? ''), message: issue.message });
      return;
    }
    const data = cleanInput(parsed.data);
    const dupRow = seen.get(data.employeeId);
    if (dupRow) {
      errors.push({ row, field: 'employee_id', message: `Duplicate employee ID ${data.employeeId} (also on row ${dupRow})` });
      return;
    }
    seen.set(data.employeeId, row);
    valid.push({ row, data });
  });

  // Employee IDs are matched case-insensitively against existing records.
  const ids = valid.map((v) => v.data.employeeId);
  const matches = ids.length
    ? await ctx.db.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Player" WHERE upper("employeeId") = ANY(${ids}::text[])`
    : [];
  const existing = await ctx.db.player.findMany({ where: { id: { in: matches.map((m) => m.id) } } });
  const byEmp = new Map(existing.map((p) => [normalizeEmployeeId(p.employeeId), p]));
  const rows: ImportRow[] = valid.map((v) => {
    const ex = byEmp.get(v.data.employeeId);
    if (!ex) return { row: v.row, action: 'create', data: v.data };
    const changed = (Object.keys(v.data) as Array<keyof typeof v.data>).some((k) => k !== 'privateNotes' && (ex as Record<string, unknown>)[k] !== v.data[k]);
    return { row: v.row, action: changed ? 'update' : 'unchanged', data: v.data, existingId: ex.id };
  });
  const summary = {
    totalRows: records.length,
    create: rows.filter((r) => r.action === 'create').length,
    update: rows.filter((r) => r.action === 'update').length,
    unchanged: rows.filter((r) => r.action === 'unchanged').length,
    errors: errors.length,
  };
  const batch = await ctx.db.importBatch.create({
    data: {
      createdById: actor.userId!,
      fileName: fileName.slice(0, 200),
      rows: rows as unknown as Prisma.InputJsonValue,
      errors: errors as unknown as Prisma.InputJsonValue,
      summary: summary as Prisma.InputJsonValue,
    },
  });
  return { batchId: batch.id, summary, rows, errors };
}

/** Commit a previewed import atomically. Rows with errors block the commit. */
export async function commitImport(ctx: Ctx, actor: Actor, batchId: string, opts: { updateExisting: boolean; enrollAuctionId?: string | null }) {
  const batch = await ctx.db.importBatch.findUnique({ where: { id: batchId } });
  if (!batch) throw notFound('Import');
  if (batch.status !== 'PREVIEW') throw invalidState('This import was already committed or discarded');
  if ((batch.errors as unknown[]).length > 0) throw invalidState('Fix the rows with errors and upload the file again');
  const rows = batch.rows as unknown as ImportRow[];
  const ids: string[] = [];
  await ctx.db.$transaction(
    async (tx) => {
      const claimed = await tx.importBatch.updateMany({ where: { id: batchId, status: 'PREVIEW' }, data: { status: 'COMMITTED', committedAt: new Date() } });
      if (claimed.count !== 1) throw invalidState('This import was already committed');
      for (const r of rows) {
        if (r.action === 'create') {
          const p = await tx.player.create({ data: r.data });
          ids.push(p.id);
        } else {
          if (r.action === 'update' && opts.updateExisting) {
            const { privateNotes: _ignored, ...rest } = r.data;
            await tx.player.update({ where: { id: r.existingId }, data: rest });
          }
          ids.push(r.existingId!);
        }
      }
      await writeAudit(tx, actor, {
        action: 'player.import',
        entityType: 'ImportBatch',
        entityId: batchId,
        after: { ...(batch.summary as object), updateExisting: opts.updateExisting, enrollAuctionId: opts.enrollAuctionId ?? null },
      });
    },
    { timeout: 60_000 },
  );
  let enrolled = null;
  if (opts.enrollAuctionId) enrolled = await enrollPlayers(ctx, actor, opts.enrollAuctionId, ids);
  // Genders set or changed by the import: female players move to the top of queues that put them first.
  if (opts.updateExisting) await reapplyFemaleFirst(ctx, actor, rows.filter((r) => r.action === 'update').map((r) => r.existingId!));
  return { imported: rows.length, enrolled };
}

export async function discardImport(ctx: Ctx, batchId: string) {
  await ctx.db.importBatch.updateMany({ where: { id: batchId, status: 'PREVIEW' }, data: { status: 'DISCARDED' } });
}

export async function playersSheet(ctx: Ctx, includeArchived = false): Promise<Sheet> {
  const players = await ctx.db.player.findMany({ where: includeArchived ? {} : { archivedAt: null }, orderBy: { fullName: 'asc' } });
  return {
    name: 'Players',
    columns: [...PLAYER_COLUMNS, { key: 'archived', header: 'archived' }],
    rows: players.map((p) => ({
      employee_id: p.employeeId,
      full_name: p.fullName,
      department: p.department,
      email: p.email,
      role: ROLE_LABELS[p.role],
      gender: p.gender === 'FEMALE' ? 'Female' : p.gender === 'MALE' ? 'Male' : '',
      batting_style: p.battingStyle,
      bowling_style: p.bowlingStyle,
      profile: p.profile,
      availability: p.availability.charAt(0) + p.availability.slice(1).toLowerCase(),
      default_base_price: p.defaultBasePrice,
      category: p.category,
      archived: p.archivedAt ? 'Yes' : 'No',
    })),
  };
}

/**
 * Permanently delete a player who has no auction history (never bid on, sold
 * or settled). Queued enrollments are removed from their events. Players with
 * history must be archived instead so results stay intact.
 */
export async function deletePlayer(ctx: Ctx, actor: Actor, playerId: string) {
  const player = await ctx.db.player.findUnique({ where: { id: playerId }, include: { enrollments: true } });
  if (!player) throw notFound('Player');
  const [sales, bids, settled] = await Promise.all([
    ctx.db.sale.count({ where: { playerId } }),
    ctx.db.bid.count({ where: { appearance: { playerId } } }),
    ctx.db.appearance.count({ where: { playerId, status: { in: ['LIVE', 'PAUSED', 'SOLD', 'UNSOLD', 'REVERSED'] } } }),
  ]);
  if (sales || bids || settled) {
    throw invalidState(`${player.fullName} already has auction history (bids or results). Archive the player instead so results stay intact.`);
  }
  for (const e of player.enrollments) {
    await withAuctionTx(ctx, e.auctionId, async (tx) => {
      const auction = await tx.auction.findUniqueOrThrow({ where: { id: e.auctionId } });
      if (auction.onDeckAppearanceId) {
        const od = await tx.appearance.findUnique({ where: { id: auction.onDeckAppearanceId } });
        if (od?.enrollmentId === e.id) await tx.auction.update({ where: { id: auction.id }, data: { onDeckAppearanceId: null } });
      }
      await tx.appearance.deleteMany({ where: { enrollmentId: e.id } });
      await tx.enrollment.delete({ where: { id: e.id } });
      await emitEvent(tx, e.auctionId, 'QUEUE_CHANGED', { removedPlayer: playerId }, actor.userId);
    });
  }
  await ctx.db.player.delete({ where: { id: playerId } });
  await writeAudit(ctx.db, actor, { action: 'player.delete', entityType: 'Player', entityId: playerId, before: { employeeId: player.employeeId, fullName: player.fullName } });
  // Remove the player's photo when nothing else uses it.
  if (player.photoId) {
    const asset = await ctx.db.mediaAsset.findUnique({ where: { id: player.photoId } });
    const stillUsed = await ctx.db.appearance.count({ where: { photoId: player.photoId } });
    if (asset && !stillUsed) {
      await ctx.db.mediaAsset.delete({ where: { id: asset.id } });
      await getStorage(ctx.config.uploadDir).remove(asset.storageKey).catch(() => {});
    }
  }
}
