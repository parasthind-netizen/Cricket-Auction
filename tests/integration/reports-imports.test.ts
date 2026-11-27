/** Reports reconcile with rosters/ledger; exports escape formulas (criterion 17); imports and constraints. */
import ExcelJS from 'exceljs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { budgetSummary, finalSquads } from '../../src/server/services/reports';
import { commitImport, previewImport } from '../../src/server/services/players';
import { neutralizeCell, toCsv, toXlsx } from '../../src/server/services/spreadsheet';
import { bidNext, createTestCtx, lotState, resetDb, run, seedAuction, startNext } from '../helpers/ctx';

const ctx = createTestCtx();
afterAll(() => ctx.close());
beforeEach(() => resetDb(ctx));

describe('reports (criterion 17)', () => {
  it('final squads and budget summary reconcile exactly with roster and ledger', async () => {
    const f = await seedAuction(ctx, { players: 8 });
    for (let i = 0; i < 4; i++) {
      const lotId = await startNext(ctx, f);
      for (let b = 0; b <= i; b++) await bidNext(ctx, f, f.captains[b % 3]!, lotId);
      const lot = await lotState(ctx, lotId);
      await run(ctx, f.admin, f.auctionId, { type: 'LOT_CLOSE', appearanceId: lotId, expectedLotVersion: lot.version });
    }
    await run(ctx, f.admin, f.auctionId, { type: 'AUCTION_PAUSE' });
    const firstSale = await ctx.db.sale.findFirstOrThrow({ where: { auctionId: f.auctionId }, orderBy: { createdAt: 'asc' } });
    await run(ctx, f.admin, f.auctionId, { type: 'TEAM_ADJUST_BUDGET', teamId: f.teamIds[0]!, delta: 250, reason: 'Sponsor bonus' });
    await run(ctx, f.admin, f.auctionId, { type: 'SALE_REVERSE', saleId: firstSale.id, reason: 'Test correction', requeue: false });

    const squads = await finalSquads(ctx, f.auctionId);
    const active = await ctx.db.sale.findMany({ where: { auctionId: f.auctionId, reversedAt: null } });
    const bought = squads.rows.filter((r) => r.role !== 'Captain (playing)');
    expect(squads.rows.filter((r) => r.role === 'Captain (playing)')).toHaveLength(f.teamIds.length);
    expect(bought).toHaveLength(active.length);
    expect(bought.reduce((s, r) => s + Number(r.amount), 0)).toBe(active.reduce((s, r) => s + r.amount, 0));
    expect(bought.every((r) => String(r.employee_id).startsWith('EMP-'))).toBe(true);

    const summary = await budgetSummary(ctx, f.auctionId);
    expect(summary.allReconcile).toBe(true);
    for (const row of summary.sheet.rows) {
      const team = await ctx.db.team.findFirstOrThrow({ where: { auctionId: f.auctionId, name: String(row.team) } });
      const ledger = await ctx.db.ledgerEntry.aggregate({ where: { teamId: team.id }, _sum: { amount: true } });
      expect(row.remaining).toBe(ledger._sum.amount);
      expect(row.remaining).toBe(team.budgetTotal - team.spent);
    }
    // Tampering with the cached totals is detected.
    await ctx.db.$executeRaw`UPDATE "Team" SET spent = spent + 1 WHERE id = ${f.teamIds[2]}`;
    expect((await budgetSummary(ctx, f.auctionId)).allReconcile).toBe(false);
  });

  it('exports neutralise spreadsheet formulas', async () => {
    expect(neutralizeCell('=HYPERLINK("http://x")')).toBe(`'=HYPERLINK("http://x")`);
    expect(neutralizeCell('+1')).toBe(`'+1`);
    expect(neutralizeCell('-2+3')).toBe(`'-2+3`);
    expect(neutralizeCell('@SUM(A1)')).toBe(`'@SUM(A1)`);
    expect(neutralizeCell('normal')).toBe('normal');
    expect(neutralizeCell(-150)).toBe(-150);
    const sheet = { name: 'T', columns: [{ key: 'a', header: 'A' }], rows: [{ a: '=1+1' }, { a: 'ok' }] };
    expect(toCsv(sheet).toString('utf8')).toContain(`'=1+1`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await toXlsx([sheet])) as unknown as ArrayBuffer);
    const cell = wb.worksheets[0]!.getCell('A2');
    expect(cell.type).not.toBe(ExcelJS.ValueType.Formula);
    expect(cell.value).toBe(`'=1+1`);
  });
});

describe('player import', () => {
  it('previews with row-level errors and duplicate detection, then commits atomically', async () => {
    const f = await seedAuction(ctx, { start: false, players: 1 });
    const existing = await ctx.db.player.findFirstOrThrow();
    const csv = [
      'employee_id,full_name,department,email,role,batting_style,bowling_style,profile,availability,default_base_price,category',
      `NEW-1,New Player,QA,,Batsman,,,,Available,,`,
      `${existing.employeeId},Renamed Player,QA,,Bowler,,,,Available,200,`,
      `NEW-2,Bad Role,QA,,Goalkeeper,,,,Available,,`,
      `NEW-1,Duplicate,QA,,Bowler,,,,Available,,`,
    ].join('\n');
    const preview = await previewImport(ctx, f.admin, Buffer.from(csv), 'players.csv');
    expect(preview.summary).toMatchObject({ create: 1, update: 1, errors: 2 });
    expect(preview.errors.map((e) => e.row).sort()).toEqual([4, 5]);
    await expect(commitImport(ctx, f.admin, preview.batchId, { updateExisting: true })).rejects.toThrow(/Fix the rows/);
    expect(await ctx.db.player.count()).toBe(1);

    const good = csv.split('\n').slice(0, 3).join('\n');
    const p2 = await previewImport(ctx, f.admin, Buffer.from(good), 'players.csv');
    expect(p2.errors).toHaveLength(0);
    const res = await commitImport(ctx, f.admin, p2.batchId, { updateExisting: true, enrollAuctionId: f.auctionId });
    expect(res.imported).toBe(2);
    expect(await ctx.db.player.count()).toBe(2);
    expect((await ctx.db.player.findUniqueOrThrow({ where: { id: existing.id } })).fullName).toBe('Renamed Player');
    await expect(commitImport(ctx, f.admin, p2.batchId, { updateExisting: true })).rejects.toThrow(/already/);
  });

  it('reads the XLSX template format', async () => {
    const f = await seedAuction(ctx, { start: false, players: 0 });
    const xlsx = await toXlsx([
      {
        name: 'Players',
        columns: ['employee_id', 'full_name', 'role', 'availability'].map((k) => ({ key: k, header: k })),
        rows: [{ employee_id: 'X-1', full_name: 'Xl Player', role: 'Wicket keeper', availability: 'Available' }],
      },
    ]);
    const preview = await previewImport(ctx, f.admin, xlsx, 'players.xlsx');
    expect(preview.errors).toEqual([]);
    expect(preview.rows[0]!.data.role).toBe('WICKETKEEPER');
  });
});

describe('database constraints', () => {
  it('has the hand-written integrity indexes and checks', async () => {
    const idx = await ctx.db.$queryRaw<Array<{ indexname: string }>>`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`;
    const names = idx.map((i) => i.indexname);
    for (const n of [
      'Appearance_one_active_per_auction',
      'Appearance_one_open_per_enrollment',
      'Sale_one_active_per_player',
      'RosterEntry_one_active_per_player',
      'LedgerEntry_one_purchase_per_sale',
      'LedgerEntry_one_reversal_per_sale',
      'Bid_appearanceId_amount_key',
    ]) {
      expect(names).toContain(n);
    }
    const checks = await ctx.db.$queryRaw<Array<{ conname: string }>>`SELECT conname FROM pg_constraint WHERE contype = 'c'`;
    const cn = checks.map((c) => c.conname);
    for (const n of ['Team_balance_nonnegative_check', 'LedgerEntry_sign_check', 'Appearance_live_state_check', 'Auction_rules_check', 'Bid_amount_positive_check']) {
      expect(cn).toContain(n);
    }
  });

  it('rejects a negative balance and duplicate ownership at the database boundary', async () => {
    const f = await seedAuction(ctx);
    await expect(ctx.db.$executeRaw`UPDATE "Team" SET spent = "budgetTotal" + 1 WHERE id = ${f.teamIds[0]}`).rejects.toThrow();
    const lotId = await startNext(ctx, f);
    await bidNext(ctx, f, f.captains[0]!, lotId);
    const lot = await lotState(ctx, lotId);
    await run(ctx, f.admin, f.auctionId, { type: 'LOT_CLOSE', appearanceId: lotId, expectedLotVersion: lot.version });
    const sale = await ctx.db.sale.findFirstOrThrow();
    await expect(
      ctx.db.rosterEntry.create({ data: { auctionId: f.auctionId, teamId: f.teamIds[1]!, playerId: sale.playerId, saleId: sale.id, acquiredAt: new Date() } }),
    ).rejects.toThrow();
    await expect(
      ctx.db.ledgerEntry.create({ data: { auctionId: f.auctionId, teamId: f.teamIds[0]!, type: 'PURCHASE', amount: -100, balanceAfter: 0, saleId: sale.id } }),
    ).rejects.toThrow();
  });
});
