/**
 * HTTP + Socket.IO authorisation and public-projection tests.
 * Covers acceptance criteria 11, 12 and 15.
 */
import sharp from 'sharp';
import type { Socket } from 'socket.io-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyEvent, applySnapshot, initialSync, type Effect } from '../../src/shared/sync';
import type { AuctionEventMessage, LiveSnapshot } from '../../src/shared/types';
import { startApiServer, type ApiServer } from '../../src/server/server';
import { getAudienceLinkForAdmin } from '../../src/server/services/audience';
import { bidNext, createTestCtx, lotState, resetDb, run, seedAuction, startNext, type Fixture } from '../helpers/ctx';
import { connect, emitAck, TestClient, waitFor } from '../helpers/http';

const ctx = createTestCtx();
let api: ApiServer;
let base: string;
const sockets: Socket[] = [];

beforeAll(async () => {
  api = await startApiServer(ctx, { port: 0, host: '127.0.0.1', recoveryBarrier: false, watchWorker: false });
  base = `http://127.0.0.1:${api.port}`;
});
afterAll(async () => {
  sockets.forEach((s) => s.close());
  await api.stop({ graceful: false });
  await ctx.close();
});
beforeEach(async () => {
  sockets.forEach((s) => s.close());
  sockets.length = 0;
  await resetDb(ctx);
});

async function clients(f: Fixture) {
  const admin = new TestClient(base);
  await admin.login(f.admin.label, 'adminpass123');
  const cap0 = new TestClient(base);
  await cap0.login(f.captains[0]!.label, 'captainpass1');
  const cap1 = new TestClient(base);
  await cap1.login(f.captains[1]!.label, 'captainpass1');
  return { admin, cap0, cap1 };
}

async function audienceClient(f: Fixture) {
  const link = await getAudienceLinkForAdmin(ctx, f.auctionId);
  if (!link.active) throw new Error('no link');
  const token = link.url.split('/live/')[1]!;
  const aud = new TestClient(base);
  const r = await aud.req('POST', '/api/public/access', { token });
  expect(r.status).toBe(200);
  return { aud, token };
}

function track(s: Socket) {
  sockets.push(s);
  return s;
}

describe('authentication and CSRF', () => {
  it('rejects bad credentials, missing CSRF tokens and cross-origin mutations', async () => {
    const f = await seedAuction(ctx);
    const c = new TestClient(base);
    expect((await c.req('POST', '/api/auth/login', { username: f.admin.label, password: 'wrong-password1' })).status).toBe(401);
    await c.login(f.admin.label, 'adminpass123');
    const noCsrf = await c.req('POST', `/api/admin/auctions/${f.auctionId}/commands`, { idempotencyKey: 'abcdefgh1', command: { type: 'AUCTION_PAUSE' } }, { csrf: false });
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.json.error.code).toBe('CSRF');
    const evil = await c.req('POST', `/api/admin/auctions/${f.auctionId}/commands`, { idempotencyKey: 'abcdefgh2', command: { type: 'AUCTION_PAUSE' } }, { origin: 'https://evil.example' });
    expect(evil.status).toBe(403);
    const ok = await c.req('POST', `/api/admin/auctions/${f.auctionId}/commands`, { idempotencyKey: 'abcdefgh3', command: { type: 'AUCTION_PAUSE' } });
    expect(ok.status).toBe(200);
    expect(ok.json.ok).toBe(true);
  });

  it('throttles repeated failed logins', async () => {
    const f = await seedAuction(ctx, { start: false });
    const c = new TestClient(base);
    for (let i = 0; i < 5; i++) await c.req('POST', '/api/auth/login', { username: f.admin.label, password: `nope-${i}xxxxx1` });
    const locked = await c.req('POST', '/api/auth/login', { username: f.admin.label, password: 'adminpass123' });
    expect(locked.status).toBe(429);
  });

  it('forces a password change for temporary credentials', async () => {
    const f = await seedAuction(ctx, { start: false });
    const admin = new TestClient(base);
    await admin.login(f.admin.label, 'adminpass123');
    const created = await admin.req('POST', '/api/admin/users', { username: 'temp.captain', displayName: 'Temp Captain', role: 'CAPTAIN' });
    expect(created.status).toBe(201);
    const temp = created.json.temporaryPassword as string;
    const t = new TestClient(base);
    const me = await t.login('temp.captain', temp);
    expect(me.user.mustChangePassword).toBe(true);
    expect((await t.req('GET', '/api/captain/auctions')).status).toBe(403);
    expect((await t.req('POST', '/api/auth/change-password', { currentPassword: temp, newPassword: 'BrandNewPass99' })).status).toBe(200);
    expect((await t.req('GET', '/api/captain/auctions')).status).toBe(200);
    // Admin-issued reset link works once, without email.
    const link = await admin.req('POST', `/api/admin/users/${created.json.user.id}/reset-link`);
    const token = (link.json.url as string).split('/reset/')[1]!;
    expect((await new TestClient(base).req('POST', `/api/auth/reset/${token}`, { newPassword: 'ResetPass2026' })).status).toBe(200);
    expect((await new TestClient(base).req('POST', `/api/auth/reset/${token}`, { newPassword: 'ResetPass2027' })).status).toBe(404);
    // Old session was revoked by the reset.
    expect((await t.req('GET', '/api/captain/auctions')).status).toBe(401);
  });
});

describe('captain authorisation (criterion 11)', () => {
  it('captains cannot reach admin endpoints or mutate other teams over HTTP', async () => {
    const f = await seedAuction(ctx);
    const other = await seedAuction(ctx, { adminActor: f.admin });
    const { cap0 } = await clients(f);
    expect((await cap0.req('GET', '/api/admin/auctions')).status).toBe(403);
    expect((await cap0.req('POST', `/api/admin/auctions/${f.auctionId}/commands`, { idempotencyKey: 'capadmin1', command: { type: 'TEAM_ADJUST_BUDGET', teamId: f.teamIds[0], delta: 5000, reason: 'give me money' } })).status).toBe(403);
    expect((await cap0.req('PATCH', `/api/admin/teams/${f.teamIds[1]}`, { name: 'Hacked' })).status).toBe(403);
    expect((await cap0.req('GET', `/api/captain/auctions/${other.auctionId}/snapshot`)).status).toBe(403);
    // A submitted teamId is ignored: the bid is attributed to the session's own team.
    const lotId = await startNext(ctx, f);
    const lot = await lotState(ctx, lotId);
    const r = await cap0.req('POST', `/api/captain/auctions/${f.auctionId}/bids`, {
      idempotencyKey: 'capbid0001',
      command: { type: 'BID', appearanceId: lotId, amount: 100, expectedLotVersion: lot.version, teamId: f.teamIds[2] },
    });
    expect(r.status).toBe(200);
    expect(r.json.result.teamId).toBe(f.teamIds[0]);
    // Captain of another auction cannot bid here.
    const outsider = new TestClient(base);
    await outsider.login(other.captains[0]!.label, 'captainpass1');
    const lot2 = await lotState(ctx, lotId);
    const x = await outsider.req('POST', `/api/captain/auctions/${f.auctionId}/bids`, { idempotencyKey: 'capbid0002', command: { type: 'BID', appearanceId: lotId, amount: 150, expectedLotVersion: lot2.version } });
    expect(x.status).toBe(409);
    expect(x.json.error.reason).toBe('NOT_CAPTAIN');
  });

  it('captain sockets cannot run admin commands or subscribe to other auctions; revocation disconnects', async () => {
    const f = await seedAuction(ctx);
    const other = await seedAuction(ctx, { adminActor: f.admin });
    const { admin, cap0 } = await clients(f);
    const s = track(cap0.socket());
    await connect(s);
    expect((await emitAck(s, 'subscribe', { auctionId: other.auctionId })).ok).toBe(false);
    const sub = await emitAck(s, 'subscribe', { auctionId: f.auctionId });
    expect(sub.ok).toBe(true);
    expect(sub.myTeamId).toBe(f.teamIds[0]);
    const cmd = await emitAck(s, 'command', { idempotencyKey: 'sockadmin1', auctionId: f.auctionId, command: { type: 'AUCTION_PAUSE' } });
    expect(cmd.ok).toBe(false);
    expect(cmd.error.code).toBe('FORBIDDEN');

    const unauth = track(new TestClient(base).socket());
    await expect(connect(unauth)).rejects.toThrow();

    // Admin removes this captain from the team: the live socket loses access promptly.
    let revoked = false;
    s.on('access:revoked', () => (revoked = true));
    const r = await admin.req('POST', `/api/admin/auctions/${f.auctionId}/commands`, { idempotencyKey: 'pausefirst', command: { type: 'AUCTION_PAUSE' } });
    expect(r.json.ok).toBe(true);
    expect((await admin.req('PATCH', `/api/admin/teams/${f.teamIds[0]}`, { captainUserId: null })).status).toBe(200);
    await waitFor(() => revoked && s.disconnected, 5000);
  });
});

describe('public projection (criterion 12)', () => {
  it('snapshots, rosters, sockets and media expose only allowlisted fields', async () => {
    const f = await seedAuction(ctx);
    const { admin } = await clients(f);
    const png = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#2255aa' } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([png], { type: 'image/png' }), 'face.png');
    const up = await admin.req('POST', `/api/admin/players/${f.playerIds[0]}/photo`, form);
    expect(up.status).toBe(200);
    const photoUrl = up.json.url as string;
    const otherForm = new FormData();
    otherForm.append('file', new Blob([png], { type: 'image/png' }), 'logo.png');
    const unrelated = await admin.req('POST', '/api/admin/settings/company-logo', otherForm);
    await ctx.db.appSettings.update({ where: { id: 1 }, data: { companyLogoId: null } });

    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lotId);
    const lot = await lotState(ctx, lotId);
    await run(ctx, f.admin, f.auctionId, { type: 'LOT_CLOSE', appearanceId: lotId, expectedLotVersion: lot.version });

    const { aud } = await audienceClient(f);
    const snap = await aud.req('GET', `/api/public/auctions/${f.auctionId}/snapshot`);
    expect(snap.status).toBe(200);
    expect(snap.headers.get('cache-control')).toContain('no-store');
    expect(snap.headers.get('x-robots-tag')).toContain('noindex');
    const rosters = await aud.req('GET', `/api/public/auctions/${f.auctionId}/rosters`);
    const all = rosters.json.rosters.flatMap((r: { players: Array<{ isCaptain?: boolean }> }) => r.players);
    expect(all.filter((p: { isCaptain?: boolean }) => !p.isCaptain)).toHaveLength(1);
    expect(all.filter((p: { isCaptain?: boolean }) => p.isCaptain)).toHaveLength(3); // playing captains are listed
    for (const body of [snap.text, rosters.text]) {
      expect(body).not.toMatch(/EMP-/);
      expect(body).not.toMatch(/@example\.test/);
      expect(body).not.toMatch(/secret note/);
      expect(body).not.toMatch(/employeeId|privateNotes|passwordHash|tokenHash/);
    }
    // Hiding a field in display settings removes it from the payload (not just CSS).
    await ctx.db.auction.update({ where: { id: f.auctionId }, data: { display: { showDepartment: false, showBudgets: false } } });
    const hidden = await aud.req('GET', `/api/public/auctions/${f.auctionId}/rosters`);
    expect(hidden.text).not.toMatch(/Engineering/);
    const hiddenSnap = (await aud.req('GET', `/api/public/auctions/${f.auctionId}/snapshot`)).json as LiveSnapshot;
    expect(hiddenSnap.teams.every((t) => t.remaining === null && t.budgetTotal === null)).toBe(true);

    // Media: photo of an enrolled player is visible; unrelated assets and anonymous requests are not.
    expect((await aud.req('GET', photoUrl, undefined, { raw: true })).status).toBe(200);
    expect((await aud.req('GET', unrelated.json.url, undefined, { raw: true })).status).toBe(404);
    expect((await new TestClient(base).req('GET', photoUrl, undefined, { raw: true })).status).toBe(404);
    const media = await aud.req('GET', photoUrl, undefined, { raw: true });
    expect(media.headers.get('content-type')).toBe('image/webp');
    expect(media.headers.get('x-content-type-options')).toBe('nosniff');

    // Audience sockets are read-only, even with forged command events.
    const s = track(aud.socket({ mode: 'audience', auctionId: f.auctionId }));
    await connect(s);
    const sub = await emitAck(s, 'subscribe', { auctionId: f.auctionId });
    expect(sub.ok).toBe(true);
    expect(JSON.stringify(sub.snapshot)).not.toMatch(/EMP-|@example\.test|secret note/);
    const forged = await emitAck(s, 'command', { idempotencyKey: 'forged0001', auctionId: f.auctionId, command: { type: 'AUCTION_PAUSE' } });
    expect(forged.ok).toBe(false);
    expect(forged.error.code).toBe('FORBIDDEN');
  });

  it('background images: app default, per-event override, served only to allowed viewers', async () => {
    const f = await seedAuction(ctx);
    const { admin } = await clients(f);
    const img = await sharp({ create: { width: 1600, height: 900, channels: 3, background: '#123456' } }).jpeg().toBuffer();
    const upload = async (url: string) => {
      const form = new FormData();
      form.append('file', new Blob([img], { type: 'image/jpeg' }), 'bg.jpg');
      const r = await admin.req('POST', url, form);
      expect(r.status).toBe(200);
      return r.json.url as string;
    };
    const appBg = await upload('/api/admin/settings/background');
    const { aud } = await audienceClient(f);
    let snap = (await aud.req('GET', `/api/public/auctions/${f.auctionId}/snapshot`)).json as LiveSnapshot;
    expect(snap.auction.backgroundUrl).toBe(appBg);
    const media = await aud.req('GET', appBg, undefined, { raw: true });
    expect(media.status).toBe(200);
    expect(media.headers.get('content-type')).toBe('image/webp');
    expect((await new TestClient(base).req('GET', appBg, undefined, { raw: true })).status).toBe(404);

    const eventBg = await upload(`/api/admin/auctions/${f.auctionId}/background`);
    snap = (await aud.req('GET', `/api/public/auctions/${f.auctionId}/snapshot`)).json as LiveSnapshot;
    expect(snap.auction.backgroundUrl).toBe(eventBg);
    expect((await aud.req('GET', eventBg, undefined, { raw: true })).status).toBe(200);

    // Clearing the event background falls back to the application background.
    expect((await admin.req('POST', `/api/admin/auctions/${f.auctionId}/background`, new FormData())).status).toBe(200);
    snap = (await aud.req('GET', `/api/public/auctions/${f.auctionId}/snapshot`)).json as LiveSnapshot;
    expect(snap.auction.backgroundUrl).toBe(appBg);
    expect((await admin.req('DELETE', '/api/admin/settings/background')).status).toBe(200);
    snap = (await aud.req('GET', `/api/public/auctions/${f.auctionId}/snapshot`)).json as LiveSnapshot;
    expect(snap.auction.backgroundUrl).toBeNull();
    // Non-images are refused.
    const bad = new FormData();
    bad.append('file', new Blob([Buffer.from('<svg onload=alert(1)>')], { type: 'image/svg+xml' }), 'x.svg');
    expect((await admin.req('POST', '/api/admin/settings/background', bad)).status).toBe(400);
  });

  it('rotating the link invalidates the old token, sessions and live sockets', async () => {
    const f = await seedAuction(ctx);
    const { admin } = await clients(f);
    const { aud, token } = await audienceClient(f);
    const s = track(aud.socket({ mode: 'audience', auctionId: f.auctionId }));
    await connect(s);
    expect((await emitAck(s, 'subscribe', { auctionId: f.auctionId })).ok).toBe(true);
    let revoked = false;
    s.on('access:revoked', () => (revoked = true));
    const rot = await admin.req('POST', `/api/admin/auctions/${f.auctionId}/audience-link/rotate`);
    expect(rot.status).toBe(200);
    expect(rot.json.url).not.toContain(token);
    await waitFor(() => revoked && s.disconnected, 5000);
    expect((await aud.req('GET', `/api/public/auctions/${f.auctionId}/snapshot`)).status).toBe(401);
    expect((await new TestClient(base).req('POST', '/api/public/access', { token })).status).toBe(404);
    // New link works; token plaintext never appears in the audit log.
    const fresh = new TestClient(base);
    expect((await fresh.req('POST', '/api/public/access', { token: rot.json.url.split('/live/')[1] })).status).toBe(200);
    const audit = await ctx.db.auditLog.findMany();
    expect(JSON.stringify(audit)).not.toContain(token);
  });

  it('optional PIN is required and throttled', async () => {
    const f = await seedAuction(ctx);
    const { admin } = await clients(f);
    expect((await admin.req('PUT', `/api/admin/auctions/${f.auctionId}/audience-pin`, { pin: '4321' })).status).toBe(200);
    const link = await getAudienceLinkForAdmin(ctx, f.auctionId);
    const token = (link as { url: string }).url.split('/live/')[1]!;
    const c = new TestClient(base);
    expect((await c.req('POST', '/api/public/access', { token })).json.error.code).toBe('PIN_REQUIRED');
    expect((await c.req('POST', '/api/public/access', { token, pin: '0000' })).status).toBe(401);
    expect((await c.req('POST', '/api/public/access', { token, pin: '4321' })).status).toBe(200);
  });
});

describe('reconnection convergence (criterion 15)', () => {
  it('a reconnecting client converges to the database snapshot without replaying effects', async () => {
    const f = await seedAuction(ctx);
    const { cap0 } = await clients(f);
    const lotId = await startNext(ctx, f);

    let state = initialSync<LiveSnapshot>();
    const effects: Effect[] = [];
    const attach = (s: Socket) =>
      s.on('auction:event', (msg: AuctionEventMessage) => {
        const r = applyEvent(state, msg);
        state = r.state;
        if (r.effect) effects.push(r.effect);
      });

    const s1 = track(cap0.socket());
    attach(s1);
    await connect(s1);
    state = applySnapshot(state, (await emitAck(s1, 'subscribe', { auctionId: f.auctionId })).snapshot);
    await bidNext(ctx, f, f.captains[1]!, lotId);
    await waitFor(() => effects.some((e) => e.kind === 'BID'));
    expect(effects.filter((e) => e.kind === 'BID')).toHaveLength(1);

    // Network interruption: changes happen while disconnected.
    s1.close();
    await bidNext(ctx, f, f.captains[2]!, lotId);
    const lot = await lotState(ctx, lotId);
    await run(ctx, f.admin, f.auctionId, { type: 'LOT_CLOSE', appearanceId: lotId, expectedLotVersion: lot.version });
    const dbVersion = (await ctx.db.auction.findUniqueOrThrow({ where: { id: f.auctionId } })).version;

    const s2 = track(cap0.socket());
    attach(s2);
    await connect(s2);
    const resub = await emitAck(s2, 'subscribe', { auctionId: f.auctionId });
    const before = effects.length;
    state = applySnapshot(state, resub.snapshot);
    expect(state.version).toBe(dbVersion);
    expect(state.snapshot!.lastResult?.outcome).toBe('SOLD');
    expect(state.snapshot!.lot).toBeNull();

    // An older snapshot can never overwrite the newer state.
    const stale = { ...resub.snapshot, version: resub.snapshot.version - 3, lastResult: null };
    expect(applySnapshot(state, stale).snapshot!.lastResult?.outcome).toBe('SOLD');

    // The outbox re-publishes old events (e.g. after an API crash): no sounds replayed.
    await ctx.db.auctionEvent.updateMany({ where: { auctionId: f.auctionId }, data: { publishedAt: null, createdAt: new Date(Date.now() - 60_000) } });
    api.publisher.kick();
    await new Promise((r) => setTimeout(r, 700));
    expect(effects.length).toBe(before);
    expect(state.version).toBe(dbVersion);
  });
});
