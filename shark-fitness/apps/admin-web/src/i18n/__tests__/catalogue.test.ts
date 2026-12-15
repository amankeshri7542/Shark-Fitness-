import { describe, expect, it } from 'vitest';
import { ADMIN_NAV } from '@shark/domain';
import { checkCatalogue, checkSourceCatalogue, formatReport } from '@shark/i18n';
import { en } from '../en';
import { hi } from '../hi';
import { chooseLocale, navLabel, translatorFor } from '../../lib/i18n';

/**
 * The console's catalogue gate (ENGINEERING-STANDARDS §8): keys, ICU syntax
 * and argument parity are checked here, so a mistake fails the build.
 */
describe('console catalogue', () => {
  it('English: every key follows area.thing and every message parses', () => {
    const report = checkSourceCatalogue(en);
    expect(report.errors).toEqual([]);
    expect(report.total).toBeGreaterThan(40);
  });

  it('Hindi scaffold: nothing stale, nothing empty, same arguments as the English', () => {
    const report = checkCatalogue(en, hi, 'hi');
    expect(report.errors).toEqual([]);
    console.info(formatReport('console', report));
  });

  it('names every module of the navigation model, with the model\'s own label', () => {
    const t = translatorFor('en');
    for (const module of ADMIN_NAV) {
      expect(en[`nav.${module.key}`]).toBe(module.label);
      expect(navLabel(t, module)).toBe(module.label);
    }
    // A module the catalogue has not heard of still gets its own label, never a raw key.
    expect(navLabel(t, { key: 'somethingNew', label: 'Something new' })).toBe('Something new');
    expect(navLabel(t, { key: '__proto__', label: 'Odd' })).toBe('Odd');
  });
});

describe('console shell messages', () => {
  const t = translatorFor('en');

  it('writes the task summary as one sentence, with and without overdue work', () => {
    expect(t('shell.tasks.link', { open: 4, overdue: 0 })).toBe('My tasks 4: 4 open');
    expect(t('shell.tasks.link', { open: 4, overdue: 2 })).toBe('My tasks 4 · 2 late: 4 open, 2 overdue');
    expect(t('shell.tasks.chip', { open: 0, overdue: 0 })).toBe('My tasks 0');
    expect(t('shell.tasks.chip', { open: 7, overdue: 1 })).toBe('My tasks 7 · 1 late');
  });

  it('keeps a name exactly as it is, whatever it contains', () => {
    expect(t('shell.account.linkNamed', { name: 'Aman {count} <b>Keshri</b>' })).toBe('Your account (Aman {count} <b>Keshri</b>)');
    expect(t('shell.support.acting', { actor: 'प्रिया 🦈' })).toBe('Support access — प्रिया 🦈 is acting as this account');
    expect(t('shell.branch.all', { count: 3 })).toBe('All branches (3)');
  });

  it('falls back to English in Hindi until the console is translated', () => {
    expect(translatorFor('hi')('shell.signOut')).toBe('Sign out');
    expect(translatorFor('hi')('shell.tasks.link', { open: 1, overdue: 0 })).toBe('My tasks 1: 1 open');
  });
});

describe('which language the console starts in', () => {
  const sources = (over: Partial<Parameters<typeof chooseLocale>[0]> = {}) => ({ search: '', tabChoice: null, deviceChoice: null, languages: ['en-IN'], ...over });

  it('is English unless Hindi is asked for explicitly', () => {
    expect(chooseLocale(sources({ languages: ['hi-IN'] })).locale).toBe('en');
    expect(chooseLocale(sources({ search: '?lang=hi' }))).toEqual({ locale: 'hi', explicit: true });
    expect(chooseLocale(sources({ search: '?lang=%3Cscript%3E', tabChoice: 'constructor', deviceChoice: '__proto__' })).locale).toBe('en');
  });
});
