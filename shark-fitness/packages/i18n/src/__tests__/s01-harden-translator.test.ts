import { describe, expect, it } from 'vitest';
import { createTranslator, type I18nIssue } from '../translator.js';
import { isLocale, matchLocale, negotiateLocale } from '../locales.js';
import { checkCatalogue, checkSourceCatalogue } from '../catalogue.js';
import type { MessageParams } from '../message.js';

/**
 * S01 hardening (QA): translator fallback, catalogue checks and locale negotiation.
 * "[S01-QA-BUG]" tests FAIL on the S01 branch (reported findings); "[S01-QA-HELD]" tests pass.
 */

const en = {
  'home.greeting': 'Hello {name}',
  'home.days': '{n, plural, one {# day} other {# days}}',
  'home.plain': 'Plain',
  'home.role': '{role, select, trainer {Your clients} desk {Front desk} other {Your day}}',
} as const;

/* -------------------------------------------------------------------------- */
/* Findings: these fail on the S01 branch                                      */
/* -------------------------------------------------------------------------- */

describe('[S01-QA-BUG] coverage arithmetic', () => {
  const coverage = (translated: number, total: number): number => {
    const source = Object.fromEntries(Array.from({ length: total }, (_, i) => [`k.n${i}`, 'x']));
    const target = Object.fromEntries(Object.entries(source).slice(0, translated));
    return checkCatalogue(source, target, 'hi').coverage;
  };

  // catalogue.ts:94 `Math.floor((translated / total) * 100)`: 57/100*100 is 56.99999999999999 in
  // floating point, so the floor is one short. `Math.floor((translated * 100) / total)` is exact.
  it('57 of 100 keys is 57 %, 29 of 50 is 58 %', () => {
    expect(coverage(57, 100)).toBe(57); // actual 56
    expect(coverage(29, 50)).toBe(58); // actual 57
    expect(coverage(58, 100)).toBe(58); // actual 57
  });

  it('is exact for every whole percentage of a 100-key catalogue', () => {
    const wrong = Array.from({ length: 101 }, (_, n) => n).filter((n) => coverage(n, 100) !== n);
    expect(wrong).toEqual([]); // actual: [29, 57, 58]
  });
});

describe('[S01-QA-BUG] a blank translation', () => {
  // checkCatalogue calls a white-space-only translation "empty" (catalogue.ts:76, text.trim() === ''),
  // but the translator only treats '' as missing (translator.ts:63), so "   " is rendered: a blank label.
  it('falls back to the source text, as an empty one does', () => {
    const issues: I18nIssue[] = [];
    const t = createTranslator({ locale: 'hi', source: en, messages: { 'home.greeting': '   ', 'home.plain': '\n\t' }, onIssue: (issue) => issues.push(issue) });
    expect(t('home.greeting', { name: 'Aman' })).toBe('Hello Aman'); // actual: "   "
    expect(t('home.plain')).toBe('Plain'); // actual: "\n\t"
    expect(t.translated('home.greeting')).toBe(false); // actual: true
    expect(issues.map((issue) => issue.kind)).toEqual(['fallback', 'fallback']);
  });
});

describe('[S01-QA-BUG] translated() without a catalogue', () => {
  // translator.ts:108: with no `messages`, translated() answers from the source catalogue whatever the
  // locale, so Hindi with no catalogue claims every key is translated.
  it('says no key is translated when a non-source language has no catalogue', () => {
    const t = createTranslator({ locale: 'hi', source: en });
    expect(t('home.plain')).toBe('Plain');
    expect(t.translated('home.plain')).toBe(false); // actual: true
  });
});

describe('[S01-QA-BUG] checkCatalogue and select branches', () => {
  // A translator who renames or drops a select branch ships a message where every trainer and every
  // desk user silently gets the "other" text. The catalogue gate compares argument names and kinds
  // only (catalogue.ts:33, 86-90), so it passes.
  it('reports a translation whose select branches differ from the source', () => {
    const slip = { 'home.role': '{role, select, trainar {आपके क्लाइंट} other {आपका दिन}}' };
    // The consequence (true today): a trainer gets the "other" text.
    expect(createTranslator({ locale: 'hi', source: en, messages: slip })('home.role', { role: 'trainer' })).toBe('आपका दिन');
    // The gate that should stop it.
    expect(checkCatalogue(en, slip, 'hi').errors).not.toEqual([]); // actual: []
  });
});

describe('[S01-QA-BUG] translator never throws for a missing value (non-strict)', () => {
  it('renders the placeholder when params is null', () => {
    const issues: I18nIssue[] = [];
    const t = createTranslator({ locale: 'en', source: en, onIssue: (issue) => issues.push(issue) });
    // actual: TypeError "Cannot convert undefined or null to object" (message.ts:220), a blank screen in production
    expect(() => t('home.greeting', null as unknown as MessageParams)).not.toThrow();
  });
});

/* -------------------------------------------------------------------------- */
/* Attacked and held                                                           */
/* -------------------------------------------------------------------------- */

describe('[S01-QA-HELD] fallback chain: active language, then English, then the key', () => {
  it('walks the chain and reports each step once per call', () => {
    const issues: I18nIssue[] = [];
    const t = createTranslator({ locale: 'hi', source: en, messages: { 'home.greeting': 'नमस्ते {name}', 'home.days': '{n, plural, one {# दिन' }, onIssue: (issue) => issues.push(issue) });
    expect(t('home.greeting', { name: 'अमन' })).toBe('नमस्ते अमन');
    expect(t('home.plain')).toBe('Plain');
    expect(t('home.days', { n: 0 })).toBe('0 days'); // broken Hindi → English text with English plural rules
    expect((t as unknown as (key: string) => string)('home.nope')).toBe('home.nope');
    expect(issues.map((issue) => `${issue.kind}:${issue.locale}`)).toEqual(['fallback:hi', 'syntax:hi', 'unknown-key:hi']);
  });

  it('strict mode throws for a syntax error, a missing value, a bad number and an unknown key, but not for a fallback', () => {
    const t = createTranslator({ locale: 'hi', source: en, messages: { 'home.days': '{n, plural, one {# दिन' }, strict: true });
    expect(t('home.plain')).toBe('Plain');
    expect(() => t('home.days', { n: 1 })).toThrow(/i18n syntax for "home.days" in hi/);
    expect(() => t('home.greeting')).toThrow(/i18n missing-param for "home.greeting" in en \(name\)/);
    expect(() => createTranslator({ locale: 'en', source: en, strict: true })('home.days', { n: Number.NaN })).toThrow(/i18n bad-number/);
    expect(() => (t as unknown as (key: string) => string)('home.nope')).toThrow(/i18n unknown-key/);
  });

  it('a missing value in non-strict mode shows the placeholder and names the key and the argument', () => {
    const issues: I18nIssue[] = [];
    const t = createTranslator({ locale: 'hi', source: en, messages: { 'home.greeting': 'नमस्ते {name}' }, onIssue: (issue) => issues.push(issue) });
    expect(t('home.greeting')).toBe('नमस्ते {name}');
    expect(t('home.days')).toBe('{n} days');
    expect(issues).toEqual([
      { kind: 'missing-param', key: 'home.greeting', locale: 'hi', name: 'name' },
      { kind: 'fallback', key: 'home.days', locale: 'hi' },
      { kind: 'missing-param', key: 'home.days', locale: 'en', name: 'n' },
    ]);
  });
});

describe('[S01-QA-HELD] prototype names as message keys', () => {
  it('never resolves an inherited key, in either catalogue, and never throws for a non-string key', () => {
    const t = createTranslator({ locale: 'hi', source: en, messages: {} }) as unknown as (key: unknown) => unknown;
    for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', '__defineGetter__']) expect(t(key)).toBe(key);
    for (const key of [undefined, null, 5, Symbol('k')]) expect(() => t(key)).not.toThrow();
  });

  it('does resolve an own key with such a name (a catalogue loaded with JSON.parse)', () => {
    const source = JSON.parse('{"__proto__":"proto text","constructor":"ctor {x}","toString":"plain"}') as Record<string, string>;
    const t = createTranslator({ locale: 'en', source }) as unknown as (key: string, params?: MessageParams) => string;
    expect(t('__proto__')).toBe('proto text');
    expect(t('constructor', { x: 1 })).toBe('ctor 1');
    expect(t('toString')).toBe('plain');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('the catalogue checks treat them as ordinary (badly named, or stale) keys', () => {
    expect(checkSourceCatalogue(JSON.parse('{"__proto__":"x","constructor":"y"}') as Record<string, string>).errors).toHaveLength(2);
    expect(checkCatalogue(en, JSON.parse('{"__proto__":"x","home.plain":"सादा"}') as Record<string, string>, 'hi').errors).toEqual([
      '__proto__: not in the source catalogue (renamed or removed?)',
    ]);
    const report = checkCatalogue({ constructor: 'x', toString: 'y', 'a.b': 'z' }, {}, 'hi');
    expect(report.missing).toEqual(['a.b', 'constructor', 'toString']);
    expect(report.translated).toBe(0);
  });
});

describe('[S01-QA-HELD] locale tags', () => {
  it.each([
    ['hi', 'hi'], ['HI', 'hi'], ['Hi-in', 'hi'], ['hi-IN', 'hi'], ['hi_IN', 'hi'], [' hi ', 'hi'], ['hi\n', 'hi'], ['hi-Latn-IN', 'hi'],
    ['en-US', 'en'], ['EN', 'en'], ['en-GB-oxendict', 'en'],
  ])('%j → %s', (tag, expected) => {
    expect(matchLocale(tag)).toBe(expected);
  });

  it.each([
    '', ' ', 'hin', 'h', '-hi', 'hi.UTF-8', 'hi,en', 'hi;q=0.9', '*', 'hİ', 'hı', 'ｈｉ', 'hi\u0000', 'hi​', 'xx-hi', 'constructor', '__proto__',
    'toString', '<script>', '../hi', `hi-${'x'.repeat(40)}`,
  ])('%j → null', (tag) => {
    expect(matchLocale(tag)).toBeNull();
    expect(isLocale(tag)).toBe(false);
  });

  it('negotiation skips garbage and scaffolds, and only an explicit choice reaches Hindi', () => {
    const garbage = [null, undefined, 42, {}, [], ['hi'], '', 'xx', '__proto__'];
    expect(negotiateLocale([...garbage, 'hi-IN'])).toBe('en');
    expect(negotiateLocale([...garbage, 'hi-IN'], { allowScaffold: true })).toBe('hi');
    expect(negotiateLocale(['HI', 'en-US'], { allowScaffold: true })).toBe('hi');
    expect(negotiateLocale(['en-US', 'hi'], { allowScaffold: true })).toBe('en');
  });
});
