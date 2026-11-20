// Phase 48/67/69: Investigations Excel export (eapp_cycles → one sheet, two tables; Total Days = live formulas).
// Phase 69: Upgrade Investigations table removed by owner order; 'upgrade' cycles are excluded from the query.
// Pure builder shared by the API route and any offline report script.
import ExcelJS from 'exceljs';
import type { PrismaClient } from '@prisma/client';

export const INTERIM_GRANTED_LABEL = 'Interim eligibility granted.';

export type CycleRow = {
  candidateId: number;
  name: string;            // "Last, First"
  contract: string | null;
  initiated: Date | null;
  approved: Date | null;
  interim: Date | null;    // Initial only (clearanceMilestones JSON, record-only)
  final: Date | null;      // CV: EQIP Complete; Initial: Final Eligibility Granted
};

export type CycleExportData = {
  cv: CycleRow[];
  initial: CycleRow[];
};

function utcDay(d: Date | null | undefined): Date | null {
  if (!d) return null;
  const t = d.getTime();
  if (Number.isNaN(t)) return null;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function normalizeLabel(s: unknown): string {
  return String(s ?? '').trim().replace(/\.+$/, '').toLowerCase();
}

// Earliest dated "Interim eligibility granted." entry from clearanceMilestones JSON.
export function interimGrantedFromJson(json: unknown): Date | null {
  if (!Array.isArray(json)) return null;
  const want = normalizeLabel(INTERIM_GRANTED_LABEL);
  let best: Date | null = null;
  for (const m of json) {
    if (!m || typeof m !== 'object') continue;
    const { label, date } = m as { label?: unknown; date?: unknown };
    if (normalizeLabel(label) !== want) continue;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(date)) continue;
    const d = new Date(`${date.slice(0, 10)}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime())) continue;
    if (!best || d < best) best = d;
  }
  return best;
}

export function formatName(lastName: string | null, firstName: string | null): string {
  const last = (lastName ?? '').trim();
  const first = (firstName ?? '').trim();
  if (last && first) return `${last}, ${first}`;
  return last || first;
}

type EventSel = { eventDate: Date; deletedAt: Date | null } | null;

function liveDate(ev: EventSel): Date | null {
  if (!ev || ev.deletedAt) return null;
  return utcDay(ev.eventDate);
}

export async function loadCycleExportData(prisma: PrismaClient): Promise<CycleExportData> {
  const cycles = await prisma.eappCycle.findMany({
    where: {
      variant: { in: ['continuous_vetting', 'initial'] }, // Phase 69: upgrade cycles never exported
      state: { notIn: ['voided', 'superseded'] },
      candidate: { deletedAt: null },
    },
    include: {
      candidate: { select: { id: true, firstName: true, lastName: true, contractName: true, clearanceMilestones: true } },
      initiatedEvent: { select: { eventDate: true, deletedAt: true } },
      approvedEvent: { select: { eventDate: true, deletedAt: true } },
      finalEvent: { select: { eventDate: true, deletedAt: true } },
    },
  });

  const out: CycleExportData = { cv: [], initial: [] };
  for (const c of cycles) {
    const initiated = liveDate(c.initiatedEvent);
    const approved = liveDate(c.approvedEvent);
    const final = liveDate(c.finalEvent);
    const isCv = c.variant === 'continuous_vetting';
    const row: CycleRow = {
      candidateId: c.candidate.id,
      name: formatName(c.candidate.lastName, c.candidate.firstName),
      contract: isCv ? null : (c.candidate.contractName ?? null),
      initiated,
      approved,
      interim: isCv ? null : interimGrantedFromJson(c.candidate.clearanceMilestones),
      final,
    };
    if (isCv) out.cv.push(row);
    else out.initial.push(row);
  }
  const byName = (a: CycleRow, b: CycleRow) =>
    a.name.localeCompare(b.name, 'en-US', { sensitivity: 'base' }) || a.candidateId - b.candidateId;
  out.cv.sort(byName);
  out.initial.sort(byName);
  return out;
}

// Phase 67: template-match rebuild. One sheet named for the current UTC calendar year,
// two Excel Table objects (CVUpdates A2:E | InitialInvestigations G2:M) — Phase 69 removed UpgradeInvestigations O2:U,
// live Total Days formulas, conditional fills, pre-formatted blank rows for manual entry.
const DATE_FMT = 'm/d/yyyy';
const MIN_LAST_ROW = 300;
const BLANK_ROW_PAD = 50;
const FONT: Partial<ExcelJS.Font> = { name: 'Calibri', size: 11 };
const FONT_BOLD: Partial<ExcelJS.Font> = { ...FONT, bold: true };
const THIN: Partial<ExcelJS.Border> = { style: 'thin', color: { argb: 'FF000000' } };
const BORDER_ALL: Partial<ExcelJS.Borders> = { top: THIN, left: THIN, bottom: THIN, right: THIN };
const SPACER_WIDTH = 8.43;

type ColSpec = { header: string; width: number; kind: 'text' | 'date' | 'days' };

const CV_COLS: ColSpec[] = [
  { header: 'Name', width: 26, kind: 'text' },
  { header: 'EQIP Initiated', width: 15, kind: 'date' },
  { header: 'EQIP Approved', width: 13.5, kind: 'date' },
  { header: 'EQIP Complete', width: 16.5, kind: 'date' },
  { header: 'Total Days', width: 12, kind: 'days' },
];
const FULL_COLS: ColSpec[] = [
  { header: 'Name', width: 32.5, kind: 'text' },
  { header: 'Contract', width: 10.5, kind: 'text' },
  { header: 'EQIP Initiated', width: 15, kind: 'date' },
  { header: 'EQIP Approved', width: 16.5, kind: 'date' },
  { header: 'Interim Granted', width: 17.5, kind: 'date' },
  { header: 'Final Eligibility Granted', width: 24, kind: 'date' },
  { header: 'Total Days', width: 12, kind: 'days' },
];

type TableSpec = {
  title: string;
  displayName: string;
  startCol: number; // 1-based
  cols: ColSpec[];
  rows: CycleRow[];
  cells: (r: CycleRow) => (string | Date | null)[]; // excludes Total Days (formula)
  centered: boolean; // left table: every cell centered; right tables: text left / dates+days right
  // Total Days formula operands: [end, start] as 0-based column offsets within the table
  totalFrom: number;
  totalTo: number;
};

function colLetter(n: number): string {
  let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

export function exportSheetName(now = new Date()): string {
  return String(now.getUTCFullYear());
}

export function exportLastRow(maxRows: number): number {
  return Math.max(MIN_LAST_ROW, maxRows + BLANK_ROW_PAD);
}

export async function buildCycleWorkbook(data: CycleExportData, now = new Date()): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ClearTrack';
  wb.created = now;
  wb.calcProperties = { fullCalcOnLoad: true }; // Phase 76
  const ws = wb.addWorksheet(exportSheetName(now));

  const fullCells = (r: CycleRow) => [r.name, r.contract, r.initiated, r.approved, r.interim, r.final];
  const tables: TableSpec[] = [
    {
      title: 'CV Updates', displayName: 'CVUpdates', startCol: 1, cols: CV_COLS, rows: data.cv,
      cells: (r) => [r.name, r.initiated, r.approved, r.final],
      centered: true, totalFrom: 1, totalTo: 3, // E = D - B
    },
    {
      title: 'Initial Investigations', displayName: 'InitialInvestigations', startCol: 7, cols: FULL_COLS, rows: data.initial,
      cells: fullCells, centered: false, totalFrom: 2, totalTo: 5, // M = L - I
    },
  ];

  const lastRow = exportLastRow(Math.max(data.cv.length, data.initial.length));

  // Spacer column F: width only, never touched otherwise. (Spacer N removed with the Upgrade table, Phase 69.)
  ws.getColumn(6).width = SPACER_WIDTH;

  for (const t of tables) {
    const first = t.startCol;
    const last = t.startCol + t.cols.length - 1;
    const L = (i: number) => colLetter(first + i);
    const nameCol = L(0);
    const totalCol = L(t.cols.length - 1);
    const fromCol = L(t.totalFrom);
    const toCol = L(t.totalTo);

    t.cols.forEach((c, i) => { ws.getColumn(first + i).width = c.width; });

    // Row 1: merged title.
    ws.mergeCells(1, first, 1, last);
    const title = ws.getCell(1, first);
    title.value = t.title;
    title.font = FONT_BOLD;
    title.alignment = { horizontal: 'center', vertical: 'middle' };
    for (let c = first; c <= last; c++) ws.getCell(1, c).border = BORDER_ALL;

    // Rows 2..lastRow as an Excel Table (header row 2, data rows 3..lastRow).
    const tableRows: (string | Date | null | { formula: string; result: number | string })[][] = [];
    for (let r = 3; r <= lastRow; r++) {
      const src = t.rows[r - 3];
      const vals: (string | Date | null)[] = src ? t.cells(src) : t.cols.slice(0, -1).map(() => null);
      // Phase 76: cached result — to − from in days when name and both dates exist, else '' (mirrors the guard).
      const from = vals[t.totalFrom];
      const to = vals[t.totalTo];
      const name = vals[0];
      const result: number | '' =
        name !== null && name !== '' && from instanceof Date && to instanceof Date
          ? (to.getTime() - from.getTime()) / 86400000
          : '';
      tableRows.push([...vals, { formula: `IF(OR(${nameCol}${r}="",${fromCol}${r}="",${toCol}${r}=""),"",${toCol}${r}-${fromCol}${r})`, result }]);
    }
    ws.addTable({
      name: t.displayName,
      displayName: t.displayName,
      ref: `${nameCol}2`,
      headerRow: true,
      totalsRow: false,
      style: { theme: 'TableStyleMedium2', showRowStripes: true },
      columns: t.cols.map((c) => ({ name: c.header, filterButton: true })),
      rows: tableRows,
    });

    // Header row 2 styling.
    for (let i = 0; i < t.cols.length; i++) {
      const cell = ws.getCell(2, first + i);
      cell.font = FONT_BOLD;
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = BORDER_ALL;
    }

    // Data + blank rows styling.
    for (let r = 3; r <= lastRow; r++) {
      t.cols.forEach((c, i) => {
        const cell = ws.getCell(r, first + i);
        cell.font = FONT;
        cell.border = BORDER_ALL;
        if (c.kind === 'date') cell.numFmt = DATE_FMT;
        const horizontal = t.centered ? 'center' : c.kind === 'text' ? 'left' : 'right';
        cell.alignment = { horizontal, vertical: 'middle' };
      });
    }

    // Conditional formatting: gray on blank date cells (Approved..Final) in populated rows.
    const dateFirst = t.cols.findIndex((c) => c.kind === 'date') + 1; // skip EQIP Initiated
    const dateLast = t.cols.map((c) => c.kind).lastIndexOf('date');
    const gFirst = L(dateFirst);
    const gLast = L(dateLast);
    ws.addConditionalFormatting({
      ref: `${gFirst}3:${gLast}${lastRow}`,
      rules: [{
        type: 'expression', priority: 1,
        formulae: [`AND($${nameCol}3<>"",${gFirst}3="")`],
        style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FF808080' } } },
      }],
    });
    // Conditional formatting: black fill, #404040 font on negative Total Days.
    ws.addConditionalFormatting({
      ref: `${totalCol}3:${totalCol}${lastRow}`,
      rules: [{
        type: 'cellIs', priority: 2, operator: 'lessThan', formulae: ['0'],
        style: {
          fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FF000000' } },
          font: { color: { argb: 'FF404040' } },
        },
      }],
    });
  }

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}

// Phase 70: owner-renamed "EQIP Timeline"; fixed filename, no prefix, no date.
export function cycleExportFilename(): string {
  return 'EQIP Timeline.xlsx';
}
