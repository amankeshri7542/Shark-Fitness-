import { toCsv, type ToCsvOptions } from './csv.js';

/* ============================================================================
   The report table model (S10): one shape every exportable report produces,
   and the one CSV and XLSX writers read. Analytics, royalty, settlement and
   the five pre-S10 reports all go out through it.

   A report builds `{ title, columns: [{ key, label, type }], rows, currency,
   notes }` once. The CSV uses each column's `key` as its header and writes
   values raw (money in minor units, rates in basis points), exactly as the
   CSV exports did before S10, so a file someone already imports keeps its
   columns. The XLSX writer (`@shark/domain/xlsx`, server only) uses `label`
   as the header and the type to write real numbers, money in major units,
   percentages and dates.

   Cells are already final values: integers, minor-unit money as an integer,
   basis points as an integer, calendar dates as `YYYY-MM-DD`, months as
   `YYYY-MM`, text, or null for a figure that is absent or withheld (never 0
   in its place). A writer must not round, convert or re-total anything.

   A new report plugs in by returning a ReportTable; nothing else changes.
   ========================================================================= */

export type ReportColumnType =
  /** Free text (names, labels). Never a formula, in either format. */
  | 'text'
  /** A whole number (counts). */
  | 'integer'
  /** Minor units (paise) of the table's `currency`. CSV: the integer; XLSX: major units with two decimals. */
  | 'money'
  /** Basis points, 10 000 = 100 %. CSV: the integer; XLSX: a percentage. */
  | 'basis_points'
  /** YYYY-MM-DD in the report's time zone. CSV: the text; XLSX: a date. */
  | 'date'
  /** YYYY-MM, as text in both. */
  | 'month';

export interface ReportColumn {
  /** Stable machine name, snake_case: the CSV header and the row's property. */
  key: string;
  /** What a person reads (English): the XLSX header. */
  label: string;
  type: ReportColumnType;
}

/** Null is an empty cell: a withheld or absent figure, never a zero. */
export type ReportCell = string | number | null;

export interface ReportTable {
  /** What the table is, e.g. "Revenue by branch"; the sheet name in XLSX (cut to 31 characters). */
  title: string;
  columns: ReportColumn[];
  /** One record per row with a cell for every column key, and nothing else. */
  rows: Array<Record<string, ReportCell>>;
  /** ISO 4217 code of every money column. Required when the table has one. */
  currency?: string | null;
  /** Plain sentences a reader needs (period, scope, definitions, what is withheld): the XLSX "About" sheet. */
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

const SNAKE_CASE = /^[a-z][a-z0-9_]*$/;
const hasCell = (row: Record<string, ReportCell>, key: string) => Object.prototype.hasOwnProperty.call(row, key);

/**
 * Refuses a table the writers cannot represent honestly: no columns, a key
 * that is not snake_case or appears twice, money columns without a currency,
 * more rows than an export may carry, a row with a cell missing or a cell for
 * no column, a number where text belongs or the reverse, a fraction in a
 * whole-number column, or a date or month in another format.
 */
export function checkReportTable(table: ReportTable, maxRows = REPORT_EXPORT_MAX_ROWS): void {
  if (table.columns.length === 0) throw new ReportTableError('bad_columns', 'A report table needs at least one column.');
  const keys = new Set<string>();
  for (const column of table.columns) {
    if (!SNAKE_CASE.test(column.key)) throw new ReportTableError('bad_columns', `Column key "${column.key}" is not snake_case.`);
    if (keys.has(column.key)) throw new ReportTableError('bad_columns', `Column ${column.key} appears twice.`);
    keys.add(column.key);
  }
  if (table.columns.some((column) => column.type === 'money') && !table.currency) {
    throw new ReportTableError('bad_columns', `"${table.title}" has money columns and no currency.`);
  }
  if (table.rows.length > maxRows) {
    throw new ReportTableError('too_many_rows', `This export would have ${table.rows.length} rows; the most is ${maxRows}. Narrow the period or the branches.`);
  }
  table.rows.forEach((row, index) => {
    for (const key of Object.keys(row)) {
      if (!keys.has(key)) throw new ReportTableError('bad_cell', `Row ${index + 1} of "${table.title}" has a cell for ${key}, which is not a column.`);
    }
    for (const column of table.columns) {
      if (!hasCell(row, column.key)) {
        throw new ReportTableError('bad_cell', `Row ${index + 1} of "${table.title}" has no cell for column ${column.key}.`);
      }
      const value = row[column.key];
      if (value === null) continue;
      const numeric = column.type === 'integer' || column.type === 'money' || column.type === 'basis_points';
      if (numeric) {
        if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
          throw new ReportTableError('bad_cell', `Row ${index + 1}, column ${column.key} holds a whole number; got ${String(value)}.`);
        }
      } else if (typeof value !== 'string') {
        throw new ReportTableError('bad_cell', `Row ${index + 1}, column ${column.key} holds text; got ${String(value)}.`);
      } else if (column.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new ReportTableError('bad_cell', `Row ${index + 1}, column ${column.key} holds a YYYY-MM-DD date; got ${value}.`);
      } else if (column.type === 'month' && !/^\d{4}-\d{2}$/.test(value)) {
        throw new ReportTableError('bad_cell', `Row ${index + 1}, column ${column.key} holds a YYYY-MM month; got ${value}.`);
      }
    }
  });
}

/**
 * Rows from positional cells, in column order, for a report that lists its
 * figures that way (the analytics exports). A row with more or fewer cells
 * than there are columns is refused.
 */
export function reportRows(columns: readonly ReportColumn[], cells: ReadonlyArray<readonly ReportCell[]>): ReportTable['rows'] {
  return cells.map((row, index) => {
    if (row.length !== columns.length) {
      throw new ReportTableError('bad_cell', `Row ${index + 1} has ${row.length} cells for ${columns.length} columns.`);
    }
    // An undefined cell stays undefined, so checkReportTable refuses it rather than calling it empty.
    return Object.fromEntries(columns.map((column, at) => [column.key, row[at] as ReportCell]));
  });
}

/** The CSV of a report table: keys as headers, raw values in column order, through the one safe CSV writer. */
export function reportTableToCsv(table: ReportTable, maxRows = REPORT_EXPORT_MAX_ROWS, options: ToCsvOptions = {}): string {
  checkReportTable(table, maxRows);
  return toCsv(
    table.columns.map((column) => column.key),
    table.rows.map((row) => table.columns.map((column) => row[column.key] ?? null)),
    options,
  );
}
