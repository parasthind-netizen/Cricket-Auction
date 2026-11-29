/** Admins can delete draft and completed events from the Auctions list. */
import { expect, test, type Page } from '@playwright/test';
import { ADMIN, login } from './helpers';

async function apiCall(page: Page, method: string, url: string, data?: unknown) {
  const me = await (await page.request.get('/api/auth/me')).json();
  const res = await page.request.fetch(url, { method, data, headers: { 'x-csrf-token': me.csrfToken, origin: new URL(page.url()).origin } });
  const body = await res.json();
  if (!res.ok()) throw new Error(`${method} ${url} -> ${res.status()} ${JSON.stringify(body)}`);
  return body;
}

test('delete a draft event, and a completed one after typing its name', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await login(page, ADMIN.username, ADMIN.password);
  const stamp = Date.now().toString().slice(-6);
  await apiCall(page, 'POST', '/api/admin/auctions', { name: `Draft ${stamp}` });
  const done = await apiCall(page, 'POST', '/api/admin/auctions', { name: `Finished ${stamp}` });
  for (const [name, shortName] of [['Alpha', 'AL'], ['Bravo', 'BR']]) {
    await apiCall(page, 'POST', `/api/admin/auctions/${done.id}/teams`, { name, shortName, primaryColor: '#2563eb', secondaryColor: '#ffffff', initialBudget: 1000 });
  }
  const players = await (await page.request.get('/api/admin/players?pageSize=1')).json();
  await apiCall(page, 'POST', `/api/admin/auctions/${done.id}/enrollments`, { playerIds: players.items.map((p: { id: string }) => p.id) });
  await apiCall(page, 'POST', `/api/admin/auctions/${done.id}/activate`, {});
  const command = (c: Record<string, unknown>) => apiCall(page, 'POST', `/api/admin/auctions/${done.id}/commands`, { idempotencyKey: crypto.randomUUID().replace(/-/g, ''), command: c });
  await command({ type: 'AUCTION_START' });
  await command({ type: 'AUCTION_COMPLETE' });

  await page.goto('/admin/auctions');
  const row = (name: string) => page.getByRole('row').filter({ hasText: name });

  // Draft: one confirmation.
  await row(`Draft ${stamp}`).getByRole('button', { name: `Delete Draft ${stamp}` }).click();
  await page.getByTestId('confirm-delete-auction').click();
  await expect(page.getByText(`“Draft ${stamp}” deleted`)).toBeVisible();
  await expect(row(`Draft ${stamp}`)).toHaveCount(0);

  // Completed: the exact name must be typed first.
  await row(`Finished ${stamp}`).getByRole('button', { name: `Delete Finished ${stamp}` }).click();
  const confirm = page.getByTestId('confirm-delete-auction');
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Type the event name to confirm').fill(`Finished ${stamp}`);
  await page.screenshot({ path: test.info().outputPath('delete-completed.png') });
  await confirm.click();
  await expect(page.getByText(`“Finished ${stamp}” deleted`)).toBeVisible();
  await expect(row(`Finished ${stamp}`)).toHaveCount(0);
});
