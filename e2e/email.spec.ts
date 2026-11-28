/**
 * Email from the admin dashboard: set up SMTP in Settings, send a test email to
 * a chosen address, and create a captain whose login details are emailed.
 * The test server captures mail in memory (MAIL_TRANSPORT=log).
 */
import { expect, test, type Page } from '@playwright/test';

const ADMIN = { username: 'admin@techsarasolutions.com', password: 'DemoAdmin2026' };

async function login(page: Page, username: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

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

  // ---- Captains → Add captain: the login ID follows the email, and the login is emailed ----
  const stamp = Date.now().toString().slice(-6);
  const email = `captain.${stamp}@techsarasolutions.com`;
  await page.goto('/admin/captains');
  await page.getByRole('button', { name: 'Add captain' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(`Captain ${stamp}`);
  await dialog.getByLabel('Email', { exact: true }).fill(email);
  await expect(dialog.getByLabel('Login ID')).toHaveValue(email);
  await expect(dialog.getByRole('switch', { name: 'Email the login details' })).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: test.info().outputPath('add-captain-email.png') });
  await dialog.getByRole('button', { name: 'Create & email login' }).click();
  await expect(page.getByText(`Login details emailed to ${email}`)).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText(`Emailed to ${email}`);
  await page.getByRole('button', { name: 'Done' }).click();

  // ---- The row offers "Email login" to send a fresh password later ----
  await page.getByRole('button', { name: `Email login to Captain ${stamp}` }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Send email' }).click();
  await expect(page.getByText(`Login emailed to ${email}`)).toBeVisible();
});
