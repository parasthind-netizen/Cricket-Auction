/**
 * Real-time check: every admin action (and a captain bid) must appear on the
 * audience screens (projector + phone) without refreshing.
 *
 * Timing: each audience page records, with a MutationObserver, the moment the
 * expected text enters its DOM. That is compared with the click and with the
 * moment the server answered the command (HTTP response for the admin, socket
 * acknowledgement for the captain). All times come from the same machine clock.
 */
import { expect, test, type Browser, type BrowserContext, type Page, type WebSocket } from '@playwright/test';

const ADMIN = { username: 'admin@techsarasolutions.com', password: 'DemoAdmin2026' };

async function login(page: Page, username: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

async function apiCall(page: Page, method: string, url: string, data: unknown) {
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

/** Text that must appear on a screen; `within` narrows it to matching elements. */
interface Target {
  page: Page;
  text: string;
  within?: string;
}

/** Start watching a page for the text; resolves (in the page) with Date.now() when it appears. */
function arm(t: Target, id: string) {
  return t.page.evaluate(
    ([text, within, key]) => {
      const w = window as unknown as { __tsaSeen?: Record<string, Promise<number>> };
      w.__tsaSeen ??= {};
      const needle = text.toLowerCase(); // innerText applies CSS text-transform
      const hit = () => [...document.querySelectorAll<HTMLElement>(within)].some((el) => el.innerText.toLowerCase().includes(needle));
      w.__tsaSeen[key] = new Promise<number>((resolve) => {
        if (hit()) return resolve(-1); // already there before the action: not a real change
        const obs = new MutationObserver(() => {
          if (hit()) {
            obs.disconnect();
            resolve(Date.now());
          }
        });
        obs.observe(document.body, { subtree: true, childList: true, characterData: true });
      });
    },
    [t.text, t.within ?? 'body', id] as const,
  );
}

const seenAt = (t: Target, id: string) =>
  t.page.evaluate((key) => (window as unknown as { __tsaSeen: Record<string, Promise<number>> }).__tsaSeen[key]!, id);

const locate = (t: Target) => (t.within ? t.page.locator(t.within, { hasText: t.text }) : t.page.getByText(t.text)).first();

/** Screen sizes in CSS pixels; Windows display scaling shrinks the page (1920×1080 at 150 % ≈ 1280×705). */
const PROJECTOR_SIZES = [
  { width: 1270, height: 705 }, // 1080p laptop at 150 % scaling, browser window
  { width: 1280, height: 720 },
  { width: 1366, height: 768 },
  { width: 1536, height: 864 }, // 1080p at 125 %
  { width: 1024, height: 640 },
  { width: 1920, height: 1080 },
];

/**
 * Problems with the projector layout: team budget cards (and the given key
 * elements) must be fully shown — inside the viewport, above the bottom bar,
 * not clipped by a parent, not truncated, and not covered by display controls.
 */
function layoutProblems(page: Page, keySelectors: string[]) {
  return page.evaluate((keys) => {
    const problems: string[] = [];
    const footer = document.querySelector('footer');
    const floor = footer ? footer.getBoundingClientRect().top : innerHeight;
    const bars = [...document.querySelectorAll('[role="toolbar"]')].map((e) => e.getBoundingClientRect()).filter((b) => b.width > 0 && b.height > 0);
    const shown = (el: Element, what: string) => {
      const b = el.getBoundingClientRect();
      if (b.top < -1 || b.bottom > floor + 1) problems.push(`${what}: ${Math.round(b.top)}–${Math.round(b.bottom)}px, bottom bar starts at ${Math.round(floor)}px`);
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (getComputedStyle(p).overflow === 'visible') continue;
        const c = p.getBoundingClientRect();
        if (b.top < c.top - 1 || b.bottom > c.bottom + 1) problems.push(`${what}: clipped by its container`);
      }
      for (const t of bars) if (!(t.right <= b.left || t.left >= b.right || t.bottom <= b.top || t.top >= b.bottom)) problems.push(`${what}: covered by the display controls`);
    };
    // Only the copy shown at this size (the strip on phones, the side column on large screens).
    const cards = [...document.querySelectorAll<HTMLElement>('[data-testid="team-budget"]')].filter((c) => c.offsetParent !== null);
    if (cards.length === 0) problems.push('no team budget cards');
    for (const card of cards) {
      const name = card.querySelector('.truncate')?.textContent ?? 'team';
      shown(card, `${name} card`);
      if (card.scrollHeight > card.clientHeight + 1) problems.push(`${name} card: content cut off`);
      const v = card.querySelector('[data-testid="team-remaining"]');
      if (!v) problems.push(`${name}: remaining amount missing`);
      else if (v.scrollWidth > v.clientWidth + 1) problems.push(`${name}: remaining amount truncated`);
    }
    for (const sel of keys) {
      const el = document.querySelector(sel);
      if (!el) problems.push(`${sel}: missing`);
      else shown(el, sel);
    }
    return problems;
  }, keySelectors);
}

async function expectProjectorLayout(page: Page, state: string, keySelectors: string[]) {
  const original = page.viewportSize();
  for (const size of PROJECTOR_SIZES) {
    await page.setViewportSize(size);
    await expect.poll(() => layoutProblems(page, keySelectors), { message: `${state} at ${size.width}×${size.height}`, timeout: 5000 }).toEqual([]);
  }
  if (original) await page.setViewportSize(original);
}

test('admin actions and bids reach every audience screen in real time', async ({ browser }) => {
  test.setTimeout(240_000);

  // ---- Setup: fresh event, two teams with captains, two players ----
  const admin = await newPage(browser, { viewport: { width: 1440, height: 1000 } });
  await login(admin, ADMIN.username, ADMIN.password);
  const stamp = Date.now().toString().slice(-6);
  const auction = await apiCall(admin, 'POST', '/api/admin/auctions', { name: `Realtime ${stamp}` });
  const captains = await (await admin.request.get('/api/admin/users?role=CAPTAIN')).json();
  const capId = (u: string) => captains.find((c: { username: string }) => c.username === u).id;
  await apiCall(admin, 'POST', `/api/admin/auctions/${auction.id}/teams`, { name: 'Royal Rockets', shortName: 'RR', primaryColor: '#7c3aed', secondaryColor: '#fde68a', initialBudget: 10000, captainUserId: capId('captain5') });
  await apiCall(admin, 'POST', `/api/admin/auctions/${auction.id}/teams`, { name: 'Sunrise Strikers', shortName: 'SS', primaryColor: '#ea580c', secondaryColor: '#fed7aa', initialBudget: 10000, captainUserId: capId('captain6') });
  // Six teams fill the projector's budget strip edge to edge.
  for (const [name, shortName, color] of [['Coastal Chargers', 'CC', '#0891b2'], ['Mountain Mavericks', 'MM', '#16a34a'], ['Desert Dynamos', 'DD', '#ca8a04'], ['Valley Vipers', 'VV', '#db2777']] as const) {
    await apiCall(admin, 'POST', `/api/admin/auctions/${auction.id}/teams`, { name, shortName, primaryColor: color, secondaryColor: '#ffffff', initialBudget: 10000 });
  }
  const players = await (await admin.request.get('/api/admin/players?pageSize=2&q=Tara')).json();
  await apiCall(admin, 'POST', `/api/admin/auctions/${auction.id}/enrollments`, { playerIds: players.items.map((p: { id: string }) => p.id) });
  await apiCall(admin, 'POST', `/api/admin/auctions/${auction.id}/activate`, {});
  const link = (await (await admin.request.get(`/api/admin/auctions/${auction.id}/audience-link`)).json()).url as string;

  // When the server answered a command. Live Control and the captain app both send
  // commands over Socket.IO: a command goes out as `42<ackId>["command",…]` and its
  // answer comes back as `43<ackId>[…]`. Also record the moment of the real click
  // inside the page, so Playwright's own click overhead is not counted.
  let accepted = 0;
  const watch = async (p: Page) => {
    await p.addInitScript(() =>
      document.addEventListener('click', () => ((window as unknown as { __tsaClickAt: number }).__tsaClickAt = Date.now()), true),
    );
    p.on('websocket', (ws: WebSocket) => {
      const sent = new Set<string>();
      ws.on('framesent', (fr) => {
        const m = /^42(\d+)\["command"/.exec(String(fr.payload));
        if (m) sent.add(m[1]!);
      });
      ws.on('framereceived', (fr) => {
        const m = /^43(\d+)\[/.exec(String(fr.payload));
        if (m && sent.delete(m[1]!)) accepted ||= Date.now();
      });
    });
  };
  await watch(admin);

  // ---- Audience screens (no login) and a captain phone ----
  const projector = await newPage(browser, { viewport: { width: 1920, height: 1080 } });
  await projector.goto(new URL(link).pathname);
  const phone = await newPage(browser, { viewport: { width: 390, height: 844 }, isMobile: true });
  await phone.goto(new URL(link).pathname);
  const screens = [projector, phone];
  for (const s of screens) await expect(s.getByText(`Realtime ${stamp}`).first()).toBeVisible();
  const captain = await newPage(browser, { viewport: { width: 390, height: 844 }, isMobile: true });
  await watch(captain);
  await login(captain, 'captain5', 'DemoCaptain2026');
  await captain.getByRole('link', { name: new RegExp(`Realtime ${stamp}`) }).click();

  await admin.goto('/admin/live');
  await admin.locator('#auction-picker').selectOption(auction.id);

  /** [step, ms from the click until the server answered, ms from the click until visible on every screen]. */
  const timings: Array<[string, number, number]> = [];
  const onScreens = (text: string, within?: string): Target[] => screens.map((page) => ({ page, text, within }));
  const clickAt = (p: Page) => p.evaluate(() => (window as unknown as { __tsaClickAt?: number }).__tsaClickAt ?? 0);
  const step = async (name: string, action: () => Promise<unknown>, targets: Target[]) => {
    const ids = targets.map((_, i) => `${timings.length}-${i}`);
    await Promise.all(targets.map((t, i) => arm(t, ids[i]!)));
    const t0 = Date.now();
    accepted = 0;
    await action();
    await Promise.all(targets.map((t) => expect(locate(t)).toBeVisible({ timeout: 10_000 })));
    const seen = await Promise.all(targets.map((t, i) => seenAt(t, ids[i]!)));
    for (const [i, ms] of seen.entries()) expect(ms, `${name}: "${targets[i]!.text}" was already on screen before the action`).toBeGreaterThan(0);
    // The last real click (on admin or captain) is the moment the person acted, e.g. the confirm button.
    const clicked = Math.max(await clickAt(admin), await clickAt(captain));
    expect(clicked, `${name}: click was recorded`).toBeGreaterThanOrEqual(t0);
    expect(accepted, `${name}: server acknowledged the command`).toBeGreaterThan(0);
    timings.push([name, accepted - clicked, Math.max(...seen) - clicked]);
  };

  // 1. Start event
  await step(
    'Start event',
    async () => {
      await admin.getByRole('button', { name: 'Start event' }).click();
      await admin.getByRole('alertdialog').getByRole('button', { name: 'Start event' }).click();
    },
    onScreens('Next player coming up'),
  );

  // 2. Put player on deck -> "Up next" on audience
  await step('Put player on deck', () => admin.getByRole('button', { name: /^Put .* on deck$/ }).click(), onScreens('Up next'));

  // 3. Start bidding -> player card + opening price
  const playerName = players.items[0].fullName as string;
  await step('Start bidding', () => admin.getByRole('button', { name: 'Start bidding' }).click(), onScreens('Opening at base price'));
  for (const s of screens) await expect(s.getByText(playerName).first()).toBeVisible();

  // 4. Admin records bids called out in the room
  const panel = admin.getByRole('region', { name: 'Record a bid called out in the room' });
  const amount = '[aria-live="polite"]';
  await panel.getByRole('radio', { name: /Royal Rockets/ }).click();
  await panel.getByLabel('Other amount to record').fill('500');
  await step('Admin records 500 for Royal Rockets', () => admin.getByTestId('record-bid').click(), onScreens('500 pts', amount));
  for (const s of screens) await expect(s.getByText('Royal Rockets').first()).toBeVisible();

  await panel.getByRole('radio', { name: /Sunrise Strikers/ }).click();
  await panel.getByLabel('Other amount to record').fill('1000');
  await step('Admin records 1,000 for Sunrise Strikers', () => admin.getByTestId('record-bid').click(), [
    ...onScreens('1,000 pts', amount),
    { page: captain, text: '1,000 pts', within: amount },
  ]);

  // Default amount: tap a team, press Record -> the next bid (highest + fixed increment), no amount typed.
  const defaultNext = (1000 + (auction.fixedIncrement as number)).toLocaleString('en-IN');
  await panel.getByRole('radio', { name: /Coastal Chargers/ }).click();
  await expect(admin.getByTestId('record-bid')).toHaveText(new RegExp(`Record Coastal Chargers — ${defaultNext} pts`));
  await step(`Admin taps team + Record (default ${defaultNext})`, () => admin.getByTestId('record-bid').click(), onScreens(`${defaultNext} pts`, amount));
  for (const s of screens) await expect(s.getByText('Coastal Chargers').first()).toBeVisible();

  // 5. Captain bids 2,000 from the phone (jump bid)
  await captain.getByRole('button', { name: '+ Custom amount' }).click();
  await captain.getByLabel('Other bid amount').fill('2000');
  await expect(captain.getByTestId('bid-button')).toHaveText(/Bid 2,000 pts/);
  await step('Captain bids 2,000 from phone', () => captain.getByTestId('bid-button').click(), onScreens('2,000 pts', amount));
  await expect(admin.getByText('2,000 pts').first()).toBeVisible();

  // 6. Pause / resume
  await step('Pause', () => admin.getByRole('button', { name: 'Pause' }).click(), onScreens('Auction paused', 'h1,h2,h3'));
  await step('Resume', () => admin.getByRole('button', { name: 'Resume' }).click(), onScreens('Highest bid'));

  // 7. A phone viewer refreshes mid-lot: the current state comes back immediately
  const t0 = Date.now();
  await phone.reload();
  await expect(phone.locator(amount, { hasText: '2,000 pts' }).first()).toBeVisible();
  const reloadMs = Date.now() - t0;

  // 8. Close bidding -> SOLD on every screen (and the captain's phone), budgets updated
  await step(
    'Close bidding & settle',
    async () => {
      await admin.getByRole('button', { name: 'Close bidding & settle' }).click();
      await admin.getByRole('alertdialog').getByRole('button', { name: 'Sell now' }).click();
    },
    [...onScreens('Sold!'), { page: captain, text: 'Sold!' }],
  );
  for (const s of screens) await expect(s.getByText('8,000 pts').filter({ visible: true }).first()).toBeVisible(); // Royal Rockets 10,000 − 2,000

  // 9. Projector layout on common screen sizes: SOLD banner and every team's budget fully visible.
  await projector.setViewportSize({ width: 1270, height: 705 });
  await projector.screenshot({ path: test.info().outputPath('projector-sold-1270x705.png') });
  await expectProjectorLayout(projector, 'SOLD screen', ['[data-testid="result-banner"]']);
  await projector.screenshot({ path: test.info().outputPath('projector-after-sale.png') });
  // Phones keep floating controls (the bottom-bar copy is hidden below the lg breakpoint).
  await expect(phone.getByRole('toolbar', { name: 'Display controls' })).toHaveCount(1);
  await expect(phone.getByTestId('result-banner')).toBeVisible();
  await phone.screenshot({ path: test.info().outputPath('phone-after-sale.png'), fullPage: true });

  // ...and while the next player is being bid on.
  await admin.getByRole('button', { name: 'Next player' }).click();
  await admin.getByRole('button', { name: 'Start bidding' }).click();
  await panel.getByRole('radio', { name: /Valley Vipers/ }).click();
  await panel.getByLabel('Other amount to record').fill('9000');
  await admin.getByTestId('record-bid').click();
  await expect(projector.locator(amount, { hasText: '9,000 pts' }).first()).toBeVisible();
  await projector.setViewportSize({ width: 1270, height: 705 });
  await projector.screenshot({ path: test.info().outputPath('projector-live-1270x705.png') });
  await expectProjectorLayout(projector, 'live bidding', ['section[aria-label="Bidding"] [aria-live="polite"]', 'section[aria-label="Current player"] h2']);

  // 10. "Mark unsold" stays enabled even with bids (auctioneer override): nobody is charged.
  const markUnsold = admin.getByRole('button', { name: 'Mark unsold' });
  await expect(markUnsold).toBeEnabled();
  await step(
    'Mark unsold over a 9,000 bid',
    async () => {
      await markUnsold.click();
      await admin.getByRole('alertdialog').getByRole('button', { name: 'Mark unsold' }).click();
    },
    onScreens('Unsold', '[data-testid="result-banner"]'),
  );
  for (const s of screens) await expect(s.getByTestId('team-budget').filter({ hasText: 'Valley Vipers', visible: true })).toContainText('10,000 pts');

  const row =(n: string, a: string, b: string, c: string) => `${n.padEnd(42)}${a.padStart(14)}${b.padStart(14)}${c.padStart(16)}`;
  const report = [
    row('Step', 'server reply', 'then screens', 'click → screens'),
    ...timings.map(([n, acc, vis]) => row(n, `${acc} ms`, `${vis - acc >= 0 ? '+' : ''}${vis - acc} ms`, `${vis} ms`)),
    `Phone refresh restores live state: ${reloadMs} ms`,
  ].join('\n');
  console.log(`\nClick -> server reply -> visible on projector + phone audience screens:\n${report}\n`);
  await test.info().attach('realtime-timings.txt', { body: report, contentType: 'text/plain' });
  for (const [name, acc, vis] of timings) {
    expect(vis - acc, `${name}: delivery after the server replied`).toBeLessThan(1000);
    expect(vis, `${name}: click to visible`).toBeLessThan(2000);
  }
});
