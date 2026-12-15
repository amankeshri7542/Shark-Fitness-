/* ============================================================================
   The report table model (S10).

   Every report that can leave the building is first turned into one of these:
   a list of typed columns and rows of plain cells. A file format is then only
   a serialiser of the table. CSV is `tableToCsv` here (through the one safe
   CSV writer, `csv.ts`); an XLSX writer takes the same table and uses `kind`
   to pick a cell type and number format, so no report has to know which
   format it is going out in.

   Cells are already final values: integers, minor-unit money as an integer,
   basis points as an integer, calendar dates as `YYYY-MM-DD`, text, or null
   for a figure that is absent or withheld (never 0 in its place). A writer
   must not round, convert or re-total anything.
   ========================================================================= */

import { toCsv, type ToCsvOptions } from './csv.js';

/**
 * What a column holds, so a writer can format it without guessing.
 *
 * - `text`: free text (names, labels). Formula-like text is neutralised by the CSV writer.
 * - `integer`: a count.
 * - `money_minor`: an amount in minor units (paise) of the table's `currency`.
 * - `basis_points`: a rate, 10 000 = 100 %.
 * - `date`: a calendar date `YYYY-MM-DD` in the report's time zone.
 * - `month`: a calendar month `YYYY-MM`.
 */
export type ReportColumnKind = 'text' | 'integer' | 'money_minor' | 'basis_points' | 'date' | 'month';

export interface ReportColumn {
  /** Machine name, snake_case. The CSV header row uses it. */
  key: string;
  /** Human heading (English), for formats that show headings. */
  label: string;
  kind: ReportColumnKind;
}

export type ReportCell = string | number | null;

export interface ReportTable {
  /** What the table is, e.g. "Revenue by branch". */
  title: string;
  columns: ReportColumn[];
  rows: ReportCell[][];
  /** ISO 4217 code for every `money_minor` column; null when the table has none. */
  currency: string | null;
  /** Plain sentences a reader needs (scope, definitions), for formats with room for them. */
  notes: string[];
}

/** Throws when a row does not match the columns, or a cell does not match its column's kind. */
export function assertReportTable(table: ReportTable): void {
  const width = table.columns.length;
  const keys = new Set<string>();
  for (const column of table.columns) {
    if (!/^[a-z][a-z0-9_]*$/.test(column.key)) throw new Error(`Column key "${column.key}" is not snake_case.`);
    if (keys.has(column.key)) throw new Error(`Column key "${column.key}" is repeated.`);
    keys.add(column.key);
  }
  if (table.columns.some((c) => c.kind === 'money_minor') && !table.currency) {
    throw new Error(`"${table.title}" has money columns and no currency.`);
  }
  table.rows.forEach((row, index) => {
    if (row.length !== width) throw new Error(`Row ${index + 1} of "${table.title}" has ${row.length} cells for ${width} columns.`);
    row.forEach((cell, at) => {
      if (cell === null) return;
      const kind = table.columns[at]!.kind;
      const numeric = kind === 'integer' || kind === 'money_minor' || kind === 'basis_points';
      if (numeric && !(typeof cell === 'number' && Number.isInteger(cell))) {
        throw new Error(`Row ${index + 1}, column ${table.columns[at]!.key}: expected a whole number.`);
      }
      if (kind === 'date' && !(typeof cell === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(cell))) {
        throw new Error(`Row ${index + 1}, column ${table.columns[at]!.key}: expected a date.`);
      }
      if (kind === 'month' && !(typeof cell === 'string' && /^\d{4}-\d{2}$/.test(cell))) {
        throw new Error(`Row ${index + 1}, column ${table.columns[at]!.key}: expected a month.`);
      }
    });
  });
}

/** The table as CSV: a header row of column keys, then the rows, through the safe writer. */
export function tableToCsv(table: ReportTable, options: ToCsvOptions = {}): string {
  assertReportTable(table);
  return toCsv(
    table.columns.map((column) => column.key),
    table.rows,
    options,
  );
}
