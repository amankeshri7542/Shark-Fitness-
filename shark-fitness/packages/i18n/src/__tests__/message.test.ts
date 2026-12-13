import { describe, expect, it } from 'vitest';
import { MessageSyntaxError, argumentsOf, formatMessage, parseMessage, type FormatIssue, type MessageParams } from '../message.js';

const format = (message: string, params: MessageParams = {}, locale = 'en-IN', issues: FormatIssue[] = []): string =>
  formatMessage(parseMessage(message), params, locale, (issue) => issues.push(issue));

describe('plain text and arguments', () => {
  it('returns text untouched', () => {
    expect(format('Book a class')).toBe('Book a class');
    expect(format('')).toBe('');
  });

  it('inserts a value exactly as given', () => {
    expect(format('Hello {name}', { name: 'Aman' })).toBe('Hello Aman');
    expect(format('{a}{b} · {a}', { a: 'x', b: 'y' })).toBe('xy · x');
    // A plain argument never groups digits: a member number or a year stays as it is.
    expect(format('Member {no} since {year}', { no: 40219, year: 2026 })).toBe('Member 40219 since 2026');
  });

  it('allows white space around a name', () => {
    expect(format('Hi { name }', { name: 'Riya' })).toBe('Hi Riya');
  });

  it('formats {n, number} for the locale, with Latin digits in Hindi too', () => {
    expect(format('{n, number} XP', { n: 1234567 })).toBe('12,34,567 XP');
    expect(format('{n, number} XP', { n: 1234567 }, 'hi-IN')).toBe('12,34,567 XP');
    expect(format('{n, number}', { n: 72.456 })).toBe('72.46');
  });
});

describe('apostrophes', () => {
  it('leaves ordinary apostrophes alone', () => {
    expect(format("Don't stop. It's {name}'s turn.", { name: 'Kavya' })).toBe("Don't stop. It's Kavya's turn.");
  });

  it("writes '' as one apostrophe and quotes braces and # literally", () => {
    expect(format("It''s on")).toBe("It's on");
    expect(format("Use '{name}' as the placeholder")).toBe('Use {name} as the placeholder');
    expect(format("'{'{name}'}'", { name: 'x' })).toBe('{x}');
    expect(format("{n, plural, other {'#'# done}}", { n: 3 })).toBe('#3 done');
  });

  it('refuses an unclosed quote', () => {
    expect(() => parseMessage("broken '{ here")).toThrow(MessageSyntaxError);
  });

  it("quotes # only where # means something, as ICU does: outside a plural '#' keeps its apostrophes", () => {
    expect(format("Rank '#'1")).toBe("Rank '#'1");
    expect(format("Locker '#12'")).toBe("Locker '#12'");
  });
});

describe('plural', () => {
  const classes = '{count, plural, =0 {No classes today} one {# class today} other {# classes today}}';

  it('picks the exact branch first, then the category', () => {
    expect(format(classes, { count: 0 })).toBe('No classes today');
    expect(format(classes, { count: 1 })).toBe('1 class today');
    expect(format(classes, { count: 2 })).toBe('2 classes today');
    expect(format(classes, { count: 1200 })).toBe('1,200 classes today');
  });

  it('uses the language\'s own plural rules: Hindi counts 0 and 1 as "one"', () => {
    const days = '{count, plural, one {# दिन बाकी} other {# दिन बाकी हैं}}';
    expect(format(days, { count: 0 }, 'hi-IN')).toBe('0 दिन बाकी');
    expect(format(days, { count: 1 }, 'hi-IN')).toBe('1 दिन बाकी');
    expect(format(days, { count: 2 }, 'hi-IN')).toBe('2 दिन बाकी हैं');
    // English: only exactly 1 is "one".
    expect(format('{count, plural, one {one} other {other}}', { count: 0 })).toBe('other');
    expect(format('{count, plural, one {one} other {other}}', { count: 1.5 })).toBe('other');
  });

  it('picks the category of the number it shows: a fraction shown as "1" is singular', () => {
    // # shows at most two decimals, so 1.004 and 0.999 read "1"; the branch must agree.
    expect(format(classes, { count: 1.004 })).toBe('1 class today');
    expect(format(classes, { count: 0.999 })).toBe('1 class today');
    expect(format(classes, { count: 1.5 })).toBe('1.5 classes today');
    expect(format('{count, plural, one {# दिन बाकी} other {# दिन बाकी हैं}}', { count: 1.004 }, 'hi-IN')).toBe('1 दिन बाकी');
    expect(format('{count, plural, one {# दिन बाकी} other {# दिन बाकी हैं}}', { count: 2.001 }, 'hi-IN')).toBe('2 दिन बाकी हैं');
  });

  it('reads =N as a number, as ICU does: =01 is =1, and both at once is a duplicate', () => {
    expect(format('{n, plural, =01 {just one} other {# of them}}', { n: 1 })).toBe('just one');
    expect(() => parseMessage('{n, plural, =1 {a} =01 {b} other {c}}')).toThrow(/duplicate option/);
  });

  it('shows minus zero as zero', () => {
    expect(format('{n, plural, one {# class} other {# classes}}', { n: -0 })).toBe('0 classes');
    expect(format('{n, number}', { n: -0.001 })).toBe('0');
  });

  it('falls back to "other" when the category has no branch', () => {
    expect(format('{n, plural, other {# sets}}', { n: 1 })).toBe('1 sets');
  });

  it('nests an argument and a select inside a branch', () => {
    const message = '{count, plural, one {{name} has # pause day} other {{name} has # pause days}}';
    expect(format(message, { count: 1, name: 'Rohit' })).toBe('Rohit has 1 pause day');
    expect(format(message, { count: 12, name: 'Rohit' })).toBe('Rohit has 12 pause days');
  });

  it('treats # outside a plural as a plain character', () => {
    expect(format('Locker #{n}', { n: 7 })).toBe('Locker #7');
  });

  it('needs an "other" branch and real categories', () => {
    expect(() => parseMessage('{n, plural, one {# day}}')).toThrow(/needs an "other" option/);
    expect(() => parseMessage('{n, plural, lots {# days} other {#}}')).toThrow(/not a plural category/);
    expect(() => parseMessage('{n, plural, one {a} one {b} other {c}}')).toThrow(/duplicate option/);
  });
});

describe('select', () => {
  const message = '{role, select, trainer {Your clients} reception {Front desk} other {Your day}}';

  it('picks the matching branch, else other', () => {
    expect(format(message, { role: 'trainer' })).toBe('Your clients');
    expect(format(message, { role: 'owner' })).toBe('Your day');
  });

  it('never matches a branch through the prototype chain', () => {
    for (const role of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(format(message, { role })).toBe('Your day');
    }
  });

  it('needs an "other" branch and has no =N keys', () => {
    expect(() => parseMessage('{role, select, trainer {x}}')).toThrow(/needs an "other" option/);
    expect(() => parseMessage('{role, select, =1 {x} other {y}}')).toThrow(MessageSyntaxError);
  });
});

describe('syntax errors say where', () => {
  it.each([
    ['Hello {name', /expected/],
    ['Hello }', /unexpected "}"/],
    ['{}', /expected a name/],
    ['{1abc}', /expected a name/],
    ['{name, date}', /unsupported format "date"/],
    ['{n, plural, other {x}', /unclosed argument|expected/],
    ['{n, plural, other {{a, select, other {{b, select, other {{c, select, other {{d, select, other {x}}}}}}}}}}', /nested too deeply/],
  ])('%s', (source, message) => {
    expect(() => parseMessage(source)).toThrow(message);
    expect(() => parseMessage(source)).toThrow(MessageSyntaxError);
  });

  it('carries the position and does not echo an enormous message back', () => {
    try {
      parseMessage(`${'x'.repeat(500)}}`);
      throw new Error('expected a syntax error');
    } catch (error) {
      expect(error).toBeInstanceOf(MessageSyntaxError);
      expect((error as MessageSyntaxError).position).toBe(500);
      expect((error as Error).message.length).toBeLessThan(160);
    }
  });
});

describe('values are text, never syntax', () => {
  it('does not re-read braces, plurals or markup inside a value', () => {
    expect(format('Hi {name}', { name: '{count, plural, other {#}}' })).toBe('Hi {count, plural, other {#}}');
    expect(format('Hi {name}', { name: '{name}' })).toBe('Hi {name}');
    expect(format('Hi {name}', { name: '<img src=x onerror=alert(1)>' })).toBe('Hi <img src=x onerror=alert(1)>');
    expect(format("Hi {name}", { name: "'{'" })).toBe("Hi '{'");
  });

  it('reads only own properties of the params object', () => {
    const issues: FormatIssue[] = [];
    expect(format('{constructor} {toString} {__proto__}', {}, 'en-IN', issues)).toBe('{constructor} {toString} {__proto__}');
    expect(issues.map((i) => i.kind)).toEqual(['missing-param', 'missing-param', 'missing-param']);
  });

  it('handles Hindi, emoji and very long values without altering them', () => {
    const name = 'अमन 🦈 मेहरा';
    expect(format('नमस्ते {name}', { name }, 'hi-IN')).toBe(`नमस्ते ${name}`);
    const long = '🦈'.repeat(50_000);
    expect(format('{a}', { a: long })).toBe(long);
  });
});

describe('a missing or wrong value never throws', () => {
  it('shows the placeholder and reports it', () => {
    const issues: FormatIssue[] = [];
    expect(format('Hello {name}, {n, number} left', {}, 'en-IN', issues)).toBe('Hello {name}, {n} left');
    expect(issues).toEqual([
      { kind: 'missing-param', name: 'name' },
      { kind: 'missing-param', name: 'n' },
    ]);
  });

  it('renders the "other" branch of a plural or select with no value', () => {
    const issues: FormatIssue[] = [];
    expect(format('{count, plural, one {# class} other {# classes}}', {}, 'en-IN', issues)).toBe('{count} classes');
    expect(format('{role, select, a {A} other {Someone}}', {}, 'en-IN', issues)).toBe('Someone');
    expect(issues).toHaveLength(2);
  });

  it('reports a plural or number given text, NaN or Infinity, and still renders', () => {
    const issues: FormatIssue[] = [];
    expect(format('{count, plural, one {# class} other {# classes}}', { count: 'many' }, 'en-IN', issues)).toBe('many classes');
    expect(format('{count, plural, one {# class} other {# classes}}', { count: Number.NaN }, 'en-IN', issues)).toBe('NaN classes');
    expect(format('{n, number}', { n: Number.POSITIVE_INFINITY }, 'en-IN', issues)).toBe('Infinity');
    expect(issues.map((i) => i.kind)).toEqual(['bad-number', 'bad-number', 'bad-number']);
  });
});

describe('argumentsOf', () => {
  it('lists every argument once, with how it is read, including nested ones', () => {
    const nodes = parseMessage('{count, plural, one {{name} has # day} other {{name} has # days}} · {total, number} · {role, select, a {x} other {{extra}}}');
    expect(argumentsOf(nodes)).toEqual([
      { name: 'count', type: 'plural' },
      { name: 'extra', type: 'argument' },
      { name: 'name', type: 'argument' },
      { name: 'role', type: 'select' },
      { name: 'total', type: 'number' },
    ]);
    expect(argumentsOf(parseMessage('No arguments here'))).toEqual([]);
  });
});
