import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { CreditNoteRecord, MembershipChangeRecord, PauseRecord, PauseWallet } from '@shark/contracts';
import { ApiError } from '../../../lib/api';
import { useAdmin } from '../../../lib/store';
import { signInAs } from '../../../test/harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import { MembershipActions } from '../MembershipActions';

const BASE = '/admin/billing/members/mem_1';

function pause(overrides: Partial<PauseRecord> = {}): PauseRecord {
  return {
    id: 'pau_1',
    state: 'scheduled',
    startOn: '2026-12-20',
    pausedFrom: '2026-12-21',
    resumesOn: '2026-12-31',
    days: 10,
    daysUsed: null,
    extendedDays: 0,
    effectiveAt: '2026-12-20T18:30:00.000Z',
    override: false,
    reason: 'Travel',
    source: 'staff',
    ...overrides,
  };
}

function wallet(overrides: Partial<PauseWallet> = {}): PauseWallet {
  return {
    membershipId: 'msh_1',
    allowed: true,
    grantedDays: 30,
    usedDays: 5,
    reservedDays: 0,
    remainingDays: 25,
    minDaysPerPause: 7,
    extendsExpiry: true,
    endsOn: '2027-06-30',
    today: '2026-12-14',
    timeZone: 'Asia/Kolkata',
    current: null,
    history: [],
    ...overrides,
  };
}

const CHANGE: MembershipChangeRecord = {
  id: 'mch_1',
  kind: 'branch_transfer',
  membershipId: 'msh_1',
  fromBranchId: 'br_kor',
  toBranchId: 'br_ind',
  fromProductId: 'prd_1',
  toProductId: 'prd_1',
  toMemberId: null,
  invoiceId: 'inv_9',
  creditNoteId: null,
  chargeMinor: 0,
  creditMinor: 0,
  feeMinor: 50000,
  daysRemaining: 120,
  effectiveOn: '2026-12-01',
  reason: 'Moved house',
  source: 'staff',
  actorName: 'Meera Rao',
};

const NOTE: CreditNoteRecord = {
  id: 'cn_1',
  number: 'SF-CN-2026-00003',
  kind: 'gst_credit_note',
  issuedOn: '2026-12-02',
  invoiceId: 'inv_1',
  invoiceNumber: 'SF-2026-00012',
  currency: 'INR',
  taxableMinor: 100000,
  taxRateBp: 1800,
  cgstMinor: 9000,
  sgstMinor: 9000,
  igstMinor: 0,
  taxMinor: 18000,
  totalMinor: 118000,
  reason: 'Plan changed to Depot Monthly',
};

type Call = { method?: string; body?: unknown; idempotencyKey?: string };
const writes = () => api.mock.calls.filter(([, options]) => (options as Call | undefined)?.method);
const refusal = (code: string) =>
  new ApiError(412, { error: { code: 'PRECONDITION_FAILED', message: 'Refused by the server.', requestId: 'req_r', details: { code } } });

function respond(current: PauseWallet, write?: (path: string, call: Call) => unknown) {
  api.mockImplementation(async (path: string, call?: Call) => {
    if (call?.method) {
      if (!write) throw new Error(`unexpected write ${path}`);
      return write(path, call);
    }
    if (path === `${BASE}/pause`) return current;
    if (path === `${BASE}/membership-changes`) return { items: [] };
    if (path === `${BASE}/credit-notes`) return { items: [] };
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
      <MembershipActions memberId="mem_1" memberName="Asha Iyer" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.mockReset();
  signInAs('owner');
});
afterEach(() => useAdmin.setState({ viewer: null }));

describe('Membership actions on the member page', () => {
  it('says plainly when the gym’s plan has no Billing, and asks nothing', () => {
    signInAs('owner', { modules: ['core', 'members'] });
    show();
    expect(screen.getByText('Not included in your plan')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows a role without the membership permission a state, not controls', () => {
    signInAs('trainer');
    show();
    expect(screen.getByText('Changing a membership needs the membership permission.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move branch' })).not.toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows the wallet, the actions, the change history and the credit notes', async () => {
    api.mockImplementation(async (path: string) => {
      if (path === `${BASE}/pause`) return wallet({ history: [pause({ id: 'pau_0', state: 'completed', daysUsed: 5, override: true })] });
      if (path === `${BASE}/membership-changes`) return { items: [CHANGE] };
      if (path === `${BASE}/credit-notes`) return { items: [NOTE] };
      throw new Error(`unexpected ${path}`);
    });
    useAdmin.setState({ branches: [{ id: 'br_kor', name: 'Koramangala' }, { id: 'br_ind', name: 'Indiranagar' }] as never });
    show();
    expect(await screen.findByText(/25 days left of 30 this term: 5 used, 0 held by a scheduled pause\./)).toBeInTheDocument();
    expect(screen.getByText('A pause is at least 7 days.', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('Owner override')).toBeInTheDocument();
    for (const name of ['Schedule a pause', 'Move branch', 'Give to another person', 'Change plan']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    expect(await screen.findByText('Koramangala to Indiranagar')).toBeInTheDocument();
    expect(screen.getByText('Charged ₹500.00, credited ₹0.00')).toBeInTheDocument();
    expect(screen.getByText('Meera Rao: Moved house')).toBeInTheDocument();
    expect(await screen.findByText('SF-CN-2026-00003')).toBeInTheDocument();
    expect(screen.getByText('₹1,180.00')).toBeInTheDocument();
  });

  it('cancels a scheduled pause after a confirm, and reports it', async () => {
    respond(wallet({ reservedDays: 10, remainingDays: 15, current: pause() }), (path, call) => {
      expect(path).toBe(`${BASE}/pause`);
      expect(call.method).toBe('DELETE');
      return { message: 'Pause cancelled. 10 days are back.' };
    });
    const user = userEvent.setup();
    show();
    expect(await screen.findByText(/Scheduled: no access from 21 Dec 2026, back on 31 Dec 2026 \(10 days\)\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Schedule a pause' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel this pause' }));
    expect(writes()).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Yes, cancel the pause' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Pause cancelled. 10 days are back.');
    expect(writes()).toHaveLength(1);
  });

  it('resumes a running pause early with one idempotency key across retries', async () => {
    let calls = 0;
    respond(wallet({ current: pause({ state: 'active' }) }), (path, call) => {
      expect(path).toBe(`${BASE}/pause/resume`);
      calls += 1;
      if (calls === 1) throw new Error('network dropped');
      expect(call.idempotencyKey).toBe((writes()[0]![1] as Call).idempotencyKey);
      return { message: 'Resumed.', daysReturned: 4 };
    });
    const user = userEvent.setup();
    show();
    expect(await screen.findByText('Paused since 21 Dec 2026. Back on 31 Dec 2026.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resume early' }));
    await user.click(screen.getByRole('button', { name: 'Yes, resume today' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That did not go through. Nothing has changed.');
    await user.click(screen.getByRole('button', { name: 'Yes, resume today' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Resumed. 4 days went back to the wallet.');
    expect((writes()[0]![1] as Call).idempotencyKey).toMatch(/^staff-pause-resume:mem_1:/);
  });

  it.each([
    ['PAUSE_STARTED', 'This pause has already started. Resume it instead.'],
    ['PAUSE_NOT_STARTED', 'This pause has not started yet. Cancel it instead.'],
    ['SOMETHING_NEW', 'Refused by the server.'],
  ])('says the refusal %s in plain words', async (code, sentence) => {
    respond(wallet({ current: pause() }), () => {
      throw refusal(code);
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Cancel this pause' }));
    await user.click(screen.getByRole('button', { name: 'Yes, cancel the pause' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(sentence);
  });

  it('hides scheduling when the plan has no pause days, unless the role can override', async () => {
    respond(wallet({ allowed: false, grantedDays: 0, remainingDays: 0 }));
    signInAs('branch_manager');
    const first = show();
    expect(await screen.findByText('This plan has no pause days.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Schedule a pause' })).not.toBeInTheDocument();
    first.unmount();
    signInAs('owner');
    show();
    expect(await screen.findByRole('button', { name: 'Schedule a pause' })).toBeInTheDocument();
  });

  it('shows a load error with the reference and retries', async () => {
    let failed = false;
    api.mockImplementation(async (path: string) => {
      if (path === `${BASE}/pause` && !failed) {
        failed = true;
        throw new ApiError(500, { error: { code: 'INTERNAL', message: 'The server hit a snag.', requestId: 'req_500' } });
      }
      if (path === `${BASE}/pause`) return wallet();
      return { items: [] };
    });
    const user = userEvent.setup();
    show();
    expect(await screen.findByText('Could not load the pause days')).toBeInTheDocument();
    expect(screen.getByText('Ref req_500')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Schedule a pause' })).toBeInTheDocument();
    expect(screen.getByText('No transfers or plan changes yet.')).toBeInTheDocument();
    expect(screen.getByText('No credit notes')).toBeInTheDocument();
  });

  it('treats a module refusal from the server as not licensed, and a missing membership as nothing to change', async () => {
    api.mockImplementation(async (path: string) => {
      if (path === `${BASE}/pause`) {
        throw new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed.', requestId: 'req_l', details: { module: 'billing' } } });
      }
      throw new ApiError(404, { error: { code: 'NOT_FOUND', message: 'A current membership was not found.', requestId: 'req_n' } });
    });
    show();
    const pauseSection = (await screen.findByText('Pause days')).closest('section')!;
    expect(await within(pauseSection).findByText('Not included in your plan')).toBeInTheDocument();
    expect(await screen.findAllByText('This member has no current membership to change.')).toHaveLength(2);
  });
});
