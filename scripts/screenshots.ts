/**
 * Captures UI screenshots against a running server (e.g. scripts/e2e-server.ts).
 *   npx tsx scripts/screenshots.ts <outDir> [baseUrl]
 * Uses the development demo accounts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium, devices, type Page } from '@playwright/test';

const out = path.resolve(process.argv[2] ?? 'screenshots');
const base = process.argv[3] ?? 'http://localhost:4173';
fs.mkdirSync(out, { recursive: true });

async function login(page: Page, username: string, password: string) {
  await page.goto(`${base}/login`);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

const browser = await chromium.launch();
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(out, `${name}.png`), fullPage: false });
  console.log('saved', name);
};

const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const admin = await adminCtx.newPage();
await admin.goto(`${base}/login`);
await shot(admin, '01-login');
await login(admin, 'admin@techsarasolutions.com', 'DemoAdmin2026');
for (const [p, name] of [
  ['/admin', '02-overview'],
  ['/admin/auctions', '03-auctions'],
  ['/admin/players', '04-players'],
  ['/admin/teams', '05-teams'],
  ['/admin/captains', '06-captains'],
  ['/admin/live', '07-live-control'],
  ['/admin/audience', '08-audience-display'],
  ['/admin/sound', '09-sound-studio'],
  ['/admin/reports', '10-reports'],
  ['/admin/audit', '11-audit'],
  ['/admin/settings', '12-settings'],
] as const) {
  await admin.goto(`${base}${p}`);
  await shot(admin, name);
}
const linkValue = await (async () => {
  await admin.goto(`${base}/admin/audience`);
  return admin.getByRole('textbox', { name: 'Audience link' }).inputValue();
})();

const projCtx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
const proj = await projCtx.newPage();
await proj.goto(`${linkValue}?projector=1`);
await shot(proj, '13-projector-waiting');

const capCtx = await browser.newContext({ ...devices['iPhone 13'] });
const cap = await capCtx.newPage();
await login(cap, 'captain1', 'DemoCaptain2026');
await shot(cap, '14-captain-mobile-waiting');

const phoneCtx = await browser.newContext({ ...devices['Pixel 7'] });
const phone = await phoneCtx.newPage();
await phone.goto(linkValue);
await shot(phone, '15-audience-phone');

await browser.close();
