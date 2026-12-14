import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { BranchTransferOptions, ChangeQuote } from '@shark/contracts';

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
import TransferScreen from '../Transfer';

function options(overrides: Partial<BranchTransferOptions> = {}): BranchTransferOptions {
  return {
    membershipId: 'msh_1',
    homeBranchId: 'br_kor',
    rules: { allowed: true, maxPerTerm: 2, minGapDays: 30, feeMinor: 50000, used: 0 },
    branches: [
      { id: 'br_ind', name: 'Indiranagar Reef', samePlan: true, plans: [] },
      { id: 'br_hsr', name: 'HSR Trench', samePlan: false, plans: [{ id: 'prd_hsr', name: 'HSR Monthly', priceMinor: 349900, durationDays: 30, currency: 'INR' }] },
    ],
    ...overrides,
  };
}

function quote(overrides: Partial<ChangeQuote> = {}): ChangeQuote {
  return {
    quoteToken: 'q'.repeat(64),
    kind: 'branch_transfer',
    membershipId: 'msh_1',
    fromProductId: 'prd_monthly',
    toProductId: 'prd_monthly',
    fromBranchId: 'br_kor',
    toBranchId: 'br_ind',
    today: '2026-12-14',
    endsOn: '2027-01-10',
    daysRemaining: 27,
    direction: 'none',
    chargeMinor: 0,
    creditMinor: 0,
    feeMinor: 50000,
    invoiceTotalMinor: 59000,
    creditNoteTotalMinor: 0,
    currency: 'INR',
    consequence: 'Home branch changes today.',
    ...overrides,
  };
}

type Call = { method?: string; body?: unknown; idempotencyKey?: string };
const writes = () => api.mock.calls.filter(([, options]) => (options as Call | undefined)?.method);

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TransferScreen />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.mockReset();
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => true });
});

describe('Move branch (member)', () => {
  it('chooses a branch, reads the quote with the fee and the total, and confirms', async () => {
    api.mockImplementation(async (path: string, call?: Call) => {
      if (path === '/member/billing/membership/transfer-options') return options();
      if (path.startsWith('/member/billing/membership/transfer-quote?')) {
        expect(path).toBe('/member/billing/membership/transfer-quote?targetBranchId=br_ind');
        return quote();
      }
      if (path === '/member/billing/membership/transfer' && call?.method === 'POST') {
        expect(call.idempotencyKey).toMatch(/^member-transfer:/);
        return { invoiceId: 'inv_1', homeBranchId: 'br_ind' };
      }
      throw new Error(`unexpected ${path}`);
    });
    const user = userEvent.setup();
    show();

    expect(await screen.findByText('2 moves left of 2 this term.')).toBeInTheDocument();
    expect(screen.getByText('At least 30 days between two moves.')).toBeInTheDocument();
    expect(screen.getByText('Each move costs ₹500 plus GST.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'See the price' })).toBeDisabled();

    await user.click(screen.getByRole('radio', { name: 'Indiranagar Reef' }));
    await user.click(screen.getByRole('button', { name: 'See the price' }));

    expect(await screen.findByText('Moving to Indiranagar Reef')).toBeInTheDocument();
    expect(screen.getByText('27 days')).toBeInTheDocument();
    expect(screen.getByText('₹500')).toBeInTheDocument();
    expect(screen.getByText('₹590')).toBeInTheDocument();
    expect(screen.getByText('An invoice for ₹590 will be raised. Pay it here or at reception.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Move to Indiranagar Reef' }));
    expect(await screen.findByText('Done. Indiranagar Reef is now your home branch. The invoice is on your billing page.')).toBeInTheDocument();
    expect(writes()).toHaveLength(1);
    expect((writes()[0]![1] as Call).body).toEqual({ targetBranchId: 'br_ind', quoteToken: 'q'.repeat(64) });
  });

  it('needs a plan sold at a branch that does not sell the member’s own', async () => {
    api.mockImplementation(async (path: string) => {
      if (path === '/member/billing/membership/transfer-options') return options();
      expect(path).toBe('/member/billing/membership/transfer-quote?targetBranchId=br_hsr&targetProductId=prd_hsr');
      return quote({ toBranchId: 'br_hsr', toProductId: 'prd_hsr', chargeMinor: 40000, direction: 'upgrade', invoiceTotalMinor: 106200 });
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('radio', { name: 'HSR Trench' }));
    expect(screen.getByRole('button', { name: 'See the price' })).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: 'HSR Monthly' }));
    await user.click(screen.getByRole('button', { name: 'See the price' }));
    expect(await screen.findByText('₹1,062')).toBeInTheDocument();
  });

  it('sends a member who would get a credit to the front desk', async () => {
    api.mockImplementation(async (path: string) => {
      if (path === '/member/billing/membership/transfer-options') return options();
      return quote({ creditMinor: 30000, direction: 'downgrade', invoiceTotalMinor: 0, creditNoteTotalMinor: 35400 });
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('radio', { name: 'Indiranagar Reef' }));
    await user.click(screen.getByRole('button', { name: 'See the price' }));
    expect(await screen.findByText('This move would leave you a credit, so it is done at the front desk.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move to Indiranagar Reef' })).toBeDisabled();
  });

  it.each([
    ['TRANSFER_LIMIT', 'You have used every branch move your plan allows this term.'],
    ['TRANSFER_GAP', 'It is too soon after your last move. Try again later.'],
    ['TRANSFER_PLAN_NOT_SOLD', 'That branch does not sell this plan. Choose a plan sold there.'],
    ['TRANSFER_BRANCH_CLOSED', 'That branch is not taking new members.'],
  ])('says the refusal %s in plain words', async (code, sentence) => {
    api.mockImplementation(async (path: string) => {
      if (path === '/member/billing/membership/transfer-options') return options();
      throw new ApiError(412, { error: { code: 'PRECONDITION_FAILED', message: 'Refused.', requestId: 'req_t', details: { code } } });
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('radio', { name: 'Indiranagar Reef' }));
    await user.click(screen.getByRole('button', { name: 'See the price' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(sentence);
  });

  it('asks the member to check the new price when the quote moved', async () => {
    let quotes = 0;
    api.mockImplementation(async (path: string, call?: Call) => {
      if (path === '/member/billing/membership/transfer-options') return options();
      if (path.startsWith('/member/billing/membership/transfer-quote?')) {
        quotes += 1;
        return quote();
      }
      if (call?.method === 'POST') throw new ApiError(409, { error: { code: 'CONFLICT', message: 'The terms changed.', requestId: 'req_c' } });
      throw new Error(`unexpected ${path}`);
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('radio', { name: 'Indiranagar Reef' }));
    await user.click(screen.getByRole('button', { name: 'See the price' }));
    await user.click(await screen.findByRole('button', { name: 'Move to Indiranagar Reef' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The price changed since you looked. Check the new figures and confirm again.');
    expect(quotes).toBe(2);
  });

  it('says plainly when the plan does not allow moving branch', async () => {
    api.mockResolvedValue(options({ rules: { allowed: false, maxPerTerm: 0, minGapDays: 0, feeMinor: 0, used: 0 } }));
    show();
    expect(await screen.findByText('Your plan does not allow moving branch')).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });

  it('says when every move this term is used', async () => {
    api.mockResolvedValue(options({ rules: { allowed: true, maxPerTerm: 1, minGapDays: 0, feeMinor: 0, used: 1 } }));
    show();
    expect(await screen.findByText('No moves left this term')).toBeInTheDocument();
    expect(screen.getByText('No fee for moving.')).toBeInTheDocument();
  });

  it('shows the empty state when there is no other branch', async () => {
    api.mockResolvedValue(options({ branches: [] }));
    show();
    expect(await screen.findByText('No other branch to move to')).toBeInTheDocument();
  });

  it('shows a load error and retries', async () => {
    api.mockRejectedValueOnce(new ApiError(500, { error: { code: 'INTERNAL', message: 'down', requestId: 'req_u' } }));
    api.mockResolvedValue(options());
    const user = userEvent.setup();
    show();
    expect(await screen.findByText('Could not load your branch options')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('radio', { name: 'Indiranagar Reef' })).toBeInTheDocument();
  });

  it('offline: shows the offline notice and cannot confirm', async () => {
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => false });
    api.mockImplementation(async (path: string) => (path.includes('transfer-options') ? options() : quote()));
    const user = userEvent.setup();
    show();
    expect(await screen.findByText('You are offline')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Indiranagar Reef' }));
    await user.click(screen.getByRole('button', { name: 'See the price' }));
    expect(await screen.findByRole('button', { name: 'Move to Indiranagar Reef' })).toBeDisabled();
    expect(writes()).toHaveLength(0);
  });
});
