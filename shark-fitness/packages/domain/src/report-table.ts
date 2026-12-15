import { toCsv } from './csv.js';

/* ============================================================================
   The report table model (S10): one shape every exportable report produces,
   and the one CSV and XLSX writers read.

   A report builds `{ title, columns: [{ key, label, type }], rows }` once.
   The CSV uses each column's `key` as its header and writes values raw (money
   in minor units, rates in basis points), exactly as the CSV export did before
   S10, so a file someone already imports keeps its columns. The XLSX writer
   (`@shark/domain/xlsx`, server only) uses `label` as the header and the type
   to write real numbers, money in major units, percentages and dates.

   A new report plugs in by returning a ReportTable; nothing else changes.
   ========================================================================= */

export type ReportColumnType =
  /** Free text. Never a formula, in either format. */
  | 'text'
  /** A whole number (counts). */
  | 'integer'
  /** Minor units (paise). CSV: the integer; XLSX: major units with two decimals. */
  | 'money'
  /** Basis points. CSV: the integer; XLSX: a percentage. */
  | 'basis_points'
  /** YYYY-MM-DD. CSV: the text; XLSX: a date. */
  | 'date'
  /** YYYY-MM, as text in both. */
  | 'month';

export interface ReportColumn {
  /** Stable machine name: the CSV header and the row's property. */
  key: string;
  /** What a person reads: the XLSX header. */
  label: string;
  type: ReportColumnType;
}

/** Null is an empty cell: a withheld or absent figure, never a zero. */
export type ReportCell = string | number | null;

export interface ReportTable {
  /** The sheet name in XLSX (cut to 31 characters). */
  title: string;
  columns: ReportColumn[];
  rows: Array<Record<string, ReportCell>>;
  /** ISO currency of every money column, when the report has one. */
  currency?: string | null;
  /** Lines for the XLSX "About" sheet: the period, the scope, what is withheld. */
  notes?: string[];
}

/** The most rows one export may carry, in either format. A wider question is narrowed, not truncated. */
export const REPORT_EXPORT_MAX_ROWS = 100_000;

export class ReportTableError extends Error {
  constructor(
    readonly code: 'too_many_rows' | 'bad_cell' | 'bad_columns',
    message: string,
  ) {
    super(message);
    this.name = 'ReportTableError';
  }
}

/**
 * Refuses a table the writers cannot represent honestly: duplicate keys, a
 * number where text belongs or the reverse, a fraction in a minor-unit column,
 * or more rows than an export may carry.
 */
export function checkReportTable(table: ReportTable, maxRows = REPORT_EXPORT_MAX_ROWS): void {
  if (table.columns.length === 0) throw new ReportTableError('bad_columns', 'A report table needs at least one column.');
  const keys = new Set<string>();
  for (const column of table.columns) {
    if (keys.has(column.key)) throw new ReportTableError('bad_columns', `Column ${column.key} appears twice.`);
    keys.add(column.key);
  }
  if (table.rows.length > maxRows) {
    throw new ReportTableError('too_many_rows', `This export would have ${table.rows.length} rows; the most is ${maxRows}. Narrow the period or the branches.`);
  }
  for (const row of table.rows) {
    for (const column of table.columns) {
      const value = row[column.key];
      if (value === null || value === undefined) continue;
      const numeric = column.type === 'integer' || column.type === 'money' || column.type === 'basis_points';
      if (numeric) {
        if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
          throw new ReportTableError('bad_cell', `Column ${column.key} holds a whole number; got ${String(value)}.`);
        }
      } else if (typeof value !== 'string') {
        throw new ReportTableError('bad_cell', `Column ${column.key} holds text; got ${String(value)}.`);
      } else if (column.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new ReportTableError('bad_cell', `Column ${column.key} holds a YYYY-MM-DD date; got ${value}.`);
      } else if (column.type === 'month' && !/^\d{4}-\d{2}$/.test(value)) {
        throw new ReportTableError('bad_cell', `Column ${column.key} holds a YYYY-MM month; got ${value}.`);
      }
    }
  }
}

/** The CSV of a report table: keys as headers, raw values, through the one safe CSV writer. */
export function reportTableToCsv(table: ReportTable, maxRows = REPORT_EXPORT_MAX_ROWS): string {
  checkReportTable(table, maxRows);
  return toCsv(
    table.columns.map((column) => column.key),
    table.rows.map((row) => table.columns.map((column) => row[column.key] ?? null)),
  );
}
