/**
 * Results reveal: after the event ends the admin steps through awards and the
 * team ranking (last place first, #1 last) from Live Control, and every live
 * screen — projector, audience phone, captain phone — follows each click.
 */
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

const ADMIN = { username: 'admin@techsarasolutions.com', password: 'DemoAdmin2026' };

async function login(page: Page, username: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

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

interface Snap {
  queue: Array<{ appearanceId: string }>;
  lot: { appearanceId: string; lotVersion: number; nextBidAmount: number } | null;
  revealOutline: Array<{ step: number; kind: string; label: string }>;
}

test('results reveal steps through awards and team rankings on every live screen', async ({ browser }) => {
  test.setTimeout(240_000);
  const admin = await newPage(browser, { viewport: { width: 1440, height: 1000 } });
  await login(admin, ADMIN.username, ADMIN.password);

  // ---- An event with four teams, played to the end through the admin API ----
  const stamp = Date.now().toString().slice(-6);
  const auction = await apiCall(admin, 'POST', '/api/admin/auctions', { name: `Reveal ${stamp}` });
  const id = auction.id as string;
  const captains = await (await admin.request.get('/api/admin/users?role=CAPTAIN')).json();
  const captain1 = captains.find((c: { username: string }) => c.username === 'captain1').id;
  const teams: Record<string, string> = {};
  for (const [name, shortName, color, captainUserId] of [
    ['Thunder Hawks', 'TH', '#2563eb', captain1],
    ['Royal Rockets', 'RR', '#7c3aed', undefined],
    ['Sunrise Strikers', 'SS', '#ea580c', undefined],
    ['Coastal Chargers', 'CC', '#0891b2', undefined],
  ] as const) {
    teams[shortName] = (await apiCall(admin, 'POST', `/api/admin/auctions/${id}/teams`, { name, shortName, primaryColor: color, secondaryColor: '#ffffff', initialBudget: 10000, captainUserId })).id;
  }
  const players = await (await admin.request.get('/api/admin/players?pageSize=5')).json();
  await apiCall(admin, 'POST', `/api/admin/auctions/${id}/enrollments`, { playerIds: players.items.map((p: { id: string }) => p.id) });
  await apiCall(admin, 'POST', `/api/admin/auctions/${id}/activate`, {});
  const command = (c: Record<string, unknown>) => apiCall(admin, 'POST', `/api/admin/auctions/${id}/commands`, { idempotencyKey: crypto.randomUUID().replace(/-/g, ''), command: c });
  const snapshot = async (): Promise<Snap> => (await admin.request.get(`/api/admin/auctions/${id}/snapshot`)).json();
  /** Put the next player up; each bid is [team, extra points above the next legal amount]. No bids = unsold. */
  const lot = async (bids: Array<[string, number?]>) => {
    let s = await snapshot();
    await command({ type: 'LOT_START', appearanceId: s.queue[0]!.appearanceId });
    for (const [team, extra] of bids) {
      s = await snapshot();
      await command({ type: 'ADMIN_BID', appearanceId: s.lot!.appearanceId, teamId: teams[team], amount: s.lot!.nextBidAmount + (extra ?? 0), expectedLotVersion: s.lot!.lotVersion });
    }
    s = await snapshot();
    await command({ type: bids.length ? 'LOT_CLOSE' : 'LOT_MARK_UNSOLD', appearanceId: s.lot!.appearanceId, expectedLotVersion: s.lot!.lotVersion });
  };
  await command({ type: 'AUCTION_START' });
  await lot([['TH']]);
  await lot([['RR'], ['SS'], ['RR'], ['SS']]); // bidding war, Sunrise Strikers win
  await lot([['CC'], ['TH', 1000]]); // top buy: Thunder Hawks jump
  await lot([['RR', 200]]);
  await lot([]); // unsold
  await command({ type: 'AUCTION_COMPLETE' });

  const outline = (await snapshot()).revealOutline;
  expect(outline.map((o) => o.kind)).toEqual(['INTRO', 'BIDDING_WAR', 'TOP_BUY', 'TEAM', 'TEAM', 'TEAM', 'TEAM', 'STANDINGS']);
  expect(outline.slice(3, 7).map((o) => o.label)).toEqual(['#4 Coastal Chargers', '#3 Sunrise Strikers', '#2 Royal Rockets', '#1 Thunder Hawks — most valuable squad']);

  // ---- Live screens: projector (sound on), audience phone, captain phone ----
  const link = (await (await admin.request.get(`/api/admin/auctions/${id}/audience-link`)).json()).url as string;
  const projector = await newPage(browser, { viewport: { width: 1920, height: 1080 } });
  await projector.goto(`${new URL(link).pathname}?projector=1`);
  await projector.getByRole('button', { name: 'Click to enable sound' }).click();
  const phone = await newPage(browser, { viewport: { width: 390, height: 844 }, isMobile: true });
  await phone.goto(new URL(link).pathname);
  const captain = await newPage(browser, { viewport: { width: 390, height: 844 }, isMobile: true });
  await login(captain, 'captain1', 'DemoCaptain2026');
  await captain.goto(`/captain/${id}`); // the captain was on this event's page when it ended
  await expect(captain.getByTestId('result-banner')).toBeVisible(); // last player's result until the reveal starts
  const screens = [projector, phone, captain];
  await expect(projector.getByText('Auction complete')).toBeVisible();

  await admin.goto('/admin/live');
  await admin.locator('#auction-picker').selectOption(id);
  await expect(admin.getByText('Results reveal').first()).toBeVisible();

  /** What each slide must show on every screen. */
  const expected = (o: Snap['revealOutline'][number]): string[] => {
    switch (o.kind) {
      case 'INTRO':
        return ['The results are in', 'Players sold'];
      case 'BIDDING_WAR':
        return ['Biggest bidding war', o.label.replace(/^Biggest bidding war — (.*) \(\d+ bids\)$/, '$1'), 'Sunrise Strikers'];
      case 'TOP_BUY':
        return ['Most expensive player', o.label.replace(/^Most expensive player — /, ''), 'Thunder Hawks'];
      case 'TEAM': {
        const [, rank, name] = /^#(\d+) (.+?)(?: — most valuable squad)?$/.exec(o.label)!;
        return [`#${rank}`, name!, 'Squad value'];
      }
      default:
        return ['Most valuable squads', 'Thunder Hawks', 'Royal Rockets', 'Sunrise Strikers', 'Coastal Chargers'];
    }
  };

  for (const o of outline) {
    await admin.getByTestId(o.step === 0 ? 'reveal-start' : 'reveal-next').click();
    for (const s of screens) {
      const stage = s.getByTestId('reveal-stage');
      await expect(stage).toHaveAttribute('data-kind', o.kind, { timeout: 10_000 });
      for (const text of expected(o)) await expect(stage.getByText(text, { exact: false }).first(), `${o.label} on screen`).toBeVisible();
    }
    // The admin's list marks what is on screen.
    await expect(admin.locator('[aria-current="step"]')).toContainText(o.label.slice(0, 20));
    if (o.kind === 'TOP_BUY' || (o.kind === 'TEAM' && o.label.startsWith('#1')) || o.kind === 'STANDINGS') {
      await projector.waitForTimeout(3200); // let the build-up animation finish for the screenshot
      await projector.screenshot({ path: test.info().outputPath(`reveal-${o.step}-${o.kind.toLowerCase()}-1920.png`) });
      await projector.setViewportSize({ width: 1270, height: 705 });
      await expect.poll(() => stageFits(projector), { message: `${o.label} fits 1270×705` }).toEqual([]);
      await projector.screenshot({ path: test.info().outputPath(`reveal-${o.step}-${o.kind.toLowerCase()}-1270x705.png`) });
      await projector.setViewportSize({ width: 1920, height: 1080 });
    }
  }
  await phone.screenshot({ path: test.info().outputPath('reveal-standings-phone.png'), fullPage: true });
  await captain.screenshot({ path: test.info().outputPath('reveal-standings-captain.png'), fullPage: true });

  // Sounds: a sting for each build-up slide, the SOLD fanfare for the top buy, #1 and the standings.
  const slots = await projector.evaluate(() => ((window as unknown as { __tsaAudioLog?: Array<{ slot: string }> }).__tsaAudioLog ?? []).map((e) => e.slot));
  expect(slots.filter((x) => x === 'SOLD')).toHaveLength(3);
  expect(slots.filter((x) => x === 'PLAYER_INTRO')).toHaveLength(5);

  // Back, then stop: screens follow.
  await admin.getByRole('button', { name: 'Back' }).click();
  await expect(projector.getByTestId('reveal-stage')).toHaveAttribute('data-kind', 'TEAM');
  await admin.getByRole('button', { name: 'Stop reveal' }).click();
  for (const s of [projector, phone]) await expect(s.getByText('Auction complete')).toBeVisible();
  await expect(projector.getByTestId('reveal-stage')).toHaveCount(0);
});

/**
 * The reveal slide must sit fully on screen above the bottom bar, and every
 * block of it (headings, stats, names, amounts, standings rows) must be inside
 * the slide without running into the slide dots. Long squad lists may clip.
 */
function stageFits(page: Page) {
  return page.evaluate(() => {
    const problems: string[] = [];
    const stage = document.querySelector('[data-testid="reveal-stage"]');
    if (!stage) return ['no reveal stage'];
    const floor = document.querySelector('footer')?.getBoundingClientRect().top ?? innerHeight;
    const b = stage.getBoundingClientRect();
    if (b.top < 0 || b.bottom > floor + 1) problems.push(`stage ${Math.round(b.top)}–${Math.round(b.bottom)}px, bottom bar at ${Math.round(floor)}px`);
    const dots = stage.querySelector('[aria-label^="Slide"]')!.getBoundingClientRect();
    for (const el of stage.querySelectorAll('.reveal-in, .rank-slam, h2, ol > li')) {
      const r = el.getBoundingClientRect();
      const what = `"${(el.textContent ?? '').trim().slice(0, 30)}"`;
      if (r.top < b.top - 1 || r.bottom > b.bottom + 1 || r.left < b.left - 1 || r.right > b.right + 1) problems.push(`${what} outside the slide`);
      else if (r.bottom > dots.top + 1) problems.push(`${what} runs into the slide dots`);
    }
    return problems;
  });
}
