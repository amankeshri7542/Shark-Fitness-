import { LOCALES, SOURCE_LOCALE, type Locale } from './locales.js';
import { MessageSyntaxError, formatMessage, parseMessage, type MessageNode, type MessageParams } from './message.js';

/** A catalogue: message key → ICU message. The source (English) one is complete. */
export type Messages = Readonly<Record<string, string>>;

export type I18nIssue =
  /** The key is in no catalogue: a typo, or a string that was never added. */
  | { kind: 'unknown-key'; key: string; locale: Locale }
  /** The active language has no translation; the source language was shown. */
  | { kind: 'fallback'; key: string; locale: Locale }
  /** The message does not parse; the source language (or the raw text) was shown. */
  | { kind: 'syntax'; key: string; locale: Locale; detail: string }
  /** The caller did not pass a value the message reads. */
  | { kind: 'missing-param'; key: string; locale: Locale; name: string }
  /** A plural or number argument was not a finite number. */
  | { kind: 'bad-number'; key: string; locale: Locale; name: string }
  /** A value with no text (an object without a prototype); the placeholder was shown. */
  | { kind: 'bad-value'; key: string; locale: Locale; name: string };

export interface TranslatorOptions<M extends Messages> {
  locale: Locale;
  /** The source-language catalogue: complete, and what every lookup falls back to. */
  source: M;
  /** The active language's catalogue. Omit (or pass `source`) for the source language. */
  messages?: Readonly<Partial<Record<keyof M & string, string>>>;
  /**
   * Called for everything that did not go to plan. Production reports these
   * once each; tests pass `strict` instead so a mistake fails the test.
   */
  onIssue?: (issue: I18nIssue) => void;
  /** Throw on any issue except `fallback` (a scaffold language falls back by design). */
  strict?: boolean;
}

export interface Translator<K extends string = string> {
  (key: K, params?: MessageParams): string;
  readonly locale: Locale;
  /** The tag for `Intl` (`en-IN`, `hi-IN`). */
  readonly intlLocale: string;
  /** Whether the active language has its own text for `key` (no fallback). */
  translated(key: K): boolean;
}

/** Parsed messages, shared by every translator: a catalogue is parsed once. */
const parsed = new Map<string, MessageNode[] | MessageSyntaxError>();

function parse(message: string): MessageNode[] | MessageSyntaxError {
  let nodes = parsed.get(message);
  if (!nodes) {
    try {
      nodes = parseMessage(message);
    } catch (error) {
      if (!(error instanceof MessageSyntaxError)) throw error;
      nodes = error;
    }
    parsed.set(message, nodes);
  }
  return nodes;
}

/** A catalogue's own text for `key`. Empty or white-space-only text is no text (checkCatalogue calls it empty too). */
const own = (catalogue: Readonly<Record<string, string | undefined>> | undefined, key: string): string | undefined => {
  if (!catalogue || !Object.hasOwn(catalogue, key)) return undefined;
  const value = catalogue[key];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
};

export function createTranslator<M extends Messages>(options: TranslatorOptions<M>): Translator<keyof M & string> {
  const { locale, source, strict = false } = options;
  // The source language reads the source catalogue. Any other language reads its own, and has no
  // text of its own when it has no catalogue: everything falls back, nothing is "translated".
  const isSource = locale === SOURCE_LOCALE;
  const messages = isSource ? undefined : (options.messages as Readonly<Record<string, string | undefined>> | undefined);

  const report = (issue: I18nIssue): void => {
    if (strict && issue.kind !== 'fallback') {
      const detail = 'name' in issue ? ` (${issue.name})` : 'detail' in issue ? `: ${issue.detail}` : '';
      throw new Error(`i18n ${issue.kind} for "${issue.key}" in ${issue.locale}${detail}`);
    }
    options.onIssue?.(issue);
  };

  const translate = (key: string, params: MessageParams = {}): string => {
    // A message is always rendered with the plural rules and number format of
    // the language it is written in, so an English fallback inside a Hindi
    // screen still says "1 class", not a Hindi plural of an English word.
    const candidates: Array<{ text: string; locale: Locale }> = [];
    const translatedText = own(messages, key);
    if (translatedText !== undefined) candidates.push({ text: translatedText, locale });
    else if (!isSource && own(source, key) !== undefined) report({ kind: 'fallback', key, locale });
    const sourceText = own(source, key);
    if (sourceText !== undefined) candidates.push({ text: sourceText, locale: SOURCE_LOCALE });

    if (candidates.length === 0) {
      report({ kind: 'unknown-key', key, locale });
      return key;
    }
    for (const candidate of candidates) {
      const nodes = parse(candidate.text);
      if (nodes instanceof MessageSyntaxError) {
        report({ kind: 'syntax', key, locale: candidate.locale, detail: nodes.message });
        continue;
      }
      return formatMessage(nodes, params, LOCALES[candidate.locale].intl, (issue) => report({ ...issue, key, locale: candidate.locale }));
    }
    // Nothing parsed: show the text as written rather than nothing at all.
    return candidates[candidates.length - 1]!.text;
  };

  return Object.assign(translate, {
    locale,
    intlLocale: LOCALES[locale].intl,
    translated: (key: string) => own(isSource ? source : messages, key) !== undefined,
  }) as Translator<keyof M & string>;
}
