import { create } from 'zustand';
import { LOCALES, createTranslator, matchLocale, negotiateLocale, type I18nIssue, type Locale, type Translator } from '@shark/i18n';
import { en, type MessageKey } from '../i18n/en';

/**
 * The member app's language (docs/adr/0005-i18n-foundation.md).
 *
 * Which language: an explicit choice first (`?lang=` on the URL, then the
 * choice this device remembers), then the browser's languages, then English.
 * Only an explicit choice can select a scaffold language. A scaffold language
 * asked for by a link (`?lang=hi`) lasts for this tab only, so a stray link
 * can never leave a member's phone in a half-translated app; one the member
 * picks on Profile's language switch is remembered on the device (S08), like
 * English, because they chose it knowing it is a draft.
 *
 * S08: the choice is also saved to the member's preferences on the server
 * (`viewer.preferences.locale`, lib/locale-preference.ts). Once signed in, the
 * saved choice wins over this device's, so the member's language follows them
 * from phone to phone. Hindi is never picked from the browser's languages
 * while it is a scaffold (a draft translation): see `negotiateLocale`.
 *
 * Only English ships in the main chunk (K-61, S07). Every other catalogue is
 * its own chunk, loaded before the first render when it is the starting
 * language (main.tsx awaits `localeReady`) or when the member switches to it.
 * Those chunks are not in vite.config.ts's ONLINE_ONLY_SCREENS, so the
 * service worker precaches them and a Hindi member who opens the app offline
 * still gets Hindi.
 */

export type { MessageKey };
export type T = Translator<MessageKey>;

export const LOCALE_STORAGE_KEY = 'shark.member.locale';

type Catalogue = Partial<Record<MessageKey, string>>;

/** Catalogues in memory. English is always here: it is the source and the fallback. */
const catalogues: Partial<Record<Locale, Catalogue>> = { en };

/** One loader per language that is not English. Vite turns each into its own chunk. */
const LOADERS: Record<Exclude<Locale, 'en'>, () => Promise<Catalogue>> = {
  hi: () => import('../i18n/hi').then((module) => module.hi),
};

const loading = new Map<Locale, Promise<void>>();
const translators = new Map<Locale, T>();

/** True when this language's text is in memory, so switching to it is instant. */
export function catalogueReady(locale: Locale): boolean {
  return catalogues[locale] !== undefined;
}

/**
 * Fetch a language's catalogue (from the precache when offline). Safe to call
 * any number of times; a failed load can be tried again.
 */
export function loadCatalogue(locale: Locale): Promise<void> {
  if (catalogueReady(locale) || locale === 'en') return Promise.resolve();
  let pending = loading.get(locale);
  if (!pending) {
    pending = LOADERS[locale]()
      .then((messages) => {
        catalogues[locale] = messages;
        translators.delete(locale);
      })
      .finally(() => loading.delete(locale));
    loading.set(locale, pending);
  }
  return pending;
}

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

/**
 * `device`: remembered on this phone (a ready language, or any language the
 * member picked on the switch or saved on the server). `tab`: this tab only (a
 * scaffold language asked for by a link).
 */
type Persistence = 'device' | 'tab';

function remember(locale: Locale, persistence?: Persistence): void {
  // A ready language is remembered on the device; a scaffold one for this tab only, unless the member chose it.
  const onDevice = persistence ? persistence === 'device' : LOCALES[locale].status === 'ready';
  try {
    if (onDevice) {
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
  /**
   * Switch language. The choice is remembered at once; the screen changes
   * when the catalogue is in memory (at once for English or a language
   * already loaded, otherwise after its chunk arrives). If the chunk cannot
   * be loaded the app stays in the language it was in. `persistence: 'device'`
   * keeps a scaffold language on this phone too (the member chose it).
   */
  setLocale: (locale: Locale, options?: { persistence?: Persistence }) => Promise<void>;
}

/** The latest language asked for, so a slow load cannot overwrite a later choice. */
let requested: Locale | null = null;

export const useLocale = create<LocaleState>((set) => ({
  locale: 'en',
  setLocale: (locale, options = {}) => {
    requested = locale;
    remember(locale, options.persistence);
    const apply = (): void => {
      if (requested !== locale) return;
      applyDocumentLanguage(locale);
      set({ locale });
    };
    if (catalogueReady(locale)) {
      apply();
      return Promise.resolve();
    }
    return loadCatalogue(locale).then(apply, (error: unknown) => {
      console.warn(`[i18n] could not load "${locale}"`, error);
    });
  },
}));

function prepareStartingLocale(): Promise<void> {
  const locale = startingLocale();
  if (locale === 'en') return Promise.resolve();
  requested = locale;
  return loadCatalogue(locale).then(
    () => {
      if (requested === locale) useLocale.setState({ locale });
    },
    (error: unknown) => console.warn(`[i18n] could not load "${locale}"`, error),
  );
}

/**
 * Settles once the starting language is ready (or has failed and the app
 * stays in English). main.tsx awaits it before the first render, so a Hindi
 * member never sees an English frame flash first.
 */
export const localeReady: Promise<void> = prepareStartingLocale();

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


function makeTranslator(locale: Locale): T {
  return createTranslator({
    locale,
    source: en,
    messages: catalogues[locale] ?? {},
    // In tests a wrong key or a missing value fails the test; in the app it is reported once.
    strict: import.meta.env.MODE === 'test',
    onIssue: report,
  });
}

export function translatorFor(locale: Locale): T {
  // Not loaded yet: English for now, and not kept, so the real catalogue is used once it arrives.
  if (!catalogueReady(locale)) return makeTranslator(locale);
  let translator = translators.get(locale);
  if (!translator) {
    translator = makeTranslator(locale);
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
