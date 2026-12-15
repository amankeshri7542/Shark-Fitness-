import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '@shark/contracts';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/api')>()), api }));

import { ApiError } from '../../lib/api';
import { LOCALE_STORAGE_KEY, useLocale } from '../../lib/i18n';
import { LOCALE_PENDING_KEY } from '../../lib/locale-preference';
import { useSession } from '../../lib/store';
import { LanguageSwitch } from '../LanguageSwitch';

const viewer: Viewer = {
  userId: 'usr_aman',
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
  preferences: { register: 'plain', unitSystem: 'metric', theme: 'dark', haptics: true, reducedMotion: false, locale: null },
};

let online = true;
beforeEach(() => {
  online = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  useSession.setState({ viewer, status: 'signed-in' } as never);
});
afterEach(() => {
  act(() => useLocale.setState({ locale: 'en' }));
  localStorage.clear();
  sessionStorage.clear();
  api.mockReset();
  vi.restoreAllMocks();
});

describe('LanguageSwitch', () => {
  it('offers both languages, each in its own script, as a labelled radio group with 44 px targets', () => {
    render(<LanguageSwitch />);
    const group = screen.getByRole('radiogroup', { name: 'App language' });
    const english = screen.getByRole('radio', { name: 'English' });
    const hindi = screen.getByRole('radio', { name: 'हिन्दी' });
    expect(group).toContainElement(english);
    expect(english).toHaveAttribute('aria-checked', 'true');
    expect(hindi).toHaveAttribute('aria-checked', 'false');
    expect(hindi).toHaveAttribute('lang', 'hi-IN');
    for (const radio of [english, hindi]) expect(radio.className).toContain('min-h-11');
  });

  it('says Hindi is a draft, in Hindi and in English', () => {
    render(<LanguageSwitch />);
    expect(screen.getByTestId('language-draft-note')).toHaveTextContent('हिन्दी अनुवाद अभी ड्राफ़्ट है');
    expect(screen.getByText(/Hindi is a draft translation/)).toBeInTheDocument();
  });

  it('switching to Hindi changes the words at once and saves to the account', async () => {
    api.mockResolvedValue({ viewer: { ...viewer, preferences: { ...viewer.preferences, locale: 'hi' } } });
    render(<LanguageSwitch />);
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'हिन्दी' }));
    });
    expect(await screen.findByRole('radiogroup', { name: 'ऐप की भाषा' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'हिन्दी' })).toHaveAttribute('aria-checked', 'true');
    expect(api).toHaveBeenCalledWith('/me/preferences', { method: 'PATCH', body: { locale: 'hi' } });
    expect(await screen.findByRole('status')).toHaveTextContent('सेव हो गया');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('hi');
    // In Hindi only the Hindi note shows; the English copy of it goes.
    expect(screen.queryByText(/Hindi is a draft translation/)).not.toBeInTheDocument();
  });

  it('offline: switches, and says it will be saved to the account later', async () => {
    online = false;
    render(<LanguageSwitch />);
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'हिन्दी' }));
    });
    expect(await screen.findByRole('status')).toHaveTextContent('इंटरनेट आने पर');
    expect(api).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(LOCALE_PENDING_KEY)!)).toEqual({ userId: 'usr_aman', locale: 'hi' });
  });

  it('a refused save keeps the language on this phone and says the account was not updated', async () => {
    act(() => useLocale.setState({ locale: 'hi' }));
    api.mockRejectedValue(new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'x', requestId: 'r' } }));
    render(<LanguageSwitch />);
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'English' }));
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Saved on this phone only. Your account could not be updated.');
    expect(useLocale.getState().locale).toBe('en');
  });

  it('pressing the language already shown does nothing', async () => {
    render(<LanguageSwitch />);
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'English' }));
    });
    expect(api).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
