import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FamilyView } from '@shark/contracts';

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
import { failureText } from '../../../lib/membership-changes';
import { translatorFor } from '../../../lib/i18n';
import FamilyScreen from '../Family';

function family(overrides: Partial<FamilyView> = {}): FamilyView {
  return {
    role: 'primary',
    membershipId: 'msh_1',
    primary: { memberId: 'mem_1', memberNo: 'SF-0001', name: 'Asha Rao' },
    rules: { allowed: true, maxMembers: 3 },
    seatsUsed: 2,
    seatsLeft: 1,
    state: 'active',
    startedOn: '2026-11-01',
    endsOn: '2027-10-31',
    dependents: [{ memberId: 'mem_2', memberNo: 'SF-0002', name: 'Ravi Rao', membershipId: 'msh_2', linkedOn: '2026-12-01', state: 'active' }],
    ...overrides,
  };
}

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <FamilyScreen />
    </QueryClientProvider>,
  );
}

// Reset after each test, as Library does: a reset before a test whose read is
// left pending kept the vitest worker from finishing in this suite.
afterEach(() => api.mockReset());

describe('Who is on my plan (member)', () => {
  it('shows a skeleton while it loads the member’s own family', () => {
    api.mockReturnValue(new Promise(() => undefined));
    show();
    expect(screen.getByLabelText('Loading')).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith('/member/billing/membership/family');
  });

  it('shows the payer everyone the plan covers, the places left and who changes it', async () => {
    api.mockResolvedValue(family());
    show();
    expect(await screen.findByText('2 of 3 places used, 1 left.')).toBeInTheDocument();
    expect(screen.getByText('Covers everyone until 31 Oct 2027.')).toBeInTheDocument();
    const people = screen.getByRole('list', { name: 'People on this plan' });
    expect(within(people).getByText('Asha Rao (you)')).toBeInTheDocument();
    expect(within(people).getByText('Pays')).toBeInTheDocument();
    expect(within(people).getByText('Ravi Rao')).toBeInTheDocument();
    expect(within(people).getByText('SF-0002 · On the plan since 1 Dec 2026')).toBeInTheDocument();
    expect(screen.getByText(/Reception adds and removes people\. Taking someone off ends their access that day, and nothing is refunded/)).toBeInTheDocument();
    // Read only: the member changes nothing here.
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('says when the payer has no one else on the plan yet, and when it is full', async () => {
    api.mockResolvedValue(family({ seatsUsed: 1, seatsLeft: 2, dependents: [] }));
    const { unmount } = show();
    expect(await screen.findByText('No one else is on your plan yet.')).toBeInTheDocument();
    unmount();
    api.mockResolvedValue(family({ seatsUsed: 3, seatsLeft: 0, endsOn: null }));
    show();
    expect(await screen.findByText('3 of 3 places used, none left.')).toBeInTheDocument();
    expect(screen.getByText('This plan has no end date.')).toBeInTheDocument();
  });

  it('tells someone covered by another person’s plan who pays, and that pausing, moving and autopay are the payer’s', async () => {
    api.mockResolvedValue(family({ role: 'dependent' }));
    show();
    expect(await screen.findByText('You are covered by a family plan')).toBeInTheDocument();
    expect(screen.getByText('Asha Rao pays for this plan, and it covers you too.')).toBeInTheDocument();
    expect(screen.getByText(/you can’t pause, move branch or set up autopay yourself\. Asha Rao or reception can\./)).toBeInTheDocument();
    // Other people on the payer's plan are not listed to a dependent.
    expect(screen.queryByText('Ravi Rao')).not.toBeInTheDocument();
  });

  it('a plan for one person says so; no membership says so', async () => {
    api.mockResolvedValue(family({ role: 'none', rules: { allowed: false, maxMembers: 1 }, seatsUsed: 1, seatsLeft: 0, dependents: [] }));
    const { unmount } = show();
    expect(await screen.findByText('Your plan covers you')).toBeInTheDocument();
    unmount();
    api.mockResolvedValue(family({ role: 'none', membershipId: null, primary: null, seatsUsed: 0, seatsLeft: 0, state: null, startedOn: null, endsOn: null, dependents: [] }));
    show();
    expect(await screen.findByText('No current membership')).toBeInTheDocument();
  });

  it('shows a load error with its reference and retries; offline says it needs a connection', async () => {
    api.mockRejectedValueOnce(new ApiError(500, { error: { code: 'INTERNAL', message: 'boom', requestId: 'req_f' } }));
    api.mockResolvedValue(family());
    const user = userEvent.setup();
    const { unmount } = show();
    expect(await screen.findByText('Could not load your plan')).toBeInTheDocument();
    expect(screen.getByText('Ref req_f')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('You pay for this plan')).toBeInTheDocument();
    unmount();
    api.mockReset();
    api.mockRejectedValue(new OfflineError());
    show();
    expect(await screen.findByText(/This needs a connection/)).toBeInTheDocument();
  });

  it('a dependent who tries to pause or move branch is told plainly why not', () => {
    const t = translatorFor('en');
    const refused = (code: string) => new ApiError(412, { error: { code: 'PRECONDITION_FAILED', message: 'Refused.', requestId: 'req_d', details: { code } } });
    expect(failureText(t, refused('FAMILY_DEPENDENT'))).toBe(
      'You are on someone else’s family plan, so your plan follows theirs. The person who pays, or reception, can change it.',
    );
    expect(failureText(t, refused('FAMILY_HAS_DEPENDENTS'))).toBe('Other people are on your plan. Reception has to take them off it first.');
  });
});
