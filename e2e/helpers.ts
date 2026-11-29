/**
 * Shared sign-in helpers for browser tests.
 *  - Organisers (admins) use the password form.
 *  - Captains use the real passwordless flow: email → 6-digit code. The test
 *    server captures mail to MAIL_LOG_FILE (see scripts/e2e-server.ts), and the
 *    code is read from there.
 */
import fs from 'node:fs';
import { expect, type Page } from '@playwright/test';

export const ADMIN = { username: 'admin@techsarasolutions.com', password: 'DemoAdmin2026' };
const MAIL_LOG = '.data/e2e-mail.jsonl';

/** Demo captain N signs in with this email (scripts/seed-demo.ts). */
export const captainEmail = (n: number) => `captain${n}@example.com`;

export async function login(page: Page, username: string, password: string) {
  await page.goto('/login?admin=1');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

/** The newest sign-in code emailed to `email` after `since` (ms). */
export async function latestCode(email: string, since: number): Promise<string> {
  let code: string | undefined;
  await expect
    .poll(
      () => {
        if (!fs.existsSync(MAIL_LOG)) return undefined;
        const lines = fs.readFileSync(MAIL_LOG, 'utf8').trim().split('\n').filter(Boolean);
        for (const line of lines.reverse()) {
          const m = JSON.parse(line) as { to: string; subject: string; at: string };
          if (m.to === email && Date.parse(m.at) >= since - 1000) {
            code = /\b(\d{6})\b/.exec(m.subject)?.[1];
            if (code) return code;
          }
        }
        return undefined;
      },
      { message: `sign-in code emailed to ${email}`, timeout: 10_000 },
    )
    .toBeTruthy();
  return code!;
}

export async function loginCaptain(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Your email').fill(email);
  const since = Date.now();
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByLabel('6-digit code')).toBeVisible();
  await page.getByLabel('6-digit code').fill(await latestCode(email, since)); // signs in on the 6th digit
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}
