/**
 * Outgoing email over SMTP (Google Workspace / Gmail app password, Microsoft 365,
 * Amazon SES or any relay). Settings live in AppSettings and are edited from
 * Settings → Email; the SMTP password is stored encrypted and never returned.
 *
 * Used for: a test email, captain invites (with the app link) and the one-time
 * sign-in codes captains use instead of a password.
 */
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import type { AppSettings } from '../generated/prisma/client';
import { decryptSecret, encryptSecret } from '../crypto';
import { writeAudit } from '../domain/audit';
import type { Actor, Ctx } from '../domain/context';
import { AppError, notFound, validation } from '../errors';

export interface EmailSettingsDto {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  from: string;
  hasPassword: boolean;
}

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Mails captured when MAIL_TRANSPORT=log (tests and local runs only). */
export const capturedMail: Array<OutgoingMail & { from: string; at: Date }> = [];

const FROM_RE = /^(?:(.*?)\s*<\s*([^<>\s@]+@[^<>\s@]+\.[^<>\s@]+)\s*>|([^<>\s@]+@[^<>\s@]+\.[^<>\s@]+))$/;
const emailAddress = z.string().trim().toLowerCase().email('Enter a valid email address').max(200);

export const emailSettingsSchema = z
  .object({
    enabled: z.boolean(),
    host: z
      .string()
      .trim()
      .max(200)
      .refine((v) => v === '' || /^[a-z0-9.-]+$/i.test(v), 'Enter a host name such as smtp.gmail.com'),
    port: z.number().int().min(1).max(65535),
    secure: z.boolean(),
    user: z.string().trim().max(200),
    /** Leave empty to keep the saved password. */
    password: z.string().max(500).optional(),
    clearPassword: z.boolean().optional(),
    from: z
      .string()
      .trim()
      .max(300)
      .refine((v) => v === '' || FROM_RE.test(v), 'Use an address, or a name and address like: Techsara Premier League <name@company.com>'),
  })
  .superRefine((v, c) => {
    if (!v.enabled) return;
    if (!v.host) c.addIssue({ code: 'custom', path: ['host'], message: 'SMTP host is required to send email' });
    if (!v.from) c.addIssue({ code: 'custom', path: ['from'], message: '"From" address is required to send email' });
  });

async function appSettings(ctx: Ctx): Promise<AppSettings> {
  return ctx.db.appSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
}

export function emailSettingsDto(s: AppSettings): EmailSettingsDto {
  return {
    enabled: s.smtpEnabled,
    host: s.smtpHost ?? '',
    port: s.smtpPort,
    secure: s.smtpSecure,
    user: s.smtpUser ?? '',
    from: s.smtpFrom ?? '',
    hasPassword: !!s.smtpPasswordEnc,
  };
}

export async function getEmailSettings(ctx: Ctx): Promise<EmailSettingsDto> {
  return emailSettingsDto(await appSettings(ctx));
}

export async function updateEmailSettings(ctx: Ctx, actor: Actor, input: unknown): Promise<EmailSettingsDto> {
  const v = emailSettingsSchema.parse(input);
  const before = await appSettings(ctx);
  const passwordEnc = v.clearPassword ? null : v.password ? encryptSecret(v.password, ctx.config.encryptionKey) : before.smtpPasswordEnc;
  const s = await ctx.db.appSettings.update({
    where: { id: 1 },
    data: { smtpEnabled: v.enabled, smtpHost: v.host || null, smtpPort: v.port, smtpSecure: v.secure, smtpUser: v.user || null, smtpFrom: v.from || null, smtpPasswordEnc: passwordEnc },
  });
  // The password itself is never written to the audit log.
  await writeAudit(ctx.db, actor, {
    action: 'settings.email',
    entityType: 'AppSettings',
    before: emailSettingsDto(before),
    after: { ...emailSettingsDto(s), passwordChanged: !!v.password || !!v.clearPassword },
  });
  return emailSettingsDto(s);
}

/** Send one email with the saved settings. Throws EMAIL_FAILED with a message an admin can act on. */
export async function sendMail(ctx: Ctx, mail: OutgoingMail): Promise<void> {
  const s = await appSettings(ctx);
  if (ctx.config.mailTransport === 'log') {
    // Local runs and tests: nothing leaves the machine and no SMTP set-up is needed.
    // The message (including any sign-in code) goes to the dev log and, for browser
    // tests, to MAIL_LOG_FILE. Refused in production by the config check.
    const captured = { ...mail, from: s.smtpFrom ?? 'Auction Arena <noreply@localhost>', at: new Date() };
    capturedMail.push(captured);
    if (capturedMail.length > 200) capturedMail.shift();
    ctx.log.info({ to: mail.to, subject: mail.subject, text: mail.text }, 'email captured (MAIL_TRANSPORT=log)');
    if (ctx.config.mailLogFile) {
      fs.mkdirSync(path.dirname(ctx.config.mailLogFile), { recursive: true });
      fs.appendFileSync(ctx.config.mailLogFile, `${JSON.stringify({ to: mail.to, subject: mail.subject, text: mail.text, at: captured.at })}\n`);
    }
    return;
  }
  if (!s.smtpEnabled || !s.smtpHost || !s.smtpFrom) {
    throw new AppError('EMAIL_FAILED', 'Email is not set up. Add the SMTP details in Settings → Email and switch on “Send emails”.', { reason: 'NOT_CONFIGURED' });
  }
  let pass = '';
  if (s.smtpPasswordEnc) {
    try {
      pass = decryptSecret(s.smtpPasswordEnc, ctx.config.encryptionKey);
    } catch {
      throw new AppError('EMAIL_FAILED', 'The saved SMTP password cannot be read (the encryption key changed). Enter the password again in Settings → Email.', { reason: 'KEY_CHANGED' });
    }
  }
  const transport = nodemailer.createTransport({
    host: s.smtpHost,
    port: s.smtpPort,
    secure: s.smtpSecure,
    requireTLS: !s.smtpSecure, // STARTTLS on 587: never send the password in clear text
    auth: s.smtpUser ? { user: s.smtpUser, pass } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  try {
    await transport.sendMail({ from: s.smtpFrom, to: mail.to, subject: mail.subject, text: mail.text, html: mail.html });
  } catch (err) {
    const e = err as { code?: string; responseCode?: number; message?: string };
    ctx.log.warn({ code: e.code, responseCode: e.responseCode, to: mail.to }, 'email send failed');
    throw new AppError('EMAIL_FAILED', friendlySmtpError(e, s), { reason: e.code ?? 'SMTP' });
  } finally {
    transport.close();
  }
}

function friendlySmtpError(e: { code?: string; responseCode?: number; message?: string }, s: AppSettings): string {
  if (e.code === 'EAUTH' || e.responseCode === 535 || e.responseCode === 534) {
    return 'The mail server rejected the username or password. For Gmail / Google Workspace use an App Password (Google Account → Security → 2-Step Verification → App passwords), not the normal password.';
  }
  if (e.code === 'ETIMEDOUT' || e.code === 'ECONNECTION' || e.code === 'ESOCKET' || e.code === 'EDNS' || e.code === 'ECONNREFUSED') {
    return `Could not connect to ${s.smtpHost}:${s.smtpPort}. Check the host and port, and the SSL setting (port 465 = SSL on, port 587 = SSL off).`;
  }
  if (e.responseCode && e.responseCode >= 550) return `The mail server refused the message: ${e.message ?? 'rejected'}`;
  return `Email could not be sent: ${e.message ?? 'unknown error'}`;
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export async function sendTestEmail(ctx: Ctx, actor: Actor, to: unknown): Promise<{ to: string }> {
  const parsed = emailAddress.safeParse(to);
  if (!parsed.success) throw validation('Enter a valid email address to send the test to');
  const app = await appSettings(ctx);
  const product = app.productName;
  await sendMail(ctx, {
    to: parsed.data,
    subject: `Test email from ${product}`,
    text: `This is a test email from ${product}.\n\nIf you can read this, email is set up correctly: captains will get their invites and sign-in codes.\n\nSign-in page: ${ctx.config.baseUrl}/login`,
    html: layout(
      product,
      `<p style="margin:0 0 12px">This is a <b>test email</b> from ${esc(product)}.</p>
       <p style="margin:0 0 12px">If you can read this, email is set up correctly: captains will get their invites and sign-in codes.</p>
       <p style="margin:0">Sign-in page: <a href="${esc(ctx.config.baseUrl)}/login" style="color:#047857">${esc(ctx.config.baseUrl)}/login</a></p>`,
    ),
  });
  await writeAudit(ctx.db, actor, { action: 'email.test', entityType: 'AppSettings', after: { to: parsed.data } });
  return { to: parsed.data };
}

/** The address a captain signs in with: their email, or a login ID that is an email. */
export function captainEmailOf(user: { email: string | null; username: string }): string | null {
  if (user.email) return user.email.toLowerCase();
  return emailAddress.safeParse(user.username).success ? user.username.toLowerCase() : null;
}

/**
 * Invite a captain: a welcome email with the app link. There is no password —
 * captains sign in with their email and a one-time code sent to it.
 */
export async function sendCaptainInviteEmail(ctx: Ctx, actor: Actor, userId: string): Promise<{ to: string }> {
  const user = await ctx.db.user.findUnique({
    where: { id: userId },
    include: { captainOfTeams: { where: { archivedAt: null, auction: { status: { notIn: ['ARCHIVED', 'COMPLETED'] } } }, include: { auction: { select: { name: true } } } } },
  });
  if (!user) throw notFound('User');
  const to = captainEmailOf(user);
  if (!to) throw validation(`${user.displayName} has no email address. Add one first.`);
  const app = await appSettings(ctx);
  const msg = captainInviteEmail({
    name: user.displayName,
    email: to,
    loginUrl: `${ctx.config.baseUrl}/login`,
    product: app.productName,
    company: app.companyName,
    teams: user.captainOfTeams.map((t) => ({ team: t.name, event: t.auction.name })),
  });
  await sendMail(ctx, { to, ...msg });
  await writeAudit(ctx.db, actor, { action: 'email.captainInvite', entityType: 'User', entityId: user.id, after: { to } });
  return { to };
}

export function captainInviteEmail(p: { name: string; email: string; loginUrl: string; product: string; company: string; teams: Array<{ team: string; event: string }> }) {
  const league = p.product.split('—')[0]!.trim();
  const teamLine = p.teams.length ? `You are the captain of ${p.teams.map((t) => `${t.team} (${t.event})`).join(', ')}.` : 'Your team will be shown when you sign in.';
  const subject = `You're a captain in the ${league} auction`;
  const text = [
    `Hi ${p.name},`,
    '',
    `Congratulations! You have been picked as a team captain for the ${league} player auction. ${teamLine}`,
    '',
    'On auction day you will bid for players live from your phone or laptop. Signing in takes a few seconds and needs no password:',
    '',
    `1. Open the auction app: ${p.loginUrl}`,
    `2. Enter your email: ${p.email}`,
    '3. We email you a 6-digit code. Type it in and you are in.',
    '4. During the auction, tap the big Bid button. It always shows the exact amount.',
    '',
    'Tip: add the page to your home screen and keep it open during the auction.',
    '',
    'See you at the auction!',
    p.company,
  ].join('\n');
  const html = layout(
    p.product,
    `<p style="margin:0 0 6px;font-size:18px;font-weight:700;color:#0f172a">Hi ${esc(p.name)},</p>
     <p style="margin:0 0 14px">Congratulations! You have been picked as a <b>team captain</b> for the <b>${esc(league)}</b> player auction. ${esc(teamLine)}</p>
     <p style="margin:0 0 14px">On auction day you will bid for players live from your phone or laptop. Signing in takes a few seconds and needs <b>no password</b>.</p>
     <p style="margin:0 0 20px;text-align:center">
       <a href="${esc(p.loginUrl)}" style="display:inline-block;background:#059669;color:#ffffff;text-decoration:none;font-weight:700;padding:14px 28px;border-radius:12px;font-size:16px">Open the auction app</a>
     </p>
     <ol style="margin:0 0 16px;padding-left:20px">
       <li style="margin-bottom:6px">Open the link on your phone or laptop.</li>
       <li style="margin-bottom:6px">Enter your email: <b>${esc(p.email)}</b></li>
       <li style="margin-bottom:6px">We email you a <b>6-digit code</b>. Type it in and you are in.</li>
       <li>During the auction, tap the big <b>Bid</b> button. It always shows the exact amount.</li>
     </ol>
     <p style="margin:0 0 16px;color:#475569">Tip: add the page to your home screen and keep it open during the auction.</p>
     <p style="margin:0">See you at the auction!<br><b>${esc(p.company)}</b></p>
     <p style="margin:16px 0 0;font-size:12px;color:#94a3b8">Link not working? Copy this address into your browser: ${esc(p.loginUrl)}</p>`,
  );
  return { subject, text, html };
}

/** The one-time sign-in code email. The code is the subject so it shows in notifications. */
export function loginCodeEmail(p: { name: string; code: string; minutes: number; product: string }) {
  const league = p.product.split('—')[0]!.trim();
  const subject = `${p.code} is your sign-in code — ${league}`;
  const text = [
    `Hi ${p.name},`,
    '',
    `Your sign-in code is: ${p.code}`,
    '',
    `It works once and expires in ${p.minutes} minutes.`,
    "If you didn't try to sign in, you can ignore this email.",
  ].join('\n');
  const html = layout(
    p.product,
    `<p style="margin:0 0 14px">Hi ${esc(p.name)}, here is your sign-in code:</p>
     <p style="margin:0 0 14px;text-align:center"><span style="display:inline-block;font-family:Consolas,Menlo,monospace;font-size:34px;font-weight:800;letter-spacing:10px;color:#0f172a;background:#f1f5f9;border:1px solid #e2e8f0;border-radius:12px;padding:12px 22px">${esc(p.code)}</span></p>
     <p style="margin:0 0 8px;text-align:center;color:#475569">It works once and expires in ${p.minutes} minutes.</p>
     <p style="margin:16px 0 0;font-size:12px;color:#94a3b8">If you didn't try to sign in, you can ignore this email.</p>`,
  );
  return { subject, text, html };
}

function layout(product: string, body: string) {
  const league = product.split('—')[0]!.trim();
  return `<!doctype html><html><body style="margin:0;padding:0;background:#eef2f7">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef2f7;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#334155">
<tr><td style="background:#0b1530;padding:22px 26px;border-bottom:4px solid #f5c542">
<div style="font-size:12px;letter-spacing:3px;text-transform:uppercase;color:#f5c542;font-weight:700">Player auction</div>
<div style="font-size:22px;font-weight:800;color:#ffffff;margin-top:4px">${esc(league)}</div>
</td></tr>
<tr><td style="padding:26px">${body}</td></tr>
</table></td></tr></table></body></html>`;
}
