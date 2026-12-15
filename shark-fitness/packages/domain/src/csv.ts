/* ============================================================================
   CSV: the one writer and the one reader (S09).

   Every CSV the product writes goes through `csvField`/`toCsv`, and every CSV
   it reads goes through `CsvReader`/`parseCsv`. Before S09 there were three
   writers (reports, the member bulk export and the console's row-results
   download) with three different ideas of what a dangerous cell is; the bulk
   export let phone-shaped values such as `+1-1` or `-2-3` through untouched,
   and a spreadsheet evaluates those as arithmetic.

   Formula injection. A spreadsheet treats a cell whose first character is
   `=`, `+`, `-` or `@` as a formula, and some also do when that character
   follows leading spaces, or when the cell starts with a tab, CR or LF. The
   full-width forms (`＝＋－＠`) and the Unicode minus are converted to their
   ASCII forms by some spreadsheet input methods, so they are treated the same.
   Such a cell is written with a leading apostrophe, which every spreadsheet
   shows as text. Phone numbers are not exempt: `+91 98450 12345` opened as a
   formula is `#NULL!` in Excel anyway, and a "phone-like" exemption is exactly
   what let `+1-1` through.

   Round trip. The reader takes the apostrophe off again when, and only when,
   what follows it is itself formula-like (`restoreCsvField`), so a file this
   product exported imports back to the same values: `'+91 98450 12345`
   becomes `+91 98450 12345`, and `'Brien` stays as typed.
   ========================================================================= */

/** Characters that start a formula in at least one spreadsheet. */
const FORMULA_START = new Set(['=', '+', '-', '@', '＝', '＋', '－', '＠', '−']);
/** Leading characters a spreadsheet may skip before reading the first one: whitespace, no-break space, zero-width characters and the byte-order mark (an alternation, not a class, so the zero-width joiner stays a character of its own). */
const SKIPPED_LEADING = /^(?:\s|\u00a0|\u200b|\u200c|\u200d|\u2060|\ufeff)*/u;

/** True when a spreadsheet could read this text as a formula. */
export function isFormulaLike(text: string): boolean {
  if (text.length === 0) return false;
  const first = text[0]!;
  if (first === '\t' || first === '\r' || first === '\n') return true;
  const rest = text.replace(SKIPPED_LEADING, '');
  return rest.length > 0 && FORMULA_START.has(rest[0]!);
}

/**
 * Whether a cell needs the guard apostrophe: it is formula-like, or it is
 * apostrophes followed by something formula-like (so that a value someone
 * really typed as `'=x` survives a round trip instead of losing its quote).
 */
function needsGuard(text: string): boolean {
  let i = 0;
  while (text[i] === "'") i += 1;
  return isFormulaLike(text.slice(i));
}

/** The text a cell should hold so a spreadsheet shows it and never runs it. */
export function neutralizeFormula(text: string): string {
  return needsGuard(text) ? `'${text}` : text;
}

/** Undoes `neutralizeFormula` for a value read back from a CSV. */
export function restoreCsvField(text: string): string {
  return text.startsWith("'") && needsGuard(text.slice(1)) ? text.slice(1) : text;
}

export interface CsvFieldOptions {
  /** `needed` (default) quotes only fields that must be quoted; `always` quotes every field. */
  quote?: 'needed' | 'always';
}

/**
 * One CSV field.
 *
 * Quoted whenever it holds a comma, a quote, a CR or an LF, with quotes
 * doubled. A member called `Rao, Priya` and a cancellation reason with a line
 * break in it are both ordinary, and either one silently shifts every later
 * column of that row if this is skipped. Formula-like text is neutralized
 * first (see the file comment).
 */
export function csvField(value: unknown, options: CsvFieldOptions = {}): string {
  if (value === null || value === undefined) return options.quote === 'always' ? '""' : '';
  // A finite number cannot carry a formula: `-500` stays a number a spreadsheet can add up.
  if (typeof value === 'number' && Number.isFinite(value) && options.quote !== 'always') return String(value);
  const text = neutralizeFormula(String(value));
  if (options.quote === 'always' || /[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export interface ToCsvOptions {
  /** Start with a UTF-8 byte order mark, so Excel reads accented and Indic names correctly. */
  bom?: boolean;
  /** Line ending. LF by default; CRLF for files meant for Excel users. */
  eol?: '\n' | '\r\n';
  quote?: CsvFieldOptions['quote'];
}

/** A CSV document with a header row. Rows are already ordered by the caller. */
export function toCsv(headers: string[], rows: Array<Array<unknown>>, options: ToCsvOptions = {}): string {
  const eol = options.eol ?? '\n';
  const field = (value: unknown) => csvField(value, { quote: options.quote });
  const lines = [headers.map(field).join(',')];
  for (const row of rows) lines.push(row.map(field).join(','));
  // Trailing newline: POSIX tools treat a file without one as truncated.
  return `${options.bom ? '﻿' : ''}${lines.join(eol)}${eol}`;
}

/* ---------------------------------------------------------------------------
   Reading
   ------------------------------------------------------------------------- */

export interface CsvLimits {
  /** Bytes of UTF-8 text, counted as it arrives. */
  maxBytes: number;
  /** Rows including the header. */
  maxRows: number;
  maxColumns: number;
  /** Characters in one field. */
  maxFieldLength: number;
}

export type CsvErrorCode =
  | 'too_large'
  | 'too_many_rows'
  | 'too_many_columns'
  | 'field_too_long'
  | 'bad_quoting'
  | 'unterminated_quote'
  | 'binary'
  | 'empty';

/** A CSV the reader refused, with a stable code for the caller to word. */
export class CsvError extends Error {
  constructor(
    readonly code: CsvErrorCode,
    message: string,
    /** The 1-based line the reader was on, where it knows. */
    readonly line: number | null = null,
  ) {
    super(message);
    this.name = 'CsvError';
  }
}

/**
 * An RFC 4180 reader that takes its input in pieces (`push`) and stops at the
 * first limit it passes, so a file is never held twice and a hostile one
 * costs no more than the limits allow. Quoted fields may hold commas, quotes
 * (doubled) and line breaks; CRLF, LF and a lone CR all end a row; a leading
 * UTF-8 byte order mark is dropped. Text after a closing quote, or a quote in
 * the middle of an unquoted field, is refused rather than guessed at.
 */
export class CsvReader {
  private readonly rows: string[][] = [];
  private row: string[] = [];
  private cell = '';
  private quoted = false;
  private closed = false;
  private pendingCr = false;
  private pendingQuote = false;
  private started = false;
  private bytes = 0;
  private line = 1;
  private finished = false;

  constructor(private readonly limits: CsvLimits) {}

  push(chunk: string): void {
    if (this.finished) throw new Error('CsvReader: push after end');
    this.bytes += utf8Length(chunk);
    if (this.bytes > this.limits.maxBytes) throw new CsvError('too_large', `The file is larger than ${this.limits.maxBytes} bytes.`);
    for (let i = 0; i < chunk.length; i += 1) {
      const char = chunk[i]!;
      if (!this.started) {
        this.started = true;
        if (char === '﻿') continue;
      }
      if (char === '\u0000') throw new CsvError('binary', 'The file holds a NUL character: it is not a text CSV.', this.line);
      if (this.pendingCr) {
        this.pendingCr = false;
        if (char === '\n') continue;
      }
      if (this.pendingQuote) {
        // A quote inside a quoted field: doubled is a literal quote, anything else closes the field.
        this.pendingQuote = false;
        if (char === '"') {
          this.append('"');
          continue;
        }
        this.quoted = false;
        this.closed = true;
      }
      if (this.quoted) {
        if (char === '"') this.pendingQuote = true;
        else {
          if (char === '\n') this.line += 1;
          this.append(char);
        }
        continue;
      }
      if (char === ',') this.finishCell();
      else if (char === '\r' || char === '\n') {
        if (char === '\r') this.pendingCr = true;
        this.finishRow();
        this.line += 1;
      } else if (char === '"' && this.cell === '' && !this.closed) this.quoted = true;
      else {
        if (this.closed || char === '"') throw new CsvError('bad_quoting', 'Malformed quoting: a quote may only wrap a whole field.', this.line);
        this.append(char);
      }
    }
  }

  /** Finishes the file and answers its rows, header first. */
  end(): string[][] {
    if (this.finished) return this.rows;
    this.finished = true;
    if (this.pendingQuote) {
      this.pendingQuote = false;
      this.quoted = false;
      this.closed = true;
    }
    if (this.quoted) throw new CsvError('unterminated_quote', 'The file ends inside a quoted field.', this.line);
    if (this.cell !== '' || this.row.length > 0 || this.closed) this.finishRow();
    // A blank last line is the trailing newline, not a row.
    if (this.rows.length === 0) throw new CsvError('empty', 'The file is empty.');
    return this.rows;
  }

  private append(char: string): void {
    this.cell += char;
    if (this.cell.length > this.limits.maxFieldLength) {
      throw new CsvError('field_too_long', `A field is longer than ${this.limits.maxFieldLength} characters.`, this.line);
    }
  }

  private finishCell(): void {
    this.row.push(this.cell);
    this.cell = '';
    this.closed = false;
    if (this.row.length > this.limits.maxColumns) {
      throw new CsvError('too_many_columns', `A row has more than ${this.limits.maxColumns} columns.`, this.line);
    }
  }

  private finishRow(): void {
    this.finishCell();
    // An empty line between rows (a lone CR/LF) is one empty field: keep it, the caller skips it.
    this.rows.push(this.row);
    this.row = [];
    if (this.rows.length > this.limits.maxRows) {
      throw new CsvError('too_many_rows', `The file has more than ${this.limits.maxRows - 1} data rows.`, this.line);
    }
  }
}

/** Reads a whole CSV text at once. Throws `CsvError`. */
export function parseCsv(text: string, limits: CsvLimits): string[][] {
  const reader = new CsvReader(limits);
  reader.push(text);
  return reader.end();
}

/** Bytes this text takes as UTF-8, without allocating it. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

export type CsvDecodeResult = { ok: true; text: string } | { ok: false; reason: 'not_utf8' | 'utf16' };

/**
 * Bytes of a chosen file to text. UTF-8, with or without a byte order mark,
 * is the only encoding accepted: a file saved as UTF-16 ("Unicode text") or a
 * legacy code page is refused with a reason, never decoded into mojibake that
 * then imports as someone's name.
 */
export function decodeCsvBytes(bytes: Uint8Array): CsvDecodeResult {
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
    return { ok: false, reason: 'utf16' };
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { ok: true, text: text.startsWith('﻿') ? text.slice(1) : text };
  } catch {
    return { ok: false, reason: 'not_utf8' };
  }
}
