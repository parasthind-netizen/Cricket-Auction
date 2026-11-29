/**
 * Socket.IO-aware load test: spectators + captains with real bid contention,
 * snapshot requests and reconnects against a running server.
 *
 *   npm run load-test -- --base http://localhost:4173 --spectators 300 --captains 12 --duration 60
 *
 * Provisions its own event through the admin API (needs an admin account:
 * ADMIN_USER / ADMIN_PASSWORD env, defaults to the dev demo admin), so it must
 * not be pointed at a production event. Writes JSON + Markdown results to
 * ./load-test-results/.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io, type Socket } from 'socket.io-client';

function arg(name: string, def: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1]! : def;
}
const BASE = arg('base', 'http://localhost:4173');
const SPECTATORS = Number(arg('spectators', '300'));
const CAPTAINS = Number(arg('captains', '12'));
const DURATION = Number(arg('duration', '60'));
const RECONNECT_EVERY = Number(arg('reconnect-every', '5'));
const RECONNECT_COUNT = Number(arg('reconnect-count', String(Math.max(1, Math.round(SPECTATORS * 0.03)))));
const ADMIN_USER = process.env.ADMIN_USER ?? 'admin@techsarasolutions.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'DemoAdmin2026';
const ORIGIN = new URL(BASE).origin;

class Http {
  cookies = new Map<string, string>();
  csrf = '';
  async req(method: string, url: string, body?: unknown) {
    const res = await fetch(BASE + url, {
      method,
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: this.cookie(), ...(this.csrf ? { 'x-csrf-token': this.csrf } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair!.indexOf('=');
      this.cookies.set(pair!.slice(0, i), pair!.slice(i + 1));
    }
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok && res.status !== 409) throw new Error(`${method} ${url} ${res.status} ${text.slice(0, 300)}`);
    return json;
  }
  cookie() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  async login(u: string, p: string) {
    const me = await this.req('POST', '/api/auth/login', { username: u, password: p });
    this.csrf = me.csrfToken;
    return me;
  }
  /** Captains have no password: sign in with an admin-issued one-time link. */
  async linkLogin(url: string) {
    const me = await this.req('POST', '/api/auth/link', { token: url.split('#')[1] });
    this.csrf = me.csrfToken;
    return me;
  }
}

const pct = (arr: number[], p: number) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! * 10) / 10;
};
const key = () => crypto.randomBytes(12).toString('hex');

const stats = {
  connectFailures: 0,
  spectatorEvents: 0,
  snapshotRequests: 0,
  snapshotErrors: 0,
  reconnects: 0,
  bidsSent: 0,
  bidsAccepted: 0,
  bidRejections: {} as Record<string, number>,
  bidErrors: 0,
  ackLatency: [] as number[],
  fanoutLatency: [] as number[],
  lotsSold: 0,
  lotsUnsold: 0,
  versionRegressions: 0,
};

async function main() {
  console.log(`Load test against ${BASE}: ${SPECTATORS} spectators, ${CAPTAINS} captains, ${DURATION}s`);
  // ---- Provision ----
  const admin = new Http();
  await admin.login(ADMIN_USER, ADMIN_PASSWORD);
  const tag = Date.now().toString(36);
  const auction = await admin.req('POST', '/api/admin/auctions', { name: `Load test ${tag}` });
  await admin.req('PUT', `/api/admin/auctions/${auction.id}/settings/rules`, { playerTimerSec: 30, maxSquadSize: 100, minSquadSize: 0, defaultTeamBudget: 1_000_000 });
  const captains: Array<{ http: Http; userId: string; teamId: string }> = [];
  for (let i = 0; i < CAPTAINS; i++) {
    const username = `load-${tag}-${i}`;
    const created = await admin.req('POST', '/api/admin/users', { username, email: `${username}@example.com`, displayName: `Load Captain ${i + 1}`, role: 'CAPTAIN' });
    const team = await admin.req('POST', `/api/admin/auctions/${auction.id}/teams`, { name: `Load Team ${i + 1}`, shortName: `L${i + 1}`, primaryColor: '#1d4ed8', secondaryColor: '#fde68a', initialBudget: 1_000_000, captainUserId: created.user.id });
    const h = new Http();
    const link = await admin.req('POST', `/api/admin/users/${created.user.id}/sign-in-link`);
    await h.linkLogin(link.url);
    captains.push({ http: h, userId: created.user.id, teamId: team.id });
  }
  const players = [];
  for (let i = 0; i < 40; i++) players.push(await admin.req('POST', '/api/admin/players', { employeeId: `LOAD-${tag}-${i}`, fullName: `Load Player ${i + 1}`, role: 'ALL_ROUNDER' }));
  await admin.req('POST', `/api/admin/auctions/${auction.id}/enrollments`, { playerIds: players.map((p) => p.id) });
  await admin.req('POST', `/api/admin/auctions/${auction.id}/activate`, {});
  const cmd = (command: unknown) => admin.req('POST', `/api/admin/auctions/${auction.id}/commands`, { idempotencyKey: key(), command });
  await cmd({ type: 'AUCTION_START' });
  const link = await admin.req('GET', `/api/admin/auctions/${auction.id}/audience-link`);
  const token = (link.url as string).split('/live/')[1]!;
  const audience = new Http();
  await audience.req('POST', '/api/public/access', { token });

  // Bid send times keyed by "appearance:sequence" for fan-out latency.
  const bidSentAt = new Map<string, number>();

  // ---- Spectators ----
  const spectators: Socket[] = [];
  const connectSpectator = (i: number) =>
    new Promise<void>((resolve) => {
      const s = io(BASE, { transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders: { cookie: audience.cookie(), origin: ORIGIN }, auth: { mode: 'audience', auctionId: auction.id } });
      let lastVersion = -1;
      s.on('auction:event', (m: { type: string; version: number; data: { appearanceId?: string; sequence?: number }; snapshot: { version: number } }) => {
        stats.spectatorEvents++;
        if (m.snapshot.version < lastVersion) stats.versionRegressions++;
        lastVersion = Math.max(lastVersion, m.snapshot.version);
        if (m.type === 'BID_ACCEPTED') {
          const t0 = bidSentAt.get(`${m.data.appearanceId}:${m.data.sequence}`);
          if (t0) stats.fanoutLatency.push(performance.now() - t0);
        }
      });
      s.on('connect', () => {
        s.emit('subscribe', { auctionId: auction.id }, (r: { ok: boolean; snapshot?: { version: number } }) => {
          if (r?.ok && r.snapshot) lastVersion = Math.max(lastVersion, r.snapshot.version);
          resolve();
        });
      });
      s.on('connect_error', () => {
        stats.connectFailures++;
        resolve();
      });
      spectators[i] = s;
    });
  const t0 = performance.now();
  for (let i = 0; i < SPECTATORS; i += 25) await Promise.all(Array.from({ length: Math.min(25, SPECTATORS - i) }, (_, k) => connectSpectator(i + k)));
  console.log(`  ${SPECTATORS} spectators connected in ${Math.round(performance.now() - t0)} ms (${stats.connectFailures} failures)`);

  // ---- Captains ----
  interface Cap { socket: Socket; teamId: string; snap: any; inFlight: boolean }
  const caps: Cap[] = [];
  for (const c of captains) {
    const socket = io(BASE, { transports: ['websocket'], forceNew: true, extraHeaders: { cookie: c.http.cookie(), origin: ORIGIN }, auth: { mode: 'captain', auctionId: auction.id } });
    const cap: Cap = { socket, teamId: c.teamId, snap: null, inFlight: false };
    socket.on('auction:event', (m: { snapshot: any }) => {
      if (!cap.snap || m.snapshot.version >= cap.snap.version) cap.snap = m.snapshot;
    });
    await new Promise<void>((resolve) => socket.on('connect', () => socket.emit('subscribe', { auctionId: auction.id }, (r: { snapshot: any }) => { cap.snap = r.snapshot; resolve(); })));
    caps.push(cap);
  }

  const bid = (cap: Cap) => {
    const lot = cap.snap?.lot;
    if (!lot || lot.status !== 'LIVE' || cap.inFlight || lot.leadingTeamId === cap.teamId) return;
    cap.inFlight = true;
    stats.bidsSent++;
    const sent = performance.now();
    cap.socket.timeout(10_000).emit('command', { idempotencyKey: key(), auctionId: auction.id, command: { type: 'BID', appearanceId: lot.appearanceId, amount: lot.nextBidAmount, expectedLotVersion: lot.lotVersion } }, (err: unknown, r: any) => {
      cap.inFlight = false;
      if (err) return void stats.bidErrors++;
      stats.ackLatency.push(performance.now() - sent);
      if (r.ok) {
        stats.bidsAccepted++;
        bidSentAt.set(`${lot.appearanceId}:${r.result.sequence}`, sent);
      } else {
        const reason = r.error?.reason ?? r.error?.code ?? 'unknown';
        stats.bidRejections[reason] = (stats.bidRejections[reason] ?? 0) + 1;
        if (r.snapshot && (!cap.snap || r.snapshot.version >= cap.snap.version)) cap.snap = r.snapshot;
      }
    });
  };

  // ---- Run ----
  const end = Date.now() + DURATION * 1000;
  const bidTimer = setInterval(() => caps.forEach((c) => Math.random() < 0.35 && bid(c)), 120);
  const snapTimer = setInterval(() => {
    for (let k = 0; k < Math.max(1, Math.round(SPECTATORS / 50)); k++) {
      const s = spectators[Math.floor(Math.random() * spectators.length)];
      if (!s?.connected) continue;
      stats.snapshotRequests++;
      s.timeout(10_000).emit('snapshot', { auctionId: auction.id }, (err: unknown, r: { ok: boolean }) => {
        if (err || !r?.ok) stats.snapshotErrors++;
      });
    }
  }, 1000);
  const reconnectTimer = setInterval(() => {
    for (let k = 0; k < RECONNECT_COUNT; k++) {
      const i = Math.floor(Math.random() * spectators.length);
      spectators[i]?.close();
      stats.reconnects++;
      void connectSpectator(i);
    }
  }, RECONNECT_EVERY * 1000);

  while (Date.now() < end) {
    const snap = (await admin.req('GET', `/api/admin/auctions/${auction.id}/snapshot`)) as any;
    if (!snap.lot) {
      if (!snap.queue.length) break;
      await cmd({ type: 'LOT_START', appearanceId: snap.queue[0].appearanceId });
    } else if (snap.lot.bidCount >= 12 + Math.floor(Math.random() * 8)) {
      const r = await cmd({ type: 'LOT_CLOSE', appearanceId: snap.lot.appearanceId, expectedLotVersion: snap.lot.lotVersion });
      if (r.ok) {
        if (r.result.outcome === 'SOLD') stats.lotsSold++;
        else stats.lotsUnsold++;
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  clearInterval(bidTimer);
  clearInterval(snapTimer);
  clearInterval(reconnectTimer);
  await new Promise((r) => setTimeout(r, 1500));

  // Leave the system clean: settle any active lot and end the test event.
  const final = (await admin.req('GET', `/api/admin/auctions/${auction.id}/snapshot`)) as any;
  if (final.lot) await cmd({ type: 'LOT_CLOSE', appearanceId: final.lot.appearanceId, expectedLotVersion: final.lot.lotVersion });
  await cmd({ type: 'AUCTION_COMPLETE' });
  const budget = await admin.req('GET', `/api/admin/auctions/${auction.id}/reports/budget-summary?format=json`);
  spectators.forEach((s) => s.close());
  caps.forEach((c) => c.socket.close());

  const result = {
    when: new Date().toISOString(),
    target: BASE,
    settings: { spectators: SPECTATORS, captains: CAPTAINS, durationSec: DURATION, reconnectEverySec: RECONNECT_EVERY, reconnectCount: RECONNECT_COUNT },
    hardware: { platform: `${os.platform()} ${os.release()}`, cpu: os.cpus()[0]?.model, cores: os.cpus().length, memoryGb: Math.round(os.totalmem() / 1024 ** 3), node: process.version, note: 'Load generator, API, worker and PostgreSQL all ran on this same machine.' },
    counts: { ...stats, ackLatency: undefined, fanoutLatency: undefined },
    bidAckLatencyMs: { n: stats.ackLatency.length, p50: pct(stats.ackLatency, 50), p95: pct(stats.ackLatency, 95), p99: pct(stats.ackLatency, 99), max: pct(stats.ackLatency, 100) },
    broadcastFanoutLatencyMs: { n: stats.fanoutLatency.length, p50: pct(stats.fanoutLatency, 50), p95: pct(stats.fanoutLatency, 95), p99: pct(stats.fanoutLatency, 99), max: pct(stats.fanoutLatency, 100) },
    ledgerReconciles: budget.allReconcile,
  };
  const outDir = path.resolve('load-test-results');
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = result.when.replace(/[:.]/g, '-');
  fs.writeFileSync(path.join(outDir, `load-${stamp}.json`), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
