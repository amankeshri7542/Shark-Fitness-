import { createTranslator, type Locale, type Translator } from '@shark/i18n';
import { ptEn, type PtMessageKey } from '../i18n/en-pt';
import { ptHi } from '../i18n/hi-pt';
import { useLocale } from './i18n';

/**
 * The personal training strings (S07, K-66), translated like the rest of the
 * app but kept out of the main chunk: only the PT screen, Train and Book
 * import this module, and each is its own lazy route chunk, so these
 * catalogues travel in a shared chunk loaded with them (lib/i18n.ts explains
 * why the main chunk carries English only). The language is the app's
 * (`useLocale`), so a member who switches language switches here too.
 */

export type { PtMessageKey };
export type PtT = Translator<PtMessageKey>;

const CATALOGUES: Partial<Record<Locale, Partial<Record<PtMessageKey, string>>>> = { hi: ptHi };

const translators = new Map<Locale, PtT>();

export function ptTranslator(locale: Locale): PtT {
  let translator = translators.get(locale);
  if (!translator) {
    translator = createTranslator({
      locale,
      source: ptEn,
      messages: CATALOGUES[locale] ?? {},
      // As in lib/i18n.ts: a wrong key or a missing value fails a test; in the app it is reported once.
      strict: import.meta.env.MODE === 'test',
      onIssue: (issue) => {
        if (issue.kind !== 'fallback') console.warn(`[i18n] ${issue.kind} "${issue.key}" (${issue.locale})`);
      },
    });
    translators.set(locale, translator);
  }
  return translator;
}

/** `const t = usePtT(); t('pt.title')`. Re-renders when the language changes. */
export function usePtT(): PtT {
  return ptTranslator(useLocale((state) => state.locale));
}
