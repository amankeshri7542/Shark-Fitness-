import { createTranslator, type Locale, type Translator } from '@shark/i18n';
import { useLocale } from './i18n';

/**
 * A screen's own catalogue (S08), translated like the rest of the app but kept
 * out of the main chunk.
 *
 * Only English ships in the main chunk (lib/i18n.ts, K-61) and that chunk sits
 * under the 250 KiB precache limit (vite.config.ts). Every screen behind sign-in
 * is a lazy route chunk, so its strings live in `src/i18n/en-<area>.ts` and
 * `hi-<area>.ts` and are imported by the screen itself: they arrive with the
 * screen, English and Hindi together (as lib/i18n-pt.ts does for personal
 * training). The language is the app's (`useLocale`), so a member who switches
 * language switches here too. The rules are en.ts's: `area.thing` keys, ICU
 * messages, one sentence per message, never joined fragments. The catalogue
 * test (src/i18n/__tests__/screens.test.ts) checks every pair it finds.
 *
 *   const useHomeT = screenCatalogue(homeEn, { hi: homeHi });
 *   const t = useHomeT(); t('home.today.title')
 */
export function screenCatalogue<K extends string>(
  source: Readonly<Record<K, string>>,
  translations: Partial<Record<Locale, Partial<Record<K, string>>>>,
): (() => Translator<K>) & { translator: (locale: Locale) => Translator<K> } {
  const translators = new Map<Locale, Translator<K>>();
  const translator = (locale: Locale): Translator<K> => {
    let made = translators.get(locale);
    if (!made) {
      made = createTranslator({
        locale,
        source: source as Record<K, string>,
        messages: translations[locale] ?? ({} as Partial<Record<K, string>>),
        // As in lib/i18n.ts: a wrong key or a missing value fails a test; in the app it is reported once.
        strict: import.meta.env.MODE === 'test',
        onIssue: (issue) => {
          if (issue.kind !== 'fallback') console.warn(`[i18n] ${issue.kind} "${issue.key}" (${issue.locale})`);
        },
      }) as Translator<K>;
      translators.set(locale, made);
    }
    return made;
  };
  const useScreenT = (): Translator<K> => translator(useLocale((state) => state.locale));
  return Object.assign(useScreenT, { translator });
}

/**
 * A message with **bold** runs, for the few sentences that name a button the
 * member has to find ("Tap **Share**"). The marker is the catalogue's, so a
 * translation can put the bold words where its own grammar puts them; a
 * message with no marker comes back as it is.
 */
export function withBold(text: string): Array<string | { bold: string }> {
  return text.split('**').map((part, i) => (i % 2 === 1 ? { bold: part } : part)).filter((part) => part !== '');
}
