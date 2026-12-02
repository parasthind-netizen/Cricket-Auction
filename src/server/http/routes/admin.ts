import { Router, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { AUDIO_SLOT_LABELS } from '@shared/audio';
import type { AudioSlot, ConnectionInfo } from '@shared/types';
import { AUDIO_SLOTS } from '@shared/types';
import { executeCommand, commandHttpStatus } from '../../domain/commands';
import type { Ctx } from '../../domain/context';
import { peerHealth } from '../../domain/recovery';
import { buildRosters, buildSnapshot } from '../../domain/snapshot';
import { emitEvent, withAuctionTx } from '../../domain/tx';
import { writeAudit } from '../../domain/audit';
import { AppError, notFound } from '../../errors';
import {
  activateAuction,
  archiveAuction,
  auctionDto,
  createAuction,
  deleteAuction,
  listAuctions,
  revertToDraft,
  setupWarnings,
  updateCosmeticSettings,
  updateRuleSettings,
} from '../../services/auctions';
import { getAudienceLinkForAdmin, rotateAudienceLink, setAudiencePin } from '../../services/audience';
import { enrollPlayers, listEnrollments, removeEnrollment, restoreEnrollment, updateEnrollment, withdrawEnrollment } from '../../services/enrollment';
import { storeAudio, storeImage } from '../../services/media';
import {
  archivePlayer,
  commitImport,
  createPlayer,
  deletePlayer,
  discardImport,
  listPlayers,
  playersSheet,
  PLAYER_COLUMNS,
  previewImport,
  setPlayerPhoto,
  TEMPLATE_EXAMPLE_ROWS,
  updatePlayer,
} from '../../services/players';
import { budgetSummary, buildReport, combinedReports, finalSquads, REPORT_KINDS, type ReportKind } from '../../services/reports';
import { toCsv, toXlsx, type Sheet } from '../../services/spreadsheet';
import { archiveTeam, createTeam, listTeams, setTeamLogo, teamsFromTemplates, templateSchema, updateTeam } from '../../services/teams';
import { createUser, deleteUser, issueResetLink, listUsers, updateUser } from '../../services/users';
import { issueSignInLink } from '../../auth/login-codes';
import { getEmailSettings, sendCaptainInviteEmail, sendTestEmail, updateEmailSettings } from '../../services/email';
import { revokeUserSessions } from '../../auth/sessions';
import { getStorage } from '../../storage/storage';
import { actorOf, body, requireUser } from '../middleware';

export interface RealtimeInfo {
  connectionInfo(auctionId: string): Promise<ConnectionInfo>;
  socketCount(): number;
}

function sendSheet(res: Response, sheets: Sheet | Sheet[], format: string, baseName: string) {
  const list = Array.isArray(sheets) ? sheets : [sheets];
  const safe = baseName.replace(/[^\w-]+/g, '_').slice(0, 80);
  res.setHeader('Cache-Control', 'no-store');
  if (format === 'xlsx') {
    return toXlsx(list).then((buf) => {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${safe}.xlsx"`);
      res.send(buf);
    });
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safe}.csv"`);
  res.send(toCsv(list[0]!));
}

const fmt = (v: unknown) => (v === 'xlsx' ? 'xlsx' : v === 'json' ? 'json' : 'csv');

export function adminRouter(ctx: Ctx, realtime: RealtimeInfo) {
  const r = Router();
  r.use(requireUser('ADMIN'));
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: Math.max(ctx.config.limits.musicBytes, ctx.config.limits.photoBytes, 10 * 1024 * 1024), files: 1, fields: 10 },
  });
  const auctionOr404 = async (id: string) => {
    const a = await ctx.db.auction.findUnique({ where: { id } });
    if (!a) throw notFound('Auction');
    return a;
  };

  // --- Application settings ---------------------------------------------------
  // General settings never include the SMTP fields (the password especially); see /settings/email.
  const settingsDto = ({ smtpEnabled: _e, smtpHost: _h, smtpPort: _p, smtpSecure: _s, smtpUser: _u, smtpPasswordEnc: _pw, smtpFrom: _f, ...rest }: Awaited<ReturnType<typeof ctx.db.appSettings.upsert>>) => rest;
  r.get('/settings', async (_req, res) => {
    const s = await ctx.db.appSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
    res.json(settingsDto(s));
  });
  r.get('/settings/email', async (_req, res) => {
    res.json(await getEmailSettings(ctx));
  });
  r.put('/settings/email', async (req, res) => {
    res.json(await updateEmailSettings(ctx, actorOf(req), req.body));
  });
  r.post('/settings/email/test', async (req, res) => {
    res.json(await sendTestEmail(ctx, actorOf(req), req.body?.to));
  });
  r.put('/settings', async (req, res) => {
    const data = body(
      z.object({
        productName: z.string().trim().min(1).max(120),
        companyName: z.string().trim().min(1).max(120),
        defaultTimezone: z.string().trim().min(1).max(64),
        sessionHours: z.number().int().min(1).max(720),
      }).partial(),
      req,
    );
    const before = await ctx.db.appSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
    const s = await ctx.db.appSettings.update({ where: { id: 1 }, data });
    await writeAudit(ctx.db, actorOf(req), { action: 'settings.update', entityType: 'AppSettings', before: settingsDto(before), after: data });
    const open = await ctx.db.auction.findMany({ where: { status: { notIn: ['ARCHIVED'] } }, select: { id: true } });
    for (const a of open) await withAuctionTx(ctx, a.id, (tx) => emitEvent(tx, a.id, 'AUCTION_UPDATED', { app: true }, actorOf(req).userId));
    res.json(settingsDto(s));
  });
  r.post('/settings/company-logo', upload.single('file'), async (req, res) => {
    if (!req.file) throw new AppError('VALIDATION', 'Choose an image to upload');
    const asset = await storeImage(ctx, { buffer: req.file.buffer, originalName: req.file.originalname, kind: 'COMPANY_LOGO', userId: actorOf(req).userId });
    await ctx.db.appSettings.upsert({ where: { id: 1 }, create: { id: 1, companyLogoId: asset.id }, update: { companyLogoId: asset.id } });
    await writeAudit(ctx.db, actorOf(req), { action: 'settings.companyLogo', entityType: 'MediaAsset', entityId: asset.id });
    res.json({ assetId: asset.id, url: `/media/${asset.id}` });
  });

  // Audience/projector background image (application default).
  const notifyOpenAuctions = async (actorUserId: string | null, data: Record<string, unknown>) => {
    const open = await ctx.db.auction.findMany({ where: { status: { notIn: ['ARCHIVED'] } }, select: { id: true } });
    for (const a of open) await withAuctionTx(ctx, a.id, (tx) => emitEvent(tx, a.id, 'AUCTION_UPDATED', data, actorUserId));
  };
  r.post('/settings/background', upload.single('file'), async (req, res) => {
    if (!req.file) throw new AppError('VALIDATION', 'Choose an image to upload');
    const actor = actorOf(req);
    const asset = await storeImage(ctx, { buffer: req.file.buffer, originalName: req.file.originalname, kind: 'BACKGROUND', userId: actor.userId });
    await ctx.db.appSettings.upsert({ where: { id: 1 }, create: { id: 1, backgroundId: asset.id }, update: { backgroundId: asset.id } });
    await writeAudit(ctx.db, actor, { action: 'settings.background', entityType: 'MediaAsset', entityId: asset.id });
    await notifyOpenAuctions(actor.userId, { background: true });
    res.json({ assetId: asset.id, url: `/media/${asset.id}` });
  });
  r.delete('/settings/background', async (req, res) => {
    const actor = actorOf(req);
    await ctx.db.appSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: { backgroundId: null } });
    await writeAudit(ctx.db, actor, { action: 'settings.backgroundRemoved', entityType: 'AppSettings' });
    await notifyOpenAuctions(actor.userId, { background: true });
    res.json({ ok: true });
  });

  // --- Users / captains ---------------------------------------------------------
  r.get('/users', async (req, res) => {
    const role = req.query.role === 'ADMIN' || req.query.role === 'CAPTAIN' ? req.query.role : undefined;
    res.json(await listUsers(ctx, role));
  });
  r.post('/users', async (req, res) => {
    const actor = actorOf(req);
    const created = await createUser(ctx, actor, req.body);
    // Captains can get an invite (welcome message and the app link; they sign in with an
    // emailed code). The account is created either way; if the email fails the admin sees why.
    let email: { sent: boolean; to?: string; error?: string } | undefined;
    if (req.body?.sendInvite === true && created.user.role === 'CAPTAIN') {
      try {
        email = { sent: true, ...(await sendCaptainInviteEmail(ctx, actor, created.user.id)) };
      } catch (err) {
        email = { sent: false, error: err instanceof AppError ? err.message : 'The email could not be sent' };
      }
    }
    res.status(201).json({ ...created, email });
  });
  r.post('/users/:id/send-invite', async (req, res) => {
    const user = await ctx.db.user.findUnique({ where: { id: String(req.params.id) }, select: { role: true, isActive: true, displayName: true } });
    if (!user) throw notFound('User');
    if (user.role !== 'CAPTAIN' || !user.isActive) throw new AppError('VALIDATION', 'Invites are for active captain accounts');
    res.json(await sendCaptainInviteEmail(ctx, actorOf(req), String(req.params.id)));
  });
  r.post('/users/:id/sign-in-link', async (req, res) => {
    res.json(await issueSignInLink(ctx, actorOf(req), String(req.params.id)));
  });
  r.patch('/users/:id', async (req, res) => {
    res.json(await updateUser(ctx, actorOf(req), String(req.params.id), req.body));
  });
  r.post('/users/:id/reset-link', async (req, res) => {
    res.json(await issueResetLink(ctx, actorOf(req), String(req.params.id)));
  });
  r.delete('/users/:id', async (req, res) => {
    await deleteUser(ctx, actorOf(req), String(req.params.id));
    res.json({ ok: true });
  });
  r.post('/users/:id/revoke-sessions', async (req, res) => {
    const id = String(req.params.id);
    await revokeUserSessions(ctx.db, id, 'revoked by admin', id === actorOf(req).userId ? req.auth!.id : undefined);
    await writeAudit(ctx.db, actorOf(req), { action: 'user.revokeSessions', entityType: 'User', entityId: id });
    res.json({ ok: true });
  });

  // --- Players -----------------------------------------------------------------
  r.get('/players', async (req, res) => {
    const q = req.query;
    res.json(
      await listPlayers(ctx, {
        q: typeof q.q === 'string' ? q.q : undefined,
        role: typeof q.role === 'string' ? q.role : undefined,
        availability: typeof q.availability === 'string' ? q.availability : undefined,
        department: typeof q.department === 'string' ? q.department : undefined,
        archived: q.archived === 'true',
        page: Number(q.page) || 1,
        pageSize: Number(q.pageSize) || 50,
      }),
    );
  });
  r.post('/players', async (req, res) => {
    res.status(201).json(await createPlayer(ctx, actorOf(req), req.body));
  });
  r.get('/players/export', async (req, res) => {
    await sendSheet(res, await playersSheet(ctx, req.query.archived === 'true'), fmt(req.query.format), 'players');
  });
  r.get('/players/template', async (req, res) => {
    await sendSheet(res, { name: 'Players', columns: PLAYER_COLUMNS, rows: TEMPLATE_EXAMPLE_ROWS }, fmt(req.query.format), 'player-import-template');
  });
  r.post('/players/import', upload.single('file'), async (req, res) => {
    if (!req.file) throw new AppError('VALIDATION', 'Choose a CSV or XLSX file');
    res.json(await previewImport(ctx, actorOf(req), req.file.buffer, req.file.originalname));
  });
  r.post('/players/import/:batchId/commit', async (req, res) => {
    const opts = body(z.object({ updateExisting: z.boolean().default(false), enrollAuctionId: z.string().nullable().optional() }), req);
    res.json(await commitImport(ctx, actorOf(req), String(req.params.batchId), opts));
  });
  r.post('/players/import/:batchId/discard', async (req, res) => {
    await discardImport(ctx, String(req.params.batchId));
    res.json({ ok: true });
  });
  r.get('/players/:id', async (req, res) => {
    const p = await ctx.db.player.findUnique({
      where: { id: String(req.params.id) },
      include: { enrollments: { include: { auction: { select: { id: true, name: true, status: true } } } } },
    });
    if (!p) throw notFound('Player');
    res.json(p);
  });
  r.patch('/players/:id', async (req, res) => {
    res.json(await updatePlayer(ctx, actorOf(req), String(req.params.id), req.body));
  });
  r.delete('/players/:id', async (req, res) => {
    await deletePlayer(ctx, actorOf(req), String(req.params.id));
    res.json({ ok: true });
  });
  r.post('/players/:id/archive', async (req, res) => {
    res.json(await archivePlayer(ctx, actorOf(req), String(req.params.id), true));
  });
  r.post('/players/:id/restore', async (req, res) => {
    res.json(await archivePlayer(ctx, actorOf(req), String(req.params.id), false));
  });
  r.post('/players/:id/photo', upload.single('file'), async (req, res) => {
    if (!req.file) throw new AppError('VALIDATION', 'Choose an image to upload');
    const actor = actorOf(req);
    const asset = await storeImage(ctx, { buffer: req.file.buffer, originalName: req.file.originalname, kind: 'PLAYER_PHOTO', userId: actor.userId });
    await setPlayerPhoto(ctx, actor, String(req.params.id), asset.id);
    res.json({ assetId: asset.id, url: `/media/${asset.id}` });
  });
  r.delete('/players/:id/photo', async (req, res) => {
    await setPlayerPhoto(ctx, actorOf(req), String(req.params.id), null);
    res.json({ ok: true });
  });

  // --- Team templates --------------------------------------------------------
  r.get('/team-templates', async (_req, res) => {
    res.json(await ctx.db.teamTemplate.findMany({ where: { archivedAt: null }, orderBy: { name: 'asc' } }));
  });
  r.post('/team-templates', async (req, res) => {
    const data = body(templateSchema, req);
    const t = await ctx.db.teamTemplate.create({ data: { ...data, shortName: data.shortName.toUpperCase() } });
    await writeAudit(ctx.db, actorOf(req), { action: 'teamTemplate.create', entityType: 'TeamTemplate', entityId: t.id, after: data });
    res.status(201).json(t);
  });
  r.patch('/team-templates/:id', async (req, res) => {
    const data = body(templateSchema.partial(), req);
    res.json(await ctx.db.teamTemplate.update({ where: { id: String(req.params.id) }, data }));
  });
  r.delete('/team-templates/:id', async (req, res) => {
    await ctx.db.teamTemplate.update({ where: { id: String(req.params.id) }, data: { archivedAt: new Date(), name: `${req.params.id}-archived` } });
    res.json({ ok: true });
  });

  // --- Auctions ---------------------------------------------------------------
  r.get('/auctions', async (req, res) => {
    res.json(await listAuctions(ctx, { includeArchived: req.query.archived === 'true' }));
  });
  r.post('/auctions', async (req, res) => {
    res.status(201).json(auctionDto(await createAuction(ctx, actorOf(req), req.body)));
  });
  r.get('/auctions/:id', async (req, res) => {
    const a = await auctionOr404(String(req.params.id));
    const rounds = await ctx.db.round.findMany({ where: { auctionId: a.id }, orderBy: { number: 'asc' } });
    res.json({ ...auctionDto(a), rounds });
  });
  r.put('/auctions/:id/settings/display', async (req, res) => {
    res.json(auctionDto(await updateCosmeticSettings(ctx, actorOf(req), String(req.params.id), req.body)));
  });
  r.put('/auctions/:id/settings/rules', async (req, res) => {
    res.json(auctionDto(await updateRuleSettings(ctx, actorOf(req), String(req.params.id), req.body)));
  });
  r.get('/auctions/:id/warnings', async (req, res) => {
    res.json(await setupWarnings(ctx, String(req.params.id)));
  });
  r.post('/auctions/:id/activate', async (req, res) => {
    res.json(await activateAuction(ctx, actorOf(req), String(req.params.id)));
  });
  r.post('/auctions/:id/revert-draft', async (req, res) => {
    await revertToDraft(ctx, actorOf(req), String(req.params.id));
    res.json({ ok: true });
  });
  r.post('/auctions/:id/archive', async (req, res) => {
    await archiveAuction(ctx, actorOf(req), String(req.params.id));
    res.json({ ok: true });
  });
  // Permanent delete (not while live/paused). Events with results need the exact name typed.
  r.post('/auctions/:id/delete', async (req, res) => {
    const confirmName = typeof req.body?.confirmName === 'string' ? req.body.confirmName : undefined;
    res.json(await deleteAuction(ctx, actorOf(req), String(req.params.id), confirmName));
  });
  r.post('/auctions/:id/company-logo', upload.single('file'), async (req, res) => {
    const id = String(req.params.id);
    const actor = actorOf(req);
    let assetId: string | null = null;
    if (req.file) {
      const asset = await storeImage(ctx, { buffer: req.file.buffer, originalName: req.file.originalname, kind: 'COMPANY_LOGO', userId: actor.userId });
      assetId = asset.id;
    }
    await withAuctionTx(ctx, id, async (tx) => {
      await tx.auction.update({ where: { id }, data: { companyLogoId: assetId } });
      await writeAudit(tx, actor, { action: 'auction.companyLogo', auctionId: id, entityType: 'Auction', entityId: id });
      await emitEvent(tx, id, 'AUCTION_UPDATED', { companyLogo: true }, actor.userId);
    });
    res.json({ assetId, url: assetId ? `/media/${assetId}` : null });
  });

  // Per-event background image (no file = use the application background).
  r.post('/auctions/:id/background', upload.single('file'), async (req, res) => {
    const id = String(req.params.id);
    await auctionOr404(id);
    const actor = actorOf(req);
    let assetId: string | null = null;
    if (req.file) assetId = (await storeImage(ctx, { buffer: req.file.buffer, originalName: req.file.originalname, kind: 'BACKGROUND', userId: actor.userId })).id;
    await withAuctionTx(ctx, id, async (tx) => {
      await tx.auction.update({ where: { id }, data: { backgroundId: assetId } });
      await writeAudit(tx, actor, { action: assetId ? 'auction.background' : 'auction.backgroundCleared', auctionId: id, entityType: 'Auction', entityId: id });
      await emitEvent(tx, id, 'AUCTION_UPDATED', { background: true }, actor.userId);
    });
    res.json({ assetId, url: assetId ? `/media/${assetId}` : null });
  });

  // Live snapshot and commands (single authoritative command path).
  r.get('/auctions/:id/snapshot', async (req, res) => {
    const id = String(req.params.id);
    const snap = await buildSnapshot(ctx, id, 'admin');
    snap.connections = await realtime.connectionInfo(id);
    res.setHeader('Cache-Control', 'no-store');
    res.json(snap);
  });
  r.get('/auctions/:id/rosters', async (req, res) => {
    res.json(await buildRosters(ctx, String(req.params.id), 'admin'));
  });
  r.post('/auctions/:id/commands', async (req, res) => {
    const result = await executeCommand(ctx, actorOf(req), { ...req.body, auctionId: String(req.params.id) });
    res.status(commandHttpStatus(result)).json(result);
  });

  // --- Enrollments ---------------------------------------------------------
  r.get('/auctions/:id/enrollments', async (req, res) => {
    res.json(
      await listEnrollments(ctx, String(req.params.id), {
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        search: typeof req.query.q === 'string' ? req.query.q : undefined,
      }),
    );
  });
  r.post('/auctions/:id/enrollments', async (req, res) => {
    const data = body(z.object({ playerIds: z.array(z.string()).min(1).max(5000), basePriceOverride: z.number().int().positive().nullable().optional() }), req);
    res.json(await enrollPlayers(ctx, actorOf(req), String(req.params.id), data.playerIds, { basePriceOverride: data.basePriceOverride }));
  });
  r.post('/auctions/:id/enrollments/all-available', async (req, res) => {
    const players = await ctx.db.player.findMany({ where: { archivedAt: null, availability: 'AVAILABLE' }, select: { id: true } });
    res.json(await enrollPlayers(ctx, actorOf(req), String(req.params.id), players.map((p) => p.id)));
  });
  r.patch('/enrollments/:eid', async (req, res) => {
    res.json(await updateEnrollment(ctx, actorOf(req), String(req.params.eid), req.body));
  });
  r.post('/enrollments/:eid/withdraw', async (req, res) => {
    const { reason } = body(z.object({ reason: z.string().trim().min(3).max(300) }), req);
    await withdrawEnrollment(ctx, actorOf(req), String(req.params.eid), reason);
    res.json({ ok: true });
  });
  r.post('/enrollments/:eid/restore', async (req, res) => {
    await restoreEnrollment(ctx, actorOf(req), String(req.params.eid));
    res.json({ ok: true });
  });
  r.delete('/enrollments/:eid', async (req, res) => {
    await removeEnrollment(ctx, actorOf(req), String(req.params.eid));
    res.json({ ok: true });
  });

  // --- Teams -----------------------------------------------------------------
  r.get('/auctions/:id/teams', async (req, res) => {
    res.json(await listTeams(ctx, String(req.params.id)));
  });
  r.post('/auctions/:id/teams', async (req, res) => {
    res.status(201).json(await createTeam(ctx, actorOf(req), String(req.params.id), req.body));
  });
  r.post('/auctions/:id/teams/from-templates', async (req, res) => {
    const { templateIds } = body(z.object({ templateIds: z.array(z.string()).min(1).max(50) }), req);
    res.json(await teamsFromTemplates(ctx, actorOf(req), await auctionOr404(String(req.params.id)), templateIds));
  });
  r.patch('/teams/:teamId', async (req, res) => {
    res.json(await updateTeam(ctx, actorOf(req), String(req.params.teamId), req.body));
  });
  r.post('/teams/:teamId/logo', upload.single('file'), async (req, res) => {
    const actor = actorOf(req);
    let assetId: string | null = null;
    if (req.file) assetId = (await storeImage(ctx, { buffer: req.file.buffer, originalName: req.file.originalname, kind: 'TEAM_LOGO', userId: actor.userId })).id;
    await setTeamLogo(ctx, actor, String(req.params.teamId), assetId);
    res.json({ assetId, url: assetId ? `/media/${assetId}` : null });
  });
  r.post('/teams/:teamId/archive', async (req, res) => {
    await archiveTeam(ctx, actorOf(req), String(req.params.teamId));
    res.json({ ok: true });
  });
  r.get('/teams/:teamId/ledger', async (req, res) => {
    res.json(await ctx.db.ledgerEntry.findMany({ where: { teamId: String(req.params.teamId) }, orderBy: { createdAt: 'asc' } }));
  });

  // --- Audience link ------------------------------------------------------------
  r.get('/auctions/:id/audience-link', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await getAudienceLinkForAdmin(ctx, String(req.params.id)));
  });
  r.post('/auctions/:id/audience-link/rotate', async (req, res) => {
    await rotateAudienceLink(ctx, actorOf(req), String(req.params.id));
    res.json(await getAudienceLinkForAdmin(ctx, String(req.params.id)));
  });
  r.post('/auctions/:id/audience-link/revoke', async (req, res) => {
    await rotateAudienceLink(ctx, actorOf(req), String(req.params.id), { revokeOnly: true });
    res.json({ ok: true });
  });
  r.put('/auctions/:id/audience-pin', async (req, res) => {
    const { pin } = body(z.object({ pin: z.string().nullable() }), req);
    await setAudiencePin(ctx, actorOf(req), String(req.params.id), pin);
    res.json({ ok: true, pinEnabled: !!pin });
  });

  // --- Sound Studio ---------------------------------------------------------------
  const slotParam = (v: unknown): AudioSlot => {
    if (!AUDIO_SLOTS.includes(v as AudioSlot)) throw new AppError('VALIDATION', 'Unknown audio slot');
    return v as AudioSlot;
  };
  r.get('/auctions/:id/audio', async (req, res) => {
    const id = String(req.params.id);
    const rows = await ctx.db.audioSlotConfig.findMany({ where: { auctionId: id } });
    const assets = await ctx.db.mediaAsset.findMany({ where: { id: { in: rows.map((x) => x.assetId).filter((x): x is string => !!x) } } });
    res.json(
      AUDIO_SLOTS.map((slot) => {
        const row = rows.find((x) => x.slot === slot);
        const asset = assets.find((a) => a.id === row?.assetId);
        return {
          slot,
          ...AUDIO_SLOT_LABELS[slot],
          enabled: row?.enabled ?? true,
          volume: row?.volume ?? 80,
          asset: asset ? { id: asset.id, name: asset.originalName, sizeBytes: asset.sizeBytes, mimeType: asset.mimeType, license: asset.license, attribution: asset.attribution, url: `/media/${asset.id}` } : null,
        };
      }),
    );
  });
  const audioChanged = async (auctionId: string, slot: AudioSlot, actorReq: Parameters<typeof actorOf>[0], what: string) => {
    const actor = actorOf(actorReq);
    await withAuctionTx(ctx, auctionId, async (tx) => {
      await writeAudit(tx, actor, { action: `audio.${what}`, auctionId, entityType: 'AudioSlotConfig', entityId: slot });
      await emitEvent(tx, auctionId, 'AUDIO_UPDATED', { slot }, actor.userId);
    });
  };
  r.put('/auctions/:id/audio/:slot', async (req, res) => {
    const id = String(req.params.id);
    const slot = slotParam(req.params.slot);
    const data = body(z.object({ enabled: z.boolean().optional(), volume: z.number().int().min(0).max(100).optional() }), req);
    await ctx.db.audioSlotConfig.upsert({ where: { auctionId_slot: { auctionId: id, slot } }, create: { auctionId: id, slot, ...data }, update: data });
    await audioChanged(id, slot, req, 'update');
    res.json({ ok: true });
  });
  r.post('/auctions/:id/audio/:slot/upload', upload.single('file'), async (req, res) => {
    const id = String(req.params.id);
    const slot = slotParam(req.params.slot);
    if (!req.file) throw new AppError('VALIDATION', 'Choose an audio file');
    const meta = z.object({ license: z.string().max(300).optional(), attribution: z.string().max(300).optional() }).parse(req.body ?? {});
    const asset = await storeAudio(ctx, {
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      music: AUDIO_SLOT_LABELS[slot].music,
      userId: actorOf(req).userId,
      license: meta.license ?? null,
      attribution: meta.attribution ?? null,
    });
    await ctx.db.audioSlotConfig.upsert({ where: { auctionId_slot: { auctionId: id, slot } }, create: { auctionId: id, slot, assetId: asset.id }, update: { assetId: asset.id } });
    await audioChanged(id, slot, req, 'upload');
    res.json({ assetId: asset.id, url: `/media/${asset.id}` });
  });
  r.post('/auctions/:id/audio/:slot/restore-default', async (req, res) => {
    const id = String(req.params.id);
    const slot = slotParam(req.params.slot);
    await ctx.db.audioSlotConfig.upsert({ where: { auctionId_slot: { auctionId: id, slot } }, create: { auctionId: id, slot }, update: { assetId: null, volume: 80, enabled: true } });
    await audioChanged(id, slot, req, 'restoreDefault');
    res.json({ ok: true });
  });

  // --- History & reports ---------------------------------------------------
  r.get('/auctions/:id/bids', async (req, res) => {
    const id = String(req.params.id);
    const appearanceId = typeof req.query.appearanceId === 'string' ? req.query.appearanceId : undefined;
    const bids = await ctx.db.bid.findMany({
      where: { auctionId: id, ...(appearanceId ? { appearanceId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 500,
      include: { user: { select: { displayName: true } }, appearance: { select: { playerName: true, status: true } } },
    });
    res.json(bids);
  });
  r.get('/auctions/:id/sales', async (req, res) => {
    const id = String(req.params.id);
    const sales = await ctx.db.sale.findMany({ where: { auctionId: id }, orderBy: { createdAt: 'desc' } });
    const corrections = await ctx.db.correction.findMany({ where: { auctionId: id } });
    res.json(sales.map((s) => ({ ...s, correction: corrections.find((c) => c.saleId === s.id) ?? null })));
  });
  r.get('/auctions/:id/reports/:kind', async (req, res) => {
    const id = String(req.params.id);
    const kind = String(req.params.kind) as ReportKind;
    if (!REPORT_KINDS.includes(kind)) throw new AppError('VALIDATION', 'Unknown report');
    const auction = await auctionOr404(id);
    const format = fmt(req.query.format);
    const sheet = await buildReport(ctx, id, kind);
    await writeAudit(ctx.db, actorOf(req), { action: 'report.export', auctionId: id, entityType: 'Report', entityId: kind, after: { format } });
    if (format === 'json') {
      const extra = kind === 'budget-summary' ? { allReconcile: (await budgetSummary(ctx, id)).allReconcile } : {};
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ ...sheet, ...extra });
    }
    await sendSheet(res, sheet, format, `${auction.name}-${kind}`);
  });
  // Several events in one report (e.g. the main auction and a later one for unsold players).
  r.get('/reports/combined', async (req, res) => {
    const ids = String(req.query.auctions ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 20);
    const kind = req.query.kind === 'summary' || req.query.kind === 'unsold' || req.query.kind === 'all' ? req.query.kind : 'squads';
    const format = kind === 'all' ? 'xlsx' : fmt(req.query.format);
    const sheets = await combinedReports(ctx, ids);
    await writeAudit(ctx.db, actorOf(req), { action: 'report.exportCombined', entityType: 'Report', entityId: kind, after: { auctions: ids, format } });
    if (kind === 'all') return void (await sendSheet(res, [sheets.squads, sheets.summary, sheets.unsold], 'xlsx', 'combined-reports'));
    if (format === 'json') {
      res.setHeader('Cache-Control', 'no-store');
      return res.json(sheets[kind]);
    }
    await sendSheet(res, sheets[kind], format, `combined-${kind}`);
  });
  // Print-friendly combined final squads (same layout as one event's print page).
  r.get('/reports/combined/print', async (req, res) => {
    const ids = String(req.query.auctions ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 20);
    const { squads, summary } = await combinedReports(ctx, ids);
    const events = await ctx.db.auction.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, season: true, companyName: true, currencyMode: true, inrPerPoint: true, startedAt: true, createdAt: true } });
    events.sort((a, b) => (a.startedAt ?? a.createdAt).getTime() - (b.startedAt ?? b.createdAt).getTime());
    await writeAudit(ctx.db, actorOf(req), { action: 'report.exportCombined', entityType: 'Report', entityId: 'print', after: { auctions: ids } });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ events: events.map(({ startedAt: _s, createdAt: _c, ...e }) => e), rows: squads.rows, teams: summary.rows });
  });
  r.get('/auctions/:id/reports-all.xlsx', async (req, res) => {
    const id = String(req.params.id);
    const auction = await auctionOr404(id);
    const sheets = [];
    for (const k of REPORT_KINDS) sheets.push(await buildReport(ctx, id, k));
    await writeAudit(ctx.db, actorOf(req), { action: 'report.exportAll', auctionId: id, entityType: 'Report' });
    await sendSheet(res, sheets, 'xlsx', `${auction.name}-reports`);
  });
  r.get('/auctions/:id/print/final-squads', async (req, res) => {
    const id = String(req.params.id);
    const auction = await auctionOr404(id);
    const sheet = await finalSquads(ctx, id);
    const teams = await listTeams(ctx, id);
    res.json({ auction: { name: auction.name, season: auction.season, companyName: auction.companyName, currencyMode: auction.currencyMode, inrPerPoint: auction.inrPerPoint }, rows: sheet.rows, teams });
  });

  // --- Audit log ------------------------------------------------------------
  r.get('/audit', async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = 100;
    const where = {
      ...(typeof req.query.auctionId === 'string' && req.query.auctionId ? { auctionId: req.query.auctionId } : {}),
      ...(typeof req.query.action === 'string' && req.query.action ? { action: { contains: req.query.action } } : {}),
      ...(typeof req.query.actor === 'string' && req.query.actor ? { actorLabel: { contains: req.query.actor } } : {}),
    };
    const [total, items] = await Promise.all([
      ctx.db.auditLog.count({ where }),
      ctx.db.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
    ]);
    res.json({ total, page, pageSize, items });
  });

  // --- System status (no secrets) --------------------------------------------------
  r.get('/status', async (_req, res) => {
    const t0 = Date.now();
    await ctx.db.$queryRaw`SELECT 1`;
    const dbLatencyMs = Date.now() - t0;
    const [api, worker, jobs, overdue, failed, outbox, oldestOutbox, instances, recovery] = await Promise.all([
      peerHealth(ctx, 'api'),
      peerHealth(ctx, 'worker'),
      ctx.db.job.groupBy({ by: ['status'], _count: { _all: true } }),
      ctx.db.job.count({ where: { status: 'PENDING', runAt: { lt: new Date(Date.now() - 5000) } } }),
      ctx.db.job.findMany({ where: { status: 'FAILED' }, orderBy: { finishedAt: 'desc' }, take: 10, select: { id: true, type: true, lastError: true, finishedAt: true, auctionId: true } }),
      ctx.db.auctionEvent.count({ where: { publishedAt: null } }),
      ctx.db.auctionEvent.findFirst({ where: { publishedAt: null }, orderBy: { id: 'asc' }, select: { createdAt: true } }),
      ctx.db.serviceInstance.findMany({ orderBy: { startedAt: 'desc' }, take: 10, select: { id: true, service: true, status: true, hostname: true, appVersion: true, startedAt: true, lastBeatAt: true, stoppedAt: true } }),
      ctx.db.auction.findMany({ where: { recoveryRequired: true }, select: { id: true, name: true, recoveryReason: true, recoveryAt: true } }),
    ]);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      appVersion: ctx.config.appVersion,
      environment: ctx.config.env,
      uptimeSec: Math.round(process.uptime()),
      memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      database: { ok: true, latencyMs: dbLatencyMs },
      services: { api, worker },
      jobs: Object.fromEntries(jobs.map((j) => [j.status, j._count._all])),
      overdueJobs: overdue,
      failedJobs: failed,
      outbox: { unpublished: outbox, oldestUnpublishedAt: oldestOutbox?.createdAt ?? null },
      sockets: realtime.socketCount(),
      storage: getStorage(ctx.config.uploadDir).describe().replace(/^local:.*/, 'local volume'),
      instances,
      recovery,
    });
  });

  return r;
}
