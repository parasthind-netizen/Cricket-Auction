/**
 * Production seed: creates the application settings row only. No demo data,
 * no fixed passwords. If INITIAL_ADMIN_PASSWORD is explicitly supplied AND no
 * admin exists yet, creates the primary administrator — whose login is fixed to
 * PRIMARY_ADMIN_USERNAME (admin@techsarasolutions.com) — with a forced password
 * change at first sign-in. Otherwise use the `create-admin` CLI.
 */
import { PRIMARY_ADMIN_DISPLAY_NAME, PRIMARY_ADMIN_USERNAME } from '../src/shared/accounts';
import { passwordSchema } from '../src/shared/schemas';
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
  const p = process.env.INITIAL_ADMIN_PASSWORD;
  if (process.env.INITIAL_ADMIN_USERNAME && process.env.INITIAL_ADMIN_USERNAME.toLowerCase() !== PRIMARY_ADMIN_USERNAME) {
    log.warn({ ignored: true }, `INITIAL_ADMIN_USERNAME is ignored: the administrator login is fixed to ${PRIMARY_ADMIN_USERNAME}`);
  }
  if (admins === 0 && p) {
    const check = passwordSchema.safeParse(p);
    if (!check.success) throw new Error(`INITIAL_ADMIN_PASSWORD: ${check.error.issues[0]?.message}`);
    await createUser(
      { db, log, config },
      { userId: null, role: 'SYSTEM', label: 'seed-production' },
      { username: PRIMARY_ADMIN_USERNAME, displayName: PRIMARY_ADMIN_DISPLAY_NAME, role: 'ADMIN', password: p },
      { mustChange: true },
    );
    log.info({ username: PRIMARY_ADMIN_USERNAME }, 'primary admin created; password change required at first sign-in. Remove INITIAL_ADMIN_PASSWORD from .env now.');
  } else if (admins === 0) {
    log.warn(`no administrator exists yet: run \`docker compose run --rm api node dist/server/create-admin.js\` to create ${PRIMARY_ADMIN_USERNAME}`);
  } else {
    log.info('settings ready; administrators already exist');
  }
} finally {
  await db.$disconnect();
  await pool.end();
}
