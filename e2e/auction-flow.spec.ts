/**
 * Browser acceptance flow (spec §15): one admin, two captains (one on a mobile
 * viewport) and one audience/projector context (1920×1080). Start a player,
 * bid from both captains, observe the public update, pause/resume, let the
 * timer runs out (bidding closes, the auctioneer sells to the highest bidder),
 * verify roster and budget, export the result.
 * Also checks sound unlock + accepted-bid/SOLD effects and that a rejected bid
 * never triggers a success sound.
 */
import fs from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { ADMIN, captainEmail, login, loginCaptain } from './helpers';



async function csrf(page: Page): Promise<string> {
  const me = await page.request.get('/api/auth/me');
  return (await me.json()).csrfToken;
}

async function apiCall<T = any>(page: Page, method: 'POST' | 'PUT' | 'PATCH', url: string, data: unknown): Promise<T> {
  const token = await csrf(page);
  const res = await page.request.fetch(url, { method, data, headers: { 'x-csrf-token': token, origin: new URL(page.url()).origin } });
  const body = await res.json();
  if (!res.ok()) throw new Error(`${method} ${url} -> ${res.status()} ${JSON.stringify(body)}`);
  return body;
}

const openContexts: BrowserContext[] = [];
async function newContextPage(browser: Browser, opts: Parameters<Browser['newContext']>[0] = {}) {
  const ctx = await browser.newContext(opts);
  openContexts.push(ctx);
  return ctx.newPage();
}
// Close every window a test opened so live screens from one test don't slow the next.
test.afterEach(async () => {
  await Promise.all(openContexts.splice(0).map((c) => c.close()));
});

const audioLog = (page: Page) => page.evaluate(() => ((window as unknown as { __tsaAudioLog?: Array<{ slot: string }> }).__tsaAudioLog ?? []).map((e) => e.slot));

test('full live auction flow across admin, captains and projector', async ({ browser }) => {
  // ---------- Setup a fresh event through the admin API ----------
  const admin = await newContextPage(browser, { viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  await login(admin, ADMIN.username, ADMIN.password);
  const stamp = Date.now().toString().slice(-6);
  const auction = await apiCall(admin, 'POST', '/api/admin/auctions', { name: `E2E Auction ${stamp}` });
  await apiCall(admin, 'PUT', `/api/admin/auctions/${auction.id}/settings/rules`, { playerTimerSec: 10, antiSnipeWindowSec: 3, antiSnipeResetSec: 6 });
  const captains = await (await admin.request.get('/api/admin/users?role=CAPTAIN')).json();
  const cap1 = captains.find((c: { username: string }) => c.username === 'captain1');
  const cap2 = captains.find((c: { username: string }) => c.username === 'captain2');
  await apiCall(admin, 'POST', `/api/admin/auctions/${auction.id}/teams`, { name: 'Alpha Arrows', shortName: 'AA', primaryColor: '#1d4ed8', secondaryColor: '#fde68a', initialBudget: 10000, captainUserId: cap1.id });
  await apiCall(admin, 'POST', `/api/admin/auctions/${auction.id}/teams`, { name: 'Bravo Bolts', shortName: 'BB', primaryColor: '#dc2626', secondaryColor: '#fecaca', initialBudget: 10000, captainUserId: cap2.id });
  const players = await (await admin.request.get('/api/admin/players?pageSize=3&q=Aditi')).json();
  await apiCall(admin, 'POST', `/api/admin/auctions/${auction.id}/enrollments`, { playerIds: players.items.map((p: { id: string }) => p.id) });
  await apiCall(admin, 'POST', `/api/admin/auctions/${auction.id}/activate`, {});
  const link = await (await admin.request.get(`/api/admin/auctions/${auction.id}/audience-link`)).json();
  expect(link.url).toContain('/live/');

  // ---------- Admin opens Live Control for this event ----------
  await admin.goto('/admin/live');
  await admin.locator('#auction-picker').selectOption(auction.id);
  await expect(admin.getByRole('heading', { name: 'Live Control' })).toBeVisible();
  await expect(admin.getByText('Live', { exact: true }).first()).toBeVisible();

  // ---------- Projector (1920×1080) with sound enabled ----------
  const projector = await newContextPage(browser, { viewport: { width: 1920, height: 1080 } });
  await projector.goto(`${new URL(link.url).pathname}?projector=1`);
  await expect(projector.getByText(`E2E Auction ${stamp}`)).toBeVisible();
  await projector.getByRole('button', { name: 'Click to enable sound' }).click();
  await expect(projector.getByRole('button', { name: /enable sound/i })).toHaveCount(0);
  await expect(projector.getByRole('button', { name: /mute/i }).first()).toBeVisible();

  // ---------- Captains: one desktop, one mobile ----------
  const c1 = await newContextPage(browser, { viewport: { width: 1280, height: 800 } });
  await loginCaptain(c1, captainEmail(1));
  await c1.getByRole('link', { name: new RegExp(`E2E Auction ${stamp}`) }).click();
  const c2 = await newContextPage(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await loginCaptain(c2, captainEmail(2));
  await c2.getByRole('link', { name: new RegExp(`E2E Auction ${stamp}`) }).click();
  await expect(c1.getByText('Alpha Arrows').first()).toBeVisible();
  await expect(c2.getByText('Bravo Bolts').first()).toBeVisible();

  // ---------- Start event, put first player on deck, start bidding ----------
  await admin.getByLabel('Start countdown').selectOption('0');
  await admin.getByRole('button', { name: 'Start event' }).click();
  await admin.getByRole('alertdialog').getByRole('button', { name: 'Start event' }).click();
  await admin.getByRole('button', { name: /^Put .* on deck$/ }).click();
  await expect(projector.getByText('Up next')).toBeVisible();
  await admin.getByRole('button', { name: 'Start bidding' }).click();

  // ---------- Bids from both captains ----------
  const bid1 = c1.getByTestId('bid-button');
  await expect(bid1).toHaveText(/Bid 100 pts/);
  await expect(bid1).toBeEnabled();
  await bid1.click();
  await expect(projector.getByText('Alpha Arrows').first()).toBeVisible();
  await expect(c1.getByText('You are the highest bidder')).toBeVisible();
  await expect(c1.getByTestId('bid-button')).toBeDisabled();
  await c1.screenshot({ path: test.info().outputPath('captain-laptop-leading.png') });

  const bid2 = c2.getByTestId('bid-button');
  await expect(bid2).toHaveText(/Bid 150 pts/);
  // Jump bids are on by default: quick amounts are offered above the bid button.
  await c2.getByRole('button', { name: 'Bid a higher amount' }).click();
  await expect(c2.getByRole('group', { name: 'Choose bid amount' }).getByRole('button')).toHaveText(['150 pts', '200 pts', '300 pts', '400 pts']);
  await c2.screenshot({ path: test.info().outputPath('captain-mobile-jump-options.png') });
  await bid2.click();
  await expect(projector.locator('[aria-live="polite"]', { hasText: '150 pts' }).first()).toBeVisible();
  await expect(projector.getByText('Bravo Bolts').first()).toBeVisible();
  await expect.poll(async () => (await audioLog(projector)).filter((s) => s === 'BID').length).toBe(2);

  // A stale/forged bid is rejected by the server and produces no sound. The
  // countdown's own last-seconds TICK may legitimately play meanwhile, so it is ignored.
  const eventSounds = async () => (await audioLog(projector)).filter((s) => s !== 'TICK');
  const beforeReject = await eventSounds();
  const lotId = (await (await admin.request.get(`/api/admin/auctions/${auction.id}/snapshot`)).json()).lot.appearanceId;
  const token = await csrf(c1);
  const rejected = await c1.request.post(`/api/captain/auctions/${auction.id}/bids`, {
    data: { idempotencyKey: `stale${stamp}xx`, command: { type: 'BID', appearanceId: lotId, amount: 100, expectedLotVersion: 0 } },
    headers: { 'x-csrf-token': token, origin: new URL(c1.url()).origin },
  });
  expect(rejected.status()).toBe(409);
  await projector.waitForTimeout(800);
  expect(await eventSounds()).toEqual(beforeReject);

  // ---------- Pause / resume ----------
  await admin.getByRole('button', { name: 'Pause' }).click();
  await expect(projector.getByRole('heading', { name: 'Auction paused' })).toBeVisible();
  await expect(c1.getByText('Auction is paused')).toBeVisible();
  await expect(c1.getByTestId('bid-button')).toBeDisabled();
  await c2.screenshot({ path: test.info().outputPath('captain-mobile-paused.png') });
  await admin.getByRole('button', { name: 'Resume' }).click();
  await expect(projector.getByRole('heading', { name: 'Auction paused' })).toHaveCount(0);
  await projector.screenshot({ path: test.info().outputPath('projector-live-1920.png') });

  // ---------- Timer runs out: bidding closes and the lot waits for the auctioneer (default) ----------
  await expect(projector.getByTestId('bidding-closed')).toBeVisible({ timeout: 45_000 });
  await expect(c2.getByText('Bidding closed. The auctioneer decides.')).toBeVisible();
  await expect(c1.getByTestId('bid-button')).toBeDisabled();
  await expect(admin.getByTestId('timer-up')).toContainText('Bravo Bolts has the highest bid');
  await projector.waitForTimeout(1500); // the worker has passed the deadline: still no automatic sale
  await expect(projector.getByText('Sold!')).toHaveCount(0);
  await admin.screenshot({ path: test.info().outputPath('admin-timer-up.png') });
  await projector.screenshot({ path: test.info().outputPath('projector-bidding-closed-1920.png') });
  await c2.screenshot({ path: test.info().outputPath('captain-mobile-bidding-closed.png') });
  await admin.getByRole('button', { name: 'Sell to highest bidder' }).click();
  await admin.getByRole('alertdialog').getByRole('button', { name: 'Sell now' }).click();
  await expect(projector.getByText('Sold!')).toBeVisible();
  await projector.screenshot({ path: test.info().outputPath('projector-sold-1920.png') });
  await expect.poll(async () => (await audioLog(projector)).includes('SOLD')).toBe(true);
  await expect(c2.getByText('Sold!')).toBeVisible();

  // ---------- Winning roster and budget ----------
  await expect(c2.getByText('9,850 pts').first()).toBeVisible();
  await c2.getByRole('button', { name: /^More/ }).click();
  await c2.getByRole('tab', { name: 'My Squad' }).click();
  const soldName = (await (await admin.request.get(`/api/admin/auctions/${auction.id}/reports/final-squads?format=json`)).json()).rows.find((r: { role: string }) => r.role !== 'Captain (playing)').player as string;
  await expect(c2.getByText(soldName).first()).toBeVisible();
  await c2.screenshot({ path: test.info().outputPath('captain-mobile-squad.png') });
  const budget = await (await admin.request.get(`/api/admin/auctions/${auction.id}/reports/budget-summary?format=json`)).json();
  expect(budget.allReconcile).toBe(true);
  expect(budget.rows.find((r: { team: string }) => r.team === 'Bravo Bolts').remaining).toBe(9850);

  // ---------- Export the result from the Reports page ----------
  await admin.goto('/admin/reports');
  // The event's own report (the combined report below has its own CSV button).
  const [download] = await Promise.all([admin.waitForEvent('download'), admin.getByRole('button', { name: 'CSV' }).first().click()]);
  const file = await download.path();
  const csv = fs.readFileSync(file, 'utf8');
  expect(csv).toContain(soldName);
  expect(csv).toContain('Bravo Bolts');
  expect(csv).toContain('150');
});

test('captain cannot open admin pages; audience link without session is refused', async ({ browser }) => {
  const cap = await newContextPage(browser);
  await loginCaptain(cap, captainEmail(3));
  await cap.goto('/admin/live');
  await expect(cap).toHaveURL(/\/captain/);
  const res = await cap.request.get('/api/admin/auctions');
  expect(res.status()).toBe(403);
  const anon = await newContextPage(browser);
  await anon.goto('/live/not-a-real-token-value-123456');
  await expect(anon.getByText('Link not available')).toBeVisible();
});

test('admin records bids called out in the room and the projector shows them', async ({ browser }) => {
  const admin = await newContextPage(browser, { viewport: { width: 1440, height: 1000 } });
  await login(admin, ADMIN.username, ADMIN.password);
  const stamp = Date.now().toString().slice(-6);
  const auction = await apiCall(admin, 'POST', '/api/admin/auctions', { name: `Room Auction ${stamp}` });
  for (const [name, short] of [['Hall Hawks', 'HH'], ['Desk Dragons', 'DD']]) {
    await apiCall(admin, 'POST', `/api/admin/auctions/${auction.id}/teams`, { name, shortName: short, primaryColor: '#0f766e', secondaryColor: '#fde68a', initialBudget: 10000 });
  }
  const players = await (await admin.request.get('/api/admin/players?pageSize=2&q=Kabir')).json();
  await apiCall(admin, 'POST', `/api/admin/auctions/${auction.id}/enrollments`, { playerIds: players.items.map((p: { id: string }) => p.id) });
  await apiCall(admin, 'POST', `/api/admin/auctions/${auction.id}/activate`, {});
  await apiCall(admin, 'POST', `/api/admin/auctions/${auction.id}/commands`, { idempotencyKey: `start${stamp}aa`, command: { type: 'AUCTION_START' } });
  const snap = await (await admin.request.get(`/api/admin/auctions/${auction.id}/snapshot`)).json();
  await apiCall(admin, 'POST', `/api/admin/auctions/${auction.id}/commands`, { idempotencyKey: `lot${stamp}aaaa`, command: { type: 'LOT_START', appearanceId: snap.queue[0].appearanceId } });
  const link = await (await admin.request.get(`/api/admin/auctions/${auction.id}/audience-link`)).json();

  const projector = await newContextPage(browser, { viewport: { width: 1920, height: 1080 } });
  await projector.goto(new URL(link.url).pathname);

  await admin.goto('/admin/live');
  await admin.locator('#auction-picker').selectOption(auction.id);
  const panel = admin.getByRole('region', { name: 'Record a bid called out in the room' });
  await panel.getByRole('radio', { name: /Hall Hawks/ }).click();
  await panel.getByLabel('Other amount to record').fill('1000');
  await expect(admin.getByTestId('record-bid')).toHaveText(/Record Hall Hawks — 1,000 pts/);
  await admin.getByTestId('record-bid').click();
  await expect(projector.locator('[aria-live="polite"]', { hasText: '1,000 pts' }).first()).toBeVisible();
  await expect(projector.getByText('Hall Hawks').first()).toBeVisible();

  await panel.getByRole('radio', { name: /Desk Dragons/ }).click();
  await panel.getByLabel('Other amount to record').fill('2000');
  await admin.getByTestId('record-bid').click();
  await expect(projector.locator('[aria-live="polite"]', { hasText: '2,000 pts' }).first()).toBeVisible();
  await expect(admin.getByText(/recorded by/).first()).toBeVisible();
  await admin.screenshot({ path: test.info().outputPath('admin-record-bid.png'), fullPage: true });
  await projector.screenshot({ path: test.info().outputPath('projector-recorded-bid.png') });

  // Mark sold: the leader is preselected at their bid; choosing another team sells at the next bid.
  await admin.getByTestId('mark-sold').click();
  const dialog = admin.getByRole('alertdialog');
  await expect(dialog.getByRole('radio', { name: /Desk Dragons/ })).toHaveAttribute('aria-checked', 'true');
  await expect(dialog.getByTestId('confirm-mark-sold')).toHaveText(/Sell to Desk Dragons for 2,000 pts/);
  await dialog.getByRole('radio', { name: /Hall Hawks/ }).click();
  await expect(dialog.getByTestId('confirm-mark-sold')).toHaveText(/Sell to Hall Hawks for 2,050 pts/);
  await admin.screenshot({ path: test.info().outputPath('admin-mark-sold.png') });
  await dialog.getByTestId('confirm-mark-sold').click();
  await expect(projector.getByText('Sold!')).toBeVisible();
  await expect(projector.getByTestId('result-banner')).toContainText('Hall Hawks');
  await expect(projector.getByTestId('result-banner')).toContainText('2,050 pts');
});
