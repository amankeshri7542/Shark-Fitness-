import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { BranchTransferOptions, ChangeQuote } from '@shark/contracts';
import type { ReactElement } from 'react';
import { ApiError } from '../../../lib/api';
import { signInAs } from '../../../test/harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import { BranchTransferSheet, PersonTransferSheet } from '../TransferSheets';

const BASE = '/admin/billing/members/mem_1';

function options(overrides: Partial<BranchTransferOptions> = {}): BranchTransferOptions {
  return {
    membershipId: 'msh_1',
    homeBranchId: 'br_kor',
    rules: { allowed: true, maxPerTerm: 2, minGapDays: 30, feeMinor: 50000, used: 1 },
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
    fromProductId: 'prd_1',
    toProductId: 'prd_1',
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
    consequence: 'The home branch changes today; an invoice for the fee is raised.',
    ...overrides,
  };
}

type Call = { method?: string; body?: unknown; idempotencyKey?: string };
const writes = () => api.mock.calls.filter(([, call]) => (call as Call | undefined)?.method);
const refusal = (code: string) =>
  new ApiError(412, { error: { code: 'PRECONDITION_FAILED', message: 'Refused.', requestId: 'req_r', details: { code } } });

function show(element: ReactElement) {
  const client = new QueryClient({
    mutationCache: new MutationCache({ onError: () => undefined }),
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
}

async function toQuote(user: ReturnType<typeof userEvent.setup>, branch = 'Indiranagar Reef') {
  await user.selectOptions(await screen.findByLabelText('New home branch'), branch);
  await user.click(screen.getByRole('button', { name: 'Get the quote' }));
}

beforeEach(() => {
  api.mockReset();
  signInAs('owner');
});

describe('Move to another branch (staff)', () => {
  it('goes from options to quote to a confirmed move with a reason', async () => {
    api.mockImplementation(async (path: string, call?: Call) => {
      if (path === `${BASE}/transfer-options`) return options();
      if (path === `${BASE}/transfer-quote?targetBranchId=br_ind`) return quote();
      if (path === `${BASE}/transfer` && call?.method === 'POST') return { message: 'Moved to Indiranagar Reef.' };
      throw new Error(`unexpected ${path}`);
    });
    const onDone = vi.fn();
    const user = userEvent.setup();
    show(<BranchTransferSheet memberId="mem_1" onClose={vi.fn()} onDone={onDone} />);
    expect(await screen.findByText(/1 move left of 2 this term\. At least 30 days between moves\. Fee ₹500 plus GST\./)).toBeInTheDocument();
    await toQuote(user);
    expect(await screen.findByText('Moving to Indiranagar Reef')).toBeInTheDocument();
    expect(screen.getByText('27 days')).toBeInTheDocument();
    expect(screen.getByText('₹590.00')).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: 'Move to Indiranagar Reef' });
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText('Reason (recorded in the audit log)'), 'Moved house');
    await user.click(confirm);
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledWith('Moved to Indiranagar Reef.'));
    expect((writes()[0]![1] as Call).body).toEqual({ targetBranchId: 'br_ind', quoteToken: 'q'.repeat(64), reason: 'Moved house' });
    expect((writes()[0]![1] as Call).idempotencyKey).toMatch(/^staff-transfer:mem_1:/);
  });

  it('asks for a plan sold at a branch that does not sell the member’s own', async () => {
    api.mockImplementation(async (path: string) => {
      if (path === `${BASE}/transfer-options`) return options();
      expect(path).toBe(`${BASE}/transfer-quote?targetBranchId=br_hsr&targetProductId=prd_hsr`);
      return quote({ toBranchId: 'br_hsr', toProductId: 'prd_hsr' });
    });
    const user = userEvent.setup();
    show(<BranchTransferSheet memberId="mem_1" onClose={vi.fn()} onDone={vi.fn()} />);
    await user.selectOptions(await screen.findByLabelText('New home branch'), 'HSR Trench (needs a plan sold there)');
    expect(screen.getByRole('button', { name: 'Get the quote' })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Plan at HSR Trench'), 'HSR Monthly · ₹3,499');
    await user.click(screen.getByRole('button', { name: 'Get the quote' }));
    expect(await screen.findByText('Moving to HSR Trench')).toBeInTheDocument();
  });

  it('holds back a move that leaves a credit from a role that cannot refund', async () => {
    signInAs('branch_manager');
    api.mockImplementation(async (path: string) =>
      path.endsWith('/transfer-options') ? options() : quote({ creditMinor: 30000, creditNoteTotalMinor: 35400, direction: 'downgrade' }),
    );
    const user = userEvent.setup();
    show(<BranchTransferSheet memberId="mem_1" onClose={vi.fn()} onDone={vi.fn()} />);
    await toQuote(user);
    expect(await screen.findByText('This leaves the member a credit. Only someone who can issue refunds can confirm it.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Reason (recorded in the audit log)'), 'Moved house');
    expect(screen.getByRole('button', { name: 'Move to Indiranagar Reef' })).toBeDisabled();
  });

  it('fetches the new figures when the quote went stale', async () => {
    let quotes = 0;
    api.mockImplementation(async (path: string, call?: Call) => {
      if (path.endsWith('/transfer-options')) return options();
      if (path.includes('/transfer-quote?')) {
        quotes += 1;
        return quote();
      }
      if (call?.method) throw new ApiError(409, { error: { code: 'CONFLICT', message: 'The terms changed.', requestId: 'req_c' } });
      throw new Error(`unexpected ${path}`);
    });
    const user = userEvent.setup();
    show(<BranchTransferSheet memberId="mem_1" onClose={vi.fn()} onDone={vi.fn()} />);
    await toQuote(user);
    await user.type(await screen.findByLabelText('Reason (recorded in the audit log)'), 'Moved house');
    await user.click(screen.getByRole('button', { name: 'Move to Indiranagar Reef' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The figures changed since this was quoted.');
    await vi.waitFor(() => expect(quotes).toBe(2));
  });

  it.each([
    ['TRANSFER_LIMIT', 'Every branch move this plan allows this term is used.'],
    ['TRANSFER_GAP', 'Too soon after the last move. The plan asks for a gap between moves.'],
    ['TRANSFER_BRANCH_CLOSED', 'That branch is not taking members.'],
  ])('says the quote refusal %s in plain words', async (code, sentence) => {
    api.mockImplementation(async (path: string) => {
      if (path.endsWith('/transfer-options')) return options();
      throw refusal(code);
    });
    const user = userEvent.setup();
    show(<BranchTransferSheet memberId="mem_1" onClose={vi.fn()} onDone={vi.fn()} />);
    await toQuote(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(sentence);
  });

  it('says when the plan does not allow moving, or there is nowhere to go', async () => {
    api.mockResolvedValueOnce(options({ rules: { allowed: false, maxPerTerm: 0, minGapDays: 0, feeMinor: 0, used: 0 } }));
    const first = show(<BranchTransferSheet memberId="mem_1" onClose={vi.fn()} onDone={vi.fn()} />);
    expect(await screen.findByText('This plan does not allow moving branch.')).toBeInTheDocument();
    first.unmount();
    api.mockResolvedValueOnce(options({ branches: [] }));
    show(<BranchTransferSheet memberId="mem_1" onClose={vi.fn()} onDone={vi.fn()} />);
    expect(await screen.findByText('There is no other open branch you can move this member to.')).toBeInTheDocument();
  });
});

describe('Give to another person (staff)', () => {
  it('finds the member, takes a reason and gives the membership', async () => {
    api.mockImplementation(async (path: string, call?: Call) => {
      if (path.startsWith('/admin/members?q=')) {
        return { items: [{ id: 'mem_1', name: 'Asha Iyer', memberNo: 'SF-1' }, { id: 'mem_2', name: 'Ravi Kumar', memberNo: 'SF-2' }] };
      }
      if (path === `${BASE}/transfer-person` && call?.method === 'POST') return { message: 'Given to Ravi Kumar.' };
      throw new Error(`unexpected ${path}`);
    });
    const onDone = vi.fn();
    const user = userEvent.setup();
    show(<PersonTransferSheet memberId="mem_1" memberName="Asha Iyer" onClose={vi.fn()} onDone={onDone} />);
    expect(screen.getByText(/The rest of Asha Iyer’s term goes to another member/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Find the member'), 'ra');
    const results = await screen.findByRole('list', { name: 'Matching members' });
    // The member giving the membership is never offered to themselves.
    expect(results).not.toHaveTextContent('Asha Iyer');
    await user.click(screen.getByRole('button', { name: /Ravi Kumar/ }));
    expect(screen.getByText('Ravi Kumar · SF-2')).toBeInTheDocument();
    const give = screen.getByRole('button', { name: 'Give to Ravi Kumar' });
    expect(give).toBeDisabled();
    await user.type(screen.getByLabelText('Reason (recorded in the audit log)'), 'Sister takes over');
    await user.click(give);
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledWith('Given to Ravi Kumar.'));
    expect((writes()[0]![1] as Call).body).toEqual({ toMemberId: 'mem_2', reason: 'Sister takes over' });
  });

  it('says a refusal in plain words', async () => {
    api.mockImplementation(async (path: string, call?: Call) => {
      if (!call?.method) return { items: [{ id: 'mem_2', name: 'Ravi Kumar', memberNo: 'SF-2' }] };
      throw refusal('PERSON_TRANSFER_REFUSED');
    });
    const user = userEvent.setup();
    show(<PersonTransferSheet memberId="mem_1" memberName="Asha Iyer" onClose={vi.fn()} onDone={vi.fn()} />);
    await user.type(screen.getByLabelText('Find the member'), 'ravi');
    await user.click(await screen.findByRole('button', { name: /Ravi Kumar/ }));
    await user.type(screen.getByLabelText('Reason (recorded in the audit log)'), 'Sister takes over');
    await user.click(screen.getByRole('button', { name: 'Give to Ravi Kumar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This membership cannot be given to that person.');
  });
});
