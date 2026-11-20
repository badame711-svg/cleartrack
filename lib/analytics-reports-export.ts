// Phase 71 §3: Initial Training Tracker + Crossover Matrix exports (replace the
// Phase 70 shells). Server-built with exceljs. Scope: all-time, non-deleted
// records, candidates AND employees; ignores the page date filter.
// One worksheet per calendar year that has rows ("YYYY", ascending); no rows →
// one worksheet for the current UTC year with the header row + one empty table row.
import ExcelJS from 'exceljs';
import type { PrismaClient } from '@prisma/client';
import { formatName, normalizeLabel } from '@/lib/cycle-export';
import { securityDocsDates, utcDayFromString } from '@/lib/security-docs-dates';

export type ShellReport = 'initial_training_tracker' | 'crossover_matrix';

export const SHELL_REPORTS: Record<ShellReport, { title: string; filename: string }> = {
  initial_training_tracker: { title: 'Initial Training Tracker', filename: 'Initial Training Tracker.xlsx' },
  crossover_matrix: { title: 'Crossover Matrix', filename: 'Crossover Matrix.xlsx' },
};

// §3.4: built-in short date = numFmtId 14 (exceljs maps 'mm-dd-yy' to id 14).
const SHORT_DATE = 'mm-dd-yy';
const BLACK = 'FF000000';
const THIN_BLACK: Partial<ExcelJS.Border> = { style: 'thin', color: { argb: BLACK } };
const BORDER_ALL: Partial<ExcelJS.Borders> = { top: THIN_BLACK, left: THIN_BLACK, bottom: THIN_BLACK, right: THIN_BLACK };

// ---------- dates ----------
// Midnight-stored timestamps (start_date, training columns) and @db.Date events
// both carry the picked day in their UTC components; export that day as a
// UTC-midnight Date so the Excel serial is a whole number (no off-by-one).
function utcDay(d: Date | null | undefined): Date | null {
  if (!d) return null;
  const t = d.getTime();
  if (Number.isNaN(t)) return null;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

// Existing UTC-calendar-day derivation for JSON milestone dates (same as cycle-export).
function jsonDates(json: unknown, labels: string[]): Date[] {
  if (!Array.isArray(json)) return [];
  const want = new Set(labels.map(normalizeLabel));
  const out: Date[] = [];
  for (const m of json) {
    if (!m || typeof m !== 'object') continue;
    const { label, date } = m as { label?: unknown; date?: unknown };
    if (!want.has(normalizeLabel(label))) continue;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(date)) continue;
    const d = new Date(`${date.slice(0, 10)}T00:00:00.000Z`);
    if (!Number.isNaN(d.getTime())) out.push(d);
  }
  return out;
}

function earliest(dates: Date[]): Date | null {
  let best: Date | null = null;
  for (const d of dates) if (!best || d < best) best = d;
  return best;
}

const byName = (a: string, b: string) => a.localeCompare(b, 'en-US', { sensitivity: 'base' });

// ---------- theme (§3.7 / 3A.8 / 3B.10) ----------
type ThemeSpec = {
  dk1: string; lt1: string; dk2: string; lt2: string;
  accent1: string; accent2: string; accent3: string; accent4: string; accent5: string; accent6: string;
  hlink: string; folHlink: string;
  majorFont: string; minorFont: string; name: string;
};

export const TRAINING_THEME: ThemeSpec = {
  name: 'Office', dk1: '000000', lt1: 'FFFFFF', dk2: '44546A', lt2: 'E7E6E6',
  accent1: '4472C4', accent2: 'ED7D31', accent3: 'A5A5A5', accent4: 'FFC000', accent5: '5B9BD5', accent6: '70AD47',
  hlink: '0563C1', folHlink: '954F72', majorFont: 'Calibri Light', minorFont: 'Calibri',
};

export const CROSSOVER_THEME: ThemeSpec = {
  name: 'Office', dk1: '000000', lt1: 'FFFFFF', dk2: '0E2841', lt2: 'E8E8E8',
  accent1: '145F82', accent2: 'E87331', accent3: '186C24', accent4: '0F9ED5', accent5: 'A02B93', accent6: '4EA72E',
  hlink: '467886', folHlink: '96607D', majorFont: 'Aptos Display', minorFont: 'Aptos Narrow',
};

export function buildThemeXml(t: ThemeSpec): string {
  // Start from exceljs's own default theme1.xml and swap the colour scheme and
  // the latin typefaces; everything else (format scheme etc.) stays stock.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const base: string = require('exceljs/lib/xlsx/xml/theme1');
  const clr =
    `<a:clrScheme name="${t.name}"> <a:dk1> <a:sysClr val="windowText" lastClr="${t.dk1}"/> </a:dk1> <a:lt1> <a:sysClr val="window" lastClr="${t.lt1}"/> </a:lt1>` +
    ` <a:dk2> <a:srgbClr val="${t.dk2}"/> </a:dk2> <a:lt2> <a:srgbClr val="${t.lt2}"/> </a:lt2>` +
    ` <a:accent1> <a:srgbClr val="${t.accent1}"/> </a:accent1> <a:accent2> <a:srgbClr val="${t.accent2}"/> </a:accent2>` +
    ` <a:accent3> <a:srgbClr val="${t.accent3}"/> </a:accent3> <a:accent4> <a:srgbClr val="${t.accent4}"/> </a:accent4>` +
    ` <a:accent5> <a:srgbClr val="${t.accent5}"/> </a:accent5> <a:accent6> <a:srgbClr val="${t.accent6}"/> </a:accent6>` +
    ` <a:hlink> <a:srgbClr val="${t.hlink}"/> </a:hlink> <a:folHlink> <a:srgbClr val="${t.folHlink}"/> </a:folHlink> </a:clrScheme>`;
  let xml = base.replace(/<a:clrScheme[\s\S]*?<\/a:clrScheme>/, clr);
  xml = xml.replace(/(<a:majorFont>\s*<a:latin typeface=")[^"]*(")/, `$1${t.majorFont}$2`);
  xml = xml.replace(/(<a:minorFont>\s*<a:latin typeface=")[^"]*(")/, `$1${t.minorFont}$2`);
  return xml;
}

// exceljs does not expose themes publicly; the writer emits model.themes when
// present (xlsx.js addThemes) and workbook.model reads this._themes. Set it
// right before writeBuffer, then verify the part landed; jszip fallback otherwise.
async function writeWithTheme(wb: ExcelJS.Workbook, themeXml: string): Promise<Buffer> {
  (wb as any)._themes = { theme1: themeXml };
  const raw = Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const JSZip = require('jszip');
  const zip = await JSZip.loadAsync(raw);
  let dirty = false;
  const current = await zip.file('xl/theme/theme1.xml')?.async('string');
  if (current !== themeXml) { zip.file('xl/theme/theme1.xml', themeXml); dirty = true; }
  // exceljs emits operator="containsBlanks" / "containsErrors" on those cfRule
  // elements; neither is a legal ST_ConditionalFormattingOperator value and
  // Excel flags the part. Excel's own form carries type + formula only.
  const sheetNames = Object.keys(zip.files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  for (const name of sheetNames) {
    const xml = await zip.file(name)!.async('string');
    const fixed = xml.replace(/(<cfRule\b[^>]*?)\s+operator="(?:containsBlanks|containsErrors|notContainsBlanks|notContainsErrors)"/g, '$1');
    if (fixed !== xml) { zip.file(name, fixed); dirty = true; }
  }
  if (!dirty) return raw;
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

// ---------- year sheets ----------
function groupByYear<T>(rows: T[], yearOf: (r: T) => number, now: Date): Array<{ year: number; rows: T[] }> {
  const map = new Map<number, T[]>();
  for (const r of rows) {
    const y = yearOf(r);
    if (!map.has(y)) map.set(y, []);
    map.get(y)!.push(r);
  }
  if (map.size === 0) return [{ year: now.getUTCFullYear(), rows: [] }];
  return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([year, rows]) => ({ year, rows }));
}

export type YearCounts = Record<string, number>;

// =====================================================================
// 3A — INITIAL TRAINING TRACKER
// =====================================================================
export type TrainingRow = { id: number; name: string; sent: Date; completed: Date | null };

// Phase 72 (owner ruling): Date Sent = the "Security documents sent to candidate."
// timed action, Date Completed = the "Security documents received by Security."
// timed action — the value the Timed Actions card displays (lib/security-docs-dates).
// Rows = every non-deleted record (candidates + employees) with a dated sent entry.
export async function loadTrainingRows(prisma: PrismaClient): Promise<TrainingRow[]> {
  const recs = await prisma.candidate.findMany({
    where: { deletedAt: null },
    select: { id: true, firstName: true, lastName: true, clearanceMilestones: true },
  });
  const rows: TrainingRow[] = [];
  for (const r of recs) {
    const docs = securityDocsDates(r.clearanceMilestones);
    const sent = utcDayFromString(docs.sent);
    if (!sent) continue;
    rows.push({ id: r.id, name: formatName(r.lastName, r.firstName), sent, completed: utcDayFromString(docs.received) });
  }
  // §3A.3: Date Completed asc (blank last); Date Sent; Last, First; id.
  rows.sort((a, b) => {
    if (a.completed && b.completed && a.completed.getTime() !== b.completed.getTime()) return a.completed.getTime() - b.completed.getTime();
    if (!!a.completed !== !!b.completed) return a.completed ? -1 : 1;
    if (a.sent.getTime() !== b.sent.getTime()) return a.sent.getTime() - b.sent.getTime();
    return byName(a.name, b.name) || a.id - b.id;
  });
  return rows;
}

// Phase 76: cached formula results. Excel serial of a UTC-day Date (blank → 0, as Excel evaluates a blank).
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);
function excelSerial(d: Date | null | undefined): number {
  return d ? (d.getTime() - EXCEL_EPOCH_MS) / 86400000 : 0;
}

export async function buildTrainingWorkbook(rows: TrainingRow[], now = new Date()): Promise<{ buffer: Buffer; rows: YearCounts }> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ClearTrack';
  wb.created = now;
  wb.calcProperties = { fullCalcOnLoad: true };
  const FONT = { name: 'Calibri', size: 11 } as const;
  const counts: YearCounts = {};

  for (const { year, rows: yr } of groupByYear(rows, (r) => r.sent.getUTCFullYear(), now)) {
    counts[String(year)] = yr.length;
    const ws = wb.addWorksheet(String(year));
    const dataCount = Math.max(1, yr.length); // §3.2: empty → one empty table row
    const last = 1 + dataCount;
    const tableRows: any[][] = [];
    const dayResults: number[] = [];
    for (let i = 0; i < dataCount; i++) {
      const r = i + 2;
      const src = yr[i];
      // Phase 76: cached result — whole days Completed − Sent, '' when either date is missing.
      const days: number | '' = src && src.completed ? Math.round((src.completed.getTime() - src.sent.getTime()) / 86400000) : '';
      if (days !== '') dayResults.push(days);
      tableRows.push([
        src ? src.name : null,
        src ? src.sent : null,
        src?.completed ?? null,
        { formula: `IF(OR(B${r}="",C${r}=""),"",_xlfn.DAYS(C${r},B${r}))`, result: days },
      ]);
    }
    ws.addTable({
      name: `Training${year}`,
      displayName: `Training${year}`,
      ref: 'A1',
      headerRow: true,
      totalsRow: false,
      style: { theme: 'TableStyleMedium2', showRowStripes: true },
      columns: [
        { name: 'Name', filterButton: true },
        { name: 'Date Sent', filterButton: true },
        { name: 'Date Completed', filterButton: true },
        { name: 'Total Days', filterButton: true },
      ],
      rows: tableRows,
    });
    // §3A.6: Calibri 11 throughout, default alignment, header styling from table style only.
    for (let r = 1; r <= last; r++) {
      for (let c = 1; c <= 4; c++) {
        const cell = ws.getCell(r, c);
        cell.font = { ...FONT };
        cell.border = BORDER_ALL; // §3.8
        if (r > 1 && (c === 2 || c === 3)) cell.numFmt = SHORT_DATE;
      }
    }
    // §3A.5: average block.
    const g1 = ws.getCell('G1');
    g1.value = 'Average Days:';
    const h1 = ws.getCell('H1');
    const avg: number | '' = dayResults.length ? dayResults.reduce((a, b) => a + b, 0) / dayResults.length : '';
    h1.value = { formula: `IFERROR(AVERAGE(D2:D${last}),"")`, result: avg };
    for (const cell of [g1, h1]) {
      cell.font = { ...FONT };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFB4C6E7' } };
      cell.border = BORDER_ALL;
    }
    // §3A.7 widths.
    ws.getColumn(1).width = 24.29;
    ws.getColumn(2).width = 12.14;
    ws.getColumn(3).width = 18;
    ws.getColumn(4).width = 12.71;
    ws.getColumn(7).width = 13.57;
  }
  return { buffer: await writeWithTheme(wb, buildThemeXml(TRAINING_THEME)), rows: counts };
}

// =====================================================================
// 3B — CROSSOVER MATRIX
// =====================================================================
export type CrossoverRow = {
  id: number; name: string; contract: string | null;
  submitted: Date; approved: Date | null; start: Date | null;
};

const SUBMITTED_JSON_LABELS = [
  'Security package submitted to customer for approval.',
  'SCI nomination package submitted to customer for approval.',
];
const SUBMITTED_EVENT_KEYS = ['security_package_submitted', 'sci_nom_submitted'];
const APPROVED_JSON_LABELS = ['Customer approval received.'];
const APPROVED_EVENT_KEYS = ['customer_approval_received'];

export async function loadCrossoverRows(prisma: PrismaClient): Promise<CrossoverRow[]> {
  const recs = await prisma.candidate.findMany({
    where: { deletedAt: null },
    select: {
      id: true, firstName: true, lastName: true, contractName: true, startDate: true, clearanceMilestones: true,
      milestoneEvents: {
        where: { deletedAt: null, key: { in: [...SUBMITTED_EVENT_KEYS, ...APPROVED_EVENT_KEYS] } },
        select: { key: true, eventDate: true },
      },
    },
  });
  const rows: CrossoverRow[] = [];
  for (const r of recs) {
    const evDates = (keys: string[]) =>
      r.milestoneEvents.filter((e) => keys.includes(e.key)).map((e) => utcDay(e.eventDate)).filter((d): d is Date => !!d);
    const submitted = earliest([...jsonDates(r.clearanceMilestones, SUBMITTED_JSON_LABELS), ...evDates(SUBMITTED_EVENT_KEYS)]);
    if (!submitted) continue; // §3B.2: ≥1 package-submitted entry required
    const approved = earliest([...jsonDates(r.clearanceMilestones, APPROVED_JSON_LABELS), ...evDates(APPROVED_EVENT_KEYS)]);
    rows.push({
      id: r.id,
      name: formatName(r.lastName, r.firstName),
      contract: r.contractName ?? null,
      submitted,
      approved,
      start: utcDay(r.startDate),
    });
  }
  // §3B.5: Package Submitted asc; Last, First; id.
  rows.sort((a, b) => a.submitted.getTime() - b.submitted.getTime() || byName(a.name, b.name) || a.id - b.id);
  return rows;
}

export async function buildCrossoverWorkbook(rows: CrossoverRow[], now = new Date()): Promise<{ buffer: Buffer; rows: YearCounts }> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ClearTrack';
  wb.created = now;
  wb.calcProperties = { fullCalcOnLoad: true };
  const FONT = { name: 'Aptos Narrow', size: 11 } as const;
  const ACCENT1 = `FF${CROSSOVER_THEME.accent1}`;
  const counts: YearCounts = {};

  for (const { year, rows: yr } of groupByYear(rows, (r) => r.submitted.getUTCFullYear(), now)) {
    counts[String(year)] = yr.length;
    const ws = wb.addWorksheet(String(year));
    const dataCount = Math.max(1, yr.length);
    const last = 1 + dataCount;
    const tableRows: any[][] = [];
    for (let i = 0; i < dataCount; i++) {
      const r = i + 2;
      const src = yr[i];
      tableRows.push([
        src ? src.name : null,
        src?.contract ?? null,
        src ? src.submitted : null,
        src?.approved ?? null,
        src?.start ?? null,
        // §3B.6 no guard. Phase 76: cached result = serial(Start) − serial(Submitted), blank date = 0 (as Excel evaluates DAYS).
        { formula: `_xlfn.DAYS(E${r},C${r})`, result: excelSerial(src?.start) - excelSerial(src?.submitted) },
      ]);
    }
    ws.addTable({
      name: `Crossover${year}`,
      displayName: `Crossover${year}`,
      ref: 'A1',
      headerRow: true,
      totalsRow: false,
      style: { theme: 'TableStyleMedium2', showRowStripes: true },
      columns: [
        { name: 'Name (Last, First)', filterButton: true },
        { name: 'Contract', filterButton: true },
        { name: 'Package Submitted to Customer', filterButton: true },
        { name: 'Customer Approved', filterButton: true },
        { name: 'Start Date', filterButton: true },
        { name: 'Total Days', filterButton: true },
      ],
      rows: tableRows,
    });
    // §3B.8 header row: height 30, bold white on accent1, C1 wrap, C1:F1 left.
    ws.getRow(1).height = 30;
    for (let c = 1; c <= 6; c++) {
      const cell = ws.getCell(1, c);
      cell.font = { ...FONT, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ACCENT1 } };
      cell.border = BORDER_ALL;
      if (c >= 3) cell.alignment = { horizontal: 'left', ...(c === 3 ? { wrapText: true } : {}) };
    }
    // Data rows: A:B default alignment, C:F centered; dates short format; borders.
    for (let r = 2; r <= last; r++) {
      for (let c = 1; c <= 6; c++) {
        const cell = ws.getCell(r, c);
        cell.font = { ...FONT };
        cell.border = BORDER_ALL;
        if (c >= 3) cell.alignment = { horizontal: 'center' };
        if (c >= 3 && c <= 5) cell.numFmt = SHORT_DATE;
      }
    }
    // §3B.7 CF, priority order as listed.
    ws.addConditionalFormatting({
      ref: `D2:E${last}`,
      rules: [{ type: 'containsText', operator: 'containsBlanks', priority: 1, style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FF7F7F7F' } } } } as any],
    });
    ws.addConditionalFormatting({
      ref: `F2:F${last}`,
      rules: [
        { type: 'containsText', operator: 'containsErrors', priority: 2, style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: BLACK } }, font: { color: { argb: BLACK } } } } as any,
        { type: 'cellIs', operator: 'lessThan', formulae: [0], priority: 3, style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: BLACK } } } },
      ],
    });
    // §3B.9 widths.
    [25.71, 11.29, 20.71, 21.29, 12.29, 12.57].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  }
  return { buffer: await writeWithTheme(wb, buildThemeXml(CROSSOVER_THEME)), rows: counts };
}

export async function buildReport(prisma: PrismaClient, report: ShellReport, now = new Date()): Promise<{ buffer: Buffer; rows: YearCounts }> {
  if (report === 'initial_training_tracker') return buildTrainingWorkbook(await loadTrainingRows(prisma), now);
  return buildCrossoverWorkbook(await loadCrossoverRows(prisma), now);
}
