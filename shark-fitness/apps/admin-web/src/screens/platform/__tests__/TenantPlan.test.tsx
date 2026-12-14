import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TenantDetail, TenantLicence } from '@shark/contracts';
import { MODULES, SELLABLE_MODULES } from '@shark/domain';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/api')>();
  return { ...actual, api: apiMock };
});

import { ApiError } from '../../../lib/api';
import { refuse } from '../../../test/harness';
import { renderPanel } from '../../store/__tests__/harness';
import { ModulesSection, UsageSection } from '../TenantPlan';
import { dayOf, endOfDay, licencesFrom, draftsFrom, withDependencies } from '../licence-form';

/* A gym's modules and plan limits in the platform console (S03). Shapes follow
   TenantLicence / TenantUsage in packages/contracts/src/schemas/platform.ts;
   the editor's PUT replaces the whole set (routes/platform.ts). */

// Trial ends are judged against the clock: fix it, and nothing else, so user events still run.
const NOW = new Date('2026-12-14T06:00:00.000Z');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  apiMock.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

const PAID_UNTIL = '2027-03-31T18:29:59.999Z';
const TRIAL_END = '2027-01-31T18:29:59.999Z';

function licence(module: (typeof SELLABLE_MODULES)[number], over: Partial<TenantLicence> = {}): TenantLicence {
  return {
    module,
    label: MODULES[module].label,
    status: 'active',
    state: 'active',
    trialEndsAt: null,
    expiresAt: null,
    dependsOn: MODULES[module].dependsOn.filter((d) => d !== 'core'),
    ...over,
  };
}

const NOT_INCLUDED = { status: null, state: 'none' } as const;

const licences: TenantLicence[] = SELLABLE_MODULES.map((module) => {
  switch (module) {
    case 'billing':
      return licence(module, { expiresAt: PAID_UNTIL });
    case 'classes':
      return licence(module, { status: 'trial', state: 'trial', trialEndsAt: TRIAL_END });
    case 'pt':
      return licence(module);
    case 'crm':
      return licence(module, { state: 'expired', expiresAt: '2026-11-30T18:29:59.999Z' });
    case 'store':
      return licence(module, { status: 'suspended', state: 'suspended' });
    case 'website':
      // Licensed, but CRM has lapsed: the server switches it off until CRM is back.
      return licence(module);
    case 'access':
    case 'member_app':
      return licence(module);
    default:
      return licence(module, NOT_INCLUDED);
  }
});

const tenant = {
  id: 'ten_reef',
  slug: 'reef-gym',
  displayName: 'Reef Gym',
  legalName: 'Reef Gym LLP',
  licences,
  usage: [
    { key: 'branches', label: 'Branches', used: 2, max: 2 },
    { key: 'staffSeats', label: 'Staff seats', used: 18, max: 15 },
    { key: 'activeMembers', label: 'Active members', used: 640, max: null },
  ],
} as unknown as TenantDetail;

const row = (section: HTMLElement, name: string) => within(section).getByText(name, { selector: 'span' }).closest('li')!;

describe('Modules', () => {
  it('lists every module with what it means today', () => {
    renderPanel(<ModulesSection tenant={tenant} canAdminister />);
    const modules = screen.getByRole('region', { name: 'Modules' });
    expect(within(row(modules, 'Core')).getByText('Always included')).toBeInTheDocument();
    expect(within(row(modules, 'Billing')).getByText('Active until 31 Mar 2027')).toBeInTheDocument();
    expect(within(row(modules, 'Classes')).getByText('Trial until 31 Jan 2027')).toBeInTheDocument();
    expect(within(row(modules, 'Access')).getByText('Active')).toBeInTheDocument();
    expect(within(row(modules, 'CRM')).getByText('Expired 30 Nov 2026')).toBeInTheDocument();
    expect(within(row(modules, 'Store')).getByText('Suspended')).toBeInTheDocument();
    expect(within(row(modules, 'Reports')).getByText('Not included')).toBeInTheDocument();
    // Every sellable module is drawn, plus core.
    expect(within(modules).getAllByRole('listitem')).toHaveLength(SELLABLE_MODULES.length + 1);
    // A licence whose dependency has lapsed does not work, and says why.
    expect(within(row(modules, 'Website')).getByText('Off: needs CRM')).toBeInTheDocument();
    expect(within(row(modules, 'Personal training')).queryByText(/Off: needs/)).toBeNull();
  });

  it('is read-only for platform support', () => {
    renderPanel(<ModulesSection tenant={tenant} canAdminister={false} />);
    expect(screen.queryByRole('button', { name: 'Change modules' })).toBeNull();
    expect(screen.getByText('Only a platform admin can change a gym’s modules or limits.')).toBeInTheDocument();
  });
});

describe('Licence editor', () => {
  async function openEditor() {
    const user = userEvent.setup();
    renderPanel(<ModulesSection tenant={tenant} canAdminister />);
    await user.click(screen.getByRole('button', { name: 'Change modules' }));
    return user;
  }

  it('sends the whole set, keeping dates nobody touched exactly as they were', async () => {
    apiMock.mockResolvedValue({ tenant });
    const user = await openEditor();
    const save = screen.getByRole('button', { name: 'Save modules' });

    // Renew CRM (its paid-until date had passed) by clearing the end, and add Reports.
    fireEvent.change(screen.getByLabelText('CRM paid until'), { target: { value: '' } });
    await user.click(screen.getByRole('checkbox', { name: 'Reports' }));
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText('Reason'), 'Order form OF-12');
    expect(save).toBeEnabled();
    await user.click(save);

    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(1));
    const [path, options] = apiMock.mock.calls[0]!;
    expect(path).toBe('/platform/tenants/ten_reef/licences');
    expect(options.method).toBe('PUT');
    expect(options.body.reason).toBe('Order form OF-12');
    expect(options.body.licences).toEqual([
      { module: 'billing', status: 'active', trialEndsAt: null, expiresAt: PAID_UNTIL },
      { module: 'access', status: 'active', trialEndsAt: null, expiresAt: null },
      { module: 'crm', status: 'active', trialEndsAt: null, expiresAt: null },
      { module: 'classes', status: 'trial', trialEndsAt: TRIAL_END, expiresAt: null },
      { module: 'pt', status: 'active', trialEndsAt: null, expiresAt: null },
      { module: 'store', status: 'suspended', trialEndsAt: null, expiresAt: null },
      { module: 'reports', status: 'active', trialEndsAt: null, expiresAt: null },
      { module: 'website', status: 'active', trialEndsAt: null, expiresAt: null },
      { module: 'member_app', status: 'active', trialEndsAt: null, expiresAt: null },
    ]);
    // Saved: the editor closes.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save modules' })).toBeNull());
  });

  it('warns about a missing dependency before sending, and adds it on the same terms', async () => {
    const user = await openEditor();
    await user.type(screen.getByLabelText('Reason'), 'Dropping classes');
    await user.click(screen.getByRole('checkbox', { name: 'Classes' }));

    const warning = screen.getByRole('alert');
    expect(warning).toHaveTextContent('Personal training needs Classes to work.');
    expect(screen.getByRole('button', { name: 'Save modules' })).toBeDisabled();

    await user.click(within(warning).getByRole('button', { name: 'Add what they need' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Classes' })).toBeChecked();
    // PT is a paid licence, so Classes comes back paid too, not as a trial nobody chose.
    expect(screen.getByLabelText('Classes licence')).toHaveValue('active');
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('will not send a trial without the day it ends, or one that has already ended', async () => {
    const user = await openEditor();
    await user.type(screen.getByLabelText('Reason'), 'Trying PT for a month');
    await user.selectOptions(screen.getByLabelText('Personal training licence'), 'trial');

    const ends = screen.getByLabelText('Personal training trial ends on');
    expect(ends).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('A trial needs the day it ends.')).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save modules' });
    expect(save).toBeDisabled();

    fireEvent.change(ends, { target: { value: '2026-12-01' } });
    expect(screen.getByText('Pick today or a later day.')).toBeInTheDocument();
    expect(save).toBeDisabled();

    fireEvent.change(ends, { target: { value: '2027-01-14' } });
    expect(ends).not.toHaveAttribute('aria-invalid');
    expect(save).toBeEnabled();
  });

  it('shows the server’s refusal in its own words and keeps the form', async () => {
    apiMock.mockImplementation(() =>
      refuse(new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Some modules need others to work. Add: Classes.', requestId: 'req_9' } })),
    );
    const user = await openEditor();
    await user.type(screen.getByLabelText('Reason'), 'Order form OF-12');
    await user.click(screen.getByRole('button', { name: 'Save modules' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Some modules need others to work. Add: Classes.');
    expect(screen.getByRole('button', { name: 'Save modules' })).toBeInTheDocument();
  });
});

describe('Plan limits', () => {
  it('shows use against each limit and marks the ones at or over it', () => {
    renderPanel(<UsageSection tenant={tenant} canAdminister />);
    const limits = screen.getByRole('region', { name: 'Plan limits' });
    const [branches, seats, members] = within(limits).getAllByRole('listitem');
    expect(branches).toHaveTextContent('2 / 2');
    expect(within(branches!).getByText('At limit')).toBeInTheDocument();
    expect(seats).toHaveTextContent('18 / 15');
    expect(within(seats!).getByText('Over limit')).toBeInTheDocument();
    expect(members).toHaveTextContent('640 · No limit');
    expect(within(members!).queryByText('At limit')).toBeNull();
    expect(within(members!).queryByText('Over limit')).toBeNull();
  });

  it('is read-only for platform support', () => {
    renderPanel(<UsageSection tenant={tenant} canAdminister={false} />);
    expect(screen.getByRole('region', { name: 'Plan limits' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change limits' })).toBeNull();
  });

  it('sends only the limits that changed, a cleared one as no limit', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValue({ tenant });
    renderPanel(<UsageSection tenant={tenant} canAdminister />);
    await user.click(screen.getByRole('button', { name: 'Change limits' }));

    const seats = screen.getByLabelText('Staff seats limit');
    await user.clear(seats);
    await user.type(seats, 'ten');
    expect(screen.getByText('Use a whole number from 1 to 1,00,000, or leave it blank.')).toBeInTheDocument();
    await user.clear(seats);
    await user.type(seats, '12');
    expect(screen.getByText('Below what they use now (18). Nothing is removed, but they cannot add more.')).toBeInTheDocument();
    await user.clear(seats);
    await user.type(seats, '25');
    await user.clear(screen.getByLabelText('Branches limit'));
    await user.type(screen.getByLabelText('Reason'), 'Upgraded plan');
    await user.click(screen.getByRole('button', { name: 'Save limits' }));

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/platform/tenants/ten_reef/entitlements', {
        method: 'PATCH',
        body: { quotas: { branches: 0, staffSeats: 25 }, reason: 'Upgraded plan' },
      }),
    );
  });
});

describe('licence form arithmetic', () => {
  it('reads a day as its last moment on this device, and refuses days that do not exist', () => {
    const end = endOfDay('2027-01-31')!;
    expect(dayOf(end)).toBe('2027-01-31');
    expect(new Date(end).getHours()).toBe(23);
    expect(endOfDay('2027-02-30')).toBeNull();
    expect(endOfDay('31/01/2027')).toBeNull();
  });

  it('leaves out what is unticked and adds dependencies through a chain', () => {
    const drafts = draftsFrom([licence('website'), licence('crm', NOT_INCLUDED)]);
    expect(licencesFrom(drafts, ['crm', 'website']).map((l) => l.module)).toEqual(['website']);
    expect(licencesFrom(withDependencies(drafts), ['crm', 'website']).map((l) => l.module)).toEqual(['crm', 'website']);
  });
});
