/**
 * Messages are written in a small, strict subset of ICU MessageFormat:
 *
 *   Hello {name}
 *   {count, plural, =0 {No classes} one {# class} other {# classes}}
 *   {amount, number}
 *   {role, select, trainer {Your clients} other {Your day}}
 *
 * - `{name}` inserts the value as text, exactly as given.
 * - `{n, number}` and `#` inside a plural format the number for the locale.
 * - plural picks an exact `=N` branch first, then the locale's plural category
 *   (`Intl.PluralRules`); `other` is mandatory. select needs `other` too.
 * - `'{'`, `'}'` and (inside a plural) `'#'` are literal; `''` is one
 *   apostrophe; an apostrophe anywhere else (don't, it's) is just an apostrophe.
 *
 * The subset is deliberate: it is what gym copy needs, it parses the same way
 * in every ICU library (so the engine can be swapped without touching a
 * catalogue), and a translator's mistake fails a unit test instead of
 * shipping. Values are only ever inserted as text. Nothing a member typed is
 * parsed as a message, and nothing here produces HTML.
 */

export type MessageNode =
  | string
  | { type: 'argument'; name: string }
  | { type: 'number'; name: string }
  | { type: 'pound' }
  | { type: 'plural'; name: string; options: Record<string, MessageNode[]> }
  | { type: 'select'; name: string; options: Record<string, MessageNode[]> };

export class MessageSyntaxError extends Error {
  constructor(
    message: string,
    readonly position: number,
    readonly source: string,
  ) {
    super(`${message} at ${position} in "${source.length > 80 ? `${source.slice(0, 77)}…` : source}"`);
    this.name = 'MessageSyntaxError';
  }
}

const PLURAL_KEYS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);
const NAME = /^[A-Za-z_][A-Za-z0-9_]*/;
/** Deep nesting is a mistake or an attack on the parser, never copy. */
const MAX_DEPTH = 4;

export function parseMessage(source: string): MessageNode[] {
  let at = 0;

  const fail = (message: string, position = at): never => {
    throw new MessageSyntaxError(message, position, source);
  };
  const skipSpace = (): void => {
    while (at < source.length && /\s/.test(source[at]!)) at += 1;
  };
  const expect = (char: string): void => {
    if (source[at] !== char) fail(`expected "${char}"`);
    at += 1;
  };
  const name = (): string => {
    const match = NAME.exec(source.slice(at));
    if (!match) return fail('expected a name');
    at += match[0].length;
    return match[0];
  };

  function text(inPlural: boolean, nested: boolean): MessageNode[] {
    const nodes: MessageNode[] = [];
    let buffer = '';
    const flush = (): void => {
      if (buffer) nodes.push(buffer);
      buffer = '';
    };
    while (at < source.length) {
      const char = source[at]!;
      if (char === "'") {
        const next = source[at + 1];
        if (next === "'") {
          buffer += "'";
          at += 2;
        } else if (next === '{' || next === '}' || (next === '#' && inPlural)) {
          // ICU quotes # only where # is syntax; elsewhere '#' keeps its apostrophes.
          // Quoted run: literal until the closing apostrophe.
          at += 1;
          let closed = false;
          while (at < source.length) {
            if (source[at] === "'") {
              if (source[at + 1] === "'") {
                buffer += "'";
                at += 2;
                continue;
              }
              at += 1;
              closed = true;
              break;
            }
            buffer += source[at];
            at += 1;
          }
          if (!closed) fail('unclosed quote');
        } else {
          buffer += "'";
          at += 1;
        }
      } else if (char === '{') {
        flush();
        nodes.push(argument(inPlural));
      } else if (char === '}') {
        if (!nested) fail('unexpected "}"');
        break;
      } else if (char === '#' && inPlural) {
        flush();
        nodes.push({ type: 'pound' });
        at += 1;
      } else {
        buffer += char;
        at += 1;
      }
    }
    flush();
    return nodes;
  }

  let depth = 0;
  function argument(inPlural: boolean): MessageNode {
    const start = at;
    expect('{');
    skipSpace();
    const argumentName = name();
    skipSpace();
    if (source[at] === '}') {
      at += 1;
      return { type: 'argument', name: argumentName };
    }
    expect(',');
    skipSpace();
    const kind = name();
    skipSpace();
    if (kind === 'number') {
      expect('}');
      return { type: 'number', name: argumentName };
    }
    if (kind !== 'plural' && kind !== 'select') fail(`unsupported format "${kind}" (use number, plural or select)`, start);
    expect(',');
    depth += 1;
    if (depth > MAX_DEPTH) fail('nested too deeply', start);
    const options: Record<string, MessageNode[]> = Object.create(null) as Record<string, MessageNode[]>;
    for (;;) {
      skipSpace();
      if (source[at] === '}') break;
      if (at >= source.length) fail('unclosed argument', start);
      const keyStart = at;
      let key: string;
      if (source[at] === '=') {
        const digits = /^=\d+/.exec(source.slice(at));
        if (!digits || kind !== 'plural') return fail('expected a plural category or =N');
        // =N is a number in ICU: =01 must match 1, and clash with =1, not sit unreachable beside it.
        key = `=${Number(digits[0].slice(1))}`;
        at += digits[0].length;
      } else {
        key = name();
        if (kind === 'plural' && !PLURAL_KEYS.has(key)) fail(`"${key}" is not a plural category`, keyStart);
      }
      if (key in options) fail(`duplicate option "${key}"`, keyStart);
      skipSpace();
      expect('{');
      options[key] = text(kind === 'plural' ? true : inPlural, true);
      expect('}');
    }
    at += 1;
    depth -= 1;
    if (!('other' in options)) fail(`${kind} needs an "other" option`, start);
    return { type: kind as 'plural' | 'select', name: argumentName, options };
  }

  const nodes = text(false, false);
  if (at < source.length) fail('unexpected "}"');
  return nodes;
}

export type MessageValue = string | number;
export type MessageParams = Readonly<Record<string, MessageValue>>;

export type FormatIssue =
  | { kind: 'missing-param'; name: string }
  | { kind: 'bad-number'; name: string };

const numberFormats = new Map<string, Intl.NumberFormat>();
const pluralRules = new Map<string, Intl.PluralRules>();
const MAX_FRACTION_DIGITS = 2;

function formatNumber(value: number, intlLocale: string): string {
  let format = numberFormats.get(intlLocale);
  if (!format) {
    // Latin digits in every language: a member number, a price and a rep
    // count read the same on the pass, the invoice and the desk's screen.
    // signDisplay 'negative': a value that rounds to zero (-0, -0.001) is shown as 0, never "-0".
    format = new Intl.NumberFormat(intlLocale, { numberingSystem: 'latn', maximumFractionDigits: MAX_FRACTION_DIGITS, signDisplay: 'negative' });
    numberFormats.set(intlLocale, format);
  }
  return format.format(value);
}

function pluralCategory(value: number, intlLocale: string): string {
  let rules = pluralRules.get(intlLocale);
  if (!rules) {
    // Rounded like `#` is shown, so 1.004 (shown "1") is "one", not "1 classes".
    rules = new Intl.PluralRules(intlLocale, { maximumFractionDigits: MAX_FRACTION_DIGITS });
    pluralRules.set(intlLocale, rules);
  }
  return rules.select(value);
}

/**
 * Renders a parsed message. Never throws: a missing value renders as
 * `{name}` and is reported through `onIssue`, so a member sees an odd word,
 * not a blank screen, and the report tells us which message to fix.
 */
export function formatMessage(nodes: MessageNode[], params: MessageParams, intlLocale: string, onIssue?: (issue: FormatIssue) => void): string {
  const valueOf = (name: string): MessageValue | undefined => (Object.hasOwn(params, name) ? params[name] : undefined);

  const render = (list: MessageNode[], pound: string | null): string => {
    let out = '';
    for (const node of list) {
      if (typeof node === 'string') {
        out += node;
        continue;
      }
      if (node.type === 'pound') {
        out += pound ?? '#';
        continue;
      }
      const value = valueOf(node.name);
      if (value === undefined || value === null) {
        onIssue?.({ kind: 'missing-param', name: node.name });
        if (node.type === 'plural' || node.type === 'select') out += render(node.options.other!, node.type === 'plural' ? `{${node.name}}` : pound);
        else out += `{${node.name}}`;
        continue;
      }
      switch (node.type) {
        case 'argument':
          out += String(value);
          break;
        case 'number':
          if (typeof value !== 'number' || !Number.isFinite(value)) {
            onIssue?.({ kind: 'bad-number', name: node.name });
            out += String(value);
          } else out += formatNumber(value, intlLocale);
          break;
        case 'plural': {
          if (typeof value !== 'number' || !Number.isFinite(value)) {
            onIssue?.({ kind: 'bad-number', name: node.name });
            out += render(node.options.other!, String(value));
            break;
          }
          const exact = node.options[`=${value}`];
          const branch = exact ?? node.options[pluralCategory(value, intlLocale)] ?? node.options.other!;
          out += render(branch, formatNumber(value, intlLocale));
          break;
        }
        case 'select': {
          const key = String(value);
          out += render(Object.hasOwn(node.options, key) ? node.options[key]! : node.options.other!, pound);
          break;
        }
      }
    }
    return out;
  };

  return render(nodes, null);
}

export interface ArgumentUse {
  name: string;
  type: 'argument' | 'number' | 'plural' | 'select';
}

/** Every argument a message reads, with how it reads it. Sorted, deduplicated. */
export function argumentsOf(nodes: MessageNode[]): ArgumentUse[] {
  const seen = new Map<string, ArgumentUse>();
  const walk = (list: MessageNode[]): void => {
    for (const node of list) {
      if (typeof node === 'string' || node.type === 'pound') continue;
      seen.set(`${node.name}:${node.type}`, { name: node.name, type: node.type });
      if (node.type === 'plural' || node.type === 'select') for (const branch of Object.values(node.options)) walk(branch);
    }
  };
  walk(nodes);
  return [...seen.values()].sort((a, b) => (a.name === b.name ? a.type.localeCompare(b.type) : a.name.localeCompare(b.name)));
}
