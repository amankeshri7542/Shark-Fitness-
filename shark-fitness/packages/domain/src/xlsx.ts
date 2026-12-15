import { checkReportTable, REPORT_EXPORT_MAX_ROWS, type ReportColumn, type ReportTable } from './report-table.js';

/* ============================================================================
   A minimal XLSX (Office Open XML spreadsheet) writer (S10). Server only:
   imported as `@shark/domain/xlsx`, never from the package index, so the
   console and the member app do not carry it.

   Why hand-written rather than a library: the product writes tables, nothing
   else (no formulas, charts, merged cells or reading), and the well-known
   libraries are either large for that (exceljs pulls in a zip stack and
   streams) or no longer published to npm with fixes (the SheetJS package on
   npm is years behind its own fixes). What a spreadsheet needs from us fits in
   one file that tests can read back byte for byte.

   What the file holds:
   - one ZIP (stored, or deflated when the caller passes `deflate`, which the
     API does with node:zlib), with fixed timestamps so the same table gives
     the same bytes;
   - [Content_Types].xml, _rels/.rels, xl/workbook.xml and its rels,
     xl/styles.xml, and one worksheet per sheet;
   - text as inline strings (`t="inlineStr"`), so no shared-strings table;
   - numbers as numbers: counts, money in major units with two decimals
     (written from integer paise as exact decimal text, never via a float
     division), basis points as a percentage, dates as Excel serial dates.

   Formula injection is impossible by construction: the writer never emits
   `<f>`, and a value is only ever an inline string or a number. A text cell
   that would look like a formula if someone retyped it (starts with = + - @,
   a tab, CR or LF, after any leading spaces) also gets the `quotePrefix`
   style, which is how Excel itself marks text typed with a leading apostrophe:
   it stays text when edited.
   ========================================================================= */

export interface XlsxSheet {
  table: ReportTable;
}

export interface XlsxOptions {
  /** The most data rows in one sheet. */
  maxRows?: number;
  /** Raw DEFLATE (no zlib header), e.g. node:zlib `deflateRawSync`. Without it entries are stored. */
  deflate?: (bytes: Uint8Array) => Uint8Array;
}

export const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** Excel's own limit on the characters in one cell. */
export const XLSX_CELL_MAX_CHARS = 32_767;

const FORMULA_LIKE = /^[\s\u00a0\u200b\ufeff]*[=+\-@\uff1d\uff0b\uff0d\uff20\u2212]|^[\t\r\n]/u;

/** Style indexes in styles.xml `cellXfs`. */
const STYLE = { plain: 0, header: 1, money: 2, percent: 3, date: 4, quoted: 5, integer: 6 } as const;

export function writeXlsx(sheets: readonly XlsxSheet[], options: XlsxOptions = {}): Uint8Array {
  if (sheets.length === 0) throw new Error('An XLSX workbook needs at least one sheet.');
  const maxRows = options.maxRows ?? REPORT_EXPORT_MAX_ROWS;
  for (const sheet of sheets) checkReportTable(sheet.table, maxRows);
  const names = sheetNames(sheets.map((sheet) => sheet.table.title));

  const files: Array<{ name: string; data: string }> = [
    { name: '[Content_Types].xml', data: contentTypes(sheets.length) },
    { name: '_rels/.rels', data: rootRels() },
    { name: 'xl/workbook.xml', data: workbook(names) },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRels(sheets.length) },
    { name: 'xl/styles.xml', data: styles() },
    ...sheets.map((sheet, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, data: worksheet(sheet.table) })),
  ];
  const encoder = new TextEncoder();
  return zip(files.map((file) => ({ name: file.name, data: encoder.encode(file.data) })), options.deflate);
}

/* ---------------------------------------------------------------------------
   Cells
   ------------------------------------------------------------------------- */

/** Text an XML 1.0 document may hold: no control characters but tab, LF and CR; no lone surrogates; no U+FFFE/U+FFFF. */
export function xmlSafe(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i]! + text[i + 1]!;
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    if (code === 0xfffe || code === 0xffff) continue;
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) continue;
    out += text[i]!;
  }
  return out;
}

export function escapeXml(text: string): string {
  return xmlSafe(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** Whether a spreadsheet could read this text as a formula if it were typed in. */
export function looksLikeFormula(text: string): boolean {
  return FORMULA_LIKE.test(text);
}

/** Integer minor units as exact decimal major units: -123456 → "-1234.56". */
export function minorToDecimal(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Basis points as an exact decimal fraction: 1250 → "0.125". */
export function bpToDecimal(bp: number): string {
  const sign = bp < 0 ? '-' : '';
  const abs = Math.abs(bp);
  const fraction = String(abs % 10_000).padStart(4, '0').replace(/0+$/, '');
  return `${sign}${Math.floor(abs / 10_000)}${fraction ? `.${fraction}` : ''}`;
}

/** Days since 1899-12-30, Excel's (1900 date system) serial for a YYYY-MM-DD day. */
export function excelSerialDate(isoDay: string): number {
  const [year, month, day] = isoDay.split('-').map(Number) as [number, number, number];
  return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86_400_000);
}

/** A1-style column letters: 0 → A, 25 → Z, 26 → AA. */
export function columnLetters(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function textCell(ref: string, value: string, style: number = STYLE.plain): string {
  const clipped = value.length > XLSX_CELL_MAX_CHARS ? value.slice(0, XLSX_CELL_MAX_CHARS) : value;
  const s = style === STYLE.plain && looksLikeFormula(clipped) ? STYLE.quoted : style;
  return `<c r="${ref}"${s ? ` s="${s}"` : ''} t="inlineStr"><is><t xml:space="preserve">${escapeXml(clipped)}</t></is></c>`;
}

function numberCell(ref: string, text: string, style: number): string {
  return `<c r="${ref}" s="${style}"><v>${text}</v></c>`;
}

function cell(ref: string, column: ReportColumn, value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  switch (column.type) {
    case 'integer':
      return numberCell(ref, String(value), STYLE.integer);
    case 'money':
      return numberCell(ref, minorToDecimal(value as number), STYLE.money);
    case 'basis_points':
      return numberCell(ref, bpToDecimal(value as number), STYLE.percent);
    case 'date':
      return numberCell(ref, String(excelSerialDate(value as string)), STYLE.date);
    case 'month':
    case 'text':
      return textCell(ref, String(value));
  }
}

/* ---------------------------------------------------------------------------
   Parts
   ------------------------------------------------------------------------- */

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function worksheet(table: ReportTable): string {
  const lastColumn = columnLetters(table.columns.length - 1);
  const lastRow = table.rows.length + 1;
  const widths = table.columns.map((column) => {
    let longest = column.label.length;
    for (const row of table.rows.slice(0, 500)) {
      const value = row[column.key];
      if (value === null || value === undefined) continue;
      const shown = column.type === 'money' ? minorToDecimal(value as number).length + 3 : String(value).length;
      longest = Math.max(longest, shown);
    }
    return Math.min(60, Math.max(8, longest + 2));
  });
  const parts: string[] = [
    XML_HEAD,
    `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">`,
    `<dimension ref="A1:${lastColumn}${lastRow}"/>`,
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>',
    '<sheetFormatPr defaultRowHeight="15"/>',
    `<cols>${widths.map((width, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`).join('')}</cols>`,
    '<sheetData>',
    `<row r="1">${table.columns.map((column, i) => textCell(`${columnLetters(i)}1`, column.label, STYLE.header)).join('')}</row>`,
  ];
  table.rows.forEach((row, r) => {
    const rowNumber = r + 2;
    parts.push(`<row r="${rowNumber}">${table.columns.map((column, i) => cell(`${columnLetters(i)}${rowNumber}`, column, row[column.key])).join('')}</row>`);
  });
  parts.push('</sheetData></worksheet>');
  return parts.join('');
}

function contentTypes(sheetCount: number): string {
  const sheets = Array.from(
    { length: sheetCount },
    (_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
  ).join('');
  return (
    XML_HEAD +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    sheets +
    '</Types>'
  );
}

function rootRels(): string {
  return (
    XML_HEAD +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>'
  );
}

function workbook(names: string[]): string {
  return (
    XML_HEAD +
    `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><sheets>` +
    names.map((name, i) => `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
    '</sheets></workbook>'
  );
}

function workbookRels(sheetCount: number): string {
  const sheets = Array.from(
    { length: sheetCount },
    (_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
  ).join('');
  return (
    XML_HEAD +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    sheets +
    `<Relationship Id="rId${sheetCount + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    '</Relationships>'
  );
}

function styles(): string {
  // cellXfs order is STYLE: plain, header (bold), money (#,##0.00), percent (0.00%), date (yyyy-mm-dd), quoted text, integer (#,##0).
  return (
    XML_HEAD +
    `<styleSheet xmlns="${NS_MAIN}">` +
    '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>' +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="7">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
    '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" quotePrefix="1"/>' +
    '<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>'
  );
}

/** Sheet names: at most 31 characters, none of `[]:*?/\`, not blank, unique (case-insensitive). */
export function sheetNames(titles: readonly string[]): string[] {
  const used = new Set<string>();
  return titles.map((title, index) => {
    let base = xmlSafe(title).replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31) || `Sheet${index + 1}`;
    let name = base;
    let n = 2;
    while (used.has(name.toLowerCase())) {
      const suffix = ` (${n})`;
      base = base.slice(0, 31 - suffix.length);
      name = `${base}${suffix}`;
      n += 1;
    }
    used.add(name.toLowerCase());
    return name;
  });
}

/* ---------------------------------------------------------------------------
   ZIP
   ------------------------------------------------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** 1980-01-01 00:00, the earliest DOS date: every entry gets it, so equal tables give equal files. */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

function zip(entries: Array<{ name: string; data: Uint8Array }>, deflate?: (bytes: Uint8Array) => Uint8Array): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const crc = crc32(entry.data);
    const compressed = deflate ? deflate(entry.data) : entry.data;
    const method = deflate ? 8 : 0;

    const local = new Uint8Array(30 + name.length + compressed.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, DOS_TIME, true);
    lv.setUint16(12, DOS_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, compressed.length, true);
    lv.setUint32(22, entry.data.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);
    local.set(compressed, 30 + name.length);
    locals.push(local);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, DOS_TIME, true);
    cv.setUint16(14, DOS_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, compressed.length, true);
    cv.setUint32(24, entry.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  if (offset + centralSize > 0xffffffff) throw new Error('The workbook is too large for a ZIP without zip64.');

  const out = new Uint8Array(offset + centralSize + end.length);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
