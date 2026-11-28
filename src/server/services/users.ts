/** Admin and captain accounts. Temporary passwords must be changed on first login. */
import { PRIMARY_ADMIN_USERNAME } from '@shared/accounts';
import { passwordSchema, usernameSchema } from '@shared/schemas';
import { z } from 'zod';
import { isUniqueViolation } from '../db';
import { AppError, notFound, validation } from '../errors';
import { hashPassword, temporaryPassword, verifyPassword } from '../auth/passwords';
import { createResetToken, revokeUserSessions } from '../auth/sessions';
import { writeAudit } from '../domain/audit';
import type { Actor, Ctx } from '../domain/context';
import { emitEvent, withAuctionTx } from '../domain/tx';
import { bus } from '../realtime/bus';
import { sendCaptainLoginEmail } from './email';

export const createUserSchema = z.object({
  username: usernameSchema,
  displayName: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(200).optional().nullable().or(z.literal('').transform(() => null)),
  role: z.enum(['ADMIN', 'CAPTAIN']),
  password: passwordSchema.optional(),
});

export function userDto(u: { id: string; username: string; displayName: string; email: string | null; role: string; isActive: boolean; mustChangePassword: boolean; lastLoginAt: Date | null; createdAt: Date }) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    email: u.email,
    role: u.role,
    isActive: u.isActive,
    mustChangePassword: u.mustChangePassword,
    lastLoginAt: u.lastLoginAt,
    createdAt: u.createdAt,
  };
}

export async function createUser(ctx: Ctx, actor: Actor, input: unknown, opts: { mustChange?: boolean } = {}) {
  const data = createUserSchema.parse(input);
  const tempPassword = data.password ?? temporaryPassword();
  try {
    const user = await ctx.db.user.create({
      data: {
        username: data.username,
        displayName: data.displayName,
        email: data.email ?? null,
        role: data.role,
        passwordHash: await hashPassword(tempPassword),
        mustChangePassword: opts.mustChange ?? true,
      },
    });
    await writeAudit(ctx.db, actor, { action: 'user.create', entityType: 'User', entityId: user.id, after: { username: user.username, role: user.role } });
    // The temporary password is returned once so the admin can hand it over; it is never stored in plaintext.
    return { user: userDto(user), temporaryPassword: data.password ? undefined : tempPassword };
  } catch (err) {
    if (isUniqueViolation(err)) throw validation('That username is already taken');
    throw err;
  }
}

export const updateUserSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  email: z.string().trim().email().max(200).nullable().optional().or(z.literal('').transform(() => null)),
  isActive: z.boolean().optional(),
});

export async function updateUser(ctx: Ctx, actor: Actor, userId: string, input: unknown) {
  const data = updateUserSchema.parse(input);
  const before = await ctx.db.user.findUnique({ where: { id: userId } });
  if (!before) throw notFound('User');
  if (data.isActive === false && userId === actor.userId) throw validation('You cannot deactivate your own account');
  if (data.isActive === false && before.username === PRIMARY_ADMIN_USERNAME) throw validation(`${PRIMARY_ADMIN_USERNAME} is the primary administrator and cannot be deactivated`);
  if (data.isActive === false && before.role === 'ADMIN') {
    const admins = await ctx.db.user.count({ where: { role: 'ADMIN', isActive: true } });
    if (admins <= 1) throw validation('At least one active administrator is required');
  }
  const user = await ctx.db.user.update({ where: { id: userId }, data });
  await writeAudit(ctx.db, actor, { action: 'user.update', entityType: 'User', entityId: userId, before: userDto(before), after: data });
  if (data.isActive === false) {
    await revokeUserSessions(ctx.db, userId, 'deactivated');
    const teams = await ctx.db.team.findMany({ where: { captainUserId: userId }, select: { auctionId: true } });
    for (const t of teams) bus.emitTyped('captain-access-changed', { auctionId: t.auctionId, userIds: [userId] });
  }
  return userDto(user);
}

export async function issueResetLink(ctx: Ctx, actor: Actor, userId: string) {
  const user = await ctx.db.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound('User');
  const token = await createResetToken(ctx.db, userId, actor.userId);
  await writeAudit(ctx.db, actor, { action: 'user.issueResetLink', entityType: 'User', entityId: userId });
  return { url: `${ctx.config.baseUrl}/reset/${token}`, expiresInHours: 24 };
}

export async function changeOwnPassword(ctx: Ctx, userId: string, sessionId: string, current: string, next: string) {
  const parsed = passwordSchema.safeParse(next);
  if (!parsed.success) throw validation(parsed.error.issues[0]?.message ?? 'Invalid password');
  const user = await ctx.db.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound('User');
  if (!(await verifyPassword(user.passwordHash, current))) throw new AppError('VALIDATION', 'Current password is incorrect');
  if (current === next) throw validation('Choose a password different from the current one');
  await ctx.db.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(next), mustChangePassword: false } });
  await revokeUserSessions(ctx.db, userId, 'password changed', sessionId);
  await writeAudit(ctx.db, { userId, role: user.role, label: user.username }, { action: 'user.changePassword', entityType: 'User', entityId: userId });
}

export async function listUsers(ctx: Ctx, role?: 'ADMIN' | 'CAPTAIN') {
  const users = await ctx.db.user.findMany({
    where: role ? { role } : {},
    orderBy: [{ role: 'asc' }, { displayName: 'asc' }],
    include: { captainOfTeams: { where: { archivedAt: null }, select: { id: true, name: true, auctionId: true, auction: { select: { name: true, status: true } } } } },
  });
  return users.map((u) => ({ ...userDto(u), teams: u.captainOfTeams }));
}

/**
 * Permanently delete a captain/admin account that has no bidding history.
 * Accounts that placed or recorded bids are kept for the audit trail
 * (deactivate them instead). The primary admin can never be deleted.
 */
export async function deleteUser(ctx: Ctx, actor: Actor, userId: string) {
  const user = await ctx.db.user.findUnique({
    where: { id: userId },
    include: { captainOfTeams: { where: { archivedAt: null }, include: { auction: { select: { id: true, status: true } } } } },
  });
  if (!user) throw notFound('User');
  if (userId === actor.userId) throw validation('You cannot delete your own account');
  if (user.username === PRIMARY_ADMIN_USERNAME) throw validation(`${PRIMARY_ADMIN_USERNAME} is the primary administrator and cannot be deleted`);
  if (user.role === 'ADMIN') {
    const others = await ctx.db.user.count({ where: { role: 'ADMIN', isActive: true, id: { not: userId } } });
    if (others === 0) throw validation('At least one active administrator is required');
  }
  const bids = await ctx.db.bid.count({ where: { userId } });
  if (bids > 0) {
    throw new AppError('INVALID_STATE', `${user.displayName} has bids in the auction history, so the account must be kept. Deactivate it instead.`);
  }
  const live = user.captainOfTeams.find((t) => t.auction.status === 'LIVE');
  if (live) throw new AppError('INVALID_STATE', `${user.displayName} captains ${live.name} in a live auction. Pause the auction first.`);
  for (const t of user.captainOfTeams) {
    await withAuctionTx(ctx, t.auctionId, async (tx) => {
      await tx.team.update({ where: { id: t.id }, data: { captainUserId: null } });
      await emitEvent(tx, t.auctionId, 'TEAM_UPDATED', { teamId: t.id, captainRemoved: true }, actor.userId);
    });
  }
  await ctx.db.$transaction(async (tx) => {
    await tx.session.deleteMany({ where: { userId } });
    await tx.passwordResetToken.deleteMany({ where: { userId } });
    await tx.user.delete({ where: { id: userId } });
    await writeAudit(tx, actor, { action: 'user.delete', entityType: 'User', entityId: userId, before: { username: user.username, displayName: user.displayName, role: user.role } });
  });
  bus.emitTyped('user-sessions-revoked', { userId });
  for (const t of user.captainOfTeams) bus.emitTyped('captain-access-changed', { auctionId: t.auctionId, userIds: [userId] });
}

/**
 * Email a captain a fresh temporary password with their login ID and the app
 * link. The email goes out first; only if it was sent is the password changed
 * (and old sessions signed out), so a failed email never locks the captain out.
 */
export async function emailNewCaptainLogin(ctx: Ctx, actor: Actor, userId: string) {
  const user = await ctx.db.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound('User');
  if (user.role !== 'CAPTAIN') throw validation('Login emails are for captain accounts');
  if (!user.isActive) throw validation(`${user.displayName} is deactivated. Reactivate the account first.`);
  const password = temporaryPassword();
  const sent = await sendCaptainLoginEmail(ctx, actor, user.id, password);
  await ctx.db.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(password), mustChangePassword: true } });
  await revokeUserSessions(ctx.db, user.id, 'new login emailed');
  await writeAudit(ctx.db, actor, { action: 'user.emailNewLogin', entityType: 'User', entityId: user.id, after: { to: sent.to } });
  return sent;
}
