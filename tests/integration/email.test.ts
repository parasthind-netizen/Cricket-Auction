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
    await cap.login(f.captains[0]!.label, 'captainpass1');
    expect((await cap.req('GET', '/api/admin/settings/email')).status).toBe(403);
  });

  it('validates the settings before turning email on', async () => {
    const { admin } = await adminClient();
    expect((await admin.req('PUT', '/api/admin/settings/email', { ...SMTP, host: '' })).status).toBe(400);
    expect((await admin.req('PUT', '/api/admin/settings/email', { ...SMTP, from: 'not an address' })).status).toBe(400);
    expect((await admin.req('PUT', '/api/admin/settings/email', { ...SMTP, host: 'smtp.gmail.com; rm -rf' })).status).toBe(400);
  });

  it('sends a test email to the chosen address, with clear errors when it cannot', async () => {
    const { admin } = await adminClient();
    const off = await admin.req('POST', '/api/admin/settings/email/test', { to: 'hr@example.test' });
    expect(off.status).toBe(502);
    expect(off.json.error.message).toMatch(/Email is not set up/);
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

describe('captain login emails', () => {
  it('emails a new captain their login ID, temporary password and the app link', async () => {
    const { admin } = await adminClient();
    await admin.req('PUT', '/api/admin/settings/email', { ...SMTP, password: 'x' });
    const r = await admin.req('POST', '/api/admin/users', { username: 'rahul@example.test', displayName: 'Rahul <Sharma>', email: 'rahul@example.test', role: 'CAPTAIN', sendLoginEmail: true });
    expect(r.status).toBe(201);
    expect(r.json.email).toEqual({ sent: true, to: 'rahul@example.test' });
    const mail = capturedMail.at(-1)!;
    expect(mail.to).toBe('rahul@example.test');
    expect(mail.subject).toMatch(/captain/i);
    for (const body of [mail.text, mail.html]) {
      expect(body).toContain('rahul@example.test');
      expect(body).toContain(r.json.temporaryPassword);
      expect(body).toContain(`${ctx.config.baseUrl}/login`);
    }
    expect(mail.html).toContain('Rahul &lt;Sharma&gt;'); // names are escaped in HTML
    // The emailed password really signs in (and must then be changed).
    const cap = new TestClient(base);
    expect((await cap.login('rahul@example.test', r.json.temporaryPassword)).user.mustChangePassword).toBe(true);
    // The password is never written to the audit log.
    expect(JSON.stringify(await ctx.db.auditLog.findMany())).not.toContain(r.json.temporaryPassword);
  });

  it('still creates the captain when email is off, and says why nothing was sent', async () => {
    const { admin } = await adminClient();
    const r = await admin.req('POST', '/api/admin/users', { username: 'priya@example.test', displayName: 'Priya', email: 'priya@example.test', role: 'CAPTAIN', sendLoginEmail: true });
    expect(r.status).toBe(201);
    expect(r.json.email.sent).toBe(false);
    expect(r.json.email.error).toMatch(/not set up/);
    expect(r.json.temporaryPassword).toBeTruthy();
    expect(capturedMail).toHaveLength(0);
  });

  it('re-sends a login with a new password only once the email has gone out', async () => {
    const { admin } = await adminClient();
    const created = await admin.req('POST', '/api/admin/users', { username: 'amit@example.test', displayName: 'Amit', role: 'CAPTAIN' });
    const id = created.json.user.id as string;
    const oldPassword = created.json.temporaryPassword as string;
    // Email off: nothing changes, the old password keeps working.
    expect((await admin.req('POST', `/api/admin/users/${id}/email-login`)).status).toBe(502);
    await new TestClient(base).login('amit@example.test', oldPassword);
    // Email on: a new password is emailed (to the username, which is an address) and the old one stops working.
    await admin.req('PUT', '/api/admin/settings/email', { ...SMTP, password: 'x' });
    const sent = await admin.req('POST', `/api/admin/users/${id}/email-login`);
    expect(sent.status).toBe(200);
    expect(sent.json).toEqual({ to: 'amit@example.test' });
    const newPassword = /Temporary password: (\S+)/.exec(capturedMail.at(-1)!.text)![1]!;
    expect(newPassword).not.toBe(oldPassword);
    expect((await new TestClient(base).req('POST', '/api/auth/login', { username: 'amit@example.test', password: oldPassword })).status).toBe(401);
    await new TestClient(base).login('amit@example.test', newPassword);
  });
});
