import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AutopaySettingsView, SettlementSettingsView } from '@shark/contracts';
import { ApiError } from '../../../lib/api';
import { translatorFor } from '../../../lib/i18n';
import { refuse } from '../../../test/harness';
import { renderPanel } from './harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import BillingPolicies, { rupeesProblem } from '../BillingPolicies';

const t = translatorFor('en');

function settlement(overrides: Partial<SettlementSettingsView> = {}): SettlementSettingsView {
  return { mode: 'off', perVisitMinor: 0, source: 'default', currency: 'INR', ...overrides };
}
function autopay(overrides: Partial<AutopaySettingsView> = {}): AutopaySettingsView {
  return { enabled: false, maxDebitMinor: 0, source: 'default', provider: 'mock', testMode: true, currency: 'INR', ...overrides };
}

type Call = { method?: string; body?: unknown };
function respond(
  current: { settlement?: SettlementSettingsView; autopay?: AutopaySettingsView } = {},
  writes: Partial<Record<'settlement' | 'autopay', (body: unknown) => Promise<unknown>>> = {},
) {
  api.mockImplementation((path: string, options?: Call) => {
    const which = path === '/admin/billing/settlement-settings' ? 'settlement' : path === '/admin/billing/autopay-settings' ? 'autopay' : null;
    if (!which) return Promise.reject(new Error(`unexpected ${path}`));
    if (options?.method === 'PUT') return writes[which] ? writes[which](options.body) : Promise.reject(new Error('unexpected write'));
    return Promise.resolve(which === 'settlement' ? (current.settlement ?? settlement()) : (current.autopay ?? autopay()));
  });
}

const settlementSection = () => screen.getByRole('region', { name: 'Branch settlement' });
const autopaySection = () => screen.getByRole('region', { name: 'UPI autopay' });

beforeEach(() => {
  api.mockReset();
});

describe('Rupee amounts', () => {
  it('takes whole rupees or paise up to 1,00,000 and refuses the rest', () => {
    expect(rupeesProblem(t, '150')).toBeNull();
    expect(rupeesProblem(t, '149.50')).toBeNull();
    expect(rupeesProblem(t, '0')).toBeNull();
    expect(rupeesProblem(t, '')).toMatch(/^Write an amount in rupees from 0 to/);
    expect(rupeesProblem(t, '-5')).not.toBeNull();
    expect(rupeesProblem(t, '1.234')).not.toBeNull();
    expect(rupeesProblem(t, '100001')).not.toBeNull();
  });
});

describe('Settings → Billing: settlement and autopay', () => {
  it('is the owner’s: another role reads nothing', () => {
    renderPanel(<BillingPolicies canManage={false} />);
    expect(screen.getByText('Only the gym owner can change branch settlement and autopay.')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows skeletons while both load', () => {
    api.mockImplementation(() => new Promise(() => undefined));
    renderPanel(<BillingPolicies canManage />);
    expect(screen.getByLabelText('Loading branch settlement…')).toBeInTheDocument();
    expect(screen.getByLabelText('Loading autopay…')).toBeInTheDocument();
  });

  it('starts off by default, says it is the owner’s decision, and labels autopay as test mode', async () => {
    respond();
    renderPanel(<BillingPolicies canManage />);
    expect(await within(await screen.findByRole('region', { name: 'Branch settlement' })).findByText(/Your business decision/)).toBeInTheDocument();
    const auto = await screen.findByRole('region', { name: 'UPI autopay' });
    await within(auto).findByText('Test mode only');
    expect(within(auto).getByRole('note')).toHaveTextContent('never moves real money');
    expect(within(auto).getByRole('checkbox', { name: /^Let members set up autopay/ })).not.toBeChecked();
    expect(screen.getAllByText('Off (Shark’s default)')).toHaveLength(2);
    // Nothing changed yet: nothing to save, and the rate waits for settlement to be on.
    expect(within(settlementSection()).getByLabelText('Amount per visit (₹)')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save settlement' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save autopay' })).toBeDisabled();
  });

  it('saves a per-visit rate in paise', async () => {
    const put = vi.fn((body: unknown) => Promise.resolve({ ...settlement(), ...(body as object), source: 'tenant' }));
    respond({}, { settlement: put });
    const user = userEvent.setup();
    renderPanel(<BillingPolicies canManage />);
    const section = await screen.findByRole('region', { name: 'Branch settlement' });
    await user.selectOptions(await within(section).findByLabelText('Settlement'), 'per_visit');
    const rate = within(section).getByLabelText('Amount per visit (₹)');
    expect(rate).toBeEnabled();
    fireEvent.change(rate, { target: { value: '149.50' } });
    await user.click(screen.getByRole('button', { name: 'Save settlement' }));
    await waitFor(() => expect(put).toHaveBeenCalledWith({ mode: 'per_visit', perVisitMinor: 14950 }));
    expect(await within(section).findByRole('status')).toHaveTextContent('Saved. New visits use these settings.');
    expect(within(section).getByText('Set by the owner')).toBeInTheDocument();
  });

  it('refuses a bad amount before saving', async () => {
    respond({ settlement: settlement({ mode: 'per_visit', perVisitMinor: 15000, source: 'tenant' }) });
    renderPanel(<BillingPolicies canManage />);
    const section = await screen.findByRole('region', { name: 'Branch settlement' });
    const rate = await within(section).findByLabelText('Amount per visit (₹)');
    expect(rate).toHaveValue(150);
    fireEvent.change(rate, { target: { value: '1.234' } });
    expect(within(section).getByText(/Write an amount in rupees from 0 to/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save settlement' })).toBeDisabled();
  });

  it('turns autopay on with a limit, and warns that a ₹0 limit lets nothing run', async () => {
    const put = vi.fn((body: unknown) => Promise.resolve({ ...autopay(), ...(body as object), source: 'tenant' }));
    respond({}, { autopay: put });
    const user = userEvent.setup();
    renderPanel(<BillingPolicies canManage />);
    const section = await screen.findByRole('region', { name: 'UPI autopay' });
    await user.click(await within(section).findByRole('checkbox', { name: /^Let members set up autopay/ }));
    expect(within(section).getByRole('status')).toHaveTextContent('With a limit of ₹0 no debit can run');
    fireEvent.change(within(section).getByLabelText('Most one debit may take (₹)'), { target: { value: '3000' } });
    expect(within(section).queryByRole('status')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save autopay' }));
    await waitFor(() => expect(put).toHaveBeenCalledWith({ enabled: true, maxDebitMinor: 300000 }));
    expect(await within(autopaySection()).findByText('Saved.')).toBeInTheDocument();
  });

  it('shows the server’s refusal when a save fails, and changes nothing', async () => {
    respond({}, { autopay: () => refuse(new ApiError(409, { error: { code: 'CONFLICT', message: 'Someone else changed this.', requestId: 'req_c' } })) });
    const user = userEvent.setup();
    renderPanel(<BillingPolicies canManage />);
    const section = await screen.findByRole('region', { name: 'UPI autopay' });
    await user.click(await within(section).findByRole('checkbox', { name: /^Let members set up autopay/ }));
    fireEvent.change(within(section).getByLabelText('Most one debit may take (₹)'), { target: { value: '500' } });
    await user.click(screen.getByRole('button', { name: 'Save autopay' }));
    expect(await within(section).findByRole('alert')).toHaveTextContent('Someone else changed this.');
  });

  it('shows a load error with the reference and retries, and reads a module refusal as not licensed', async () => {
    let settlementCalls = 0;
    api.mockImplementation((path: string) => {
      if (path === '/admin/billing/autopay-settings') {
        return refuse(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed.', requestId: 'req_l', details: { module: 'billing' } } }));
      }
      settlementCalls += 1;
      return settlementCalls === 1
        ? refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'The server hit a snag.', requestId: 'req_e' } }))
        : Promise.resolve(settlement());
    });
    const user = userEvent.setup();
    renderPanel(<BillingPolicies canManage />);
    expect(await within(autopaySection()).findByText('Not included in your plan')).toBeInTheDocument();
    const section = settlementSection();
    expect(await within(section).findByText('Could not load branch settlement')).toBeInTheDocument();
    expect(within(section).getByText('Ref req_e')).toBeInTheDocument();
    await user.click(within(section).getByRole('button', { name: 'Try again' }));
    expect(await within(section).findByLabelText('Settlement')).toBeInTheDocument();
  });
});
