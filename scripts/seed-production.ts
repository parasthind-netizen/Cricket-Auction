/**
 * Production seed: creates the application settings row only. No demo data,
 * no fixed passwords. If INITIAL_ADMIN_USERNAME and INITIAL_ADMIN_PASSWORD are
 * explicitly supplied AND no admin exists yet, creates that admin with a
 * forced password change at first login. Otherwise use `create-admin`.
 */
import { passwordSchema, usernameSchema } from '../src/shared/schemas';
import { loadConfig } from '../src/server/config';
import { createDb } from '../src/server/db';
import { createLogger } from '../src/server/logger';
import { createUser } from '../src/server/services/users';

const config = loadConfig();
const log = createLogger(config.logLevel, 'seed');
const { db, pool } = createDb(config.databaseUrl, 3);
try {
  await db.appSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
  const admins = await db.user.count({ where: { role: 'ADMIN' } });
  const u = process.env.INITIAL_ADMIN_USERNAME;
  const p = process.env.INITIAL_ADMIN_PASSWORD;
  if (admins === 0 && u && p) {
    usernameSchema.parse(u);
    const check = passwordSchema.safeParse(p);
    if (!check.success) throw new Error(`INITIAL_ADMIN_PASSWORD: ${check.error.issues[0]?.message}`);
    await createUser({ db, log, config }, { userId: null, role: 'SYSTEM', label: 'seed-production' }, { username: u, displayName: 'Administrator', role: 'ADMIN', password: p }, { mustChange: true });
    log.info({ username: u }, 'initial admin created from environment; password change required at first login. Remove INITIAL_ADMIN_PASSWORD from the environment now.');
  } else if (admins === 0) {
    log.warn('no administrator exists yet: run `docker compose run --rm api node dist/server/create-admin.js`');
  } else {
    log.info('settings ready; administrators already exist');
  }
} finally {
  await db.$disconnect();
  await pool.end();
}
