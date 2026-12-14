import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PauseRecord, PauseWallet } from '@shark/contracts';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

import { ApiError, OfflineError } from '../../../lib/api';
import PauseScreen from '../Pause';

function wallet(overrides: Partial<PauseWallet> = {}): PauseWallet {
  return {
    membershipId: 'msh_1',
    allowed: true,
    grantedDays: 14,
    usedDays: 0,
    reservedDays: 0,
    remainingDays: 14,
    minDaysPerPause: 3,
    extendsExpiry: true,
    endsOn: '2027-03-31',
    today: '2026-12-14',
    timeZone: 'Asia/Kolkata',
    current: null,
    history: [],
    ...overrides,
  };
}

function pause(overrides: Partial<PauseRecord> = {}): PauseRecord {
  return {
    id: 'mps_1',
    state: 'scheduled',
    startOn: '2026-12-20',
    pausedFrom: '2026-12-21',
    resumesOn: '2026-12-26',
    days: 5,
    daysUsed: null,
    extendedDays: 0,
    effectiveAt: '2026-12-20T18:30:00.000Z',
    override: false,
    reason: null,
    source: 'member',
    ...overrides,
  };
}

const refusal = (code: string, message = 'Refused by the server.') =>
  new ApiError(412, { error: { code: 'PRECONDITION_FAILED', message, requestId: 'req_p', details: { code } } });

type Call = { method?: string; body?: unknown; idempotencyKey?: string };
const writes = () => api.mock.calls.filter(([, options]) => (options as Call | undefined)?.method);

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PauseScreen />
    </QueryClientProvider>,
  );
}

function setOnline(value: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => value });
}

beforeEach(() => {
  api.mockReset();
  setOnline(true);
});
afterEach(() => setOnline(true));

describe('Pause days (member)', () => {
  it('shows the wallet and schedules a pause from the end of the chosen day, with one idempotency key', async () => {
    let current = wallet();
    api.mockImplementation(async (path: string, options?: Call) => {
      if (path !== '/member/billing/membership/pause') throw new Error(`unexpected ${path}`);
      if (!options?.method) return current;
      expect(options.method).toBe('POST');
      expect(options.idempotencyKey).toMatch(/^member-pause:/);
      const scheduled = pause({ startOn: '2026-12-14', pausedFrom: '2026-12-15', resumesOn: '2026-12-20', days: 5 });
      current = wallet({ reservedDays: 5, remainingDays: 9, current: scheduled, history: [scheduled] });
      return { pause: scheduled, wallet: current, message: 'ok' };
    });
    const user = userEvent.setup();
    show();

    expect(await screen.findByText('14 days')).toBeInTheDocument();
    expect(screen.getByText('0 used · 0 held for a scheduled pause · 14 in all')).toBeInTheDocument();
    expect(screen.getByText('A pause moves your end date out by the days paused.', { exact: false })).toBeInTheDocument();

    const days = screen.getByLabelText('Days to pause');
    expect(screen.getByLabelText('Last day with access')).toHaveValue('2026-12-14');
    await user.clear(days);
    await user.type(days, '5');
    expect(screen.getByText('No access from 15 Dec 2026. Back on 20 Dec 2026.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Schedule pause' }));

    expect(await screen.findByText('Pause scheduled. No access from 15 Dec 2026. Back on 20 Dec 2026.')).toBeInTheDocument();
    expect(writes()).toHaveLength(1);
    expect((writes()[0]![1] as Call).body).toEqual({ startOn: '2026-12-14', days: 5 });
    // The scheduled pause replaces the form, with its cancel action.
    expect(screen.getByRole('heading', { name: 'Pause scheduled' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Schedule pause' })).not.toBeInTheDocument();
  });

  it('refuses a length outside the plan before sending anything', async () => {
    api.mockResolvedValue(wallet({ remainingDays: 6 }));
    const user = userEvent.setup();
    show();
    const days = await screen.findByLabelText('Days to pause');
    await user.clear(days);
    await user.type(days, '9');
    await user.click(screen.getByRole('button', { name: 'Schedule pause' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter whole days from 3 to 6.');
    expect(writes()).toHaveLength(0);
  });

  it.each([
    ['PAUSE_OVERLAP', 'A pause is already scheduled or running. Cancel it or resume first.'],
    ['PAUSE_BALANCE', 'You do not have that many pause days left this term.'],
    ['PAUSE_TOO_SHORT', 'That pause is shorter than your plan allows.'],
    ['PAUSE_IN_PAST', 'Choose today or a later day for the pause to start.'],
    ['PAUSE_AFTER_END', 'Your membership ends before that day. Choose an earlier start.'],
  ])('says %s in plain words', async (code, sentence) => {
    api.mockImplementation(async (_path: string, options?: Call) => {
      if (!options?.method) return wallet();
      throw refusal(code);
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Schedule pause' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(sentence);
    await waitFor(() => expect(alert).toHaveFocus());
  });

  it('cancels a scheduled pause after a confirmation, and the days come back', async () => {
    const scheduled = pause();
    api.mockImplementation(async (_path: string, options?: Call) => {
      if (!options?.method) return wallet({ reservedDays: 5, remainingDays: 9, current: scheduled, history: [scheduled] });
      expect(options.method).toBe('DELETE');
      const cancelled = { ...scheduled, state: 'cancelled' as const, daysUsed: 0 };
      return { pause: cancelled, wallet: wallet({ history: [cancelled] }), message: 'ok' };
    });
    const user = userEvent.setup();
    show();
    expect(await screen.findByText('No access from 21 Dec 2026. Back on 26 Dec 2026. 5 days are held from your wallet.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel this pause' }));
    expect(writes()).toHaveLength(0);
    expect(screen.getByText('Cancel this pause? Its 5 days go back in your wallet.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Yes, cancel it' }));
    expect(await screen.findByText('Pause cancelled. 5 days are back in your wallet.')).toBeInTheDocument();
    expect(writes()).toHaveLength(1);
    // The form is back, and the cancelled pause is in the history.
    expect(screen.getByRole('button', { name: 'Schedule pause' })).toBeInTheDocument();
    expect(screen.getByText('Cancelled')).toBeInTheDocument();
  });

  it('resumes a running pause early', async () => {
    const running = pause({ state: 'active', startOn: '2026-12-10', pausedFrom: '2026-12-11', resumesOn: '2026-12-21', days: 10 });
    api.mockImplementation(async (path: string, options?: Call) => {
      if (!options?.method) return wallet({ usedDays: 10, remainingDays: 4, current: running, history: [running] });
      expect(path).toBe('/member/billing/membership/pause/resume');
      expect(options.idempotencyKey).toMatch(/^member-resume:/);
      const ended = { ...running, state: 'resumed_early' as const, daysUsed: 3 };
      return { state: 'active', daysReturned: 7, endsOn: '2027-04-03', wallet: wallet({ usedDays: 3, remainingDays: 11, history: [ended] }), message: 'ok' };
    });
    const user = userEvent.setup();
    show();
    expect(await screen.findByText('Paused since 11 Dec 2026. Access returns on 21 Dec 2026.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resume now' }));
    await user.click(screen.getByRole('button', { name: 'Yes, resume' }));
    expect(await screen.findByText('Your membership is active again. 7 pause days went back in your wallet.')).toBeInTheDocument();
    expect(screen.getByText('Resumed early')).toBeInTheDocument();
  });

  it('says plainly when the plan has no pause days, and offers no form', async () => {
    api.mockResolvedValue(wallet({ allowed: false, grantedDays: 0, remainingDays: 0, minDaysPerPause: 0 }));
    show();
    expect(await screen.findByText('Your plan has no pause days')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Schedule pause' })).not.toBeInTheDocument();
  });

  it('shows the empty state when no pause days are left', async () => {
    api.mockResolvedValue(wallet({ usedDays: 14, remainingDays: 0 }));
    show();
    expect(await screen.findByText('No pause days left')).toBeInTheDocument();
    expect(screen.getByText('No pauses yet this term.')).toBeInTheDocument();
  });

  it('explains there is no membership to pause', async () => {
    api.mockRejectedValue(new ApiError(404, { error: { code: 'NOT_FOUND', message: 'A current membership was not found.', requestId: 'req_n' } }));
    show();
    expect(await screen.findByText('No current membership')).toBeInTheDocument();
  });

  it('shows a load error with its reference, and retries', async () => {
    api.mockRejectedValueOnce(new ApiError(500, { error: { code: 'INTERNAL', message: 'boom', requestId: 'req_x' } }));
    api.mockResolvedValue(wallet());
    const user = userEvent.setup();
    show();
    expect(await screen.findByText('Could not load your pause days')).toBeInTheDocument();
    expect(screen.getByText('Ref req_x')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('14 days')).toBeInTheDocument();
  });

  it('offline: says it needs a connection and sends nothing', async () => {
    setOnline(false);
    api.mockResolvedValue(wallet());
    show();
    expect(await screen.findByText('You are offline')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Schedule pause' })).toBeDisabled();
    expect(writes()).toHaveLength(0);
  });

  it('a request that never reached the server says nothing was sent', async () => {
    api.mockImplementation(async (_path: string, options?: Call) => {
      if (!options?.method) return wallet();
      throw new OfflineError();
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Schedule pause' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This needs a connection. Nothing was sent.');
  });
});
