import { createTranslator, type Locale, type Translator } from '@shark/i18n';
import { communityEn, type CommunityMessageKey } from '../i18n/en-community';
import { communityHi } from '../i18n/hi-community';
import { useLocale } from './i18n';

/**
 * The community and data strings (S08): gym board, leaderboards, steps and
 * sleep, privacy centre, notification settings. Translated like the rest of
 * the app but kept out of the main chunk, as lib/i18n-pt.ts explains: only
 * lazy route chunks import this module. The language is the app's
 * (`useLocale`), so a member who switches language switches here too.
 */

export type { CommunityMessageKey };
export type CommunityT = Translator<CommunityMessageKey>;

const CATALOGUES: Partial<Record<Locale, Partial<Record<CommunityMessageKey, string>>>> = { hi: communityHi };

const translators = new Map<Locale, CommunityT>();

export function communityTranslator(locale: Locale): CommunityT {
  let translator = translators.get(locale);
  if (!translator) {
    translator = createTranslator({
      locale,
      source: communityEn,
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

/** `const t = useCommunityT(); t('board.title')`. Re-renders when the language changes. */
export function useCommunityT(): CommunityT {
  return communityTranslator(useLocale((state) => state.locale));
}
