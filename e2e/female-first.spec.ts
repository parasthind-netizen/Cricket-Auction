/**
 * Female players first: the admin marks a player Female on the Players page and
 * she moves to the top of the event's queue in Live Control. Also checks the
 * event settings show both new options, on by default.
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

test('a player marked Female goes to the top of the queue', async ({ browser }) => {
  const admin = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  await login(admin, ADMIN.username, ADMIN.password);
  const stamp = Date.now().toString().slice(-6);
  const id = (await apiCall(admin, 'POST', '/api/admin/auctions', { name: `Female first ${stamp}` })).id as string;
  for (const [name, shortName] of [['Gold Gulls', 'GG'], ['Teal Tigers', 'TT']]) {
    await apiCall(admin, 'POST', `/api/admin/auctions/${id}/teams`, { name, shortName, primaryColor: '#2563eb', secondaryColor: '#ffffff', initialBudget: 10000 });
  }
  // Players of this test only, so other tests' queues are not affected.
  const names = ['Arjun', 'Meera', 'Kiran'].map((n) => `${n} ${stamp}`);
  const playerIds: string[] = [];
  for (const [i, fullName] of names.entries()) playerIds.push((await apiCall(admin, 'POST', '/api/admin/players', { employeeId: `FF-${stamp}-${i}`, fullName, role: 'BATSMAN' })).id);
  await apiCall(admin, 'POST', `/api/admin/auctions/${id}/enrollments`, { playerIds });
  await apiCall(admin, 'POST', `/api/admin/auctions/${id}/activate`, {});

  // Event settings: both options are on for a new event.
  await admin.goto(`/admin/auctions/${id}`);
  await admin.getByRole('tab', { name: 'Event details' }).click();
  await expect(admin.getByRole('switch', { name: /Wait for me when the timer runs out/ })).toHaveAttribute('aria-checked', 'true');
  await expect(admin.getByRole('switch', { name: /Female players first/ })).toHaveAttribute('aria-checked', 'true');
  await admin.getByRole('switch', { name: /Female players first/ }).scrollIntoViewIfNeeded();
  await admin.screenshot({ path: test.info().outputPath('event-settings.png') });

  // Queue before: in the order they were added.
  await admin.goto('/admin/live');
  await admin.locator('#auction-picker').selectOption(id);
  const firstInQueue = admin.getByRole('listitem').filter({ has: admin.getByRole('button', { name: 'On deck' }) }).first();
  await expect(firstInQueue).toContainText(names[0]!);

  // Mark Meera female on the Players page.
  await admin.goto('/admin/players');
  await admin.getByLabel('Search players').fill(names[1]!);
  await admin.getByRole('button', { name: `Edit ${names[1]}` }).click();
  await admin.getByLabel('Gender').selectOption('FEMALE');
  await admin.screenshot({ path: test.info().outputPath('player-gender.png') });
  await admin.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(admin.getByText('Player updated')).toBeVisible();
  await expect(admin.getByRole('row', { name: new RegExp(names[1]!) }).getByText('Female')).toBeVisible();

  // Queue after: Meera first, with a Female badge.
  await admin.goto('/admin/live');
  await admin.locator('#auction-picker').selectOption(id);
  await expect(firstInQueue).toContainText(names[1]!);
  await expect(firstInQueue.getByText('Female')).toBeVisible();
  await expect(admin.getByText('Female players stay at the top')).toBeVisible();
  await admin.screenshot({ path: test.info().outputPath('queue-female-first.png') });
});
