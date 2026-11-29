/**
 * Start of the event: the admin picks a countdown next to "Start event"; every
 * live screen counts down together, then shows all teams in cards until the
 * first player is put on deck. Also checks the captain phone layout fits the
 * screen (no scrolling to reach the Bid button).
 */
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { ADMIN, captainEmail, login, loginCaptain } from './helpers';

async function apiCall(page: Page, method: string, url: string, data?: unknown) {
  const me = await (await page.request.get('/api/auth/me')).json();
  const res = await page.request.fetch(url, { method, data, headers: { 'x-csrf-token': me.csrfToken, origin: new URL(page.url()).origin } });
  const body = await res.json();
  if (!res.ok()) throw new Error(`${method} ${url} -> ${res.status()} ${JSON.stringify(body)}`);
  return body;
}

const openContexts: BrowserContext[] = [];
const newPage = async (browser: Browser, opts: Parameters<Browser['newContext']>[0]) => {
  const ctx = await browser.newContext(opts);
  openContexts.push(ctx);
  return ctx.newPage();
};
test.afterEach(async () => {
  await Promise.all(openContexts.splice(0).map((c) => c.close()));
});

/** Every team card is fully on screen, above the bottom bar. */
const cardsFit = (page: Page) =>
  page.evaluate(() => {
    const floor = document.querySelector('footer')?.getBoundingClientRect().top ?? innerHeight;
    return [...document.querySelectorAll('[data-testid="team-card"]')]
      .map((c) => c.getBoundingClientRect())
      .filter((b) => b.top < 0 || b.bottom > floor + 1 || b.right > innerWidth + 1)
      .map((b) => `${Math.round(b.top)}–${Math.round(b.bottom)} (floor ${Math.round(floor)})`);
  });

test('start countdown on every screen, then the teams, then the first player', async ({ browser }) => {
  test.setTimeout(180_000);
  const admin = await newPage(browser, { viewport: { width: 1440, height: 1000 } });
  await login(admin, ADMIN.username, ADMIN.password);
  const stamp = Date.now().toString().slice(-6);
  const auction = await apiCall(admin, 'POST', '/api/admin/auctions', { name: `Countdown ${stamp}` });
  const id = auction.id as string;
  const captains = await (await admin.request.get('/api/admin/users?role=CAPTAIN')).json();
  const captain4 = captains.find((c: { username: string }) => c.username === 'captain4').id;
  const TEAMS = [
    ['Thunder Hawks', 'TH', '#2563eb', captain4],
    ['Royal Rockets', 'RR', '#7c3aed'],
    ['Sunrise Strikers', 'SS', '#ea580c'],
    ['Coastal Chargers', 'CC', '#0891b2'],
    ['Mountain Mavericks', 'MM', '#16a34a'],
    ['Desert Dynamos', 'DD', '#ca8a04'],
  ] as const;
  for (const [name, shortName, color, captainUserId] of TEAMS) {
    await apiCall(admin, 'POST', `/api/admin/auctions/${id}/teams`, { name, shortName, primaryColor: color, secondaryColor: '#ffffff', initialBudget: 100000, captainUserId });
  }
  const players = await (await admin.request.get('/api/admin/players?pageSize=2&q=Kabir')).json();
  await apiCall(admin, 'POST', `/api/admin/auctions/${id}/enrollments`, { playerIds: players.items.map((p: { id: string }) => p.id) });
  await apiCall(admin, 'POST', `/api/admin/auctions/${id}/activate`, {});
  const link = (await (await admin.request.get(`/api/admin/auctions/${id}/audience-link`)).json()).url as string;

  const projector = await newPage(browser, { viewport: { width: 1920, height: 1080 } });
  await projector.goto(new URL(link).pathname);
  const captain = await newPage(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await loginCaptain(captain, captainEmail(4));
  await captain.goto(`/captain/${id}`);
  await expect(captain.getByTestId('team-strip')).toContainText('Thunder Hawks');
  await expect(captain.getByTestId('waiting-card')).toContainText('The auction starts soon');
  // Screens that have been open a while must never flash a number above the chosen countdown.
  for (const p of [projector, captain]) {
    await p.waitForTimeout(500);
    await p.evaluate(() => {
      const w = window as unknown as { maxCountdown: number };
      w.maxCountdown = 0;
      const tick = () => {
        const n = Number(document.querySelector('[data-testid="start-countdown"]')?.getAttribute('aria-label')?.match(/\d+/)?.[0] ?? 0);
        w.maxCountdown = Math.max(w.maxCountdown, n);
        requestAnimationFrame(tick);
      };
      tick();
    });
  }
  await projector.waitForTimeout(3000);

  // ---- Start with a 5-second countdown ----
  await admin.goto('/admin/live');
  await admin.locator('#auction-picker').selectOption(id);
  await admin.getByLabel('Start countdown').selectOption('5');
  await admin.getByRole('button', { name: 'Start event' }).click();
  await admin.getByRole('alertdialog').getByRole('button', { name: 'Start event' }).click();
  for (const p of [projector, captain]) {
    await expect(p.getByTestId('start-countdown')).toBeVisible();
    await expect(p.getByText('The auction starts in')).toBeVisible();
  }
  await projector.screenshot({ path: test.info().outputPath('projector-countdown.png') });
  await captain.screenshot({ path: test.info().outputPath('captain-countdown.png') });

  // ---- Countdown over: all teams in cards ----
  await expect(projector.getByTestId('teams-showcase')).toBeVisible({ timeout: 10_000 });
  await expect(projector.getByTestId('team-card')).toHaveCount(6);
  await expect(projector.getByTestId('start-countdown')).toHaveCount(0);
  await projector.waitForTimeout(1500); // card entrance animation
  await projector.screenshot({ path: test.info().outputPath('projector-teams-1920.png') });
  await expect.poll(() => cardsFit(projector)).toEqual([]);
  await projector.setViewportSize({ width: 1270, height: 705 });
  await expect.poll(() => cardsFit(projector)).toEqual([]);
  await projector.screenshot({ path: test.info().outputPath('projector-teams-1270x705.png') });
  for (const p of [projector, captain]) {
    const max = await p.evaluate(() => (window as unknown as { maxCountdown: number }).maxCountdown);
    expect(max, 'highest countdown number shown').toBeGreaterThanOrEqual(4);
    expect(max, 'highest countdown number shown').toBeLessThanOrEqual(5);
  }
  // The captain phone shows the teams too, all on screen without scrolling.
  await expect(captain.getByTestId('teams-showcase')).toBeVisible();
  await expect(captain.getByTestId('team-card')).toHaveCount(6);
  await expect(captain.getByTestId('team-card').filter({ hasText: 'Thunder Hawks' })).toContainText('Your team');
  await captain.screenshot({ path: test.info().outputPath('captain-teams-390x844.png') });
  for (const size of [{ width: 390, height: 844 }, { width: 375, height: 667 }]) {
    await captain.setViewportSize(size);
    const last = await captain.getByTestId('team-card').last().boundingBox();
    expect(last!.y + last!.height, `team cards fit ${size.width}×${size.height}`).toBeLessThanOrEqual(size.height);
  }
  await captain.screenshot({ path: test.info().outputPath('captain-teams-375x667.png') });
  await captain.setViewportSize({ width: 390, height: 844 });

  // ---- First player on deck, then bidding ----
  await admin.getByRole('button', { name: /^Put .* on deck$/ }).click();
  await expect(projector.getByText('Up next').first()).toBeVisible();
  await expect(captain.getByTestId('waiting-card')).toContainText('Up next');
  await captain.screenshot({ path: test.info().outputPath('captain-up-next.png') });
  await admin.getByRole('button', { name: 'Start bidding' }).click();
  await expect(captain.getByTestId('bid-button')).toBeVisible();
  await captain.screenshot({ path: test.info().outputPath('captain-bidding-390x844.png') });

  // The captain sees the whole bidding screen without scrolling, even on a small phone.
  for (const size of [{ width: 390, height: 844 }, { width: 375, height: 667 }]) {
    await captain.setViewportSize(size);
    await captain.reload();
    const box = await captain.getByTestId('bid-button').boundingBox();
    expect(box, `bid button at ${size.width}×${size.height}`).not.toBeNull();
    expect(box!.y + box!.height, `bid button fits ${size.width}×${size.height}`).toBeLessThanOrEqual(size.height);
  }
  await captain.screenshot({ path: test.info().outputPath('captain-bidding-375x667.png') });
});
