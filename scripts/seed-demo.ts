/**
 * DEVELOPMENT DEMO DATA — never run in production (refuses when NODE_ENV=production).
 * Creates fictional players, 6 teams, captains and a ready-to-start auction.
 * Demo credentials are printed at the end and exist only in this dev database.
 */
import { PRIMARY_ADMIN_USERNAME } from '../src/shared/accounts';
import { loadConfig } from '../src/server/config';
import { createDb } from '../src/server/db';
import type { Actor } from '../src/server/domain/context';
import { createLogger } from '../src/server/logger';
import { activateAuction, createAuction } from '../src/server/services/auctions';
import { getAudienceLinkForAdmin } from '../src/server/services/audience';
import { enrollPlayers } from '../src/server/services/enrollment';
import { createTeam } from '../src/server/services/teams';
import { createUser } from '../src/server/services/users';

export const DEMO_ADMIN = { username: PRIMARY_ADMIN_USERNAME, password: 'DemoAdmin2026' };
/** Demo captains sign in with these emails; the code appears in the dev console (MAIL_TRANSPORT=log). */
export const demoCaptainEmail = (n: number) => `captain${n}@example.com`;

const FIRST = ['Aarav', 'Vihaan', 'Ishaan', 'Kabir', 'Reyansh', 'Arjun', 'Advait', 'Dhruv', 'Ananya', 'Diya', 'Meera', 'Saanvi', 'Riya', 'Kiara', 'Tara', 'Nisha', 'Rohan', 'Karan', 'Neel', 'Yash', 'Aditi', 'Pooja', 'Sneha', 'Ira'];
const LAST = ['Mehra', 'Kulkarni', 'Iyer', 'Bhatt', 'Desai', 'Nair', 'Joshi', 'Rao', 'Malhotra', 'Sethi', 'Chawla', 'Pillai', 'Banerjee', 'Gill', 'Kapoor', 'Menon', 'Shetty', 'Trivedi', 'Ahuja', 'Saxena'];
const DEPTS = ['Engineering', 'QA', 'Design', 'Finance', 'People Ops', 'Sales', 'Operations', 'Product', 'Support', 'Marketing'];
const ROLES = ['BATSMAN', 'BOWLER', 'ALL_ROUNDER', 'WICKETKEEPER'] as const;
const BAT = ['Right-hand bat', 'Left-hand bat'];
const BOWL = ['Right-arm fast', 'Right-arm medium', 'Left-arm spin', 'Right-arm off-spin', 'Leg-spin', 'Left-arm medium'];
const TEAMS = [
  { name: 'Techsara Titans', shortName: 'TT', primaryColor: '#1d4ed8', secondaryColor: '#f5c542' },
  { name: 'Code Chargers', shortName: 'CC', primaryColor: '#dc2626', secondaryColor: '#fde68a' },
  { name: 'Byte Blasters', shortName: 'BB', primaryColor: '#7c3aed', secondaryColor: '#c4b5fd' },
  { name: 'Cloud Strikers', shortName: 'CS', primaryColor: '#0891b2', secondaryColor: '#a5f3fc' },
  { name: 'Data Dynamos', shortName: 'DD', primaryColor: '#ea580c', secondaryColor: '#fed7aa' },
  { name: 'Pixel Panthers', shortName: 'PP', primaryColor: '#059669', secondaryColor: '#a7f3d0' },
];

export async function seedDemo(databaseUrl: string, log = console.log) {
  const config = loadConfig({ ...process.env, DATABASE_URL: databaseUrl });
  if (config.isProd) throw new Error('Refusing to load demo data with NODE_ENV=production');
  const { db, pool } = createDb(databaseUrl, 5);
  const ctx = { db, log: createLogger('silent', 'seed'), config };
  try {
    // Older dev databases used the login 'admin': rename it to the current demo admin login.
    const legacy = await db.user.findUnique({ where: { username: 'admin' } });
    if (legacy?.displayName === 'HR Admin (demo)' && !(await db.user.findUnique({ where: { username: DEMO_ADMIN.username } }))) {
      await db.user.update({ where: { id: legacy.id }, data: { username: DEMO_ADMIN.username } });
      log(`Demo admin login renamed to ${DEMO_ADMIN.username}`);
    }
    // Older dev databases: demo captains had passwords only; give them their sign-in emails.
    for (let n = 1; n <= TEAMS.length; n++) {
      await db.user.updateMany({ where: { username: `captain${n}`, role: 'CAPTAIN', email: null }, data: { email: demoCaptainEmail(n), mustChangePassword: false } });
    }
    if ((await db.user.count()) > 0) {
      log('Database already has users; demo seed skipped.');
      return;
    }
    await db.appSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
    const system: Actor = { userId: null, role: 'SYSTEM', label: 'demo-seed' };
    const { user: admin } = await createUser(ctx, system, { username: DEMO_ADMIN.username, displayName: 'HR Admin (demo)', role: 'ADMIN', password: DEMO_ADMIN.password }, { mustChange: false });
    const adminActor: Actor = { userId: admin.id, role: 'ADMIN', label: admin.username };

    const playerIds: string[] = [];
    for (let i = 0; i < 48; i++) {
      const first = FIRST[i % FIRST.length]!;
      const last = LAST[(i * 7) % LAST.length]!;
      const role = ROLES[i % 4]!;
      const p = await db.player.create({
        data: {
          employeeId: `TS-${String(1001 + i)}`,
          fullName: `${first} ${last}`,
          department: DEPTS[i % DEPTS.length],
          email: `${first}.${last}${i}@demo.techsara.invalid`.toLowerCase(),
          role,
          battingStyle: BAT[i % 2],
          bowlingStyle: role === 'BATSMAN' || role === 'WICKETKEEPER' ? null : BOWL[i % BOWL.length],
          profile: ['Weekend league regular', 'Office tournament MVP 2025', 'Loves a long innings', 'Death-over specialist', 'Safe hands in the field', 'Big hitter'][i % 6],
          category: i < 12 ? 'Marquee' : i < 30 ? 'A' : 'B',
          defaultBasePrice: i < 12 ? 200 : null,
          privateNotes: 'Demo private note (admin only)',
        },
      });
      playerIds.push(p.id);
    }

    const auction = await createAuction(ctx, adminActor, { name: 'TPL Season 1 — Player Auction', season: '2026', description: 'Demo event with fictional players.' });
    for (let t = 0; t < TEAMS.length; t++) {
      const { user } = await createUser(ctx, adminActor, { username: `captain${t + 1}`, email: demoCaptainEmail(t + 1), displayName: `Captain ${TEAMS[t]!.name.split(' ')[1]}`, role: 'CAPTAIN' });
      await createTeam(ctx, adminActor, auction.id, { ...TEAMS[t]!, initialBudget: 10_000, captainUserId: user.id, sortOrder: t });
    }
    await enrollPlayers(ctx, adminActor, auction.id, playerIds);
    await activateAuction(ctx, adminActor, auction.id);
    const link = await getAudienceLinkForAdmin(ctx, auction.id);
    log('Demo data loaded (development only):');
    log(`  Admin:     ${DEMO_ADMIN.username} / ${DEMO_ADMIN.password}`);
    log(`  Captains:  ${demoCaptainEmail(1)} … ${demoCaptainEmail(6)}: sign in with the email, the code is printed in this console`);
    if (link.active) log(`  Audience:  ${link.url}`);
  } finally {
    await db.$disconnect();
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('seed-demo.ts')) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('Set DATABASE_URL');
    process.exit(1);
  }
  await seedDemo(url);
}
