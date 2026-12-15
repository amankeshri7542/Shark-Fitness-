import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SavedLocale, type Viewer } from '@shark/contracts';
import { ALL_LOCALES } from '@shark/i18n';

const api = vi.hoisted(() => vi.fn());
vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../api')>()), api }));

import { ApiError, OfflineError } from '../api';
import { LOCALE_STORAGE_KEY, chooseLocale, useLocale } from '../i18n';
import { LOCALE_PENDING_KEY, chooseLanguage, flushPendingLocale, pendingLocaleFor, preferredLocale, useLocalePreference } from '../locale-preference';
import { useSession } from '../store';

const viewer = (over: Partial<Viewer['preferences']> = {}, userId = 'usr_aman'): Viewer => ({
  userId,
  tenantId: 'ten_shark',
  memberId: 'mbr_aman',
  staffId: null,
  name: 'Aman Mehta',
  initials: 'AM',
  email: 'aman@sharkfitness.in',
  role: 'member',
  accountState: 'active',
  homeBranchId: 'br_kor',
  permittedBranchIds: ['br_kor'],
  permissions: [],
  preferences: { register: 'plain', unitSystem: 'metric', theme: 'dark', haptics: true, reducedMotion: false, locale: null, ...over },
});

let online = true;
beforeEach(() => {
  online = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  useSession.setState({ viewer: viewer(), status: 'signed-in' } as never);
});

afterEach(() => {
  act(() => useLocale.setState({ locale: 'en' }));
  localStorage.clear();
  sessionStorage.clear();
  api.mockReset();
  vi.restoreAllMocks();
});

function Probe() {
  useLocalePreference();
  return null;
}

describe('the saved language (S08)', () => {
  it('the contract and the app know the same languages', () => {
    expect([...SavedLocale.options].sort()).toEqual([...ALL_LOCALES].sort());
  });

  it('choosing Hindi switches at once, keeps it on this phone, and saves it to the account', async () => {
    api.mockResolvedValue({ viewer: viewer({ locale: 'hi' }) });
    let outcome: string | undefined;
    await act(async () => {
      outcome = await chooseLanguage('hi');
    });
    expect(outcome).toBe('saved');
    expect(useLocale.getState().locale).toBe('hi');
    expect(api).toHaveBeenCalledWith('/me/preferences', { method: 'PATCH', body: { locale: 'hi' } });
    // An explicit choice of the draft language is remembered on the device, not just this tab…
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('hi');
    // …so it is still Hindi after a reload.
    expect(chooseLocale({ search: '', tabChoice: null, deviceChoice: localStorage.getItem(LOCALE_STORAGE_KEY), languages: ['en-IN'] }).locale).toBe('hi');
    expect(useSession.getState().viewer?.preferences.locale).toBe('hi');
    expect(localStorage.getItem(LOCALE_PENDING_KEY)).toBeNull();
  });

  it('offline: switches and keeps the choice unsent, then sends it when the phone is back online', async () => {
    online = false;
    let outcome: string | undefined;
    await act(async () => {
      outcome = await chooseLanguage('hi');
    });
    expect(outcome).toBe('queued');
    expect(api).not.toHaveBeenCalled();
    expect(useLocale.getState().locale).toBe('hi');
    expect(pendingLocaleFor('usr_aman')).toBe('hi');

    online = true;
    api.mockResolvedValue({ viewer: viewer({ locale: 'hi' }) });
    render(<Probe />);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(pendingLocaleFor('usr_aman')).toBeNull());
    expect(api).toHaveBeenCalledWith('/me/preferences', { method: 'PATCH', body: { locale: 'hi' } });
  });

  it('a save lost on the way stays unsent; a refusal is not sent again', async () => {
    api.mockRejectedValueOnce(new OfflineError());
    await act(async () => {
      expect(await chooseLanguage('hi')).toBe('queued');
    });
    expect(pendingLocaleFor('usr_aman')).toBe('hi');

    api.mockRejectedValueOnce(new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'x', requestId: 'r' } }));
    await act(async () => {
      expect(await flushPendingLocale()).toBe('failed');
    });
    expect(pendingLocaleFor('usr_aman')).toBeNull();
    // The screen stays in the language the member chose.
    expect(useLocale.getState().locale).toBe('hi');
  });

  it('signed in, the saved choice wins over this phone’s', async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'en');
    useSession.setState({ viewer: viewer({ locale: 'hi' }) } as never);
    render(<Probe />);
    await vi.waitFor(() => expect(useLocale.getState().locale).toBe('hi'));
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('hi');
    expect(api).not.toHaveBeenCalled();
  });

  it('this person’s own unsent choice is newer than the saved one', () => {
    localStorage.setItem(LOCALE_PENDING_KEY, JSON.stringify({ userId: 'usr_aman', locale: 'en' }));
    expect(preferredLocale(viewer({ locale: 'hi' }))).toBe('en');
  });

  it('another person’s unsent choice on a shared phone is neither applied nor sent for this one', async () => {
    localStorage.setItem(LOCALE_PENDING_KEY, JSON.stringify({ userId: 'usr_other', locale: 'hi' }));
    expect(preferredLocale(viewer())).toBeNull();
    render(<Probe />);
    await act(async () => Promise.resolve());
    expect(api).not.toHaveBeenCalled();
    expect(useLocale.getState().locale).toBe('en');
  });

  it('nothing saved: the phone’s language is left alone and nothing is sent', async () => {
    render(<Probe />);
    await act(async () => Promise.resolve());
    expect(useLocale.getState().locale).toBe('en');
    expect(api).not.toHaveBeenCalled();
  });

  it('ignores a pending record that is not ours to read', () => {
    for (const raw of ['not json', '{"userId":"usr_aman","locale":"fr"}', '{"locale":"hi"}', '[]']) {
      localStorage.setItem(LOCALE_PENDING_KEY, raw);
      expect(pendingLocaleFor('usr_aman')).toBeNull();
    }
  });
});
