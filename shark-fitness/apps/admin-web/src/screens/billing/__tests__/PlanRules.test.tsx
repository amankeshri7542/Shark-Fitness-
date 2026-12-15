import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { translatorFor } from '../../../lib/i18n';
import { useAdmin } from '../../../lib/store';
import { signInAs } from '../../../test/harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import { PlanRulesSheet, defaultPlanRules, planRulesFrom, planRulesPayload, planRulesProblem, type RulesProduct } from '../PlanRules';
import PlansScreen from '../../Plans';

const t = translatorFor('en');
const ACCESS = {
  allBranches: true,
  branchIds: [],
  windowStartMin: null,
  windowEndMin: null,
  visitsPerWeek: null,
  guestPassesPerMonth: 2,
  classPriorityTier: 1,
  bookingWindowHours: 24,
};

type Call = { method?: string; body?: unknown };
const writes = () => api.mock.calls.filter(([, call]) => (call as Call | undefined)?.method);

function show(element: ReactElement) {
  const client = new QueryClient({
    mutationCache: new MutationCache({ onError: () => undefined }),
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
}

beforeEach(() => {
  api.mockReset();
  signInAs('owner');
  useAdmin.setState({
    branches: [
      { id: 'br_kor', name: 'Koramangala Depot' },
      { id: 'br_ind', name: 'Indiranagar Reef' },
    ] as never,
  });
});

describe('Plan rules: the rules themselves', () => {
  it('start off, and a plan saved before S04 reads as all off', () => {
    expect(planRulesPayload(defaultPlanRules())).toEqual({
      transfer: { branch: { allowed: false, maxPerTerm: 0, minGapDays: 0, feeMinor: 0 }, person: { allowed: false, feeMinor: 0 } },
      planChange: { upgradeAllowed: false, downgradeAllowed: false },
      visitsPerWeek: null,
      maxUpcomingBookings: null,
      network: { mode: 'home', branchIds: [], visitsElsewhere: null },
      family: { allowed: false, maxMembers: 1 },
    });
    expect(planRulesFrom({ access: ACCESS })).toEqual(defaultPlanRules());
    expect(planRulesProblem(t, defaultPlanRules())).toBeNull();
  });

  it('turns rupees into paise and keeps branches only for listed access', () => {
    const draft = {
      ...defaultPlanRules(),
      branchAllowed: true,
      branchMaxPerTerm: '2',
      branchMinGapDays: '30',
      branchFee: '499.50',
      personAllowed: true,
      personFee: '1000',
      upgradeAllowed: true,
      networkMode: 'all' as const,
      networkBranchIds: ['br_ind'],
      elsewhereOn: true,
      visitsPerWeek: '5',
    };
    expect(planRulesPayload(draft)).toEqual({
      transfer: { branch: { allowed: true, maxPerTerm: 2, minGapDays: 30, feeMinor: 49950 }, person: { allowed: true, feeMinor: 100000 } },
      planChange: { upgradeAllowed: true, downgradeAllowed: false },
      visitsPerWeek: 5,
      maxUpcomingBookings: null,
      network: { mode: 'all', branchIds: [], visitsElsewhere: null },
      family: { allowed: false, maxMembers: 1 },
    });
  });

  it.each([
    [{ branchAllowed: true, branchMaxPerTerm: '0' }, 'Allow from 1 to 52 moves a term.'],
    [{ branchAllowed: true, branchMaxPerTerm: '1', branchMinGapDays: '-1' }, 'Use whole days from 0 to 365 between moves.'],
    [{ branchAllowed: true, branchMaxPerTerm: '1', branchFee: '12.345' }, 'Write the fee in rupees, for example 500 or 499.50.'],
    [{ personAllowed: true, personFee: 'free' }, 'Write the fee in rupees, for example 500 or 499.50.'],
    [{ networkMode: 'listed' as const }, 'Choose at least one branch, or pick another kind of access.'],
    [{ elsewhereOn: true, elsewhereVisits: '0' }, 'Allow from 1 to 100 visits elsewhere.'],
    [{ visitsPerWeek: '0' }, 'Use from 1 to 50 visits a week, or leave it blank.'],
    [{ familyAllowed: true, familyMaxMembers: '0' }, 'Allow from 1 to 20 people on one plan, the payer included.'],
    [{ familyAllowed: true, familyMaxMembers: '21' }, 'Allow from 1 to 20 people on one plan, the payer included.'],
    [{ familyAllowed: true, familyMaxMembers: '2.5' }, 'Allow from 1 to 20 people on one plan, the payer included.'],
  ])('refuses %o', (patch, sentence) => {
    expect(planRulesProblem(t, { ...defaultPlanRules(), ...patch })).toBe(sentence);
  });
});

describe('Plan rules: family plans', () => {
  it('are off unless the owner turns them on, and off always means the payer alone', () => {
    expect(planRulesFrom({ access: ACCESS, family: { allowed: true, maxMembers: 4 } })).toMatchObject({ familyAllowed: true, familyMaxMembers: '4' });
    // A count typed while off is not sent: off is { allowed: false, maxMembers: 1 }.
    expect(planRulesPayload({ ...defaultPlanRules(), familyAllowed: false, familyMaxMembers: '6' }).family).toEqual({ allowed: false, maxMembers: 1 });
    expect(planRulesPayload({ ...defaultPlanRules(), familyAllowed: true, familyMaxMembers: '4' }).family).toEqual({ allowed: true, maxMembers: 4 });
  });
});

describe('Plan rules: the editor', () => {
  const product: RulesProduct = { id: 'prd_elite', name: 'Elite Annual', status: 'active', access: ACCESS };

  it('explains the rules are the owner’s choices, and saves them with the rest of access intact', async () => {
    api.mockResolvedValue({ ok: true });
    const onDone = vi.fn();
    const user = userEvent.setup();
    show(<PlanRulesSheet product={product} onClose={vi.fn()} onDone={onDone} />);
    expect(screen.getByText(/These are your business choices\. Every rule starts off/)).toBeInTheDocument();
    expect(screen.getByText(/This plan is published\. Saving makes a new version/)).toBeInTheDocument();
    for (const box of screen.getAllByRole('checkbox')) expect(box).not.toBeChecked();

    await user.click(screen.getByRole('checkbox', { name: /Allow moving to another branch/ }));
    const moves = screen.getByLabelText('Moves per term');
    await user.clear(moves);
    await user.type(moves, '2');
    await user.click(screen.getByRole('checkbox', { name: /Allow downgrades/ }));
    await user.selectOptions(screen.getByLabelText('Access'), 'listed');
    await user.click(screen.getByRole('button', { name: 'Save rules' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose at least one branch, or pick another kind of access.');
    expect(writes()).toHaveLength(0);

    await user.click(within(screen.getByRole('group', { name: 'Also open at' })).getByRole('checkbox', { name: 'Indiranagar Reef' }));
    await user.click(screen.getByRole('checkbox', { name: /Allow some visits at other branches/ }));
    await user.type(screen.getByLabelText('Visits per week'), '4');
    await user.click(screen.getByRole('button', { name: 'Save rules' }));
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(writes()[0]).toEqual([
      '/admin/billing/products/prd_elite',
      {
        method: 'PATCH',
        body: {
          transfer: { branch: { allowed: true, maxPerTerm: 2, minGapDays: 0, feeMinor: 0 }, person: { allowed: false, feeMinor: 0 } },
          planChange: { upgradeAllowed: false, downgradeAllowed: true },
          family: { allowed: false, maxMembers: 1 },
          access: { ...ACCESS, visitsPerWeek: 4, maxUpcomingBookings: null, network: { mode: 'listed', branchIds: ['br_ind'], visitsElsewhere: { visits: 4, period: 'month' } } },
        },
      },
    ]);
  });

  it('saves a family plan with its number of people, and refuses a number out of range', async () => {
    api.mockResolvedValue({ ok: true });
    const onDone = vi.fn();
    const user = userEvent.setup();
    show(<PlanRulesSheet product={product} onClose={vi.fn()} onDone={onDone} />);
    expect(screen.getByText(/Your choice, and off unless you turn it on/)).toBeInTheDocument();
    expect(screen.queryByLabelText('People on one plan')).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /Let one payer’s plan cover other people/ }));
    const people = screen.getByLabelText('People on one plan');
    await user.clear(people);
    await user.type(people, '21');
    await user.click(screen.getByRole('button', { name: 'Save rules' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Allow from 1 to 20 people on one plan, the payer included.');
    expect(writes()).toHaveLength(0);
    await user.clear(people);
    await user.type(people, '4');
    await user.click(screen.getByRole('button', { name: 'Save rules' }));
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect((writes()[0]?.[1] as Call).body).toMatchObject({ family: { allowed: true, maxMembers: 4 } });
  });

  it('saves a cap on classes booked ahead (S07), blank for none, and refuses one out of range', async () => {
    api.mockResolvedValue({ ok: true });
    const onDone = vi.fn();
    const user = userEvent.setup();
    show(<PlanRulesSheet product={product} onClose={vi.fn()} onDone={onDone} />);
    const cap = screen.getByLabelText('Classes booked ahead at once');
    expect(cap).toHaveValue(null);
    await user.type(cap, '101');
    await user.click(screen.getByRole('button', { name: 'Save rules' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Use from 1 to 100 classes, or leave it blank.');
    expect(writes()).toHaveLength(0);
    await user.clear(cap);
    await user.type(cap, '3');
    await user.click(screen.getByRole('button', { name: 'Save rules' }));
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect((writes()[0]?.[1] as Call).body).toMatchObject({ access: { ...ACCESS, maxUpcomingBookings: 3 } });
    expect(planRulesFrom({ access: { ...ACCESS, maxUpcomingBookings: 3 } }).maxUpcomingBookings).toBe('3');
  });

  it('shows what is set on a plan, and the server’s refusal when saving fails', async () => {
    const { ApiError } = await import('../../../lib/api');
    api.mockRejectedValue(new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Choose network branches that are open in this gym.', requestId: 'req_v' } }));
    const user = userEvent.setup();
    show(
      <PlanRulesSheet
        product={{
          ...product,
          status: 'draft',
          transfer: { branch: { allowed: true, maxPerTerm: 3, minGapDays: 14, feeMinor: 25000 }, person: { allowed: true, feeMinor: 0 } },
          planChange: { upgradeAllowed: true, downgradeAllowed: false },
        }}
        onClose={vi.fn()}
        onDone={vi.fn()}
      />,
    );
    expect(screen.queryByText(/This plan is published/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Moves per term')).toHaveValue(3);
    expect(screen.getByLabelText('Days between moves')).toHaveValue(14);
    expect(screen.getAllByLabelText('Fee (₹)')[0]).toHaveValue(250);
    expect(screen.getByRole('checkbox', { name: /Allow upgrades/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Save rules' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose network branches that are open in this gym.');
  });
});

describe('Plans: membership rules on the catalogue', () => {
  const row = {
    id: 'prd_elite',
    kind: 'membership',
    name: 'Elite Annual',
    description: 'Every branch, every class.',
    version: 1,
    priceMinor: 2999900,
    priceLabel: '₹29,999',
    cadence: 'annual',
    durationDays: 365,
    credits: null,
    access: ACCESS,
    freeze: { allowed: true, maxDaysPerTerm: 60 },
    cancellation: { noticeDays: 7, refundable: false, description: '' },
    branchIds: [],
    status: 'active',
  };

  it('opens the rules of a membership plan, not of a class pack', async () => {
    api.mockResolvedValue({ items: [row, { ...row, id: 'prd_pack', kind: 'class_pack', name: '10 Classes' }] });
    const user = userEvent.setup();
    show(<PlansScreen />);
    expect(await screen.findAllByRole('button', { name: 'Membership rules' })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Membership rules' }));
    expect(screen.getByRole('dialog', { name: 'Membership rules: Elite Annual' })).toBeInTheDocument();
  });

  it('creates a membership with every rule off unless set', async () => {
    api.mockImplementation(async (path: string, call?: Call) => (call?.method ? { id: 'prd_new' } : { items: [] }));
    const user = userEvent.setup();
    show(<PlansScreen />);
    await user.click((await screen.findAllByRole('button', { name: 'New product' }))[0]!);
    await user.type(screen.getByLabelText('Name'), 'Flex Monthly');
    await user.type(screen.getByLabelText('Price (₹)'), '1999');
    await user.click(screen.getByRole('checkbox', { name: /Allow upgrades/ }));
    await user.click(screen.getByRole('button', { name: 'Create as draft' }));
    await vi.waitFor(() => expect(writes()).toHaveLength(1));
    const body = (writes()[0]![1] as { body: Record<string, unknown> }).body;
    expect(body.transfer).toEqual({ branch: { allowed: false, maxPerTerm: 0, minGapDays: 0, feeMinor: 0 }, person: { allowed: false, feeMinor: 0 } });
    expect(body.planChange).toEqual({ upgradeAllowed: true, downgradeAllowed: false });
    expect(body.access).toMatchObject({ visitsPerWeek: null, network: { mode: 'home', branchIds: [], visitsElsewhere: null } });
  });
});
