/**
 * Email from the admin dashboard: set up SMTP in Settings, send a test email to
 * a chosen address, and create a captain whose login details are emailed.
 * The test server captures mail in memory (MAIL_TRANSPORT=log).
 */
import { expect, test } from '@playwright/test';
import { ADMIN, login, loginCaptain } from './helpers';



test('admin sets up email, sends a test, and a new captain gets their login by email', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await login(page, ADMIN.username, ADMIN.password);

  // ---- Settings → Email (SMTP): suggested mailbox prefilled; add the app password and switch on ----
  await page.goto('/admin/settings');
  await expect(page.getByLabel('SMTP host')).toHaveValue('smtp.gmail.com');
  await expect(page.getByLabel('SMTP username')).toHaveValue('nishtha.arora@techsarasolutions.com');
  await expect(page.getByLabel('“From” address')).toHaveValue('Techsara Premier League <nishtha.arora@techsarasolutions.com>');
  const sendEmails = page.getByRole('switch', { name: 'Send emails' });
  if ((await sendEmails.getAttribute('aria-checked')) !== 'true') await sendEmails.click();
  await page.getByLabel('SMTP password / app password').fill('abcd efgh ijkl mnop');
  await page.getByRole('button', { name: 'Save email settings' }).click();
  await expect(page.getByText('Email settings saved')).toBeVisible();
  await expect(page.getByLabel('SMTP password / app password')).toHaveValue('');
  await expect(page.getByText('Saved. Leave blank to keep it.')).toBeVisible();

  await page.getByLabel('Send the test to').fill('hr.team@techsarasolutions.com');
  await page.getByRole('button', { name: 'Send test email' }).click();
  await expect(page.getByText('Test email sent to hr.team@techsarasolutions.com')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('settings-email.png'), fullPage: true });

  // ---- Captains → Add captain: name + email; an invite is emailed (no password) ----
  const stamp = Date.now().toString().slice(-6);
  const email = `captain.${stamp}@techsarasolutions.com`;
  await page.goto('/admin/captains');
  await page.getByRole('button', { name: 'Add captain' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(`Captain ${stamp}`);
  await dialog.getByLabel('Email', { exact: true }).fill(email);
  await expect(dialog.getByRole('switch', { name: 'Email an invite' })).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: test.info().outputPath('add-captain-email.png') });
  await dialog.getByRole('button', { name: 'Add & email invite' }).click();
  await expect(page.getByText(`Invite emailed to ${email}`)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // The row can re-send the invite, or give a one-time sign-in link if email is down.
  await page.getByRole('button', { name: `Email invite to Captain ${stamp}` }).click();
  await expect(page.getByText(`Invite emailed to ${email}`).first()).toBeVisible();
  await page.getByRole('button', { name: `Sign-in link for Captain ${stamp}` }).click();
  const link = await page.getByTestId('secret-value').textContent();
  expect(link).toMatch(/\/login\/link#/);
  await page.getByRole('button', { name: 'Done' }).click();
  await page.screenshot({ path: test.info().outputPath('captains-page.png'), fullPage: true });

  // ---- The new captain signs in with just their email and the emailed code ----
  const captainPage = await page.context().browser()!.newPage({ viewport: { width: 390, height: 844 } });
  await captainPage.goto('/login');
  await expect(captainPage.getByRole('heading', { name: 'Captain sign-in' })).toBeVisible();
  await captainPage.screenshot({ path: test.info().outputPath('captain-login-email.png') });
  await loginCaptain(captainPage, email);
  await expect(captainPage).toHaveURL(/\/captain/);
  await captainPage.close();

  // ---- The one-time sign-in link works once ----
  const linkPage = await page.context().browser()!.newPage();
  await linkPage.goto(link!);
  await expect(linkPage).toHaveURL(/\/captain/);
  const again = await page.context().browser()!.newPage();
  await again.goto(link!);
  await expect(again.getByText(/invalid, already used or expired/)).toBeVisible();
  await linkPage.close();
  await again.close();
});
