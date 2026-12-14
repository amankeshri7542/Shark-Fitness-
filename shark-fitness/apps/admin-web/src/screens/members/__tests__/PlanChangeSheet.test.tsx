import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChangeQuote } from '@shark/contracts';
import type { ReactElement } from 'react';
import { ApiError } from '../../../lib/api';
import { signInAs } from '../../../test/harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import { PlanChangeSheet } from '../PlanChangeSheet';
import { QuoteTable } from '../QuoteTable';

const BASE = '/admin/billing/members/mem_1';
const PRODUCTS = {
  items: [
    { id: 'prd_elite', kind: 'membership', name: 'Elite Annual', status: 'active', priceMinor: 2999900, currency: 'INR' },
    { id: 'prd_depot', kind: 'membership', name: 'Depot Monthly', status: 'active', priceMinor: 249900, currency: 'INR' },
    { id: 'prd_pack', kind: 'class_pack', name: '10 Classes', status: 'active', priceMinor: 400000, currency: 'INR' },
    { id: 'prd_old', kind: 'membership', name: 'Old Plan', status: 'retired', priceMinor: 100000, currency: 'INR' },
  ],
};

function quote(overrides: Partial<ChangeQuote> = {}): ChangeQuote {
  return {
    quoteToken: 'p'.repeat(64),
    kind: 'plan_change',
    membershipId: 'msh_1',
    fromProductId: 'prd_depot',
    toProductId: 'prd_elite',
    fromBranchId: null,
    toBranchId: null,
    today: '2026-12-14',
    endsOn: '2027-01-10',
    daysRemaining: 27,
    direction: 'upgrade',
    chargeMinor: 150000,
    creditMinor: 0,
    feeMinor: 0,
    invoiceTotalMinor: 177000,
    creditNoteTotalMinor: 0,
    currency: 'INR',
    consequence: 'An invoice for the difference is raised today.',
    ...overrides,
  };
}

type Call = { method?: string; body?: unknown; idempotencyKey?: string };
const writes = () => api.mock.calls.filter(([, call]) => (call as Call | undefined)?.method);

function show(element: ReactElement) {
  const client = new QueryClient({
    mutationCache: new MutationCache({ onError: () => undefined }),
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
}

async function toQuote(user: ReturnType<typeof userEvent.setup>, plan: string) {
  await user.selectOptions(await screen.findByLabelText('New plan'), plan);
  await user.click(screen.getByRole('button', { name: 'Get the quote' }));
}

beforeEach(() => {
  api.mockReset();
  signInAs('owner');
});

describe('Change plan (staff)', () => {
  it('offers only published membership plans, then quotes and confirms an upgrade', async () => {
    api.mockImplementation(async (path: string, call?: Call) => {
      if (path === '/admin/billing/products') return PRODUCTS;
      if (path === `${BASE}/plan-change-quote?productId=prd_elite`) return quote();
      if (path === `${BASE}/plan-change` && call?.method === 'POST') return { message: 'Changed to Elite Annual.' };
      throw new Error(`unexpected ${path}`);
    });
    const onDone = vi.fn();
    const user = userEvent.setup();
    show(<PlanChangeSheet memberId="mem_1" onClose={vi.fn()} onDone={onDone} />);
    const select = await screen.findByLabelText('New plan');
    expect([...select.querySelectorAll('option')].map((option) => option.textContent)).toEqual(['Choose…', 'Elite Annual · ₹29,999', 'Depot Monthly · ₹2,499']);
    await toQuote(user, 'Elite Annual · ₹29,999');
    expect(await screen.findByText('Changing to Elite Annual')).toBeInTheDocument();
    expect(screen.getByText('₹1,770.00')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Reason (recorded in the audit log)'), 'Wants the pool');
    await user.click(screen.getByRole('button', { name: 'Change to Elite Annual' }));
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledWith('Changed to Elite Annual.'));
    expect((writes()[0]![1] as Call).body).toEqual({ productId: 'prd_elite', quoteToken: 'p'.repeat(64), reason: 'Wants the pool' });
  });

  it('lets only a role that can refund confirm a downgrade', async () => {
    const downgrade = quote({ toProductId: 'prd_depot', direction: 'downgrade', chargeMinor: 0, creditMinor: 80000, invoiceTotalMinor: 0, creditNoteTotalMinor: 94400 });
    api.mockImplementation(async (path: string) => (path === '/admin/billing/products' ? PRODUCTS : downgrade));
    signInAs('branch_manager');
    const user = userEvent.setup();
    const first = show(<PlanChangeSheet memberId="mem_1" onClose={vi.fn()} onDone={vi.fn()} />);
    await toQuote(user, 'Depot Monthly · ₹2,499');
    expect(await screen.findByText('A downgrade raises a credit note. Only someone who can issue refunds can confirm it.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Reason (recorded in the audit log)'), 'Fewer visits');
    expect(screen.getByRole('button', { name: 'Change to Depot Monthly' })).toBeDisabled();
    first.unmount();

    signInAs('owner');
    show(<PlanChangeSheet memberId="mem_1" onClose={vi.fn()} onDone={vi.fn()} />);
    await toQuote(user, 'Depot Monthly · ₹2,499');
    expect(await screen.findByText('Changing down to Depot Monthly')).toBeInTheDocument();
    expect(screen.queryByText(/Only someone who can issue refunds/)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Reason (recorded in the audit log)'), 'Fewer visits');
    expect(screen.getByRole('button', { name: 'Change to Depot Monthly' })).toBeEnabled();
  });

  it.each([
    ['PLAN_CHANGE_NOT_ALLOWED', 'The current plan does not allow this change.'],
    ['PLAN_CHANGE_SAME', 'The member is already on that plan.'],
    ['CREDIT_NEEDS_PAID_INVOICE', 'A credit needs the current plan’s invoice to be paid first.'],
  ])('says the refusal %s in plain words', async (code, sentence) => {
    api.mockImplementation(async (path: string) => {
      if (path === '/admin/billing/products') return PRODUCTS;
      throw new ApiError(412, { error: { code: 'PRECONDITION_FAILED', message: 'Refused.', requestId: 'req_p', details: { code } } });
    });
    const user = userEvent.setup();
    show(<PlanChangeSheet memberId="mem_1" onClose={vi.fn()} onDone={vi.fn()} />);
    await toQuote(user, 'Elite Annual · ₹29,999');
    expect(await screen.findByRole('alert')).toHaveTextContent(sentence);
  });

  it('says when there is no plan to change to', async () => {
    api.mockResolvedValue({ items: [] });
    show(<PlanChangeSheet memberId="mem_1" onClose={vi.fn()} onDone={vi.fn()} />);
    expect(await screen.findByText('There is no published membership plan to change to.')).toBeInTheDocument();
  });
});

describe('Quote figures', () => {
  it('lists every figure of the quote, with none where nothing applies', () => {
    show(<QuoteTable quote={quote({ endsOn: null })} title="Changing to Elite Annual" />);
    const table = screen.getByRole('region', { name: 'Changing to Elite Annual' });
    expect(table).toHaveTextContent('Term endsNo fixed end');
    expect(table).toHaveTextContent('Price difference₹1,500.00');
    expect(table).toHaveTextContent('CreditNone');
    expect(table).toHaveTextContent('Credit note, with GST₹0.00');
  });
});
