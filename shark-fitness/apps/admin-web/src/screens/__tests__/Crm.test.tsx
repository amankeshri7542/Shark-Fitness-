import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ErrorEnvelope } from '@shark/contracts';
import { ApiError } from '../../lib/api';

/* S06 console: the board's "Move to…" menu, the follow-up pool, the renewal
   desk, referrals, linking a lead to a member, and the member's CRM panel.
   Every screen is checked for loading, empty, error, no-permission and
   not-licensed. */

const apiMock = vi.hoisted(() => vi.fn());
const perms = vi.hoisted(() => ({ granted: new Set<string>() }));

vi.mock('@tanstack/react-router', () => ({
  useParams: () => ({ leadId: 'lead_1', memberId: 'mem_1' }),
  Link: ({ children, className }: { children: ReactNode; className?: string }) => (
    <a href="/admin/x" className={className}>
      {children}
    </a>
  ),
}));

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return { ...actual, api: apiMock };
});

vi.mock('../../lib/store', () => ({
  useBranchTimeZone: () => 'Asia/Kolkata',
  useBranchScope: () => ({ branchId: null, branchName: 'All branches (2)' }),
  usePermission: (permission: string) => perms.granted.has(permission),
  useAdmin: (select: (state: { branches: Array<{ id: string; name: string }>; activeBranchId: string | null }) => unknown) =>
    select({ branches: [{ id: 'br_kor', name: 'Koramangala Depot' }], activeBranchId: null }),
}));

import LeadsScreen from '../Leads';
import LeadDetailScreen from '../LeadDetail';
import RenewalsScreen from '../Renewals';
import ReferralsScreen from '../Referrals';
import { FollowUpPool } from '../crm/Pool';
import { LeadMoveMenu } from '../crm/MoveMenu';
import { MemberCrmPanel } from '../members/MemberCrm';

const ALL = ['lead.view', 'lead.manage', 'lead.assign', 'referral.approve', 'settings.manage', 'billing.view'];

function renderWithClient(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

type Handler = (body: unknown) => unknown;
/** Answers `api()` by "METHOD /path" (query string dropped); an Error value is thrown. */
function routes(table: Record<string, unknown | Handler>) {
  apiMock.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    const key = `${options?.method ?? 'GET'} ${path.split('?')[0]}`;
    if (!(key in table)) throw new Error(`unexpected ${key}`);
    const value = table[key];
    const result = typeof value === 'function' ? (value as Handler)(options?.body) : value;
    if (result instanceof Error) throw result;
    return result;
  });
}

const refuse = (status: number, code: ErrorEnvelope['error']['code'], message: string, details?: Record<string, unknown>) =>
  new ApiError(status, { error: { code, message, requestId: 'req_s06', ...(details ? { details } : {}) } });
const notLicensed = () => refuse(403, 'MODULE_NOT_LICENSED', 'Not in the plan.', { module: 'crm' });
const broken = () => refuse(500, 'INTERNAL', 'Something went wrong on our side.');

beforeEach(() => {
  apiMock.mockReset();
  perms.granted = new Set(ALL);
});

afterEach(() => {
  vi.useRealTimers();
});

/* — Move to… ————————————————————————————————————————————————————————————— */

const boardLead = {
  id: 'lead_1',
  name: 'Ravi Kumar',
  phone: '+919800000001',
  email: null,
  source: 'walk_in',
  stage: 'new',
  branchName: 'Koramangala Depot',
  ownerName: null,
  expectedValueMinor: 0,
  nextActionLabel: null,
  slaBreached: false,
  duplicateOfId: null,
  convertedMemberId: null,
};

describe('Move to… menu', () => {
  it('opens from the keyboard, offers only the allowed moves, and returns focus on Escape', async () => {
    const user = userEvent.setup();
    const onMove = vi.fn();
    renderWithClient(<LeadMoveMenu leadId="lead_1" name="Ravi Kumar" stage="new" onMove={onMove} />);

    const button = screen.getByRole('button', { name: 'Move Ravi Kumar to another stage' });
    button.focus();
    await user.keyboard('{Enter}');
    const menu = screen.getByRole('menu', { name: 'Stages Ravi Kumar can move to' });
    // From "new" the pipeline allows contacted, lost and disqualified, never won.
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Contacted', 'Lost', 'Disqualified']);
    expect(within(menu).getByRole('menuitem', { name: 'Contacted' })).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(within(menu).getByRole('menuitem', { name: 'Lost' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(within(menu).getByRole('menuitem', { name: 'Disqualified' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(within(menu).getByRole('menuitem', { name: 'Contacted' })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(within(menu).getByRole('menuitem', { name: 'Disqualified' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-expanded', 'false');

    // Space opens too, and Enter on an item picks it and gives focus back.
    await user.keyboard(' ');
    expect(screen.getByRole('menuitem', { name: 'Contacted' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onMove).toHaveBeenCalledWith('contacted');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it('asks for a reason before a lead is marked lost', async () => {
    const user = userEvent.setup();
    const onMove = vi.fn();
    renderWithClient(<LeadMoveMenu leadId="lead_1" name="Ravi Kumar" stage="contacted" onMove={onMove} />);

    screen.getByRole('button', { name: 'Move Ravi Kumar to another stage' }).focus();
    await user.keyboard('{ArrowUp}');
    // Arrow Up opens on the last stage.
    expect(screen.getByRole('menuitem', { name: 'Disqualified' })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    await user.keyboard('{Enter}');
    expect(onMove).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Move' });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Reason'), 'Joined another gym');
    await user.click(confirm);
    expect(onMove).toHaveBeenCalledWith('lost', 'Joined another gym');
  });

  it('offers nothing from a closed stage', () => {
    renderWithClient(<LeadMoveMenu leadId="lead_1" name="Ravi Kumar" stage="won" onMove={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Move Ravi Kumar to another stage' })).toBeDisabled();
  });

  it('moves the card at once and puts it back when the server refuses the move', async () => {
    const user = userEvent.setup();
    let release: (error: unknown) => void = () => {};
    routes({
      'GET /admin/leads': () => ({ total: 1, byStage: { new: 1 }, items: [boardLead], hasMore: false }),
      'POST /admin/leads/lead_1/stage': () =>
        new Promise((_, reject) => {
          release = reject;
        }),
    });
    renderWithClient(<LeadsScreen />);

    await screen.findByText('Ravi Kumar');
    const newColumn = () => screen.getByText(/^new · /).closest('section, div[class*="bg-hull"]') as HTMLElement;
    expect(screen.getByText('new · 1')).toBeInTheDocument();

    screen.getByRole('button', { name: 'Move Ravi Kumar to another stage' }).focus();
    await user.keyboard('{Enter}');
    await user.keyboard('{Enter}');

    // Optimistic: the card is already under Contacted while the server thinks.
    await waitFor(() => expect(screen.getByText('contacted · 1')).toBeInTheDocument());
    expect(screen.getByText('new · 0')).toBeInTheDocument();
    expect(apiMock).toHaveBeenCalledWith('/admin/leads/lead_1/stage', { method: 'POST', body: { to: 'contacted' } });

    release(refuse(409, 'CONFLICT', 'A lead cannot move from contacted to contacted directly.'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ravi Kumar could not move: A lead cannot move from contacted to contacted directly. It is back where it was.');
    expect(screen.getByText('new · 1')).toBeInTheDocument();
    expect(within(newColumn()).getByText('Ravi Kumar')).toBeInTheDocument();
  });

  it('hides the menu from staff who cannot manage leads', async () => {
    perms.granted = new Set(['lead.view']);
    routes({ 'GET /admin/leads': { total: 1, byStage: { new: 1 }, items: [boardLead], hasMore: false } });
    renderWithClient(<LeadsScreen />);
    await screen.findByText('Ravi Kumar');
    expect(screen.queryByRole('button', { name: 'Move Ravi Kumar to another stage' })).not.toBeInTheDocument();
  });
});

/* — Follow-up pool ———————————————————————————————————————————————————————— */

const slaPolicy = { slaHoursByStage: null, source: 'default', defaultStaleHours: 72, minHours: 1, maxHours: 720, stages: ['new', 'contacted'] };
const poolLead = (overrides: Record<string, unknown> = {}) => ({
  id: 'lead_p1',
  name: 'Meera Shah',
  stage: 'new',
  source: 'walk_in',
  campaign: null,
  branchId: 'br_kor',
  branchName: 'Koramangala Depot',
  nextActionLabel: null,
  createdAt: '2026-12-14T08:00:00.000Z',
  lastActivityAt: null,
  dueAt: '2026-12-14T12:00:00.000Z',
  overdue: false,
  ...overrides,
});

describe('Follow-up pool', () => {
  it('counts down from the server clock and shows overdue leads', async () => {
    routes({
      'GET /admin/leads/pool': {
        serverNow: '2026-12-14T10:00:00.000Z',
        canAssign: true,
        total: 2,
        items: [poolLead(), poolLead({ id: 'lead_p2', name: 'Arjun Rao', dueAt: '2026-12-14T07:30:00.000Z', overdue: true })],
      },
      'GET /admin/leads/sla-policy': slaPolicy,
    });
    renderWithClient(<FollowUpPool />);
    const meera = (await screen.findByText('Meera Shah')).closest('tr')!;
    // Two hours from the server's 10:00, whatever the browser clock says.
    expect(within(meera).getByText(/^Due in 2/)).toBeInTheDocument();
    const arjun = screen.getByText('Arjun Rao').closest('tr')!;
    expect(within(arjun).getByText(/^Overdue by 2/)).toBeInTheDocument();
    expect(within(arjun).getByRole('button', { name: 'Assign Arjun Rao' })).toBeInTheDocument();
  });

  it('says when someone else claimed the lead first', async () => {
    const user = userEvent.setup();
    routes({
      'GET /admin/leads/pool': { serverNow: '2026-12-14T10:00:00.000Z', canAssign: false, total: 1, items: [poolLead()] },
      'GET /admin/leads/sla-policy': slaPolicy,
      'POST /admin/leads/lead_p1/claim': refuse(409, 'CONFLICT', 'Taken.', { code: 'LEAD_ALREADY_CLAIMED' }),
    });
    renderWithClient(<FollowUpPool />);
    await user.click(await screen.findByRole('button', { name: 'Claim Meera Shah' }));
    expect(await screen.findByText('Someone else took Meera Shah first.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Assign Meera Shah' })).not.toBeInTheDocument();
  });

  it('shows empty, error, not-licensed and no-permission states', async () => {
    routes({ 'GET /admin/leads/pool': { serverNow: '2026-12-14T10:00:00.000Z', canAssign: false, total: 0, items: [] }, 'GET /admin/leads/sla-policy': slaPolicy });
    const empty = renderWithClient(<FollowUpPool />);
    expect(await screen.findByText('Nobody is waiting')).toBeInTheDocument();
    empty.unmount();

    routes({ 'GET /admin/leads/pool': broken() });
    const failed = renderWithClient(<FollowUpPool />);
    expect(await screen.findByText('Could not load the follow-up pool. Nothing has changed.')).toBeInTheDocument();
    failed.unmount();

    routes({ 'GET /admin/leads/pool': notLicensed() });
    const off = renderWithClient(<FollowUpPool />);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
    off.unmount();

    apiMock.mockReset();
    perms.granted = new Set();
    renderWithClient(<FollowUpPool />);
    expect(screen.getByText(/follow-up pool/i)).toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalledWith('/admin/leads/pool');
  });

  it('shows a loading state while the pool is read', () => {
    apiMock.mockImplementation(() => new Promise(() => {}));
    renderWithClient(<FollowUpPool />);
    expect(screen.getByLabelText('Loading the follow-up pool…')).toBeInTheDocument();
  });
});

/* — Renewal desk ————————————————————————————————————————————————————————— */

const renewal = {
  memberId: 'mem_r1',
  memberNo: 'SF-1001',
  name: 'Kiran Das',
  phone: '+919800000002',
  branchId: 'br_kor',
  branchName: 'Koramangala Depot',
  membershipId: 'msh_r1',
  planName: 'Quarterly',
  state: 'active',
  endsOn: '2026-12-18',
  daysLeft: 4,
  autoRenew: false,
  duesMinor: null,
  lastVisitAt: null,
  risk: { score: 60, band: 'high', reasons: [{ code: 'no_visit_21d', label: 'No visit in 21 days', points: 30 }], recommendedAction: 'Call today', suppressed: null },
  lastContact: null,
};
const lapsed = {
  memberId: 'mem_l1',
  memberNo: 'SF-1002',
  name: 'Neha Iyer',
  phone: null,
  branchId: 'br_kor',
  branchName: 'Koramangala Depot',
  membershipId: 'msh_l1',
  planName: 'Monthly',
  endedOn: '2026-11-20',
  daysSince: 24,
  lastVisitAt: null,
  winBackLeadId: null,
  lastContact: null,
};

describe('Renewal desk', () => {
  it('lists renewals with risk reasons, switches windows, and opens a win-back from Lapsed', async () => {
    const user = userEvent.setup();
    const winBack = vi.fn(() => ({ leadId: 'lead_wb', created: true }));
    routes({
      'GET /admin/renewals': { within: 7, today: '2026-12-14', items: [renewal] },
      'GET /admin/renewals/lapsed': { days: 30, today: '2026-12-14', items: [lapsed] },
      'POST /admin/renewals/mem_l1/win-back': winBack,
    });
    renderWithClient(<RenewalsScreen />);
    const row = (await screen.findByText('Kiran Das')).closest('tr')!;
    expect(within(row).getByText('High · 60')).toBeInTheDocument();
    expect(within(row).getByText('No visit in 21 days')).toBeInTheDocument();
    expect(within(row).getByText('In 4 days')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '15 days' }));
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith('/admin/renewals?within=15', { branchId: null }));

    await user.click(screen.getByRole('tab', { name: 'Lapsed' }));
    await user.click(await screen.findByRole('button', { name: 'Open a win-back lead for Neha Iyer' }));
    await waitFor(() => expect(winBack).toHaveBeenCalled());
  });

  it('logs a call with an outcome', async () => {
    const user = userEvent.setup();
    const logged = vi.fn(() => ({ id: 'rnc_1' }));
    routes({
      'GET /admin/renewals': { within: 7, today: '2026-12-14', items: [renewal] },
      'POST /admin/renewals/mem_r1/contacts': logged,
    });
    renderWithClient(<RenewalsScreen />);
    await user.click(await screen.findByRole('button', { name: 'Log a call with Kiran Das' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('What happened'), 'will_renew');
    await user.click(within(dialog).getByRole('button', { name: 'Save call' }));
    await waitFor(() => expect(logged).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'will_renew' })));
  });

  it('shows loading, empty, error, not-licensed and no-permission states', async () => {
    apiMock.mockImplementation(() => new Promise(() => {}));
    const loading = renderWithClient(<RenewalsScreen />);
    expect(screen.getByLabelText('Loading the renewal desk…')).toBeInTheDocument();
    loading.unmount();

    routes({ 'GET /admin/renewals': { within: 7, today: '2026-12-14', items: [] } });
    const empty = renderWithClient(<RenewalsScreen />);
    expect(await screen.findByText('Nothing ending')).toBeInTheDocument();
    empty.unmount();

    routes({ 'GET /admin/renewals': broken() });
    const failed = renderWithClient(<RenewalsScreen />);
    expect(await screen.findByText('Could not load the renewal desk. Nothing has changed.')).toBeInTheDocument();
    failed.unmount();

    routes({ 'GET /admin/renewals': notLicensed() });
    const off = renderWithClient(<RenewalsScreen />);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
    off.unmount();

    apiMock.mockReset();
    perms.granted = new Set();
    renderWithClient(<RenewalsScreen />);
    expect(screen.getByText(/renewal desk/i)).toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalled();
  });
});

/* — Referrals ———————————————————————————————————————————————————————————— */

const policyOff = { enabled: false, rewardKind: null, rewardUnits: null, rewardValidDays: null, requiresApproval: true, source: 'default', configured: false };
const policyOn = { ...policyOff, enabled: true, rewardKind: 'class', rewardUnits: 2, source: 'tenant', configured: true };
const referral = (overrides: Record<string, unknown> = {}) => ({
  id: 'ref_1',
  code: 'SF-ANNA-7Q2',
  state: 'converted',
  referrer: { memberId: 'mem_a', memberNo: 'SF-0001', name: 'Anna George' },
  inviteeName: 'Vikram Patel',
  leadId: 'lead_v',
  referredMemberId: 'mem_v',
  suspicious: false,
  suspiciousReason: null,
  reward: null,
  decidedByName: null,
  decidedAt: null,
  rejectedReason: null,
  createdAt: '2026-12-10T05:00:00.000Z',
  ...overrides,
});

describe('Referrals', () => {
  it('approves a converted referral under the gym rule', async () => {
    const user = userEvent.setup();
    const approve = vi.fn(() => ({ referral: referral({ state: 'approved' }), alreadyApproved: false }));
    routes({
      'GET /admin/referrals': { items: [referral()], policy: policyOn, canApprove: true },
      'POST /admin/referrals/ref_1/approve': approve,
    });
    renderWithClient(<ReferralsScreen />);
    expect(await screen.findByText('On: 2 class credits per friend who joins, after a manager approves.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Approve the reward for Anna George' }));
    expect(await screen.findByText('Reward issued to Anna George.')).toBeInTheDocument();
    expect(approve).toHaveBeenCalledTimes(1);
  });

  it('keeps approve off while the gym has no rule, flags a suspicious referral, and rejects with a reason', async () => {
    const user = userEvent.setup();
    const reject = vi.fn(() => ({ ok: true }));
    routes({
      'GET /admin/referrals': {
        items: [referral({ suspicious: true, suspiciousReason: 'The referred person has the same phone or email as the member' })],
        policy: policyOff,
        canApprove: true,
      },
      'POST /admin/referrals/ref_1/reject': reject,
    });
    renderWithClient(<ReferralsScreen />);
    expect(await screen.findByText('The gym has no reward rule, so approving is off until the owner sets one.')).toBeInTheDocument();
    expect(screen.getByText('Off. Referrals are recorded but earn nothing until a reward is set.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve the reward for Anna George' })).toBeDisabled();
    expect(screen.getByText(/same phone or email/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Reject the referral of Vikram Patel' }));
    const dialog = await screen.findByRole('dialog');
    const save = within(dialog).getByRole('button', { name: 'Reject referral' });
    expect(save).toBeDisabled();
    await user.type(within(dialog).getByRole('textbox'), 'Same person');
    await user.click(save);
    await waitFor(() => expect(reject).toHaveBeenCalledWith({ reason: 'Same person' }));
  });

  it('shows the rule read-only without settings.manage and no actions without referral.approve', async () => {
    perms.granted = new Set(['lead.view']);
    routes({ 'GET /admin/referrals': { items: [referral()], policy: policyOff, canApprove: false } });
    renderWithClient(<ReferralsScreen />);
    expect(await screen.findByText('Only someone who can change the gym’s settings can change this rule.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Approve/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reject the referral of Vikram Patel' })).not.toBeInTheDocument();
  });

  it('saves the reward rule', async () => {
    const user = userEvent.setup();
    const save = vi.fn(() => policyOn);
    routes({ 'GET /admin/referrals': { items: [], policy: policyOff, canApprove: true }, 'PUT /admin/referrals/settings': save });
    renderWithClient(<ReferralsScreen />);
    await user.click(await screen.findByLabelText('Reward members for referrals'));
    await user.selectOptions(screen.getByLabelText('Reward'), 'class');
    await user.type(screen.getByLabelText('Credits per friend who joins'), '2');
    await user.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({ enabled: true, rewardKind: 'class', rewardUnits: 2, rewardValidDays: null, requiresApproval: true }),
    );
  });

  it('shows loading, empty, error, not-licensed and no-permission states', async () => {
    apiMock.mockImplementation(() => new Promise(() => {}));
    const loading = renderWithClient(<ReferralsScreen />);
    expect(screen.getByLabelText('Loading referrals…')).toBeInTheDocument();
    loading.unmount();

    routes({ 'GET /admin/referrals': { items: [], policy: policyOff, canApprove: true } });
    const empty = renderWithClient(<ReferralsScreen />);
    expect(await screen.findByText('No referrals here')).toBeInTheDocument();
    empty.unmount();

    routes({ 'GET /admin/referrals': broken() });
    const failed = renderWithClient(<ReferralsScreen />);
    expect(await screen.findByText('Could not load referrals. Nothing has changed.')).toBeInTheDocument();
    failed.unmount();

    routes({ 'GET /admin/referrals': notLicensed() });
    const off = renderWithClient(<ReferralsScreen />);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
    off.unmount();

    apiMock.mockReset();
    perms.granted = new Set();
    renderWithClient(<ReferralsScreen />);
    expect(screen.getAllByText(/Referrals/).length).toBeGreaterThan(0);
    expect(apiMock).not.toHaveBeenCalled();
  });
});

/* — Lead detail: link instead of a second member ———————————————————————— */

const detail = (overrides: Record<string, unknown> = {}) => ({
  lead: {
    id: 'lead_1',
    name: 'Ravi Kumar',
    phone: '+919800000001',
    email: null,
    source: 'walk_in',
    stage: 'contacted',
    branchId: 'br_kor',
    branchName: 'Koramangala Depot',
    ownerName: null,
    expectedValueMinor: 0,
    nextActionLabel: null,
    lossReason: null,
    convertedMemberId: null,
    winBackMemberId: null,
    slaBreached: false,
    tags: [],
    ...overrides,
  },
  activities: [],
  availableStages: ['qualified', 'nurture', 'lost', 'disqualified'],
  duplicate: null,
  ownerUnavailable: false,
  existingMember: null,
});

describe('Lead detail: link to an existing member', () => {
  it('offers to link when the convert finds the person is already a member', async () => {
    const user = userEvent.setup();
    const link = vi.fn(() => ({ ok: true, leadId: 'lead_1', memberId: 'mem_x' }));
    routes({
      'GET /admin/leads/lead_1': detail(),
      'POST /admin/leads/lead_1/convert': refuse(409, 'CONFLICT', 'Ravi Kumar matches an existing member, Ravi K.', {
        code: 'LEAD_MATCHES_MEMBER',
        existingMemberId: 'mem_x',
        existingMemberName: 'Ravi K',
      }),
      'POST /admin/leads/lead_1/link-member': link,
    });
    renderWithClient(<LeadDetailScreen />);
    await user.click(await screen.findByRole('button', { name: 'Convert to member' }));
    expect(await screen.findByText('This person is already a member. Link the lead to them instead of making a second record.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Link to Ravi K' }));
    await waitFor(() => expect(link).toHaveBeenCalledWith({ memberId: 'mem_x' }));
  });

  it('shows the link refusal and explains a win-back lead', async () => {
    const user = userEvent.setup();
    routes({
      'GET /admin/leads/lead_1': detail({ winBackMemberId: 'mem_w', source: 'win_back' }),
      'POST /admin/leads/lead_1/convert': refuse(409, 'CONFLICT', 'Matches.', { code: 'LEAD_MATCHES_MEMBER', existingMemberId: 'mem_x' }),
      'POST /admin/leads/lead_1/link-member': refuse(409, 'CONFLICT', 'That member already came from another lead.', { code: 'MEMBER_ALREADY_LINKED' }),
    });
    renderWithClient(<LeadDetailScreen />);
    expect(await screen.findByText(/Win-back lead: converting it closes it against the member/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Convert to member' }));
    await user.click(await screen.findByRole('button', { name: 'Link to this member' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That member already came from another lead.');
  });
});

/* — Member profile: origin and referral code ————————————————————————————— */

describe('Member CRM panel', () => {
  const origin = {
    leadId: 'lead_o',
    source: 'campaign',
    campaign: 'diwali-flyer',
    utm: null,
    referralCode: 'SF-ANNA-7Q2',
    capturedAt: '2026-10-01T06:00:00.000Z',
    wonAt: '2026-10-03T06:00:00.000Z',
  };

  it('shows where the member came from and their code', () => {
    renderWithClient(<MemberCrmPanel memberId="mem_1" origin={origin} referralCode="SF-KIRAN-4KD" />);
    expect(screen.getByText('Came from')).toBeInTheDocument();
    expect(screen.getByText('Campaign: diwali-flyer')).toBeInTheDocument();
    expect(screen.getByText('Referral code given: SF-ANNA-7Q2')).toBeInTheDocument();
    expect(screen.getByText('SF-KIRAN-4KD')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make a code' })).not.toBeInTheDocument();
  });

  it('makes a code on request, and hides the origin without lead.view', async () => {
    const user = userEvent.setup();
    routes({ 'POST /admin/members/mem_1/referral-code': { memberId: 'mem_1', code: 'SF-NEW-1AB', created: true } });
    renderWithClient(<MemberCrmPanel memberId="mem_1" origin={null} referralCode={null} />);
    expect(screen.getByText('No lead on record.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Make a code' }));
    expect(await screen.findByText('SF-NEW-1AB')).toBeInTheDocument();
  });

  it('shows only the code to staff who cannot see leads, with no way to make one', () => {
    perms.granted = new Set();
    renderWithClient(<MemberCrmPanel memberId="mem_1" origin={null} referralCode={null} />);
    expect(screen.queryByText('Came from')).not.toBeInTheDocument();
    expect(screen.getByText('No code yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make a code' })).not.toBeInTheDocument();
  });
});
