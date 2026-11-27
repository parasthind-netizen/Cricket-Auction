/**
 * Creates the primary administrator. The login is FIXED to
 * PRIMARY_ADMIN_USERNAME (admin@techsarasolutions.com); it cannot be changed here.
 *
 *   create-admin                    # interactive: type the password twice (not echoed)
 *   create-admin --reset-password   # the account exists: set a new password, sign out all sessions
 *
 * Non-interactive (no TTY): uses ADMIN_PASSWORD if set, otherwise generates a
 * temporary password, prints it once and requires a change at first sign-in.
 */
import readline from 'node:readline';
import { PRIMARY_ADMIN_DISPLAY_NAME, PRIMARY_ADMIN_USERNAME } from '../src/shared/accounts';
import { passwordSchema } from '../src/shared/schemas';
import { hashPassword, temporaryPassword } from '../src/server/auth/passwords';
import { revokeUserSessions } from '../src/server/auth/sessions';
import { loadConfig } from '../src/server/config';
import { createDb } from '../src/server/db';
import { writeAudit } from '../src/server/domain/audit';
import { createLogger } from '../src/server/logger';
import { createUser } from '../src/server/services/users';

function ask(question: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      const write = (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput;
      (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
        if (s.includes(question)) write.call(rl, s);
        else write.call(rl, '');
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

if (process.argv.includes('--username')) {
  console.error(`The administrator login is fixed to ${PRIMARY_ADMIN_USERNAME}; --username is not supported.`);
  process.exit(2);
}
const interactive = process.stdin.isTTY && !process.argv.includes('--non-interactive');
const resetPassword = process.argv.includes('--reset-password');
const username = PRIMARY_ADMIN_USERNAME;
console.log(`Administrator login: ${username}`);

let password = process.env.ADMIN_PASSWORD ?? '';
let generated = false;
if (password) {
  const check = passwordSchema.safeParse(password);
  if (!check.success) {
    console.error(`ADMIN_PASSWORD: ${check.error.issues[0]?.message}`);
    process.exit(1);
  }
} else if (interactive) {
  for (;;) {
    password = await ask('Password (min 10 chars, letters + a number): ', true);
    const check = passwordSchema.safeParse(password);
    if (!check.success) {
      console.error(check.error.issues[0]?.message);
      continue;
    }
    if ((await ask('Repeat password: ', true)) !== password) {
      console.error('Passwords do not match');
      continue;
    }
    break;
  }
} else {
  password = temporaryPassword();
  generated = true;
}
const mustChange = generated || !interactive;

const config = loadConfig();
const { db, pool } = createDb(config.databaseUrl, 2);
const actor = { userId: null, role: 'SYSTEM' as const, label: 'create-admin-cli' };
try {
  await db.appSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
  const existing = await db.user.findUnique({ where: { username } });
  if (existing && !resetPassword) {
    console.error(`${username} already exists. To set a new password run: create-admin --reset-password`);
    process.exitCode = 1;
  } else if (existing) {
    await db.user.update({
      where: { id: existing.id },
      data: { passwordHash: await hashPassword(password), mustChangePassword: mustChange, isActive: true, role: 'ADMIN' },
    });
    await revokeUserSessions(db, existing.id, 'password reset by create-admin CLI');
    await db.loginThrottle.deleteMany({ where: { key: `login:user:${username}` } });
    await writeAudit(db, actor, { action: 'user.cliPasswordReset', entityType: 'User', entityId: existing.id });
    console.log(`Password for "${username}" reset; all its sessions were signed out.`);
  } else {
    await createUser({ db, log: createLogger('silent', 'cli'), config }, actor, { username, displayName: PRIMARY_ADMIN_DISPLAY_NAME, role: 'ADMIN', password }, { mustChange });
    console.log(`Administrator "${username}" created.`);
  }
  if (process.exitCode !== 1) {
    if (generated) console.log(`Temporary password (shown once, change at first sign-in): ${password}`);
    else if (mustChange) console.log('A password change is required at first sign-in.');
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
  await pool.end();
}
