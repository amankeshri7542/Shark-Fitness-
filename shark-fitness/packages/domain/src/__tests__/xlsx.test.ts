import { inflateRawSync, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { checkReportTable, reportTableToCsv, ReportTableError, type ReportTable } from '../report-table.js';
import {
  bpToDecimal,
  columnLetters,
  crc32,
  escapeXml,
  excelSerialDate,
  looksLikeFormula,
  minorToDecimal,
  sheetNames,
  writeXlsx,
  XLSX_CELL_MAX_CHARS,
} from '../xlsx.js';

/* A reader for what the writer makes, independent of it: walk the ZIP's
   central directory, check every entry's CRC-32 and sizes against its local
   header, and inflate or copy the bytes. If this reads the file, so does any
   ZIP tool; the cell checks below then read the XML a spreadsheet reads. */
function readZip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = bytes.length - 22;
  expect(view.getUint32(eocd, true)).toBe(0x06054b50);
  const count = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  expect(centralOffset + centralSize).toBe(eocd);
  const out = new Map<string, string>();
  let at = centralOffset;
  for (let i = 0; i < count; i += 1) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const compressedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true);
    const comment = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    expect(view.getUint32(localOffset, true)).toBe(0x04034b50);
    expect(view.getUint32(localOffset + 14, true)).toBe(crc);
    const localName = view.getUint16(localOffset + 26, true);
    const localExtra = view.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + localName + localExtra;
    const raw = bytes.subarray(start, start + compressedSize);
    const data = method === 8 ? new Uint8Array(inflateRawSync(raw)) : raw;
    expect([0, 8]).toContain(method);
    expect(data.length).toBe(size);
    expect(crc32(data)).toBe(crc);
    out.set(name, new TextDecoder('utf-8', { fatal: true }).decode(data));
    at += 46 + nameLength + extra + comment;
  }
  return out;
}

/** Cells of one row of a worksheet, as `{ ref, style, type, text }`. */
function cellsOf(sheet: string, row: number): Array<{ ref: string; s: string | null; t: string | null; text: string }> {
  const match = sheet.match(new RegExp(`<row r="${row}">(.*?)</row>`));
  if (!match) return [];
  return [...match[1]!.matchAll(/<c r="([A-Z]+\d+)"(?: s="(\d+)")?(?: t="(\w+)")?>(.*?)<\/c>/g)].map((m) => ({
    ref: m[1]!,
    s: m[2] ?? null,
    t: m[3] ?? null,
    text: m[4]!.replace(/<[^>]+>/g, ''),
  }));
}

const table = (rows: ReportTable['rows'], title = 'Royalty'): ReportTable => ({
  title,
  columns: [
    { key: 'month', label: 'Month', type: 'month' },
    { key: 'day', label: 'Day', type: 'date' },
    { key: 'branch', label: 'Branch', type: 'text' },
    { key: 'visits', label: 'Visits', type: 'integer' },
    { key: 'royalty_minor', label: 'Royalty (INR)', type: 'money' },
    { key: 'rate_bp', label: 'Rate', type: 'basis_points' },
  ],
  rows,
  // A table with money columns names its currency (checkReportTable).
  currency: 'INR',
});

describe('XLSX: the file opens', () => {
  it('is a valid ZIP with the parts a spreadsheet needs, stored or deflated', () => {
    for (const deflate of [undefined, (b: Uint8Array) => new Uint8Array(deflateRawSync(b))]) {
      const bytes = writeXlsx([{ table: table([{ month: '2026-11', day: '2026-11-30', branch: 'HSR', visits: 3, royalty_minor: 123_456, rate_bp: 1_250 }]) }], { deflate });
      const parts = readZip(bytes);
      expect([...parts.keys()]).toEqual([
        '[Content_Types].xml',
        '_rels/.rels',
        'xl/workbook.xml',
        'xl/_rels/workbook.xml.rels',
        'xl/styles.xml',
        'xl/worksheets/sheet1.xml',
      ]);
      expect(parts.get('[Content_Types].xml')).toContain('/xl/worksheets/sheet1.xml');
      expect(parts.get('xl/workbook.xml')).toContain('<sheet name="Royalty" sheetId="1" r:id="rId1"/>');
      for (const xml of parts.values()) expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>')).toBe(true);
    }
  });

  it('gives the same bytes for the same table', () => {
    const one = writeXlsx([{ table: table([{ month: '2026-11', day: null, branch: 'x', visits: 1, royalty_minor: 1, rate_bp: 1 }]) }]);
    const two = writeXlsx([{ table: table([{ month: '2026-11', day: null, branch: 'x', visits: 1, royalty_minor: 1, rate_bp: 1 }]) }]);
    expect(Buffer.from(one).equals(Buffer.from(two))).toBe(true);
  });

  it('writes the header as text and every typed column as a number with its format', () => {
    const parts = readZip(writeXlsx([{ table: table([{ month: '2026-11', day: '2026-11-30', branch: 'HSR', visits: 3, royalty_minor: -123_456, rate_bp: 1_250 }]) }]));
    const sheet = parts.get('xl/worksheets/sheet1.xml')!;
    expect(cellsOf(sheet, 1).map((c) => [c.t, c.text])).toEqual([
      ['inlineStr', 'Month'],
      ['inlineStr', 'Day'],
      ['inlineStr', 'Branch'],
      ['inlineStr', 'Visits'],
      ['inlineStr', 'Royalty (INR)'],
      ['inlineStr', 'Rate'],
    ]);
    expect(cellsOf(sheet, 2)).toEqual([
      { ref: 'A2', s: null, t: 'inlineStr', text: '2026-11' },
      { ref: 'B2', s: '4', t: null, text: String(excelSerialDate('2026-11-30')) },
      { ref: 'C2', s: null, t: 'inlineStr', text: 'HSR' },
      { ref: 'D2', s: '6', t: null, text: '3' },
      { ref: 'E2', s: '2', t: null, text: '-1234.56' },
      { ref: 'F2', s: '3', t: null, text: '0.125' },
    ]);
    expect(parts.get('xl/styles.xml')).toContain('<numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>');
    expect(sheet).not.toContain('<f>');
  });

  it('leaves a null as an empty cell, never a zero', () => {
    const sheet = readZip(writeXlsx([{ table: table([{ month: '2026-11', day: null, branch: null, visits: null, royalty_minor: null, rate_bp: null }]) }])).get('xl/worksheets/sheet1.xml')!;
    expect(cellsOf(sheet, 2).map((c) => c.ref)).toEqual(['A2']);
  });
});

describe('XLSX: formula injection is impossible', () => {
  it('writes text that starts with = + - @ (or a tab) as text, marked quote-prefixed, never as a formula', () => {
    const hostile = ['=HYPERLINK("http://evil.example","x")', '+91 98450 12345', '-2+3', '@SUM(A1)', '\t=1+1', '  =1', '＝1', 'plain'];
    const sheet = readZip(writeXlsx([{ table: table(hostile.map((branch) => ({ month: '2026-11', day: null, branch, visits: null, royalty_minor: null, rate_bp: null }))) }])).get(
      'xl/worksheets/sheet1.xml',
    )!;
    expect(sheet).not.toMatch(/<f[ >]/);
    hostile.forEach((value, i) => {
      const cell = cellsOf(sheet, i + 2).find((c) => c.ref === `C${i + 2}`)!;
      expect(cell.t).toBe('inlineStr');
      expect(cell.s).toBe(value === 'plain' ? null : '5');
    });
    expect(sheet).toContain('=HYPERLINK(&quot;http://evil.example&quot;,&quot;x&quot;)');
  });

  it('refuses a number in a text column and text in a number column rather than guessing', () => {
    expect(() => writeXlsx([{ table: table([{ month: '2026-11', day: null, branch: 5 as unknown as string, visits: null, royalty_minor: null, rate_bp: null }]) }])).toThrow(ReportTableError);
    expect(() => writeXlsx([{ table: table([{ month: '2026-11', day: null, branch: null, visits: '=1' as unknown as number, royalty_minor: null, rate_bp: null }]) }])).toThrow(/whole number/);
    expect(() => writeXlsx([{ table: table([{ month: '2026-11', day: null, branch: null, visits: null, royalty_minor: 1.5, rate_bp: null }]) }])).toThrow(/whole number/);
    expect(() => writeXlsx([{ table: table([{ month: 'Nov', day: null, branch: null, visits: null, royalty_minor: null, rate_bp: null }]) }])).toThrow(/YYYY-MM/);
  });

  it('escapes XML and drops characters an XML file may not hold', () => {
    expect(escapeXml('a & b < c > "d" \'e\' \u0001\u0008f\u000bg\ud800h')).toBe('a &amp; b &lt; c &gt; &quot;d&quot; &apos;e&apos; fgh');
    expect(escapeXml('हिंदी 😀')).toBe('हिंदी 😀');
    const long = 'x'.repeat(XLSX_CELL_MAX_CHARS + 10);
    const sheet = readZip(writeXlsx([{ table: table([{ month: '2026-11', day: null, branch: long, visits: null, royalty_minor: null, rate_bp: null }]) }])).get('xl/worksheets/sheet1.xml')!;
    expect(cellsOf(sheet, 2).find((c) => c.ref === 'C2')!.text).toHaveLength(XLSX_CELL_MAX_CHARS);
  });
});

describe('XLSX: limits and names', () => {
  it('refuses an export over the row cap instead of truncating it', () => {
    const rows = Array.from({ length: 11 }, () => ({ month: '2026-11', day: null, branch: 'x', visits: 1, royalty_minor: 1, rate_bp: 1 }));
    expect(() => writeXlsx([{ table: table(rows) }], { maxRows: 10 })).toThrow(/most is 10/);
    expect(() => reportTableToCsv(table(rows), 10)).toThrow(/most is 10/);
    expect(() => checkReportTable(table(rows.slice(0, 10)), 10)).not.toThrow();
  });

  it('makes sheet names Excel accepts', () => {
    expect(sheetNames(['Royalty: 2026/11 [HSR]', 'x'.repeat(40), 'About', 'about', ''])).toEqual([
      'Royalty 2026 11 HSR',
      'x'.repeat(31),
      'About',
      'about (2)',
      'Sheet5',
    ]);
  });

  it('converts values exactly', () => {
    expect(minorToDecimal(0)).toBe('0.00');
    expect(minorToDecimal(5)).toBe('0.05');
    expect(minorToDecimal(-123_456)).toBe('-1234.56');
    expect(minorToDecimal(10_000_000_000_01)).toBe('10000000000.01');
    expect(bpToDecimal(1_250)).toBe('0.125');
    expect(bpToDecimal(10_000)).toBe('1');
    expect(bpToDecimal(5)).toBe('0.0005');
    expect(excelSerialDate('1900-03-01')).toBe(61);
    expect(excelSerialDate('2026-01-01')).toBe(46023);
    expect(columnLetters(0)).toBe('A');
    expect(columnLetters(25)).toBe('Z');
    expect(columnLetters(26)).toBe('AA');
    expect(columnLetters(701)).toBe('ZZ');
    expect(looksLikeFormula(' -1')).toBe(true);
    expect(looksLikeFormula('Rao, Priya')).toBe(false);
  });
});

describe('report table to CSV', () => {
  it('keeps keys as headers and raw minor units, through the one safe CSV writer', () => {
    const csv = reportTableToCsv(table([{ month: '2026-11', day: '2026-11-30', branch: '=cmd', visits: 3, royalty_minor: 123_456, rate_bp: 1_250 }]));
    expect(csv).toBe("month,day,branch,visits,royalty_minor,rate_bp\n2026-11,2026-11-30,'=cmd,3,123456,1250\n");
  });
});
