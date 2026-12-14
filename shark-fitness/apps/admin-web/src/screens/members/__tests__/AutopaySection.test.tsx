import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AutopayMandateRecord, AutopayView } from '@shark/contracts';
import { ApiError } from '../../../lib/api';
import { useAdmin } from '../../../lib/store';
import { signInAs } from '../../../test/harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));
// No shipped role sees billing without recording payments; a custom one could, so the hidden control is tested here.
const denied = vi.hoisted(() => new Set<string>());
vi.mock('../../../lib/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/store')>();
  return {
    ...actual,
    usePermission: (permission: Parameters<typeof actual.usePermission>[0]) => {
      const allowed = actual.usePermission(permission);
      return allowed && !denied.has(permission);
    },
  };
});

import { AutopaySection } from '../AutopaySection';

const BASE = '/admin/billing/members/mem_1';

function mandate(overrides: Partial<AutopayMandateRecord> = {}): AutopayMandateRecord {
  return {
    id: 'mdt_1',
    state: 'active',
    provider: 'mock',
    maxAmountMinor: 500000,
    currency: 'INR',
    createdAt: '2026-12-01T05:00:00.000Z',
    confirmedAt: '2026-12-01T05:01:00.000Z',
    cancelledAt: null,
    cancelReason: null,
    ...overrides,
  };
}

function view(overrides: Partial<AutopayView> = {}): AutopayView {
  return {
    enabled: true,
    testMode: true,
    mandate: mandate(),
    nextDueOn: '2027-01-01',
    debits: [
      {
        id: 'apd_1',
        dueOn: '2026-12-01',
        amountMinor: 299900,
        currency: 'INR',
        state: 'skipped',
        notifiedAt: '2026-11-30T05:00:00.000Z',
        attemptedAt: null,
        invoiceId: null,
        paymentId: null,
        failureCode: 'over_mandate_limit',
      },
    ],
    ...overrides,
  };
}

type Call = { method?: string; body?: unknown };
const writes = () => api.mock.calls.filter(([, options]) => (options as Call | undefined)?.method);

function respond(current: AutopayView, write?: (path: string, call: Call) => unknown) {
  api.mockImplementation(async (path: string, call?: Call) => {
    if (call?.method) {
      if (!write) throw new Error(`unexpected write ${path}`);
      return write(path, call);
    }
    if (path === `${BASE}/autopay`) return current;
    throw new Error(`unexpected ${path}`);
  });
}

function show() {
  const client = new QueryClient({
    mutationCache: new MutationCache({ onError: () => undefined }),
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <AutopaySection memberId="mem_1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.mockReset();
  denied.clear();
  signInAs('owner');
});
afterEach(() => useAdmin.setState({ viewer: null }));

describe('Autopay on the member page', () => {
  it('says plainly when the gym’s plan has no Billing', () => {
    signInAs('owner', { modules: ['core', 'members'] });
    show();
    expect(screen.getByText('Not included in your plan')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows a role without billing a state, and reads nothing', () => {
    signInAs('trainer');
    show();
    expect(screen.getByText('Autopay needs the billing permission.')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows a skeleton while loading', async () => {
    api.mockImplementation(() => new Promise(() => undefined));
    show();
    expect(await screen.findByLabelText('Loading autopay…')).toBeInTheDocument();
  });

  it('labels everything test mode, and shows the mandate, the next renewal and the debits', async () => {
    respond(view());
    show();
    expect(await screen.findByText('Active')).toBeInTheDocument();
    expect(screen.getByText('Test mode only')).toBeInTheDocument();
    expect(screen.getByText(/never moves real money/)).toBeInTheDocument();
    expect(screen.getByText('Up to ₹5,000.00 a debit')).toBeInTheDocument();
    expect(screen.getByText('Next renewal due 1 Jan 2027')).toBeInTheDocument();
    expect(screen.getByText('Skipped')).toBeInTheDocument();
    expect(screen.getByText('Due 1 Dec 2026: ₹2,999.00')).toBeInTheDocument();
    expect(screen.getByText('Code over_mandate_limit')).toBeInTheDocument();
  });

  it('says when there is no mandate and when the gym has autopay off', async () => {
    respond(view({ enabled: false, mandate: null, nextDueOn: null, debits: [] }));
    show();
    expect(await screen.findByText('No autopay mandate.')).toBeInTheDocument();
    expect(screen.getByText(/Autopay is turned off for this gym\./)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('cancels after a confirm, with an optional reason', async () => {
    respond(view(), (path, call) => {
      expect(path).toBe(`${BASE}/autopay/cancel`);
      expect(call.body).toEqual({ reason: 'Member asked at the desk' });
      return view({ mandate: mandate({ state: 'cancelled', cancelReason: 'Member asked at the desk' }), nextDueOn: null });
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Cancel autopay' }));
    expect(writes()).toHaveLength(0);
    expect(screen.getByText(/The mandate ends now/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Reason (optional)'), 'ab');
    expect(screen.getByRole('button', { name: 'Yes, cancel autopay' })).toBeDisabled();
    await user.type(screen.getByLabelText('Reason (optional)'), 'Member asked at the desk', { initialSelectionStart: 0, initialSelectionEnd: 2 });
    await user.click(screen.getByRole('button', { name: 'Yes, cancel autopay' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Autopay cancelled.');
    expect(screen.getByText('Cancelled')).toBeInTheDocument();
    expect(screen.getByText('Cancelled: Member asked at the desk')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel autopay' })).not.toBeInTheDocument();
  });

  it('sends no reason when none is given', async () => {
    respond(view({ mandate: mandate({ state: 'pending', confirmedAt: null }) }), (_path, call) => {
      expect(call.body).toEqual({});
      return view({ mandate: mandate({ state: 'cancelled' }) });
    });
    const user = userEvent.setup();
    show();
    expect(await screen.findByText('Waiting for approval')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel autopay' }));
    await user.click(screen.getByRole('button', { name: 'Yes, cancel autopay' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Autopay cancelled.');
  });

  it('hides cancel from a role that cannot record payments', async () => {
    denied.add('billing.record_payment');
    respond(view());
    show();
    expect(await screen.findByText('Active')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel autopay' })).not.toBeInTheDocument();
    expect(screen.getByText('Cancelling autopay needs the permission to record payments.')).toBeInTheDocument();
  });

  it('says the server’s refusal in plain words', async () => {
    respond(view(), () => {
      throw new ApiError(404, { error: { code: 'NOT_FOUND', message: 'An autopay mandate was not found.', requestId: 'req_n' } });
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Cancel autopay' }));
    await user.click(screen.getByRole('button', { name: 'Yes, cancel autopay' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('An autopay mandate was not found.');
  });

  it('shows a load error with the reference and retries', async () => {
    respond(view());
    api.mockRejectedValueOnce(new ApiError(500, { error: { code: 'INTERNAL', message: 'The server hit a snag.', requestId: 'req_500' } }));
    const user = userEvent.setup();
    show();
    expect(await screen.findByText('Could not load autopay')).toBeInTheDocument();
    expect(screen.getByText('Ref req_500')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Active')).toBeInTheDocument();
  });
});
