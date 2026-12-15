import { useState } from 'react';
import { LOCALES, type Locale } from '@shark/i18n';
import { chooseLanguage, type SaveOutcome } from '../lib/locale-preference';
import { useLocale } from '../lib/i18n';
import { screenCatalogue } from '../lib/i18n-screen';
import { profileEn } from '../i18n/en-profile';
import { profileHi } from '../i18n/hi-profile';
import { Label } from './primitives';

const useProfileT = screenCatalogue(profileEn, { hi: profileHi });

/** The two languages, each written in itself so a member who cannot read the other still finds theirs. */
const CHOICES: ReadonlyArray<{ locale: Locale; label: 'profile.language.en' | 'profile.language.hi' }> = [
  { locale: 'en', label: 'profile.language.en' },
  { locale: 'hi', label: 'profile.language.hi' },
];

/**
 * English / हिन्दी on Profile (S08). A radio group of two 44 px buttons: the
 * screen switches at once, the choice is remembered on this phone and saved
 * to the member's account (lib/locale-preference.ts), and the line under it
 * says which of those happened. Hindi carries a note that it is a draft
 * translation for as long as `LOCALES.hi.status` is `scaffold`.
 */
export function LanguageSwitch() {
  const t = useProfileT();
  const locale = useLocale((state) => state.locale);
  const [outcome, setOutcome] = useState<SaveOutcome | null>(null);
  const [busy, setBusy] = useState(false);

  const choose = async (next: Locale): Promise<void> => {
    if (next === locale || busy) return;
    setBusy(true);
    setOutcome(null);
    try {
      setOutcome(await chooseLanguage(next));
    } finally {
      setBusy(false);
    }
  };

  const draft = LOCALES.hi.status === 'scaffold';

  return (
    <div data-testid="language-switch">
      <Label>{t('profile.language.title')}</Label>
      <div role="radiogroup" aria-label={t('profile.language.label')} className="mt-2 grid grid-cols-2 border border-line">
        {CHOICES.map((choice, index) => {
          const active = choice.locale === locale;
          return (
            <button
              key={choice.locale}
              type="button"
              role="radio"
              aria-checked={active}
              lang={LOCALES[choice.locale].intl}
              disabled={busy}
              onClick={() => void choose(choice.locale)}
              className={[
                'min-h-11 cursor-pointer px-2 py-2 text-[14px] font-semibold transition-colors disabled:cursor-wait',
                index > 0 ? 'border-l border-line' : '',
                active ? 'bg-sonar text-on-accent' : 'text-foam-65 hover:text-foam',
              ].join(' ')}
            >
              {t(choice.label)}
            </button>
          );
        })}
      </div>
      {draft ? (
        <p lang={LOCALES.hi.intl} className="mt-2 text-[12px] leading-relaxed text-foam-50" data-testid="language-draft-note">
          {profileHi['profile.language.draft']}
        </p>
      ) : null}
      {draft && locale !== 'hi' ? <p className="mt-1 text-[12px] leading-relaxed text-foam-50">{t('profile.language.draft')}</p> : null}
      {outcome ? (
        <p role="status" className={`mt-2 text-[12px] leading-relaxed ${outcome === 'failed' ? 'text-flare' : 'text-foam-65'}`}>
          {outcome === 'saved' ? t('profile.language.saved') : outcome === 'queued' ? t('profile.language.queued') : t('profile.language.failed')}
        </p>
      ) : null}
    </div>
  );
}
