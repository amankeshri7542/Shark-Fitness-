import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PauseWallet } from '@shark/contracts';
import { ApiError } from '../../../lib/api';
import { translatorFor } from '../../../lib/i18n';
import { signInAs } from '../../../test/harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import { PauseSheet, staffPauseProblem, type PauseForm } from '../PauseSheet';

const WALLET: PauseWallet = {
  membershipId: 'msh_1',
  allowed: true,
  grantedDays: 30,
  usedDays: 0,
  reservedDays: 0,
  remainingDays: 30,
  minDaysPerPause: 7,
  extendsExpiry: true,
  endsOn: '2027-06-30',
  today: '2026-12-14',
  timeZone: 'Asia/Kolkata',
  current: null,
  history: [],
};

type Call = { method?: string; body?: unknown; idempotencyKey?: string };
const writes = () => api.mock.calls.filter(([, options]) => (options as Call | undefined)?.method);

function show(onDone = vi.fn()) {
  const client = new QueryClient({
    mutationCache: new MutationCache({ onError: () => undefined }),
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <PauseSheet memberId="mem_1" onClose={vi.fn()} onDone={onDone} />
    </QueryClientProvider>,
  );
  return onDone;
}

beforeEach(() => {
  api.mockReset();
  signInAs('owner');
});

describe('Schedule a pause (staff)', () => {
  it('checks the form before it asks the server', () => {
    const t = translatorFor('en');
    const form: PauseForm = { startOn: '2026-12-20', days: '10', reason: 'Travelling', override: false, overrideReason: '' };
    expect(staffPauseProblem(t, WALLET, form)).toBeNull();
    expect(staffPauseProblem(t, WALLET, { ...form, startOn: '2026-12-01' })).toBe('Choose today or a later day.');
    expect(staffPauseProblem(t, WALLET, { ...form, days: '3' })).toBe('Choose from 7 to 30 days, or use the owner override.');
    expect(staffPauseProblem(t, WALLET, { ...form, days: '3', override: true, overrideReason: 'Medical' })).toBeNull();
    expect(staffPauseProblem(t, WALLET, { ...form, override: true, overrideReason: '' })).toBe('Give the override a reason of at least 4 characters.');
    expect(staffPauseProblem(t, WALLET, { ...form, reason: 'no' })).toBe('Give a reason of at least 4 characters.');
    expect(staffPauseProblem(t, WALLET, { ...form, days: '1.5' })).toBe('Use a whole number of days from 1 to 366.');
  });

  it('schedules with the owner override and its reason', async () => {
    api.mockImplementation(async (path: string, call?: Call) => {
      if (!call?.method) return WALLET;
      expect(path).toBe('/admin/billing/members/mem_1/pause');
      return { message: 'Pause scheduled from 21 Dec.' };
    });
    const user = userEvent.setup();
    const onDone = show();
    const days = await screen.findByLabelText('Number of days');
    await user.clear(days);
    await user.type(days, '3');
    expect(screen.getByText('No access from 15 Dec 2026. Back on 18 Dec 2026.', { exact: false })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Reason (recorded in the audit log)'), 'Knee surgery');
    await user.click(screen.getByRole('button', { name: 'Schedule pause' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose from 7 to 30 days, or use the owner override.');
    expect(writes()).toHaveLength(0);

    await user.click(screen.getByRole('checkbox', { name: /Owner override/ }));
    await user.type(screen.getByLabelText('Why the plan’s limits do not apply'), 'Doctor’s note seen');
    await user.click(screen.getByRole('button', { name: 'Schedule pause' }));
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledWith('Pause scheduled from 21 Dec.'));
    expect((writes()[0]![1] as Call).body).toEqual({
      startOn: '2026-12-14',
      days: 3,
      reason: 'Knee surgery',
      override: { reason: 'Doctor’s note seen' },
    });
    expect((writes()[0]![1] as Call).idempotencyKey).toMatch(/^staff-pause:mem_1:/);
  });

  it('never shows the override to a role without it', async () => {
    signInAs('branch_manager');
    api.mockResolvedValue(WALLET);
    show();
    expect(await screen.findByLabelText('Number of days')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Owner override/ })).not.toBeInTheDocument();
  });

  it.each([
    ['PAUSE_BALANCE', 'Not enough pause days left this term.'],
    ['PAUSE_OVERLAP', 'A pause is already scheduled or running. Cancel or resume it first.'],
    ['PAUSE_AFTER_END', 'The membership ends before that day.'],
  ])('says the refusal %s in plain words', async (code, sentence) => {
    api.mockImplementation(async (_path: string, call?: Call) => {
      if (!call?.method) return WALLET;
      throw new ApiError(412, { error: { code: 'PRECONDITION_FAILED', message: 'Refused.', requestId: 'req_p', details: { code } } });
    });
    const user = userEvent.setup();
    show();
    await user.type(await screen.findByLabelText('Reason (recorded in the audit log)'), 'Travelling abroad');
    await user.click(screen.getByRole('button', { name: 'Schedule pause' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(sentence);
  });
});
