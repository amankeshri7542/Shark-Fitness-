import { describe, expect, it } from 'vitest';
import {
  CsvError,
  CsvReader,
  csvField,
  decodeCsvBytes,
  isFormulaLike,
  neutralizeFormula,
  parseCsv,
  restoreCsvField,
  toCsv,
  utf8Length,
  type CsvLimits,
} from '../csv.js';

const LIMITS: CsvLimits = { maxBytes: 10_000, maxRows: 50, maxColumns: 10, maxFieldLength: 200 };

describe('CSV injection (S09): one writer, no exemptions', () => {
  const dangerous = [
    '=1+1',
    '=HYPERLINK("https://example.test","x")',
    '+1-1',
    '+cmd|\' /C calc\'!A0',
    '-2-3',
    '-cmd|calc',
    '@SUM(A1:A9)',
    '\t=1+1',
    '\r=1+1',
    '\n=1+1',
    '   =1+1',
    ' =1+1',
    '​=1+1',
    '﻿=1+1',
    // Full-width and Unicode-minus look-alikes some input methods turn into ASCII.
    '＝1+1',
    '＋1',
    '－1',
    '＠SUM(A1)',
    '−1+1',
    // Phone-shaped values are not exempt any more.
    '+91 98450 12345',
    '+1 (555) 010-9999',
  ];

  for (const value of dangerous) {
    it(`neutralizes ${JSON.stringify(value)}`, () => {
      expect(isFormulaLike(value)).toBe(true);
      const cell = csvField(value);
      const unquoted = cell.startsWith('"') ? cell.slice(1, -1).replace(/""/g, '"') : cell;
      expect(unquoted.startsWith("'")).toBe(true);
    });
  }

  it('leaves ordinary text, names with apostrophes and inner signs alone', () => {
    for (const value of ['Koramangala', "O'Brien", "'Brien", 'a=b', 'x+1', 'priya@example.test', '98450 12345', '']) {
      expect(isFormulaLike(value)).toBe(false);
      expect(neutralizeFormula(value)).toBe(value);
    }
  });

  it('writes finite numbers as numbers, negative ones included', () => {
    expect(csvField(-500)).toBe('-500');
    expect(csvField(0)).toBe('0');
    expect(csvField(Number.NaN)).toBe('NaN');
  });

  it('quotes every field on request, empty and null included', () => {
    expect(csvField(null, { quote: 'always' })).toBe('""');
    expect(csvField('  =x', { quote: 'always' })).toBe(`"'  =x"`);
    expect(csvField('\t@formula', { quote: 'always' })).toBe(`"'\t@formula"`);
  });

  it('round-trips: what the writer neutralized, the reader restores', () => {
    const values = ['+91 98450 12345', '=1+1', '-2', "O'Brien", "'Brien", "''=x", "'=x", "'''+1", 'Zoë, Jr', 'line\nbreak', '"quoted"'];
    const text = toCsv(['value'], values.map((value) => [value]), { bom: true, eol: '\r\n' });
    const rows = parseCsv(text, LIMITS);
    expect(rows.slice(1).map((row) => restoreCsvField(row[0]!))).toEqual(values);
  });

  it('only strips an apostrophe that guards a formula', () => {
    expect(restoreCsvField("'=1")).toBe('=1');
    expect(restoreCsvField("'Brien")).toBe("'Brien");
    // A value typed with its own guard keeps it.
    expect(neutralizeFormula("'=x")).toBe("''=x");
    expect(restoreCsvField("''=x")).toBe("'=x");
    expect(restoreCsvField('plain')).toBe('plain');
  });

  it('writes a BOM and CRLF when asked', () => {
    expect(toCsv(['a'], [['b']], { bom: true, eol: '\r\n' })).toBe('﻿a\r\nb\r\n');
  });
});

describe('CsvReader', () => {
  it('reads quoted commas, doubled quotes, line breaks in fields, CRLF and a BOM', () => {
    const rows = parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n"two\nlines",z\n', LIMITS);
    expect(rows).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['two\nlines', 'z'],
    ]);
  });

  it('reads a lone CR as a line end and keeps an empty quoted field', () => {
    expect(parseCsv('a,b\r"",c', LIMITS)).toEqual([
      ['a', 'b'],
      ['', 'c'],
    ]);
  });

  it('gives the same rows however the text is split into pieces', () => {
    const text = 'a,b\r\n"q,""1""\r\nx",2\r\nlast,"row"\r\n';
    const whole = parseCsv(text, LIMITS);
    for (let size = 1; size <= 5; size += 1) {
      const reader = new CsvReader(LIMITS);
      for (let i = 0; i < text.length; i += size) reader.push(text.slice(i, i + size));
      expect(reader.end()).toEqual(whole);
    }
  });

  const refusals: Array<[string, string, Partial<CsvLimits>]> = [
    ['too_large', 'a\n' + 'x'.repeat(100), { maxBytes: 50 }],
    ['too_many_rows', 'a\n1\n2\n3\n', { maxRows: 3 }],
    ['too_many_columns', 'a,b,c,d\n', { maxColumns: 3 }],
    ['field_too_long', `a\n${'x'.repeat(30)}\n`, { maxFieldLength: 20 }],
    ['bad_quoting', 'a\nx"y\n', {}],
    ['bad_quoting', 'a\n"x"y\n', {}],
    ['unterminated_quote', 'a\n"open\n', {}],
    ['binary', 'a\n\u0000\n', {}],
    ['empty', '', {}],
  ];
  for (const [code, text, limits] of refusals) {
    it(`refuses ${code} (${JSON.stringify(text.slice(0, 12))})`, () => {
      let thrown: unknown;
      try {
        parseCsv(text, { ...LIMITS, ...limits });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(CsvError);
      expect((thrown as CsvError).code).toBe(code);
    });
  }

  it('counts bytes as UTF-8, so Devanagari names count three bytes a letter', () => {
    expect(utf8Length('abc')).toBe(3);
    expect(utf8Length('प्रिया')).toBe(18);
    expect(utf8Length('😀')).toBe(4);
    expect(() => parseCsv(`a\n${'प'.repeat(10)}\n`, { ...LIMITS, maxBytes: 20 })).toThrow(CsvError);
  });
});

describe('decodeCsvBytes', () => {
  it('reads UTF-8 with or without a BOM', () => {
    const plain = new TextEncoder().encode('name\nZoë\n');
    expect(decodeCsvBytes(plain)).toEqual({ ok: true, text: 'name\nZoë\n' });
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...plain]);
    expect(decodeCsvBytes(withBom)).toEqual({ ok: true, text: 'name\nZoë\n' });
  });

  it('refuses UTF-16 and bytes that are not UTF-8', () => {
    expect(decodeCsvBytes(new Uint8Array([0xff, 0xfe, 0x61, 0x00]))).toEqual({ ok: false, reason: 'utf16' });
    expect(decodeCsvBytes(new Uint8Array([0x4e, 0x61, 0x6d, 0xe9]))).toEqual({ ok: false, reason: 'not_utf8' });
  });
});
