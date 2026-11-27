/** CSV/XLSX helpers with spreadsheet formula-injection neutralisation. */
import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import ExcelJS from 'exceljs';

/**
 * Cells beginning with = + - @ (or tab/CR) are treated as formulas by Excel,
 * LibreOffice and Google Sheets. Prefix them with an apostrophe so they are
 * shown as text. Numbers are left as numbers.
 */
export function neutralizeCell(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (value instanceof Date) return value.toISOString();
  const s = String(value);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

export interface Sheet {
  name: string;
  columns: Array<{ key: string; header: string; width?: number }>;
  rows: Array<Record<string, unknown>>;
}

export function toCsv(sheet: Sheet): Buffer {
  const header = sheet.columns.map((c) => c.header);
  const body = sheet.rows.map((r) => sheet.columns.map((c) => neutralizeCell(r[c.key]) ?? ''));
  // BOM so Excel opens UTF-8 correctly.
  return Buffer.from('\uFEFF' + stringify([header, ...body]), 'utf8');
}

export async function toXlsx(sheets: Sheet[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Techsara Auction Arena';
  wb.created = new Date();
  for (const sheet of sheets) {
    const ws = wb.addWorksheet(sheet.name.slice(0, 31).replace(/[\\/*?:[\]]/g, '-'));
    ws.columns = sheet.columns.map((c) => ({ header: c.header, key: c.key, width: c.width ?? Math.max(12, c.header.length + 2) }));
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    for (const r of sheet.rows) {
      const row: Record<string, unknown> = {};
      for (const c of sheet.columns) row[c.key] = neutralizeCell(r[c.key]);
      ws.addRow(row);
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Parse an uploaded CSV or XLSX into header-keyed rows (header names normalised). */
export async function parseTable(buffer: Buffer, fileName: string): Promise<Array<Record<string, string>>> {
  const norm = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  if (/\.xlsx$/i.test(fileName) || (buffer[0] === 0x50 && buffer[1] === 0x4b)) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    if (!ws) return [];
    const headers: string[] = [];
    ws.getRow(1).eachCell({ includeEmpty: true }, (cell, col) => {
      headers[col] = norm(String(cell.text ?? ''));
    });
    const rows: Array<Record<string, string>> = [];
    ws.eachRow({ includeEmpty: false }, (row, idx) => {
      if (idx === 1) return;
      const rec: Record<string, string> = {};
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        const h = headers[col];
        if (h) rec[h] = String(cell.text ?? '').trim();
      });
      if (Object.values(rec).some((v) => v !== '')) rows.push(rec);
    });
    return rows;
  }
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
  const records = parse(text, { columns: (h: string[]) => h.map(norm), skip_empty_lines: true, trim: true, relax_column_count: true }) as Array<Record<string, string>>;
  return records;
}
