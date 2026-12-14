import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FamilyView } from '@shark/contracts';
import { ApiError } from '../../../lib/api';
import { useAdmin } from '../../../lib/store';
import { signInAs } from '../../../test/harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import { FamilySection } from '../FamilySection';

const BASE = '/admin/billing/members/mem_1';

function family(overrides: Partial<FamilyView> = {}): FamilyView {
  return {
    role: 'primary',
    membershipId: 'msh_1',
    primary: { memberId: 'mem_1', memberNo: 'SF-1001', name: 'Asha Iyer' },
    rules: { allowed: true, maxMembers: 3 },
    seatsUsed: 2,
    seatsLeft: 1,
    state: 'active',
    startedOn: '2026-12-01',
    endsOn: '2027-11-30',
    dependents: [{ memberId: 'mem_2', memberNo: 'SF-1002', name: 'Ravi Iyer', membershipId: 'msh_2', linkedOn: '2026-12-02', state: 'active' }],
    ...overrides,
  };
}

type Call = { method?: string; body?: unknown; idempotencyKey?: string };
const writes = () => api.mock.calls.filter(([, options]) => (options as Call | undefined)?.method);
const refusal = (code: string) =>
  new ApiError(412, { error: { code: 'PRECONDITION_FAILED', message: 'Refused by the server.', requestId: 'req_r', details: { code } } });

function respond(view: FamilyView, write?: (path: string, call: Call) => unknown) {
  api.mockImplementation(async (path: string, call?: Call) => {
    if (call?.method) {
      if (!write) throw new Error(`unexpected write ${path}`);
      return write(path, call);
    }
    if (path === `${BASE}/family`) return view;
    if (path.startsWith('/admin/members?q=')) {
      return { items: [{ id: 'mem_3', name: 'Meera Iyer', memberNo: 'SF-1003' }, { id: 'mem_1', name: 'Asha Iyer', memberNo: 'SF-1001' }] };
    }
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
      <FamilySection memberId="mem_1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.mockReset();
  signInAs('owner');
});
afterEach(() => useAdmin.setState({ viewer: null }));

describe('Family plan on the member page', () => {
  it('says plainly when the gym’s plan has no Billing, and reads nothing', () => {
    signInAs('owner', { modules: ['core', 'members'] });
    show();
    expect(screen.getByText('Not included in your plan')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows a role that cannot see members a state, and reads nothing', () => {
    signInAs('member');
    show();
    expect(screen.getByText('Seeing who shares a plan needs the member permission.')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows a skeleton while loading', async () => {
    api.mockImplementation(() => new Promise(() => undefined));
    show();
    expect(await screen.findByLabelText('Loading the family plan…')).toBeInTheDocument();
  });

  it('lists the payer and the people on the plan, with the places left', async () => {
    respond(family());
    show();
    expect(await screen.findByText('2 of 3 places used, 1 left.')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'People on this plan' });
    expect(within(list).getByText('Asha Iyer')).toBeInTheDocument();
    expect(within(list).getByText('Payer')).toBeInTheDocument();
    expect(within(list).getByText('Ravi Iyer')).toBeInTheDocument();
    expect(within(list).getByText('Added 2 Dec 2026')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Ravi Iyer from this plan' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a person' })).toBeInTheDocument();
  });

  it('hides add and remove from a role without the membership permission', async () => {
    signInAs('accountant');
    respond(family());
    show();
    expect(await screen.findByText('Ravi Iyer')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a person' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument();
    expect(screen.getByText('Adding or removing people needs the membership permission.')).toBeInTheDocument();
  });

  it('says when every place is taken instead of offering to add', async () => {
    respond(family({ rules: { allowed: true, maxMembers: 2 }, seatsLeft: 0 }));
    show();
    expect(await screen.findByText(/Every place on this plan is taken/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a person' })).not.toBeInTheDocument();
  });

  it.each([
    [family({ role: 'none', membershipId: null, primary: null, dependents: [], seatsUsed: 0, seatsLeft: 0 }), 'This member has no current membership.'],
    [family({ role: 'none', rules: { allowed: false, maxMembers: 1 }, dependents: [], seatsUsed: 1, seatsLeft: 0 }), /This plan covers one person\./],
  ])('explains a member with no family plan (%#)', async (view, sentence) => {
    respond(view);
    show();
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('tells staff a dependent is covered by the payer, with no controls', async () => {
    respond(family({ role: 'dependent', primary: { memberId: 'mem_9', memberNo: 'SF-1009', name: 'Kiran Rao' } }));
    show();
    expect(await screen.findByText('Covered by the plan of Kiran Rao (SF-1009).')).toBeInTheDocument();
    expect(screen.getByText(/Pauses, transfers, plan changes and autopay are on the payer’s membership/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('adds a person found by search, with a reason and one idempotency key across a retry', async () => {
    let calls = 0;
    respond(family(), (path, call) => {
      expect(path).toBe(`${BASE}/family/dependents`);
      expect(call.body).toEqual({ memberId: 'mem_3', reason: 'Spouse joins' });
      calls += 1;
      if (calls === 1) throw new Error('network dropped');
      expect(call.idempotencyKey).toBe((writes()[0]![1] as Call).idempotencyKey);
      return { family: family({ seatsUsed: 3, seatsLeft: 0 }), linkedMembershipId: 'msh_3', message: 'Meera is on Asha’s plan until 2027-11-30.' };
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Add a person' }));
    const dialog = screen.getByRole('dialog', { name: 'Add a person to this plan' });
    await user.type(within(dialog).getByLabelText('Find the member'), 'Iyer');
    const results = await within(dialog).findByRole('list', { name: 'Matching members' });
    // The payer is never offered as their own dependent.
    expect(within(results).queryByText('Asha Iyer')).not.toBeInTheDocument();
    await user.click(within(results).getByRole('button', { name: /Meera Iyer/ }));
    expect(within(dialog).getByRole('button', { name: 'Add Meera Iyer' })).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Reason'), 'Spouse joins');
    await user.click(within(dialog).getByRole('button', { name: 'Add Meera Iyer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('That did not go through. Nothing has changed.');
    await user.click(within(dialog).getByRole('button', { name: 'Add Meera Iyer' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Meera is on Asha’s plan until 2027-11-30.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect((writes()[0]![1] as Call).idempotencyKey).toMatch(/^staff-family-add:mem_1:/);
  });

  it('removes a person after saying it ends their access today with no refund', async () => {
    respond(family(), (path, call) => {
      expect(path).toBe(`${BASE}/family/dependents/mem_2/remove`);
      expect(call.body).toEqual({ reason: 'Moved city' });
      return { family: family({ dependents: [], seatsUsed: 1, seatsLeft: 2 }), message: 'Ravi is no longer on this plan. Their access ended today.' };
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Remove Ravi Iyer from this plan' }));
    const dialog = screen.getByRole('dialog', { name: 'Remove Ravi Iyer?' });
    expect(within(dialog).getByText(/This ends the access of Ravi Iyer today\. Nothing is refunded/)).toBeInTheDocument();
    const confirm = within(dialog).getByRole('button', { name: 'Remove Ravi Iyer today' });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Reason'), 'Moved city');
    await user.click(confirm);
    expect(await screen.findByRole('status')).toHaveTextContent('Ravi is no longer on this plan. Their access ended today.');
    expect(screen.getByText('Nobody else is on this plan yet.')).toBeInTheDocument();
    expect(writes()).toHaveLength(1);
  });

  it.each([
    ['FAMILY_NOT_ALLOWED', 'This plan covers one person. The owner can allow other people on it in the plan’s membership rules.'],
    ['FAMILY_FULL', 'Every place on this plan is taken.'],
    ['FAMILY_HAS_MEMBERSHIP', 'That member already has a current membership. It must end before they can join a family plan.'],
    ['FAMILY_SELF', 'The payer is already on this plan.'],
    ['FAMILY_PRIMARY_IS_DEPENDENT', 'This member is on someone else’s plan. Add people from the payer’s page.'],
    ['FAMILY_PRIMARY_STATE', 'Only an active or paused membership can take on other people.'],
    ['FAMILY_TERM_ENDED', 'This term has ended. Renew it before adding people.'],
    ['FAMILY_DEPENDENT', 'This member is covered by someone else’s plan. Make this change on the payer’s membership.'],
    ['FAMILY_HAS_DEPENDENTS', 'Other people are on this plan. Remove them first.'],
    ['SOMETHING_NEW', 'Refused by the server.'],
  ])('says the refusal %s in plain words', async (code, sentence) => {
    respond(family(), () => {
      throw refusal(code);
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Add a person' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Find the member'), 'Iyer');
    await user.click(await within(dialog).findByRole('button', { name: /Meera Iyer/ }));
    await user.type(within(dialog).getByLabelText('Reason'), 'Family');
    await user.click(within(dialog).getByRole('button', { name: 'Add Meera Iyer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(sentence);
  });

  it('shows a load error with the reference and retries; a module refusal reads as not licensed', async () => {
    let failed = false;
    api.mockImplementation(async () => {
      if (!failed) {
        failed = true;
        throw new ApiError(500, { error: { code: 'INTERNAL', message: 'The server hit a snag.', requestId: 'req_500' } });
      }
      return family();
    });
    const user = userEvent.setup();
    const first = show();
    expect(await screen.findByText('Could not load the family plan')).toBeInTheDocument();
    expect(screen.getByText('Ref req_500')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Ravi Iyer')).toBeInTheDocument();
    first.unmount();

    api.mockRejectedValue(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed.', requestId: 'req_l', details: { module: 'billing' } } }));
    show();
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });
});
