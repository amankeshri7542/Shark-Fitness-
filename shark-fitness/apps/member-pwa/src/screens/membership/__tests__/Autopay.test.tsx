import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AutopayMandateRecord, AutopayView } from '@shark/contracts';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

import { ApiError } from '../../../lib/api';
import AutopayScreen from '../Autopay';

function mandate(overrides: Partial<AutopayMandateRecord> = {}): AutopayMandateRecord {
  return {
    id: 'mdt_1',
    state: 'active',
    provider: 'mock',
    maxAmountMinor: 300000,
    currency: 'INR',
    createdAt: '2026-12-14T05:00:00.000Z',
    confirmedAt: '2026-12-14T05:01:00.000Z',
    cancelledAt: null,
    cancelReason: null,
    ...overrides,
  };
}

function view(overrides: Partial<AutopayView> = {}): AutopayView {
  return { enabled: true, testMode: true, mandate: null, nextDueOn: null, debits: [], ...overrides };
}

const refusal = (code: string) => new ApiError(412, { error: { code: 'PRECONDITION_FAILED', message: 'Refused by the server.', requestId: 'req_a', details: { code } } });

type Call = { method?: string; body?: unknown; idempotencyKey?: string };
const writes = () => api.mock.calls.filter(([, options]) => (options as Call | undefined)?.method);

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AutopayScreen />
    </QueryClientProvider>,
  );
}

function setOnline(value: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => value });
}

// Reset after each test, as Library does: a reset before a test whose read is
// left pending kept the vitest worker from finishing in this suite.
beforeEach(() => setOnline(true));
afterEach(() => {
  api.mockReset();
  setOnline(true);
});

describe('Autopay (member)', () => {
  it('says it is test mode only before anything else, with a skeleton while it loads', () => {
    api.mockImplementation(() => new Promise(() => undefined));
    show();
    const note = screen.getByRole('note');
    expect(within(note).getByText('Test mode only')).toBeInTheDocument();
    expect(note).toHaveTextContent('never takes real money');
    expect(screen.getByLabelText('Loading')).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith('/member/billing/autopay');
  });

  it('when the gym has not turned it on, says so and offers nothing to set up', async () => {
    api.mockResolvedValue(view({ enabled: false }));
    show();
    expect(await screen.findByText('Your gym hasn’t turned on autopay')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Set up autopay' })).not.toBeInTheDocument();
  });

  it('needs the member’s own tick, then sets up with one idempotency key and asks for the test-mode approval', async () => {
    let current = view();
    api.mockImplementation(async (path: string, options?: Call) => {
      if (!options?.method) return current;
      if (path === '/member/billing/autopay') {
        expect(options.body).toEqual({ consent: true });
        expect(options.idempotencyKey).toMatch(/^member-autopay:/);
        current = view({ mandate: mandate({ state: 'pending', confirmedAt: null }) });
        return current;
      }
      if (path === '/member/billing/autopay/confirm') {
        current = view({ mandate: mandate(), nextDueOn: '2027-01-10' });
        return current;
      }
      throw new Error(`unexpected ${path}`);
    });
    const user = userEvent.setup();
    show();
    const consent = await screen.findByRole('checkbox', { name: /I agree to let my gym take each membership renewal/ });
    expect(consent).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Set up autopay' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Tick the box to agree first.');
    expect(writes()).toHaveLength(0);

    await user.click(consent);
    await user.click(screen.getByRole('button', { name: 'Set up autopay' }));
    expect(await screen.findByText('Approve your mandate')).toBeInTheDocument();
    expect(screen.getByText('Done. Now approve the mandate.')).toBeInTheDocument();
    expect(screen.getByText(/In test mode there is no UPI app/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Approve (test mode)' }));
    expect(await screen.findByText('Autopay is on')).toBeInTheDocument();
    expect(screen.getByText('Up to ₹3,000 a debit')).toBeInTheDocument();
    expect(screen.getByText('Next renewal due 10 Jan 2027')).toBeInTheDocument();
    expect(screen.getByText('Nothing has been taken yet.')).toBeInTheDocument();
    expect(writes().map(([path]) => path)).toEqual(['/member/billing/autopay', '/member/billing/autopay/confirm']);
  });

  it('lists debits and cancels only after the member confirms', async () => {
    let current = view({
      mandate: mandate(),
      nextDueOn: '2027-01-10',
      debits: [
        { id: 'adb_1', dueOn: '2026-12-10', amountMinor: 250000, currency: 'INR', state: 'succeeded', notifiedAt: '2026-12-08T00:00:00.000Z', attemptedAt: '2026-12-10T00:00:00.000Z', invoiceId: 'inv_1', paymentId: 'pay_1', failureCode: null },
      ],
    });
    api.mockImplementation(async (path: string, options?: Call) => {
      if (!options?.method) return current;
      expect(path).toBe('/member/billing/autopay/cancel');
      expect(options.body).toEqual({});
      current = view({ mandate: mandate({ state: 'cancelled', cancelReason: 'Cancelled by the member' }), debits: current.debits });
      return current;
    });
    const user = userEvent.setup();
    show();
    const debits = await screen.findByRole('list', { name: 'Debits' });
    expect(within(debits).getByText('₹2,500 due 10 Dec 2026')).toBeInTheDocument();
    expect(within(debits).getByText('Paid')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel autopay' }));
    expect(screen.getByText(/Renewals after this are not taken automatically/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep autopay' }));
    expect(writes()).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Cancel autopay' }));
    await user.click(screen.getByRole('button', { name: 'Yes, cancel autopay' }));
    expect(await screen.findByText('Autopay is cancelled. Nothing more will be taken automatically.')).toBeInTheDocument();
    // Back to setting up, with the last cancellation said.
    expect(screen.getByText('Your last mandate was cancelled: Cancelled by the member')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /I agree/ })).not.toBeChecked();
  });

  it('a member can still cancel after the gym turned autopay off', async () => {
    api.mockResolvedValue(view({ enabled: false, mandate: mandate() }));
    show();
    expect(await screen.findByText(/Your gym has turned autopay off, so nothing will be taken/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel autopay' })).toBeEnabled();
  });

  it.each([
    ['AUTOPAY_DISABLED', 'Your gym hasn’t turned on autopay. Pay each renewal here or at reception.'],
    ['AUTOPAY_LIMIT_NOT_SET', 'Your gym hasn’t set an autopay limit yet, so autopay can’t be set up. Ask reception.'],
    ['AUTOPAY_NO_PROVIDER', 'Autopay isn’t available here yet. Pay each renewal here or at reception.'],
    ['AUTOPAY_NO_MEMBERSHIP', 'Autopay renews a membership, and you don’t have one running.'],
    ['FAMILY_DEPENDENT', 'You are on someone else’s family plan, so your plan follows theirs. The person who pays, or reception, can change it.'],
  ])('says a %s refusal plainly', async (code, sentence) => {
    api.mockImplementation(async (_path: string, options?: Call) => {
      if (!options?.method) return view();
      throw refusal(code);
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('checkbox', { name: /I agree/ }));
    await user.click(screen.getByRole('button', { name: 'Set up autopay' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(sentence);
  });

  it('a mandate the mock did not approve says so', async () => {
    api.mockImplementation(async (_path: string, options?: Call) => {
      if (!options?.method) return view({ mandate: mandate({ state: 'pending', confirmedAt: null }) });
      throw refusal('AUTOPAY_NOT_APPROVED');
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Approve (test mode)' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The mandate was not approved, so autopay is not set up.');
  });

  it('a mandate cancelled elsewhere meanwhile: says it changed and shows how it stands now', async () => {
    let reads = 0;
    api.mockImplementation(async (_path: string, options?: Call) => {
      if (!options?.method) {
        reads += 1;
        return reads === 1 ? view({ mandate: mandate() }) : view({ mandate: mandate({ state: 'cancelled', cancelReason: 'Cancelled by staff' }) });
      }
      throw new ApiError(404, { error: { code: 'NOT_FOUND', message: 'An autopay mandate was not found.', requestId: 'req_n' } });
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Cancel autopay' }));
    await user.click(screen.getByRole('button', { name: 'Yes, cancel autopay' }));
    expect(await screen.findByText('Your autopay changed in the meantime. This is how it stands now.')).toBeInTheDocument();
    expect(await screen.findByText('Your last mandate was cancelled: Cancelled by staff')).toBeInTheDocument();
  });

  it('offline: says it needs a connection and every action is off', async () => {
    setOnline(false);
    api.mockResolvedValue(view({ mandate: mandate({ state: 'pending', confirmedAt: null }) }));
    show();
    expect(await screen.findByText('You are offline')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve (test mode)' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel autopay' })).toBeDisabled();
    await waitFor(() => expect(writes()).toHaveLength(0));
  });

  it('shows a load error with its reference, and retries', async () => {
    api.mockRejectedValueOnce(new ApiError(500, { error: { code: 'INTERNAL', message: 'boom', requestId: 'req_x' } }));
    api.mockResolvedValue(view());
    const user = userEvent.setup();
    show();
    expect(await screen.findByText('Could not load autopay')).toBeInTheDocument();
    expect(screen.getByText('Ref req_x')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Set up autopay', { selector: 'h2' })).toBeInTheDocument();
  });
});
