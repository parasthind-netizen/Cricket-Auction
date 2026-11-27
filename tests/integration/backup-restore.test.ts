/**
 * Criterion 18: backup/restore reproduces event state and uploaded photos/audio
 * in a clean environment. Mirrors scripts/backup.sh + scripts/restore.sh:
 * pg_dump -Fc, tar of the uploads directory, checksum manifest, then
 * pg_restore into a brand-new database and extraction into an empty directory.
 *
 * Needs pg_dump/pg_restore (PostgreSQL 18 client tools). Set PG_BIN, or place
 * them in .data/pgtools/pgsql/bin. Skipped (and reported as skipped) otherwise.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import sharp from 'sharp';
import { afterAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createDb } from '../../src/server/db';
import { buildSnapshot } from '../../src/server/domain/snapshot';
import { storeAudio, storeImage } from '../../src/server/services/media';
import { setPlayerPhoto } from '../../src/server/services/players';
import { budgetSummary } from '../../src/server/services/reports';
import { bidNext, createTestCtx, lotState, resetDb, run, seedAuction, startNext } from '../helpers/ctx';

const exe = process.platform === 'win32' ? '.exe' : '';
const candidates = [process.env.PG_BIN, path.resolve('.data/pgtools/pgsql/bin')].filter(Boolean) as string[];
const PG_BIN = candidates.find((d) => fs.existsSync(path.join(d, `pg_dump${exe}`)));
const tarBin = process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar';

const ctx = createTestCtx();
afterAll(() => ctx.close());
beforeEach(() => resetDb(ctx));

const sha = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

describe.skipIf(!PG_BIN)('backup and restore (criterion 18)', () => {
  it('restores database state and media byte-for-byte into a clean environment', async () => {
    // ---- Build some real state: sale, ledger, bids, a photo and an uploaded sound ----
    const f = await seedAuction(ctx);
    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lotId);
    await bidNext(ctx, f, f.captains[1]!, lotId);
    const lot = await lotState(ctx, lotId);
    expect((await run(ctx, f.admin, f.auctionId, { type: 'LOT_CLOSE', appearanceId: lotId, expectedLotVersion: lot.version })).ok).toBe(true);
    const png = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#0f766e' } }).png().toBuffer();
    const photo = await storeImage(ctx, { buffer: png, originalName: 'p.png', kind: 'PLAYER_PHOTO', userId: f.admin.userId });
    await setPlayerPhoto(ctx, f.admin, f.playerIds[3]!, photo.id);
    const wav = fs.readFileSync('src/client/public/audio/bid-slap.wav');
    const sound = await storeAudio(ctx, { buffer: wav, originalName: 'slap.wav', music: false, userId: f.admin.userId });
    await ctx.db.audioSlotConfig.update({ where: { auctionId_slot: { auctionId: f.auctionId, slot: 'BID' } }, data: { assetId: sound.id } });

    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tsa-backup-'));
    const url = inject('databaseUrl');

    // ---- Backup (same flags as scripts/backup.sh) ----
    execFileSync(path.join(PG_BIN!, `pg_dump${exe}`), ['--dbname', url, '-Fc', '--no-owner', '--no-privileges', '-f', path.join(work, 'db.dump')]);
    execFileSync(tarBin, ['-C', ctx.config.uploadDir, '-czf', path.join(work, 'uploads.tgz'), '.']);
    const manifest = ['db.dump', 'uploads.tgz'].map((n) => `${sha(path.join(work, n))}  ${n}`).join('\n');
    fs.writeFileSync(path.join(work, 'SHA256SUMS'), manifest);

    // ---- Restore into a clean database and empty uploads directory ----
    const restoreDb = 'auction_restore_test';
    const admin = new pg.Client({ connectionString: url.replace(/\/[^/]+$/, '/postgres') });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${restoreDb} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${restoreDb}`);
    await admin.end();
    const restoreUrl = url.replace(/\/[^/]+$/, `/${restoreDb}`);
    for (const line of fs.readFileSync(path.join(work, 'SHA256SUMS'), 'utf8').split('\n')) {
      const [hash, name] = line.split(/\s+/);
      expect(sha(path.join(work, name!))).toBe(hash);
    }
    execFileSync(path.join(PG_BIN!, `pg_restore${exe}`), ['--dbname', restoreUrl, '--no-owner', '--no-privileges', '--exit-on-error', path.join(work, 'db.dump')]);
    const restoredUploads = path.join(work, 'restored-uploads');
    fs.mkdirSync(restoredUploads);
    execFileSync(tarBin, ['-C', restoredUploads, '-xzf', path.join(work, 'uploads.tgz')]);

    // ---- Verify ----
    const restored = createDb(restoreUrl, 5);
    try {
      const models = ['auction', 'team', 'player', 'enrollment', 'appearance', 'bid', 'sale', 'rosterEntry', 'ledgerEntry', 'mediaAsset', 'audioSlotConfig', 'auditLog', 'user', 'audienceLink'] as const;
      for (const m of models) {
        const a = await (ctx.db[m] as unknown as { count(): Promise<number> }).count();
        const b = await (restored.db[m] as unknown as { count(): Promise<number> }).count();
        expect(b, m).toBe(a);
      }
      const teamsA = await ctx.db.team.findMany({ orderBy: { id: 'asc' }, select: { id: true, budgetTotal: true, spent: true, squadCount: true } });
      const teamsB = await restored.db.team.findMany({ orderBy: { id: 'asc' }, select: { id: true, budgetTotal: true, spent: true, squadCount: true } });
      expect(teamsB).toEqual(teamsA);
      const restoredCtx = { ...ctx, db: restored.db };
      expect((await budgetSummary(restoredCtx, f.auctionId)).allReconcile).toBe(true);
      const snap = await buildSnapshot(restoredCtx, f.auctionId, 'admin');
      expect(snap.version).toBe((await ctx.db.auction.findUniqueOrThrow({ where: { id: f.auctionId } })).version);
      expect(snap.completedSales).toHaveLength(1);
      // Media files exist and match their recorded hashes.
      for (const asset of await restored.db.mediaAsset.findMany()) {
        const file = path.join(restoredUploads, asset.storageKey);
        expect(fs.existsSync(file), asset.storageKey).toBe(true);
        expect(sha(file)).toBe(asset.sha256);
      }
      expect(fs.readFileSync(path.join(restoredUploads, sound.storageKey)).equals(wav)).toBe(true);
    } finally {
      await restored.db.$disconnect();
      await restored.pool.end();
      fs.rmSync(work, { recursive: true, force: true });
    }
  });
});

describe.runIf(!PG_BIN)('backup and restore (criterion 18) — tools missing', () => {
  it.skip('pg_dump/pg_restore not found: set PG_BIN or install them in .data/pgtools/pgsql/bin', () => {});
});
