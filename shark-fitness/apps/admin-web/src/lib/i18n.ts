import { create } from 'zustand';
import { LOCALES, createTranslator, matchLocale, negotiateLocale, type I18nIssue, type Locale, type Translator } from '@shark/i18n';
import { MODULES, isModuleKey, type NavModule } from '@shark/domain';
import { en, moduleMessageKey, type MessageKey } from '../i18n/en';
import { hi } from '../i18n/hi';

/**
 * The staff console's language (docs/adr/0005-i18n-foundation.md). Same rules
 * as the member app (apps/member-pwa/src/lib/i18n.ts): an explicit `?lang=`
 * first, then the remembered choice, then the browser's languages, then
 * English; a scaffold language only by explicit choice and only for the tab.
 */

export type { MessageKey };
export type T = Translator<MessageKey>;

export const LOCALE_STORAGE_KEY = 'shark.admin.locale';

const CATALOGUES: Record<Locale, Partial<Record<MessageKey, string>>> = { en, hi };

interface LocaleSources {
  search: string;
  tabChoice: string | null;
  deviceChoice: string | null;
  languages: readonly string[];
}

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
    return null;
  }
}

function remember(locale: Locale): void {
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

export function applyDocumentLanguage(locale: Locale = useLocale.getState().locale): void {
  document.documentElement.lang = LOCALES[locale].intl;
  document.documentElement.dir = LOCALES[locale].dir;
}

const reported = new Set<string>();
function report(issue: I18nIssue): void {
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
    // The catalogue's type is named rather than inferred: inferring it from
    // `en` (over a thousand literal keys plus the nav and module templates)
    // passes TypeScript's union-size limit (TS2590) once S06 added its keys.
    translator = createTranslator<Record<MessageKey, string>>({
      locale,
      source: en,
      messages: CATALOGUES[locale],
      strict: import.meta.env.MODE === 'test',
      onIssue: report,
    });
    translators.set(locale, translator);
  }
  return translator;
}

/** `const t = useT(); t('shell.signOut')`. Re-renders when the language changes. */
export function useT(): T {
  return translatorFor(useLocale((state) => state.locale));
}

/** A module's name in the current language; the model's own label for a module the catalogue does not know yet. */
export function navLabel(t: T, module: Pick<NavModule, 'key' | 'label'>): string {
  const key = `nav.${module.key}` as const;
  return Object.hasOwn(en, key) ? t(key) : module.label;
}

/** A sellable module's name (S03) in the current language; the key itself for one nobody has heard of. */
export function moduleLabel(t: T, key: string): string {
  const messageKey = moduleMessageKey(key);
  if (Object.hasOwn(en, messageKey)) return t(messageKey);
  return isModuleKey(key) ? MODULES[key].label : key;
}
