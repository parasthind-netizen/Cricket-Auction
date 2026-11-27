/**
 * UI audit screenshots at phone / tablet / laptop / projector widths, with a
 * live lot in progress. Run against a disposable server (scripts/e2e-server.ts):
 *   npx tsx scripts/screenshots.ts <outDir> [baseUrl]
 * Uses the development demo accounts and the demo event. SHOT_ONLY=overview,live-control limits admin pages.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type BrowserContextOptions, type Page } from '@playwright/test';

const out = path.resolve(process.argv[2] ?? 'screenshots');
const base = process.argv[3] ?? 'http://localhost:4173';
fs.mkdirSync(out, { recursive: true });
const ADMIN = { username: 'admin@techsarasolutions.com', password: 'DemoAdmin2026' };

async function login(page: Page, username: string, password: string) {
  await page.goto(`${base}/login`);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

async function api(page: Page, method: string, url: string, data?: unknown) {
  const me = await (await page.request.get(`${base}/api/auth/me`)).json();
  const res = await page.request.fetch(`${base}${url}`, { method, data, headers: { 'x-csrf-token': me.csrfToken, origin: base } });
  return res.json();
}

const browser = await chromium.launch();
const shot = async (page: Page, name: string, fullPage = false) => {
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(out, `${name}.png`), fullPage });
  console.log('saved', name);
};
const ctx = async (opts: BrowserContextOptions) => (await browser.newContext(opts)).newPage();
const key = (p: string) => `${p}-${Date.now()}-${Math.round(Math.random() * 1e6)}`;

// Admin: make sure the demo event has a live lot with two bids.
const admin = await ctx({ viewport: { width: 1440, height: 900 } });
await login(admin, ADMIN.username, ADMIN.password);
const auctions = await (await admin.request.get(`${base}/api/admin/auctions`)).json();
const auction = auctions.find((a: { name: string }) => a.name.startsWith('TPL Season 1')) ?? auctions[0];
const cmd = (command: unknown) => api(admin, 'POST', `/api/admin/auctions/${auction.id}/commands`, { idempotencyKey: key('shot'), command });
const snapshot = async () => (await admin.request.get(`${base}/api/admin/auctions/${auction.id}/snapshot`)).json();
if (auction.status === 'READY') await cmd({ type: 'AUCTION_START' });
let snap = await snapshot();
if (snap.auction.status === 'PAUSED') await cmd({ type: 'AUCTION_RESUME' });
snap = await snapshot();
if (!snap.lot) {
  const id = snap.queue[0].appearanceId;
  await cmd({ type: 'LOT_START', appearanceId: id });
  await cmd({ type: 'LOT_ADD_TIME', appearanceId: id, seconds: 600 });
  for (const [i, extra] of [[0, 0], [1, 300]] as const) {
    const s = await snapshot();
    await cmd({ type: 'ADMIN_BID', appearanceId: id, teamId: s.teams[i].id, amount: s.lot.nextBidAmount + extra, expectedLotVersion: s.lot.lotVersion });
  }
}
const link = (await (await admin.request.get(`${base}/api/admin/auctions/${auction.id}/audience-link`)).json()).url as string;

const adminPages = [
  ['/admin', 'overview'],
  ['/admin/auctions', 'auctions'],
  [`/admin/auctions/${auction.id}`, 'auction-detail'],
  ['/admin/players', 'players'],
  ['/admin/teams', 'teams'],
  ['/admin/captains', 'captains'],
  ['/admin/live', 'live-control'],
  ['/admin/audience', 'audience-display'],
  ['/admin/sound', 'sound-studio'],
  ['/admin/reports', 'reports'],
  ['/admin/audit', 'audit'],
  ['/admin/settings', 'settings'],
] as const;
const only = process.env.SHOT_ONLY?.split(',');
const widths = (process.env.SHOT_WIDTHS ?? '1440,1024,390').split(',').map(Number);
for (const width of widths) {
  const label = width >= 1280 ? 'desktop' : width >= 700 ? 'tablet' : 'phone';
  const p = await ctx({ viewport: { width, height: label === 'phone' ? 844 : 900 }, isMobile: label === 'phone' });
  await login(p, ADMIN.username, ADMIN.password);
  for (const [url, name] of adminPages) {
    if (only && !only.includes(name)) continue;
    await p.goto(`${base}${url}`);
    await shot(p, `admin-${name}-${label}`, label !== 'desktop');
  }
  await p.context().close();
}

if (!only) {
  for (const [width, label] of [[390, 'phone'], [768, 'tablet']] as const) {
    const c = await ctx({ viewport: { width, height: 844 }, isMobile: label === 'phone' });
    await login(c, 'captain3', 'DemoCaptain2026');
    await c.waitForTimeout(800);
    await shot(c, `captain-live-${label}`, true);
    await c.getByRole('tab', { name: 'All Teams' }).click();
    await shot(c, `captain-teams-${label}`, true);
    await c.context().close();
  }
  for (const [w, h, label, q] of [[1920, 1080, 'projector-1920', '?projector=1'], [1280, 720, 'projector-1280', '?projector=1'], [390, 844, 'audience-phone', '']] as const) {
    const p = await ctx({ viewport: { width: w, height: h }, isMobile: label === 'audience-phone' });
    await p.goto(`${link}${q}`);
    await shot(p, label, label === 'audience-phone');
    await p.context().close();
  }
  const lp = await ctx({ viewport: { width: 390, height: 844 }, isMobile: true });
  await lp.goto(`${base}/login`);
  await shot(lp, 'login-phone');
}
await browser.close();
