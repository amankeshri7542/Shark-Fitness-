/**
 * The languages Shark Fitness can speak.
 *
 * `status` is the gate between a language existing in the code and a member
 * being offered it:
 * - `ready`: every string of the surface is translated and reviewed; shown in
 *   language pickers and chosen automatically from the browser's languages.
 * - `scaffold`: the catalogue exists and the pipeline works, but coverage is
 *   partial. Never chosen automatically and never listed in a picker; only an
 *   explicit request (`?lang=hi`, a stored choice) selects it. A half-translated
 *   screen reads as a broken one, so partial languages stay out of sight.
 *
 * `intl` is the BCP 47 tag handed to `Intl` (numbers, dates, plural rules).
 * India is the market, so English is `en-IN` (lakh/crore grouping, ₹).
 */
export const LOCALES = {
  en: { code: 'en', intl: 'en-IN', name: 'English', nativeName: 'English', dir: 'ltr', status: 'ready' },
  hi: { code: 'hi', intl: 'hi-IN', name: 'Hindi', nativeName: 'हिन्दी', dir: 'ltr', status: 'scaffold' },
} as const satisfies Record<string, LocaleInfo>;

export interface LocaleInfo {
  code: string;
  intl: string;
  name: string;
  nativeName: string;
  dir: 'ltr' | 'rtl';
  status: 'ready' | 'scaffold';
}

export type Locale = keyof typeof LOCALES;

/** The language every catalogue is written in first and falls back to. */
export const SOURCE_LOCALE: Locale = 'en';

export const ALL_LOCALES = Object.keys(LOCALES) as Locale[];

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && Object.hasOwn(LOCALES, value);
}

/** Languages a person may be offered. */
export function readyLocales(): Locale[] {
  return ALL_LOCALES.filter((code) => LOCALES[code].status === 'ready');
}

/** `hi`, `hi-IN`, `HI_in` → `hi`; anything unsupported → null. */
export function matchLocale(tag: unknown): Locale | null {
  if (typeof tag !== 'string' || tag.length === 0 || tag.length > 35) return null;
  const primary = tag.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  return isLocale(primary) ? primary : null;
}

/**
 * The first supported language among `candidates` (most wanted first), else
 * the source language. Scaffold languages are skipped unless the caller says
 * the candidates are an explicit choice (`allowScaffold`).
 */
export function negotiateLocale(candidates: ReadonlyArray<unknown>, options: { allowScaffold?: boolean } = {}): Locale {
  for (const candidate of candidates) {
    const locale = matchLocale(candidate);
    if (locale && (options.allowScaffold || LOCALES[locale].status === 'ready')) return locale;
  }
  return SOURCE_LOCALE;
}
