import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageSyntaxError, formatMessage, parseMessage, type FormatIssue, type MessageParams } from '../message.js';

/**
 * S01 hardening (QA): the message formatter under hostile and odd input.
 *
 * Two groups:
 * - "[S01-QA-BUG]" tests FAIL on the S01 branch; each one is a reported finding.
 * - "[S01-QA-HELD]" tests pass: edges that were attacked and held, kept as regression cover.
 */

const format = (message: string, params: MessageParams = {}, locale = 'en-IN', issues: FormatIssue[] = []): string =>
  formatMessage(parseMessage(message), params, locale, (issue) => issues.push(issue));

/** Values typed away by TypeScript still arrive at run time (an API field that is null, a count sent as text). */
const loose = (params: Record<string, unknown>): MessageParams => params as MessageParams;

const MINUS = '−';

/* -------------------------------------------------------------------------- */
/* Findings: these fail on the S01 branch                                      */
/* -------------------------------------------------------------------------- */

describe('[S01-QA-BUG] negative numbers', () => {
  // packages/domain/src/format.ts: "A negative is written one way everywhere: U+2212 MINUS SIGN".
  // The message formatter has its own Intl.NumberFormat (message.ts:198) and writes ASCII "-".
  it('writes a negative {n, number} with U+2212, like formatNumber in @shark/domain', () => {
    expect(format('{n, number}', { n: -1234.5 })).toBe(`${MINUS}1,234.5`);
  });

  it('writes a negative plural # with U+2212 too', () => {
    expect(format('{n, plural, one {# day} other {# days}}', { n: -3 })).toBe(`${MINUS}3 days`);
  });
});

describe('[S01-QA-BUG] =N and the number that is shown', () => {
  // message.ts:256 matches =N against the raw value, message.ts:204-211 picks the category from the
  // rounded one ("picks the category of the number it shows"). A value shown as "0" skips the =0 branch.
  const classes = '{count, plural, =0 {No classes today} one {# class today} other {# classes today}}';

  it('a value shown as 0 takes the =0 branch, as a value shown as 1 takes "one"', () => {
    expect(format(classes, { count: 1.004 })).toBe('1 class today'); // holds: the category follows the shown number
    expect(format(classes, { count: 0.004 })).toBe('No classes today'); // actual: "0 classes today"
  });
});

describe('[S01-QA-BUG] # inside a select nested in a plural', () => {
  // The header of message.ts promises the subset "parses the same way in every ICU library (so the
  // engine can be swapped without touching a catalogue)". ICU4J and formatjs substitute # only directly
  // inside a plural branch; inside a nested select it is a literal "#". This engine substitutes it.
  const message = '{n, plural, other {{g, select, f {She has # classes} other {They have # classes}}}}';

  it('is refused, or left literal as ICU4J and formatjs do: never silently engine-specific', () => {
    let rendered: string;
    try {
      rendered = format(message, { n: 5, g: 'f' });
    } catch (error) {
      expect(error).toBeInstanceOf(MessageSyntaxError);
      return;
    }
    expect(rendered).toBe('She has # classes'); // actual: "She has 5 classes"
  });
});

describe('[S01-QA-BUG] formatMessage "Never throws"', () => {
  it('renders placeholders when the params object itself is null (a JS caller, a JSON null)', () => {
    const issues: FormatIssue[] = [];
    const nodes = parseMessage('Hello {name}');
    // actual: TypeError "Cannot convert undefined or null to object" from Object.hasOwn (message.ts:220)
    expect(() => formatMessage(nodes, null as unknown as MessageParams, 'en-IN', (issue) => issues.push(issue))).not.toThrow();
    expect(formatMessage(nodes, null as unknown as MessageParams, 'en-IN')).toBe('Hello {name}');
  });

  it('survives a value that cannot be turned into text', () => {
    // actual: TypeError "Cannot convert object to primitive value" from String(value) (message.ts:242)
    expect(() => format('Hello {name}', loose({ name: Object.create(null) }))).not.toThrow();
  });
});

describe('[S01-QA-BUG] (simulated engine) formatMessage on a browser without Intl.NumberFormat v3', () => {
  afterEach(() => vi.unstubAllGlobals());

  // signDisplay: 'negative' (message.ts:198) is Intl.NumberFormat v3: Chrome/WebView 106+, Samsung
  // Internet 20+, Firefox 93+. Older engines throw RangeError from the constructor, so every
  // {n, number} and every plural # throws there. Reproduced here by making the constructor behave as
  // those engines do; not reproduced on a real device.
  it('still renders a number when the engine rejects signDisplay "negative"', () => {
    const Real = Intl.NumberFormat;
    const legacy = function NumberFormat(locale?: string | string[], options?: Intl.NumberFormatOptions) {
      if ((options?.signDisplay as string | undefined) === 'negative') {
        throw new RangeError('Value negative out of range for Intl.NumberFormat options property signDisplay');
      }
      return new Real(locale, options);
    } as unknown as typeof Intl.NumberFormat;
    vi.stubGlobal('Intl', { ...Intl, NumberFormat: legacy, PluralRules: Intl.PluralRules });
    // A locale tag no other test has used, so the module's formatter cache is cold.
    expect(() => format('{n, plural, one {# class} other {# classes}}', { n: 3 }, 'en-SG')).not.toThrow();
    expect(format('{n, number} XP', { n: 1200 }, 'en-NZ')).toMatch(/1,200 XP/);
  });
});

/* -------------------------------------------------------------------------- */
/* Attacked and held                                                           */
/* -------------------------------------------------------------------------- */

describe('[S01-QA-HELD] plural with awkward numbers', () => {
  const classes = '{count, plural, =0 {No classes} one {# class} other {# classes}}';

  it('handles 0, -0, 1, 1.0, 1.5 and huge values in English', () => {
    expect(format(classes, { count: 0 })).toBe('No classes');
    expect(format(classes, { count: -0 })).toBe('No classes');
    expect(format(classes, { count: 1 })).toBe('1 class');
    expect(format(classes, { count: 1.0 })).toBe('1 class');
    expect(format(classes, { count: 1.5 })).toBe('1.5 classes');
    expect(format(classes, { count: 1e21 })).toBe('1,00,00,00,00,00,00,00,00,00,000 classes');
    expect(format(classes, { count: Number.MAX_SAFE_INTEGER })).toBe('9,00,71,99,25,47,40,991 classes');
    // Shown as "0", so it takes =0 like 0.004 does ("=N and the number that is shown" above). This line
    // first recorded the old raw-value match ("0 classes"), which that finding showed to be the bug.
    expect(format(classes, { count: Number.MIN_VALUE })).toBe('No classes');
  });

  it('uses Hindi rules for 0, 1, fractions below 1 and negatives', () => {
    const days = '{count, plural, one {# दिन} other {# दिन हैं}}';
    expect(format(days, { count: 0 }, 'hi-IN')).toBe('0 दिन');
    expect(format(days, { count: 1 }, 'hi-IN')).toBe('1 दिन');
    expect(format(days, { count: 0.5 }, 'hi-IN')).toBe('0.5 दिन');
    expect(format(days, { count: 1.5 }, 'hi-IN')).toBe('1.5 दिन हैं');
    expect(format(days, { count: 2 }, 'hi-IN')).toBe('2 दिन हैं');
    // English fallback text inside a Hindi screen keeps English rules: 0 is "other".
    expect(format('{count, plural, one {# day} other {# days}}', { count: 0 }, 'en-IN')).toBe('0 days');
  });

  it('never throws on NaN, Infinity, numeric text, bigint, booleans, arrays or objects, and reports each', () => {
    const odd: unknown[] = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '1', '12345678901234567890', '', true, 10n, [], [1], {}];
    for (const count of odd) {
      const issues: FormatIssue[] = [];
      const out = format(classes, loose({ count }), 'en-IN', issues);
      expect(out.endsWith(' classes'), String(count)).toBe(true);
      expect(issues, String(count)).toEqual([{ kind: 'bad-number', name: 'count' }]);
    }
  });

  it('treats null and undefined as missing, not as the text "null"', () => {
    const issues: FormatIssue[] = [];
    expect(format(classes, loose({ count: null }), 'en-IN', issues)).toBe('{count} classes');
    expect(format('Hi {name}', loose({ name: undefined }), 'en-IN', issues)).toBe('Hi {name}');
    expect(issues.map((issue) => issue.kind)).toEqual(['missing-param', 'missing-param']);
  });
});

describe('[S01-QA-HELD] values are inserted byte for byte', () => {
  it.each([
    ['Devanagari with conjuncts and nukta', 'क्षत्रिय ज़्यादा श्री'],
    ['a ZWJ family emoji and a flag', '👨‍👩‍👧‍👦 🇮🇳 🏋🏽‍♀️'],
    ['RTL and LTR marks, an RTL override', '‏اردو‎ ‮abc‬'],
    ['ICU syntax', "{count, plural, one {#} other {'#'}} '{' '}' # ''"],
    ['HTML and an entity', '<script>alert(1)</script>&lt;b&gt;<img src=x onerror=alert(1)>'],
    ['NUL, newline and tab', 'a\u0000b\nc\td'],
    ['a lone surrogate', '\uD83D'],
  ])('%s', (_label, value) => {
    expect(format('[{v}]', { v: value })).toBe(`[${value}]`);
    expect(format('{n, plural, other {[{v}] #}}', { v: value, n: 2 })).toBe(`[${value}] 2`);
    expect(format('{s, select, other {[{v}]}}', { v: value, s: value })).toBe(`[${value}]`);
  });

  it('keeps a 50,000-character value and stays fast', () => {
    const long = `${'अ🦈{}\'#<'.repeat(7_000)}!`;
    expect(long.length).toBeGreaterThan(50_000);
    const started = performance.now();
    expect(format('{a}|{a}', { a: long })).toBe(`${long}|${long}`);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe('[S01-QA-HELD] nesting', () => {
  it('formats a plural nested inside a select', () => {
    const message = '{g, select, f {{n, plural, one {She has # class} other {She has # classes}}} other {{n, plural, one {They have # class} other {They have # classes}}}}';
    expect(format(message, { g: 'f', n: 1 })).toBe('She has 1 class');
    expect(format(message, { g: 'x', n: 1200 })).toBe('They have 1,200 classes');
  });

  it('gives an inner plural its own #', () => {
    expect(format('{a, plural, other {# a, {b, plural, other {# b}}, # a}}', { a: 1, b: 2 })).toBe('1 a, 2 b, 1 a');
  });

  it('allows four levels and refuses a fifth; siblings do not count as depth', () => {
    const nest = (levels: number): string => (levels === 0 ? 'x' : `{a${levels}, select, other {${nest(levels - 1)}}}`);
    expect(() => parseMessage(nest(4))).not.toThrow();
    expect(() => parseMessage(nest(5))).toThrow(/nested too deeply/);
    expect(parseMessage('{a, select, other {x}}'.repeat(300))).toHaveLength(300);
  });
});

describe('[S01-QA-HELD] broken syntax is always a MessageSyntaxError, never a crash or a hang', () => {
  it.each([
    '{', '}', '{{', '}}', '{a', '{a,', '{a,number', '{a, plural', '{a, plural,', '{a, plural, other', '{a, plural, other {',
    '{a, plural, other {}', '{a, plural, other {}}}', '{ }', '{a b}', '{a,}', '{a, number, integer}', '{a, plural, offset:1 other {#}}',
    '{a, selectordinal, other {#}}', '{a, plural, =-1 {x} other {y}}', '{a, plural, =1.5 {x} other {y}}', '{a, plural, = 1 {x} other {y}}',
    '{a, plural, other{x}other{y}}', '{0}', '{a.b}', '{a-b}', '{नाम}', '{a, PLURAL, other {x}}', '{a, select, 1 {x} other {y}}',
    "'{", "'{}", "'{n}", "{n, plural, other {'#}}", "{n, plural, other {members'}}",
  ])('%s', (source) => {
    expect(() => parseMessage(source)).toThrow(MessageSyntaxError);
  });

  it('fails fast on pathological input', () => {
    const started = performance.now();
    for (const source of ['{'.repeat(100_000), "'".repeat(200_001), `${' '.repeat(200_000)}{${' '.repeat(200_000)}a`, `{a, plural, ${'=1 {x} '.repeat(20_000)}other {y}}`]) {
      try {
        parseMessage(source);
      } catch (error) {
        expect(error).toBeInstanceOf(MessageSyntaxError);
        expect((error as Error).message.length).toBeLessThan(200);
      }
    }
    expect(parseMessage('{a} '.repeat(50_000))).toHaveLength(100_000);
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});

describe('[S01-QA-HELD] prototype names', () => {
  it('reads an own param called constructor, toString or __proto__, and nothing inherited', () => {
    expect(format('{constructor} {toString}', { constructor: 'c', toString: 't' } as unknown as MessageParams)).toBe('c t');
    expect(format('{__proto__}', JSON.parse('{"__proto__":"own"}') as MessageParams)).toBe('own');
    const issues: FormatIssue[] = [];
    expect(format('{a} {valueOf}', Object.create({ a: 'inherited' }) as MessageParams, 'en-IN', issues)).toBe('{a} {valueOf}');
    expect(issues).toHaveLength(2);
  });

  it('lets a select have branches called constructor, toString and __proto__, matched only by that exact value', () => {
    const message = '{role, select, constructor {C} toString {S} __proto__ {P} other {O}}';
    expect(format(message, { role: 'constructor' })).toBe('C');
    expect(format(message, { role: 'toString' })).toBe('S');
    expect(format(message, { role: '__proto__' })).toBe('P');
    expect(format(message, { role: 'hasOwnProperty' })).toBe('O');
    expect(format(message, { role: 'valueOf' })).toBe('O');
    expect(() => parseMessage('{role, select, __proto__ {a} __proto__ {b} other {c}}')).toThrow(/duplicate option/);
  });

  it('a plural or select that reads a prototype name with no value renders "other"', () => {
    const issues: FormatIssue[] = [];
    expect(format('{constructor, plural, other {# x}}', {}, 'en-IN', issues)).toBe('{constructor} x');
    expect(format('{toString, select, other {x}}', {}, 'en-IN', issues)).toBe('x');
    expect(issues.map((issue) => issue.kind)).toEqual(['missing-param', 'missing-param']);
  });
});
