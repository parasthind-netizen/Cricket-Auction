/**
 * Email: SMTP settings (password encrypted, never returned), test email, and
 * captains' login emails (login ID, temporary password, app link). Mail is
 * captured in memory (MAIL_TRANSPORT=log); one test uses the real SMTP path
 * against a closed port to check the error an admin sees.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { decryptSecret } from '../../src/server/crypto';
import { startApiServer, type ApiServer } from '../../src/server/server';
import { capturedMail, sendTestEmail, updateEmailSettings } from '../../src/server/services/email';
import { createTestCtx, resetDb, seedAuction } from '../helpers/ctx';
import { TestClient } from '../helpers/http';

const ctx = createTestCtx({ MAIL_TRANSPORT: 'log' });
let api: ApiServer;
let base: string;

beforeAll(async () => {
  api = await startApiServer(ctx, { port: 0, host: '127.0.0.1', recoveryBarrier: false, watchWorker: false });
  base = `http://127.0.0.1:${api.port}`;
});
afterAll(async () => {
  await api.stop({ graceful: false });
  await ctx.close();
});
beforeEach(async () => {
  await resetDb(ctx);
  capturedMail.length = 0;
});

const SMTP = { enabled: true, host: 'smtp.gmail.com', port: 587, secure: false, user: 'sender@example.test', from: 'Techsara Premier League <sender@example.test>' };

async function adminClient() {
  const f = await seedAuction(ctx, { start: false });
  const admin = new TestClient(base);
  await admin.login(f.admin.label, 'adminpass123');
  return { f, admin };
}

describe('email settings', () => {
  it('stores the SMTP password encrypted and never returns it', async () => {
    const { f, admin } = await adminClient();
    const put = await admin.req('PUT', '/api/admin/settings/email', { ...SMTP, password: 'app-pass-1234' });
    expect(put.status).toBe(200);
    expect(put.json).toEqual({ ...SMTP, hasPassword: true });
    const get = await admin.req('GET', '/api/admin/settings/email');
    expect(JSON.stringify(get.json)).not.toContain('app-pass-1234');
    // General settings carry no SMTP fields at all.
    const general = await admin.req('GET', '/api/admin/settings');
    expect(Object.keys(general.json).filter((k) => k.startsWith('smtp'))).toEqual([]);
    const row = await ctx.db.appSettings.findUniqueOrThrow({ where: { id: 1 } });
    expect(row.smtpPasswordEnc).not.toContain('app-pass-1234');
    expect(decryptSecret(row.smtpPasswordEnc!, ctx.config.encryptionKey)).toBe('app-pass-1234');
    const audits = await ctx.db.auditLog.findMany({ where: { action: 'settings.email' } });
    expect(JSON.stringify(audits)).not.toContain('app-pass-1234');
    // Saving without a password keeps the saved one.
    await admin.req('PUT', '/api/admin/settings/email', { ...SMTP, port: 465, secure: true });
    expect((await ctx.db.appSettings.findUniqueOrThrow({ where: { id: 1 } })).smtpPasswordEnc).toBe(row.smtpPasswordEnc);
    // Captains cannot read or change it.
    const cap = new TestClient(base);
    await cap.loginAs(ctx, f.captains[0]!.userId!);
    expect((await cap.req('GET', '/api/admin/settings/email')).status).toBe(403);
  });

  it('validates the settings before turning email on', async () => {
    const { admin } = await adminClient();
    expect((await admin.req('PUT', '/api/admin/settings/email', { ...SMTP, host: '' })).status).toBe(400);
    expect((await admin.req('PUT', '/api/admin/settings/email', { ...SMTP, from: 'not an address' })).status).toBe(400);
    expect((await admin.req('PUT', '/api/admin/settings/email', { ...SMTP, host: 'smtp.gmail.com; rm -rf' })).status).toBe(400);
  });

  it('sends a test email to the chosen address, with clear errors when it cannot', async () => {
    const { f, admin } = await adminClient();
    // With real SMTP and nothing set up, the admin is told what to do.
    const smtpCtx = createTestCtx();
    try {
      await expect(sendTestEmail(smtpCtx, f.admin, 'hr@example.test')).rejects.toThrow(/Email is not set up/);
    } finally {
      await smtpCtx.close();
    }
    await admin.req('PUT', '/api/admin/settings/email', { ...SMTP, password: 'x' });
    expect((await admin.req('POST', '/api/admin/settings/email/test', { to: 'nope' })).status).toBe(400);
    const ok = await admin.req('POST', '/api/admin/settings/email/test', { to: 'HR@Example.test' });
    expect(ok.status).toBe(200);
    expect(capturedMail).toHaveLength(1);
    expect(capturedMail[0]).toMatchObject({ to: 'hr@example.test', from: SMTP.from, subject: expect.stringContaining('Test email') });
  });

  it('explains a mail server it cannot reach (real SMTP path)', async () => {
    const smtpCtx = createTestCtx();
    try {
      const { f } = await adminClient();
      await updateEmailSettings(smtpCtx, f.admin, { ...SMTP, host: '127.0.0.1', port: 1, password: 'x' });
      await expect(sendTestEmail(smtpCtx, f.admin, 'hr@example.test')).rejects.toThrow(/Could not connect to 127\.0\.0\.1:1/);
    } finally {
      await smtpCtx.close();
    }
  });
});

describe('captain invites', () => {
  it('invites a new captain with the app link and sign-in steps, and no password', async () => {
    const { admin } = await adminClient();
    const r = await admin.req('POST', '/api/admin/users', { username: 'rahul@example.test', displayName: 'Rahul <Sharma>', email: 'Rahul@Example.test', role: 'CAPTAIN', sendInvite: true });
    expect(r.status).toBe(201);
    expect(r.json.temporaryPassword).toBeUndefined();
    expect(r.json.user.email).toBe('rahul@example.test');
    expect(r.json.email).toEqual({ sent: true, to: 'rahul@example.test' });
    const mail = capturedMail.at(-1)!;
    expect(mail.to).toBe('rahul@example.test');
    expect(mail.subject).toMatch(/captain/i);
    for (const body of [mail.text, mail.html]) {
      expect(body).toContain('rahul@example.test');
      expect(body).toContain(`${ctx.config.baseUrl}/login`);
      expect(body).toMatch(/6-digit code/);
      expect(body).not.toMatch(/temporary password|password: \S/i);
    }
    expect(mail.html).toContain('Rahul &lt;Sharma&gt;'); // names are escaped in HTML
    // Re-send later.
    const again = await admin.req('POST', `/api/admin/users/${r.json.user.id}/send-invite`);
    expect(again.json).toEqual({ to: 'rahul@example.test' });
    expect(capturedMail.filter((m) => m.to === 'rahul@example.test')).toHaveLength(2);
  });

  it('requires a unique email for every captain', async () => {
    const { admin } = await adminClient();
    expect((await admin.req('POST', '/api/admin/users', { username: 'no.email', displayName: 'No Email', role: 'CAPTAIN' })).status).toBe(400);
    expect((await admin.req('POST', '/api/admin/users', { username: 'priya@example.test', displayName: 'Priya', role: 'CAPTAIN' })).status).toBe(201);
    const dup = await admin.req('POST', '/api/admin/users', { username: 'priya2', displayName: 'Priya Two', email: 'PRIYA@example.test', role: 'CAPTAIN' });
    expect(dup.status).toBe(400);
    expect(dup.json.error.message).toMatch(/already uses/);
  });

  it('still creates the captain when the invite cannot be sent, and says why', async () => {
    const smtpCtx = createTestCtx();
    const smtpApi = await startApiServer(smtpCtx, { port: 0, host: '127.0.0.1', recoveryBarrier: false, watchWorker: false });
    try {
      const f = await seedAuction(smtpCtx, { start: false });
      const admin = new TestClient(`http://127.0.0.1:${smtpApi.port}`);
      await admin.login(f.admin.label, 'adminpass123');
      const r = await admin.req('POST', '/api/admin/users', { username: 'amit@example.test', displayName: 'Amit', role: 'CAPTAIN', sendInvite: true });
      expect(r.status).toBe(201);
      expect(r.json.email.sent).toBe(false);
      expect(r.json.email.error).toMatch(/not set up/);
    } finally {
      await smtpApi.stop({ graceful: false });
      await smtpCtx.close();
    }
  });
});
