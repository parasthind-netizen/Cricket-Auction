/** The primary admin login is fixed (admin@techsarasolutions.com) and protected. */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { PRIMARY_ADMIN_USERNAME } from '../../src/shared/accounts';
import { verifyPassword } from '../../src/server/auth/passwords';
import { createUser, updateUser } from '../../src/server/services/users';
import { actorOf, createTestCtx, resetDb } from '../helpers/ctx';

const ctx = createTestCtx();
afterAll(() => ctx.close());
beforeEach(() => resetDb(ctx));

function createAdminCli(args: string[], password?: string) {
  const tsx = path.resolve('node_modules/tsx/dist/cli.mjs');
  return spawnSync(process.execPath, [tsx, 'scripts/create-admin.ts', '--non-interactive', ...args], {
    env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: inject('databaseUrl'), LOG_LEVEL: 'silent', ...(password ? { ADMIN_PASSWORD: password } : { ADMIN_PASSWORD: '' }) },
    encoding: 'utf8',
    timeout: 60_000,
  });
}

describe('primary admin account', () => {
  it('create-admin always creates admin@techsarasolutions.com and cannot pick another login', async () => {
    const custom = createAdminCli(['--username', 'someone.else']);
    expect(custom.status).toBe(2);
    expect(await ctx.db.user.count()).toBe(0);

    const first = createAdminCli([]);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain(PRIMARY_ADMIN_USERNAME);
    const temp = /Temporary password[^:]*: (\S+)/.exec(first.stdout)?.[1];
    expect(temp).toBeTruthy();
    const admin = await ctx.db.user.findUniqueOrThrow({ where: { username: PRIMARY_ADMIN_USERNAME } });
    expect(admin.role).toBe('ADMIN');
    expect(admin.mustChangePassword).toBe(true);
    expect(await verifyPassword(admin.passwordHash, temp!)).toBe(true);

    // Running it again does not silently overwrite the account.
    const again = createAdminCli([]);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain('--reset-password');

    // Explicit password recovery works and keeps the same fixed login.
    const reset = createAdminCli(['--reset-password'], 'RecoveredPass2026');
    expect(reset.status, reset.stderr).toBe(0);
    const after = await ctx.db.user.findUniqueOrThrow({ where: { username: PRIMARY_ADMIN_USERNAME } });
    expect(after.id).toBe(admin.id);
    expect(await verifyPassword(after.passwordHash, 'RecoveredPass2026')).toBe(true);
    expect(await ctx.db.user.count({ where: { role: 'ADMIN' } })).toBe(1);
  });

  it('the primary admin cannot be deactivated from the dashboard', async () => {
    const system = { userId: null, role: 'SYSTEM' as const, label: 'test' };
    const primary = (await createUser(ctx, system, { username: PRIMARY_ADMIN_USERNAME, displayName: 'HR', role: 'ADMIN', password: 'PrimaryPass2026' }, { mustChange: false })).user;
    const other = (await createUser(ctx, system, { username: 'second.admin', displayName: 'Second', role: 'ADMIN', password: 'SecondPass2026' }, { mustChange: false })).user;
    await expect(updateUser(ctx, actorOf(other), primary.id, { isActive: false })).rejects.toThrow(/primary administrator/);
  });
});
