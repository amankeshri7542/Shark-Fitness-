import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PLAIN_ONLY_SURFACES, PREDATOR_COPY, type CopyKey } from '@shark/design-tokens';
import { LOCALE_STORAGE_KEY, chooseLocale, t, translatorFor, useLocale, useT } from '../i18n';
import { copyFor } from '../store';

const sources = (over: Partial<Parameters<typeof chooseLocale>[0]> = {}) => ({ search: '', tabChoice: null, deviceChoice: null, languages: ['en-IN'], ...over });

afterEach(() => {
  act(() => useLocale.setState({ locale: 'en' }));
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.lang = 'en-IN';
});

describe('which language the app starts in', () => {
  it('is English for an English browser and for a browser we have no language for', () => {
    expect(chooseLocale(sources())).toEqual({ locale: 'en', explicit: false });
    expect(chooseLocale(sources({ languages: ['ta-IN', 'fr'] }))).toEqual({ locale: 'en', explicit: false });
    expect(chooseLocale(sources({ languages: [] }))).toEqual({ locale: 'en', explicit: false });
  });

  it('never picks Hindi from the browser while Hindi is a scaffold', () => {
    expect(chooseLocale(sources({ languages: ['hi-IN', 'en-IN'] })).locale).toBe('en');
  });

  it('takes an explicit ?lang= first, then this tab, then this device', () => {
    expect(chooseLocale(sources({ search: '?lang=hi' }))).toEqual({ locale: 'hi', explicit: true });
    expect(chooseLocale(sources({ search: '?utm_source=x&lang=hi-IN' })).locale).toBe('hi');
    expect(chooseLocale(sources({ search: '?lang=en', tabChoice: 'hi', deviceChoice: 'hi' })).locale).toBe('en');
    expect(chooseLocale(sources({ tabChoice: 'hi', deviceChoice: 'en' }))).toEqual({ locale: 'hi', explicit: false });
    expect(chooseLocale(sources({ deviceChoice: 'hi' })).locale).toBe('hi');
  });

  it('ignores anything that is not one of our languages', () => {
    for (const lang of ['', 'xx', 'hindi', '<script>alert(1)</script>', '__proto__', 'constructor', '../../etc/passwd', 'hi'.repeat(500), '%E0%A4%B9']) {
      expect(chooseLocale(sources({ search: `?lang=${encodeURIComponent(lang)}`, tabChoice: lang, deviceChoice: lang })).locale).toBe('en');
    }
    // Only the first lang parameter counts.
    expect(chooseLocale(sources({ search: '?lang=xx&lang=hi' })).locale).toBe('en');
  });
});

describe('remembering a choice', () => {
  it('keeps a scaffold language for this tab only, so a stray link cannot leave the app half-translated', () => {
    act(() => useLocale.getState().setLocale('hi'));
    expect(sessionStorage.getItem(LOCALE_STORAGE_KEY)).toBe('hi');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
    expect(document.documentElement.lang).toBe('hi-IN');
  });

  it('keeps a ready language on the device and clears the tab choice', () => {
    act(() => useLocale.getState().setLocale('hi'));
    act(() => useLocale.getState().setLocale('en'));
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
    expect(sessionStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
    expect(document.documentElement.lang).toBe('en-IN');
  });
});

describe('translating', () => {
  it('renders English by default and Hindi when chosen, re-rendering on change', () => {
    function Probe() {
      const translate = useT();
      return <p>{translate('shell.notifications.unread', { count: 3 })}</p>;
    }
    render(<Probe />);
    expect(screen.getByText('Notifications, 3 unread')).toBeInTheDocument();
    act(() => useLocale.getState().setLocale('hi'));
    expect(screen.getByText('सूचनाएँ, 3 अपठित')).toBeInTheDocument();
  });

  it('shows English for a string Hindi does not have yet', () => {
    expect(translatorFor('hi')('shell.brand')).toBe('Shark');
    expect(translatorFor('hi').translated('shell.brand')).toBe(false);
  });

  it('follows the current language outside React too', () => {
    expect(t('shell.status.offline')).toBe('Offline');
    act(() => useLocale.getState().setLocale('hi'));
    expect(t('shell.status.offline')).toBe('ऑफ़लाइन');
    expect(t.locale).toBe('hi');
  });

  it('fails a test that uses a key that does not exist or forgets a value (strict in tests)', () => {
    expect(() => (translatorFor('en') as (key: string) => string)('shell.nope')).toThrow(/unknown-key/);
    expect(() => translatorFor('en')('shell.status.queued')).toThrow(/missing-param/);
  });

  it('inserts a value as text, whatever it contains', () => {
    expect(translatorFor('en')('shell.offline.savedAt', { time: '<b>{count}</b>' })).toBe('Offline — showing what was saved at <b>{count}</b>');
  });
});

describe('voice across languages', () => {
  const keys = Object.keys(PREDATOR_COPY) as CopyKey[];

  it('English keeps both registers exactly as before', () => {
    for (const key of keys) {
      expect(copyFor('predator', 'home')(key)).toBe(PREDATOR_COPY[key].predator);
      expect(copyFor('plain', 'home')(key)).toBe(PREDATOR_COPY[key].plain);
    }
  });

  it('Hindi uses the plain register whatever the preference: no English predator copy inside a Hindi screen', () => {
    const hindi = translatorFor('hi');
    expect(copyFor('predator', 'shell', hindi)('navHome')).toBe('आज');
    expect(copyFor('plain', 'shell', hindi)('navTrain')).toBe('ट्रेनिंग');
    for (const key of keys) {
      const shown = copyFor('predator', 'home', hindi)(key);
      // Translated, or the plain English until S08 translates it; never the predator variant.
      expect([hindi(`tone.${key}.plain`), PREDATOR_COPY[key].plain]).toContain(shown);
    }
  });

  it('plain-only surfaces stay plain in every language', () => {
    for (const surface of PLAIN_ONLY_SURFACES) {
      for (const key of keys) expect(copyFor('predator', surface)(key)).toBe(PREDATOR_COPY[key].plain);
      expect(copyFor('predator', surface, translatorFor('hi'))('navHome')).toBe('आज');
    }
  });
});
