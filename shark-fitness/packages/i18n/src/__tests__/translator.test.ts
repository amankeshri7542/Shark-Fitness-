import { describe, expect, it } from 'vitest';
import { createTranslator, type I18nIssue } from '../translator.js';
import { LOCALES, isLocale, matchLocale, negotiateLocale, readyLocales } from '../locales.js';
import { KEY_PATTERN, checkCatalogue, checkSourceCatalogue, formatReport } from '../catalogue.js';

const en = {
  'nav.home': 'Today',
  'nav.pass': 'Pass',
  'book.classes': '{count, plural, =0 {No classes} one {# class} other {# classes}}',
  'home.greeting': 'Hello {name}',
  'home.xp': '{xp, number} XP',
} as const;

const hi = {
  'nav.home': 'आज',
  'book.classes': '{count, plural, =0 {कोई क्लास नहीं} one {# क्लास} other {# क्लासें}}',
  'home.greeting': 'नमस्ते {name}',
};

describe('locales', () => {
  it('knows English as ready and Hindi as a scaffold', () => {
    expect(LOCALES.en.status).toBe('ready');
    expect(LOCALES.hi.status).toBe('scaffold');
    expect(LOCALES.en.intl).toBe('en-IN');
    expect(LOCALES.hi.intl).toBe('hi-IN');
    expect(readyLocales()).toEqual(['en']);
  });

  it('recognises only its own codes', () => {
    expect(isLocale('hi')).toBe(true);
    for (const value of ['fr', 'HI', '', 'constructor', '__proto__', 'toString', null, undefined, 5, {}]) expect(isLocale(value)).toBe(false);
  });

  it('matches a language tag by its primary subtag', () => {
    expect(matchLocale('hi-IN')).toBe('hi');
    expect(matchLocale('HI_in')).toBe('hi');
    expect(matchLocale('en-GB')).toBe('en');
    expect(matchLocale('hin')).toBeNull();
    expect(matchLocale('ta-IN')).toBeNull();
    expect(matchLocale('constructor')).toBeNull();
    expect(matchLocale('hi'.repeat(100))).toBeNull();
    expect(matchLocale(42)).toBeNull();
  });

  it('never picks a scaffold language from the browser; only an explicit choice does', () => {
    expect(negotiateLocale(['hi-IN', 'en-IN'])).toBe('en');
    expect(negotiateLocale(['hi-IN'])).toBe('en');
    expect(negotiateLocale(['hi-IN', 'en-IN'], { allowScaffold: true })).toBe('hi');
    expect(negotiateLocale(['ta-IN', 'mr'], { allowScaffold: true })).toBe('en');
    expect(negotiateLocale([null, undefined, '', '<script>'], { allowScaffold: true })).toBe('en');
    expect(negotiateLocale([])).toBe('en');
  });
});

describe('translator', () => {
  it('translates in the source language', () => {
    const t = createTranslator({ locale: 'en', source: en, strict: true });
    expect(t('nav.home')).toBe('Today');
    expect(t('book.classes', { count: 2 })).toBe('2 classes');
    expect(t('home.xp', { xp: 125000 })).toBe('1,25,000 XP');
    expect(t.locale).toBe('en');
    expect(t.intlLocale).toBe('en-IN');
  });

  it('translates in Hindi and falls back to English key by key', () => {
    const issues: I18nIssue[] = [];
    const t = createTranslator({ locale: 'hi', source: en, messages: hi, onIssue: (issue) => issues.push(issue) });
    expect(t('nav.home')).toBe('आज');
    expect(t('home.greeting', { name: 'अमन' })).toBe('नमस्ते अमन');
    expect(t('book.classes', { count: 0 })).toBe('कोई क्लास नहीं');
    expect(t('book.classes', { count: 1 })).toBe('1 क्लास');
    expect(issues).toEqual([]);
    expect(t('nav.pass')).toBe('Pass');
    expect(issues).toEqual([{ kind: 'fallback', key: 'nav.pass', locale: 'hi' }]);
    expect(t.translated('nav.home')).toBe(true);
    expect(t.translated('nav.pass')).toBe(false);
    expect(t.intlLocale).toBe('hi-IN');
  });

  it('renders an English fallback with English plural rules, not the active language\'s', () => {
    // Hindi counts 0 as "one"; the English text must still say "0 classes".
    const source = { 'x.count': '{count, plural, one {# class} other {# classes}}' } as const;
    const t = createTranslator({ locale: 'hi', source, messages: {} });
    expect(t('x.count', { count: 0 })).toBe('0 classes');
  });

  it('ignores the translated catalogue when the locale is the source language', () => {
    const t = createTranslator({ locale: 'en', source: en, messages: hi });
    expect(t('nav.home')).toBe('Today');
  });

  it('returns the key for an unknown key and reports it', () => {
    const issues: I18nIssue[] = [];
    const t = createTranslator({ locale: 'hi', source: en, messages: hi, onIssue: (issue) => issues.push(issue) });
    expect((t as (key: string) => string)('nav.nope')).toBe('nav.nope');
    expect(issues).toEqual([{ kind: 'unknown-key', key: 'nav.nope', locale: 'hi' }]);
  });

  it('never resolves a key through the prototype chain', () => {
    const t = createTranslator({ locale: 'hi', source: en, messages: hi }) as (key: string) => string;
    for (const key of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) expect(t(key)).toBe(key);
  });

  it('treats an empty translation as missing', () => {
    const t = createTranslator({ locale: 'hi', source: en, messages: { 'nav.home': '' } });
    expect(t('nav.home')).toBe('Today');
    expect(t.translated('nav.home')).toBe(false);
  });

  it('falls back to the source when a translation does not parse, and reports the syntax error', () => {
    const issues: I18nIssue[] = [];
    const t = createTranslator({ locale: 'hi', source: en, messages: { 'home.greeting': 'नमस्ते {name' }, onIssue: (issue) => issues.push(issue) });
    expect(t('home.greeting', { name: 'Aman' })).toBe('Hello Aman');
    expect(issues[0]).toMatchObject({ kind: 'syntax', key: 'home.greeting', locale: 'hi' });
  });

  it('shows the raw text when even the source does not parse', () => {
    const broken = { 'a.b': 'Hello {name' } as const;
    const t = createTranslator({ locale: 'en', source: broken });
    expect(t('a.b')).toBe('Hello {name');
  });

  it('reports a missing value with the key, and still renders', () => {
    const issues: I18nIssue[] = [];
    const t = createTranslator({ locale: 'en', source: en, onIssue: (issue) => issues.push(issue) });
    expect(t('home.greeting')).toBe('Hello {name}');
    expect(issues).toEqual([{ kind: 'missing-param', key: 'home.greeting', locale: 'en', name: 'name' }]);
  });

  it('strict mode throws on every mistake except a fallback', () => {
    const t = createTranslator({ locale: 'hi', source: en, messages: hi, strict: true });
    expect(t('nav.pass')).toBe('Pass');
    expect(() => t('home.greeting')).toThrow(/i18n missing-param for "home.greeting" in hi \(name\)/);
    expect(() => (t as (key: string) => string)('nav.nope')).toThrow(/i18n unknown-key/);
    expect(() => t('book.classes', { count: 'two' })).toThrow(/i18n bad-number/);
  });
});

describe('catalogue checks', () => {
  it('accepts a clean source catalogue', () => {
    expect(checkSourceCatalogue(en)).toMatchObject({ locale: 'en', total: 5, coverage: 100, errors: [] });
  });

  it('enforces the key convention', () => {
    for (const key of ['nav.home', 'member.signIn.title', 'tone.navHome.predator', 'a.b2']) expect(KEY_PATTERN.test(key)).toBe(true);
    for (const key of ['home', 'Nav.home', 'nav.Home', 'nav..home', 'nav.home.', 'nav home', 'nav-home.x', '__proto__']) expect(KEY_PATTERN.test(key)).toBe(false);
  });

  it('reports bad keys, empty text, stray white space and syntax errors in the source', () => {
    const report = checkSourceCatalogue({ Home: 'x', 'a.empty': ' ', 'a.space': ' padded', 'a.broken': '{n, plural, one {#}}' });
    expect(report.errors).toEqual([
      'Home: key must look like area.thing (lower camel segments separated by dots)',
      expect.stringMatching(/^a\.broken: plural needs an "other" option/),
      'a.empty: empty message',
      'a.space: leading or trailing white space',
    ]);
  });

  it('measures coverage and lists what is missing', () => {
    const report = checkCatalogue(en, hi, 'hi');
    expect(report).toMatchObject({ locale: 'hi', total: 5, translated: 3, coverage: 60, errors: [] });
    expect(report.missing).toEqual(['home.xp', 'nav.pass']);
    expect(formatReport('member', report)).toBe('member hi: 3/5 keys (60 %), 0 error(s)');
  });

  it('rounds coverage down: 199 of 200 is 99 %, not 100 %', () => {
    const source = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k.n${i}`, 'x']));
    const target = Object.fromEntries(Object.entries(source).slice(0, 199));
    expect(checkCatalogue(source, target, 'hi').coverage).toBe(99);
  });

  it('catches a stale key, an empty translation, a syntax error and changed arguments', () => {
    const report = checkCatalogue(
      en,
      {
        'nav.gone': 'पुराना',
        'nav.home': '  ',
        'nav.pass': ' पास',
        'home.greeting': 'नमस्ते {naam}',
        'book.classes': '{count} क्लासें',
        'home.xp': '{xp, plural, other {#}',
      },
      'hi',
    );
    expect(report.errors).toEqual([
      'nav.gone: not in the source catalogue (renamed or removed?)',
      'book.classes: arguments differ from the source: source reads count:plural; translation reads count:argument',
      'home.greeting: arguments differ from the source: source reads name:argument; translation reads naam:argument',
      expect.stringMatching(/^home\.xp: /),
      'nav.home: empty translation (remove the key to fall back to the source)',
      'nav.pass: leading or trailing white space',
    ]);
    // The padded one still counts as translated; the broken ones do not.
    expect(report.translated).toBe(1);
  });

  it('lets a translation show a number its own way: {n} and {n, number} are interchangeable', () => {
    expect(checkCatalogue(en, { 'home.xp': '{xp} अंक' }, 'hi').errors).toEqual([]);
  });

  it('treats {n} and {n, number} as one argument even when the source uses both', () => {
    const source = { 'x.total': '{n, number} sets ({n} logged)' };
    expect(checkCatalogue(source, { 'x.total': '{n, number} सेट' }, 'hi').errors).toEqual([]);
    expect(checkCatalogue(source, { 'x.total': '{n} सेट ({n, number})' }, 'hi').errors).toEqual([]);
    expect(checkCatalogue(source, { 'x.total': 'सेट' }, 'hi').errors).toEqual(['x.total: arguments differ from the source: source reads n:argument; translation reads (none)']);
  });

  it('refuses a translation that drops an argument the source reads', () => {
    expect(checkCatalogue(en, { 'home.greeting': 'नमस्ते' }, 'hi').errors).toEqual([
      'home.greeting: arguments differ from the source: source reads name:argument; translation reads (none)',
    ]);
  });
});
