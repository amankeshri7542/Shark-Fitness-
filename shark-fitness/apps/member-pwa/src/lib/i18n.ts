import { create } from 'zustand';
import { LOCALES, createTranslator, matchLocale, negotiateLocale, type I18nIssue, type Locale, type Translator } from '@shark/i18n';
import { en, type MessageKey } from '../i18n/en';
import { hi } from '../i18n/hi';

/**
 * The member app's language (docs/adr/0005-i18n-foundation.md).
 *
 * Which language: an explicit choice first (`?lang=` on the URL, then the
 * choice this device remembers), then the browser's languages, then English.
 * Only an explicit choice can select a scaffold language, and for a scaffold
 * language the choice lasts for this tab only, so a stray link can never
 * leave a member's phone in a half-translated app.
 *
 * In S01 the choice lives on the device. S08 moves it to the member's saved
 * preferences so messages the server writes can follow it.
 */

export type { MessageKey };
export type T = Translator<MessageKey>;

export const LOCALE_STORAGE_KEY = 'shark.member.locale';

const CATALOGUES: Record<Locale, Partial<Record<MessageKey, string>>> = { en, hi };

/** Languages that have their own predator voice. Elsewhere the plain register is used. */
export const PREDATOR_VOICE_LOCALES: readonly Locale[] = ['en'];

interface LocaleSources {
  /** `location.search` */
  search: string;
  /** This tab's choice (sessionStorage). */
  tabChoice: string | null;
  /** This device's choice (localStorage). */
  deviceChoice: string | null;
  /** `navigator.languages` */
  languages: readonly string[];
}

/** The pure half of language selection, so every rule is testable without a browser. */
export function chooseLocale(sources: LocaleSources): { locale: Locale; explicit: boolean } {
  const asked = matchLocale(new URLSearchParams(sources.search).get('lang'));
  if (asked) return { locale: asked, explicit: true };
  const remembered = matchLocale(sources.tabChoice) ?? matchLocale(sources.deviceChoice);
  if (remembered) return { locale: remembered, explicit: false };
  return { locale: negotiateLocale(sources.languages), explicit: false };
}

function read(storage: () => Storage, key: string): string | null {
  try {
    return storage().getItem(key);
  } catch {
    return null; // Private mode or storage disabled: fall through to the browser's languages.
  }
}

function remember(locale: Locale): void {
  // A ready language is remembered on the device; a scaffold one for this tab only.
  const ready = LOCALES[locale].status === 'ready';
  try {
    if (ready) {
      localStorage.setItem(LOCALE_STORAGE_KEY, locale);
      sessionStorage.removeItem(LOCALE_STORAGE_KEY);
    } else {
      sessionStorage.setItem(LOCALE_STORAGE_KEY, locale);
    }
  } catch {
    /* The choice still applies for this visit. */
  }
}

function startingLocale(): Locale {
  if (typeof window === 'undefined') return 'en';
  const choice = chooseLocale({
    search: window.location.search,
    tabChoice: read(() => sessionStorage, LOCALE_STORAGE_KEY),
    deviceChoice: read(() => localStorage, LOCALE_STORAGE_KEY),
    languages: navigator.languages ?? [navigator.language],
  });
  if (choice.explicit) remember(choice.locale);
  return choice.locale;
}

interface LocaleState {
  locale: Locale;
  setLocale: (locale: Locale) => void;
}

export const useLocale = create<LocaleState>((set) => ({
  locale: startingLocale(),
  setLocale: (locale) => {
    remember(locale);
    applyDocumentLanguage(locale);
    set({ locale });
  },
}));

/** `<html lang>`: what a screen reader uses to pick a voice. */
export function applyDocumentLanguage(locale: Locale = useLocale.getState().locale): void {
  document.documentElement.lang = LOCALES[locale].intl;
  document.documentElement.dir = LOCALES[locale].dir;
}

const reported = new Set<string>();
function report(issue: I18nIssue): void {
  // A scaffold language falls back to English by design; that is not news.
  if (issue.kind === 'fallback') return;
  const id = `${issue.kind}:${issue.locale}:${issue.key}`;
  if (reported.has(id)) return;
  reported.add(id);
  console.warn(`[i18n] ${issue.kind} "${issue.key}" (${issue.locale})`);
}

const translators = new Map<Locale, T>();

export function translatorFor(locale: Locale): T {
  let translator = translators.get(locale);
  if (!translator) {
    translator = createTranslator({
      locale,
      source: en,
      messages: CATALOGUES[locale],
      // In tests a wrong key or a missing value fails the test; in the app it is reported once.
      strict: import.meta.env.MODE === 'test',
      onIssue: report,
    });
    translators.set(locale, translator);
  }
  return translator;
}

/** `const t = useT(); t('shell.loading')`. Re-renders when the language changes. */
export function useT(): T {
  return translatorFor(useLocale((state) => state.locale));
}

/** For code outside React (a toast raised from a store). Reads the language at call time. */
export const t = Object.defineProperties(
  ((key, params) => translatorFor(useLocale.getState().locale)(key, params)) as T,
  {
    locale: { get: () => useLocale.getState().locale },
    intlLocale: { get: () => LOCALES[useLocale.getState().locale].intl },
    translated: { value: (key: MessageKey) => translatorFor(useLocale.getState().locale).translated(key) },
  },
);
