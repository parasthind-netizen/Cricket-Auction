/**
 * Captains sign in without a password: a one-time code emailed to them, or an
 * admin-issued one-time sign-in link. Mail is captured (MAIL_TRANSPORT=log).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startApiServer, type ApiServer } from '../../src/server/server';
import { capturedMail } from '../../src/server/services/email';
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

const codeFor = (email: string) => {
  const mail = [...capturedMail].reverse().find((m) => m.to === email);
  return mail ? /\b(\d{6})\b/.exec(mail.subject)?.[1] : undefined;
};

describe('sign-in with an emailed code', () => {
  it('emails a 6-digit code that signs the captain in once', async () => {
    const f = await seedAuction(ctx);
    const email = `${f.captains[0]!.label}@example.test`;
    const c = new TestClient(base);
    expect((await c.req('POST', '/api/auth/code/request', { email: email.toUpperCase() })).status).toBe(200);
    const code = codeFor(email)!;
    expect(code).toMatch(/^\d{6}$/);
    const mail = capturedMail.at(-1)!;
    expect(mail.text).toContain(code);
    expect(mail.text).toMatch(/expires in 10 minutes/);
    // Only a keyed hash is stored.
    const row = await ctx.db.loginCode.findFirstOrThrow({ where: { userId: f.captains[0]!.userId! } });
    expect(row.codeHash).not.toContain(code);

    expect((await c.req('POST', '/api/auth/code/verify', { email, code: '000000' === code ? '111111' : '000000' })).status).toBe(401);
    const ok = await c.req('POST', '/api/auth/code/verify', { email, code: ` ${code.slice(0, 3)} ${code.slice(3)} ` });
    expect(ok.status).toBe(200);
    expect(ok.json.user).toMatchObject({ role: 'CAPTAIN', mustChangePassword: false });
    c.csrf = ok.json.csrfToken;
    expect((await c.req('GET', '/api/captain/auctions')).status).toBe(200);
    // One use only.
    expect((await new TestClient(base).req('POST', '/api/auth/code/verify', { email, code })).status).toBe(401);
  });

  it('never reveals whether an address belongs to a captain', async () => {
    const f = await seedAuction(ctx);
    const c = new TestClient(base);
    expect((await c.req('POST', '/api/auth/code/request', { email: 'nobody@example.test' })).status).toBe(200);
    expect((await c.req('POST', '/api/auth/code/request', { email: f.admin.label.includes('@') ? f.admin.label : 'admin@example.test' })).status).toBe(200);
    expect(capturedMail).toHaveLength(0);
    // Deactivated captains get nothing either.
    await ctx.db.user.update({ where: { id: f.captains[0]!.userId! }, data: { isActive: false } });
    expect((await c.req('POST', '/api/auth/code/request', { email: `${f.captains[0]!.label}@example.test` })).status).toBe(200);
    expect(capturedMail).toHaveLength(0);
    expect((await c.req('POST', '/api/auth/code/request', { email: 'not-an-email' })).status).toBe(400);
  });

  it('does not resend within 30 seconds, cancels a code after 5 wrong tries, and refuses expired codes', async () => {
    const f = await seedAuction(ctx);
    const [a, b] = [`${f.captains[1]!.label}@example.test`, `${f.captains[2]!.label}@example.test`];
    const c = new TestClient(base);
    await c.req('POST', '/api/auth/code/request', { email: a });
    await c.req('POST', '/api/auth/code/request', { email: a });
    expect(capturedMail.filter((m) => m.to === a)).toHaveLength(1);

    const code = codeFor(a)!;
    const wrong = code === '123456' ? '654321' : '123456';
    for (let i = 0; i < 5; i++) await c.req('POST', '/api/auth/code/verify', { email: a, code: wrong });
    expect((await c.req('POST', '/api/auth/code/verify', { email: a, code })).status).not.toBe(200);
    expect((await ctx.db.loginCode.findFirstOrThrow({ where: { userId: f.captains[1]!.userId! } })).consumedAt).not.toBeNull();

    await c.req('POST', '/api/auth/code/request', { email: b });
    await ctx.db.loginCode.updateMany({ where: { userId: f.captains[2]!.userId! }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await c.req('POST', '/api/auth/code/verify', { email: b, code: codeFor(b)! })).status).toBe(401);
  });

  it('refuses password sign-in for captains; administrators still use their password', async () => {
    const f = await seedAuction(ctx);
    const r = await new TestClient(base).req('POST', '/api/auth/login', { username: f.captains[0]!.label, password: 'anything-at-all' });
    expect(r.status).toBe(401);
    expect(r.json.error.message).toMatch(/code sent to their email/);
    await new TestClient(base).login(f.admin.label, 'adminpass123');
  });
});

describe('one-time sign-in link (fallback when email is down)', () => {
  it('signs the captain in once and is only issued for captains', async () => {
    const f = await seedAuction(ctx);
    const admin = new TestClient(base);
    await admin.login(f.admin.label, 'adminpass123');
    const link = await admin.req('POST', `/api/admin/users/${f.captains[0]!.userId}/sign-in-link`);
    expect(link.status).toBe(200);
    expect(link.json.url).toMatch(/\/login\/link#[A-Za-z0-9_-]{40,}$/);
    const token = (link.json.url as string).split('#')[1]!;
    const c = new TestClient(base);
    const ok = await c.req('POST', '/api/auth/link', { token });
    expect(ok.status).toBe(200);
    expect(ok.json.user.role).toBe('CAPTAIN');
    expect((await new TestClient(base).req('POST', '/api/auth/link', { token })).status).toBe(404);
    expect((await admin.req('POST', `/api/admin/users/${f.admin.userId}/sign-in-link`)).status).toBe(400);
    // Password reset links are for administrators only.
    expect((await admin.req('POST', `/api/admin/users/${f.captains[0]!.userId}/reset-link`)).status).toBe(400);
  });
});
