/**
 * Create an administrator interactively (password typed twice, not echoed) or
 * non-interactively:
 *   create-admin --username hr.admin --display-name "HR Admin"
 * With no TTY and no ADMIN_PASSWORD env, a temporary password is generated,
 * printed once, and must be changed at first login.
 */
import readline from 'node:readline';
import { passwordSchema, usernameSchema } from '../src/shared/schemas';
import { temporaryPassword } from '../src/server/auth/passwords';
import { loadConfig } from '../src/server/config';
import { createDb } from '../src/server/db';
import { createLogger } from '../src/server/logger';
import { createUser } from '../src/server/services/users';

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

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

const interactive = process.stdin.isTTY && !process.argv.includes('--non-interactive');
let username = arg('username') ?? (interactive ? await ask('Admin username: ') : '');
const displayName = arg('display-name') ?? (interactive ? (await ask('Display name [Administrator]: ')) || 'Administrator' : 'Administrator');
const u = usernameSchema.safeParse(username);
if (!u.success) {
  console.error(`Invalid username: ${u.error.issues[0]?.message}. Pass --username.`);
  process.exit(1);
}
username = u.data;

let password = process.env.ADMIN_PASSWORD ?? '';
let generated = false;
if (!password && interactive) {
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
} else if (!password) {
  password = temporaryPassword();
  generated = true;
}

const config = loadConfig();
const { db, pool } = createDb(config.databaseUrl, 2);
try {
  await db.appSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
  const res = await createUser(
    { db, log: createLogger('silent', 'cli'), config },
    { userId: null, role: 'SYSTEM', label: 'create-admin-cli' },
    { username, displayName, role: 'ADMIN', password },
    { mustChange: generated || !interactive },
  );
  console.log(`Administrator "${res.user.username}" created.`);
  if (generated) console.log(`Temporary password (shown once, change at first login): ${password}`);
  else if (!interactive) console.log('A password change is required at first login.');
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
  await pool.end();
}
