/**
 * After the event: one report across two events (the main auction and a second
 * one for players left unsold), and reopening a completed event to correct it.
 */
import { expect, test, type Page } from '@playwright/test';
import { ADMIN, login } from './helpers';

async function apiCall(page: Page, method: string, url: string, data?: unknown) {
  const me = await (await page.request.get('/api/auth/me')).json();
  const res = await page.request.fetch(url, { method, data, headers: { 'x-csrf-token': me.csrfToken, origin: new URL(page.url()).origin } });
  const body = await res.json();
  if (!res.ok()) throw new Error(`${method} ${url} -> ${res.status()} ${JSON.stringify(body)}`);
  return body;
}

/** An event with two teams; each listed player is sold to a team at a price, then the event ends. */
async function playEvent(admin: Page, name: string, sales: Array<[team: 'A' | 'B', player: string, amount: number]>, leftOver: string[] = []) {
  const id = (await apiCall(admin, 'POST', '/api/admin/auctions', { name })).id as string;
  const teams = {
    A: (await apiCall(admin, 'POST', `/api/admin/auctions/${id}/teams`, { name: 'Alpha Aces', shortName: 'AA', primaryColor: '#2563eb', secondaryColor: '#ffffff', initialBudget: 10000 })).id as string,
    B: (await apiCall(admin, 'POST', `/api/admin/auctions/${id}/teams`, { name: 'Beta Blasters', shortName: 'BB', primaryColor: '#dc2626', secondaryColor: '#ffffff', initialBudget: 10000 })).id as string,
  };
  await apiCall(admin, 'POST', `/api/admin/auctions/${id}/enrollments`, { playerIds: [...sales.map((s) => s[1]), ...leftOver] });
  await apiCall(admin, 'POST', `/api/admin/auctions/${id}/activate`, {});
  const command = (c: Record<string, unknown>) => apiCall(admin, 'POST', `/api/admin/auctions/${id}/commands`, { idempotencyKey: crypto.randomUUID().replace(/-/g, ''), command: c });
  const snapshot = async () => (await admin.request.get(`/api/admin/auctions/${id}/snapshot`)).json();
  await command({ type: 'AUCTION_START' });
  for (const [team, , amount] of sales) {
    const s = await snapshot();
    await command({ type: 'LOT_START', appearanceId: s.queue[0].appearanceId });
    const l = (await snapshot()).lot;
    await command({ type: 'LOT_SELL', appearanceId: l.appearanceId, teamId: teams[team], amount, expectedLotVersion: l.lotVersion });
  }
  await command({ type: 'AUCTION_COMPLETE' });
  return id;
}

test('combined report across two events, then reopen one for corrections', async ({ browser }) => {
  test.setTimeout(120_000);
  const admin = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  await login(admin, ADMIN.username, ADMIN.password);
  const stamp = Date.now().toString().slice(-6);
  const players: string[] = [];
  for (let i = 0; i < 4; i++) players.push((await apiCall(admin, 'POST', '/api/admin/players', { employeeId: `CR-${stamp}-${i}`, fullName: `Combo ${i + 1} ${stamp}`, role: 'BOWLER' })).id);
  const mainId = await playEvent(admin, `Main ${stamp}`, [['A', players[0]!, 300], ['B', players[1]!, 200]], [players[3]!]); // Combo 4 left over
  await playEvent(admin, `Unsold round ${stamp}`, [['A', players[2]!, 150]]);

  // ---- Reports: tick both events ----
  await admin.goto('/admin/reports');
  const combined = admin.getByTestId('combined-reports');
  await combined.getByRole('checkbox', { name: new RegExp(`^Main ${stamp}`) }).check();
  await combined.getByRole('checkbox', { name: new RegExp(`^Unsold round ${stamp}`) }).check();
  const alpha = combined.getByRole('row').filter({ hasText: 'Alpha Aces' });
  await expect(alpha.filter({ hasText: `Combo 1 ${stamp}` })).toContainText(`Main ${stamp}`);
  await expect(alpha.filter({ hasText: `Combo 3 ${stamp}` })).toContainText(`Unsold round ${stamp}`);
  await combined.getByRole('row').filter({ hasText: `Combo 3 ${stamp}` }).scrollIntoViewIfNeeded();
  await admin.screenshot({ path: test.info().outputPath('combined-squads.png') });
  await combined.getByLabel('Combined report').selectOption('summary');
  await expect(combined.getByRole('row').filter({ hasText: 'Alpha Aces' })).toContainText('450');
  await admin.screenshot({ path: test.info().outputPath('combined-summary.png') });
  const [download] = await Promise.all([admin.waitForEvent('download'), combined.getByRole('button', { name: 'All sheets (XLSX)' }).click()]);
  expect(download.suggestedFilename()).toBe('combined-reports.xlsx');

  // ---- The player left over after both events is assigned to a team ----
  await combined.getByLabel('Combined report').selectOption('unsold');
  await expect(combined.getByRole('row').filter({ hasText: `Combo 4 ${stamp}` })).toContainText('Not auctioned');
  await combined.getByRole('button', { name: `Assign Combo 4 ${stamp}` }).click();
  const assign = admin.getByRole('dialog');
  await assign.getByLabel('Team').selectOption({ label: 'Beta Blasters (9800 pts left)' });
  await assign.getByLabel('Price (points)').fill('250');
  await admin.screenshot({ path: test.info().outputPath('assign-dialog.png') });
  await assign.getByRole('button', { name: 'Assign', exact: true }).click();
  await expect(combined.getByText('No players left unsold')).toBeVisible();
  await combined.getByLabel('Combined report').selectOption('squads');
  await expect(combined.getByRole('row').filter({ hasText: `Combo 4 ${stamp}` })).toContainText('Beta Blasters');

  // ---- Print final squads for both events (same layout as one event's print page) ----
  const [print] = await Promise.all([admin.context().waitForEvent('page'), combined.getByRole('link', { name: 'Print final squads' }).click()]);
  const alphaBlock = print.getByTestId('print-team').filter({ hasText: 'Alpha Aces' });
  await expect(alphaBlock).toContainText('Spent 450 pts');
  await expect(alphaBlock.getByRole('row').filter({ hasText: `Combo 3 ${stamp}` })).toContainText(`Unsold round ${stamp}`);
  await expect(print.getByTestId('print-team').filter({ hasText: 'Beta Blasters' })).toContainText(`Combo 4 ${stamp}`);
  await print.screenshot({ path: test.info().outputPath('print-combined.png'), fullPage: true });
  await print.close();

  // ---- Reopen the main event, rename a team, end it again ----
  await admin.goto('/admin/live');
  await admin.locator('#auction-picker').selectOption(mainId);
  await admin.getByRole('button', { name: 'Reopen for corrections' }).click();
  const dialog = admin.getByRole('alertdialog');
  await dialog.getByRole('textbox').fill('Team name was spelled wrong');
  await dialog.getByRole('button', { name: 'Reopen' }).click();
  await expect(admin.getByRole('button', { name: 'Resume' })).toBeVisible();
  await expect(admin.getByRole('button', { name: 'End event' })).toBeEnabled();
  await admin.screenshot({ path: test.info().outputPath('reopened.png') });
  const teams = await (await admin.request.get(`/api/admin/auctions/${mainId}/teams`)).json();
  await apiCall(admin, 'PATCH', `/api/admin/teams/${teams.find((t: { name: string }) => t.name === 'Alpha Aces').id}`, { name: 'Alpha Aces XI' });
  await admin.getByRole('button', { name: 'End event' }).click();
  await admin.getByRole('alertdialog').getByRole('button', { name: 'End event' }).click();
  await expect(admin.getByRole('button', { name: 'Reopen for corrections' })).toBeVisible();
  const squads = await (await admin.request.get(`/api/admin/auctions/${mainId}/reports/final-squads?format=json`)).json();
  expect(squads.rows.map((r: { team: string }) => r.team)).toContain('Alpha Aces XI');
});
