import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RoyaltyRuleView } from '@shark/contracts';
import { ApiError } from '../../../lib/api';
import { useAdmin } from '../../../lib/store';
import { refuse, signInAs } from '../../../test/harness';
import { renderPanel } from './harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import RoyaltyRules, { percentToBp, rupeesToMinor } from '../RoyaltyRules';

const inForce: RoyaltyRuleView = {
  id: 'rrl_1',
  branchId: 'br_hsr',
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  basis: 'collected',
  categoryRatesBp: { membership: 625 },
  flatFeeMinor: null,
  minimumMinor: 500_000,
  gstRateBp: null,
  note: 'Test terms',
  status: 'in_force',
  createdAt: '2026-01-01T00:00:00.000Z',
  withdrawnAt: null,
};
const scheduled: RoyaltyRuleView = {
  ...inForce,
  id: 'rrl_2',
  effectiveFrom: '2027-04-01',
  basis: null,
  categoryRatesBp: {},
  flatFeeMinor: 150_050,
  minimumMinor: null,
  gstRateBp: 1800,
  note: null,
  status: 'scheduled',
};

type Call = { method?: string; body?: unknown };
function serve(items: RoyaltyRuleView[] = [scheduled, inForce], write?: (path: string, call: Call) => Promise<unknown>) {
  api.mockImplementation((path: string, call?: Call) => {
    if (!call?.method && path === '/admin/franchise/branches/br_hsr/royalty-rules') {
      return Promise.resolve({ branchId: 'br_hsr', noRuleSet: !items.some((rule) => rule.status !== 'withdrawn'), items });
    }
    if (call?.method && write) return write(path, call);
    return refuse(new Error(`unexpected ${call?.method ?? 'GET'} ${path}`));
  });
}
const writes = () => api.mock.calls.filter(([, call]) => (call as Call | undefined)?.method);
const onChanged = vi.fn();
const panel = () => <RoyaltyRules branchId="br_hsr" branchName="HSR Trench" onChanged={onChanged} />;

beforeEach(() => {
  api.mockReset();
  onChanged.mockReset();
  signInAs('owner');
});
afterEach(() => useAdmin.setState({ viewer: null }));

describe('money and rates typed by the owner', () => {
  it('reads percent as basis points and rupees as paise exactly, and refuses anything else', () => {
    expect(percentToBp('6.25')).toBe(625);
    expect(percentToBp('10')).toBe(1000);
    expect(percentToBp('0.5')).toBe(50);
    expect(percentToBp('')).toBeNull();
    expect(percentToBp('6.255')).toBeNaN();
    expect(percentToBp('-1')).toBeNaN();
    expect(rupeesToMinor('1500.5')).toBe(150_050);
    expect(rupeesToMinor('1,500')).toBe(150_000);
    expect(rupeesToMinor('0.07')).toBe(7);
    expect(rupeesToMinor(' ')).toBeNull();
    expect(rupeesToMinor('1e3')).toBeNaN();
  });
});

describe('Royalty rules: states', () => {
  it('renders nothing and reads nothing for a role that cannot read royalty', () => {
    signInAs('branch_manager');
    const { container } = renderPanel(panel());
    expect(container).toBeEmptyDOMElement();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows a loading state, then the rules', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    api.mockImplementation(() => new Promise((r) => (resolve = r)));
    renderPanel(panel());
    expect(await screen.findByLabelText('Loading royalty rules…')).toBeInTheDocument();
    resolve({ branchId: 'br_hsr', noRuleSet: false, items: [inForce] });
    expect(await screen.findByRole('table', { name: 'Royalty rules' })).toBeInTheDocument();
  });

  it('says the rules could not be read and offers a retry', async () => {
    api.mockImplementation(() => refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'Rules unavailable.', requestId: 'req_r' } })));
    renderPanel(panel());
    expect(await screen.findByText('The royalty rules could not be read.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('says reports are not in the plan rather than showing an error', async () => {
    api.mockImplementation(() =>
      refuse(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed.', requestId: 'req_l', details: { module: 'reports' } } })),
    );
    renderPanel(panel());
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
    expect(screen.queryByText('The royalty rules could not be read.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('says no royalty rule is set rather than showing a zero', async () => {
    serve([]);
    renderPanel(panel());
    expect(await screen.findByText('No royalty rule set')).toBeInTheDocument();
    expect(screen.queryByText(/₹0/)).not.toBeInTheDocument();
  });

  it('lets an accountant read the rules but not change them', async () => {
    signInAs('accountant');
    serve();
    renderPanel(panel());
    expect(await screen.findByRole('table', { name: 'Royalty rules' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a rule' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^End/ })).not.toBeInTheDocument();
  });
});

describe('Royalty rules: terms', () => {
  it('states each rule’s terms in words, and only the parts it has', async () => {
    serve();
    renderPanel(panel());
    const rows = within(await screen.findByRole('table', { name: 'Royalty rules' })).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('flat fee ₹1,500.50 a month; GST 18.00% on the royalty');
    expect(rows[1]).toHaveTextContent('Scheduled');
    expect(rows[2]).toHaveTextContent('Memberships 6.25% of collected; at least ₹5,000.00 a month; no GST on the royalty');
    expect(rows[2]).toHaveTextContent('Open-ended');
    expect(rows[2]).toHaveTextContent('In force');
  });

  it('adds a rule with every field empty but what the owner typed', async () => {
    const user = userEvent.setup();
    serve([inForce], (_path, call) => Promise.resolve({ ...inForce, id: 'rrl_3', ...(call.body as object), status: 'scheduled' }));
    renderPanel(panel());
    await user.click(await screen.findByRole('button', { name: 'Add a rule' }));
    const form = screen.getByRole('form', { name: 'New royalty rule' });
    // Nothing is pre-filled: no rate, fee or minimum is suggested.
    for (const input of within(form).getAllByRole('textbox')) expect(input).toHaveValue('');
    await user.type(within(form).getByLabelText('Starts on'), '2027-01-01');
    await user.selectOptions(within(form).getByLabelText('Percentage of'), 'billed');
    await user.type(within(form).getByLabelText('Memberships'), '7.5');
    await user.type(within(form).getByLabelText('Store'), '2');
    await user.type(within(form).getByLabelText('Minimum a month (₹)'), '10000');
    await user.click(within(form).getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual([
      '/admin/franchise/branches/br_hsr/royalty-rules',
      {
        method: 'POST',
        body: {
          effectiveFrom: '2027-01-01',
          effectiveTo: null,
          basis: 'billed',
          categoryRatesBp: { membership: 750, store: 200 },
          flatFeeMinor: null,
          minimumMinor: 1_000_000,
          gstRateBp: null,
          note: null,
        },
      },
    ]);
    expect(await screen.findByText('Added a royalty rule from 2027-01-01.')).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });

  it('refuses a figure that is not a number before sending anything', async () => {
    const user = userEvent.setup();
    serve([inForce], () => Promise.reject(new Error('should not send')));
    renderPanel(panel());
    await user.click(await screen.findByRole('button', { name: 'Add a rule' }));
    await user.type(screen.getByLabelText('Starts on'), '2027-01-01');
    await user.type(screen.getByLabelText('Flat fee a month (₹)'), 'twelve');
    await user.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Flat fee a month (₹) must be a number.');
    expect(writes()).toHaveLength(0);
  });

  it('shows the server’s overlap refusal', async () => {
    const user = userEvent.setup();
    serve([inForce], () =>
      refuse(new ApiError(409, { error: { code: 'CONFLICT', message: 'Those dates overlap another rule.', requestId: 'req_o', details: { reason: 'ROYALTY_RULE_OVERLAP' } } })),
    );
    renderPanel(panel());
    await user.click(await screen.findByRole('button', { name: 'Add a rule' }));
    await user.type(screen.getByLabelText('Starts on'), '2025-06-01');
    await user.type(screen.getByLabelText('Flat fee a month (₹)'), '100');
    await user.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Those dates overlap another rule.');
  });

  it('ends an open-ended rule on the day given', async () => {
    const user = userEvent.setup();
    serve([inForce], () => Promise.resolve({ ...inForce, effectiveTo: '2026-12-31', status: 'in_force' }));
    renderPanel(panel());
    await user.click(await screen.findByRole('button', { name: 'End: 2026-01-01' }));
    await user.type(screen.getByLabelText('Last day'), '2026-12-31');
    await user.click(screen.getByRole('button', { name: 'End rule' }));
    await waitFor(() => expect(writes()[0]).toEqual(['/admin/franchise/royalty-rules/rrl_1/end', { method: 'POST', body: { effectiveTo: '2026-12-31' } }]));
    expect(await screen.findByText('The rule now ends on 2026-12-31.')).toBeInTheDocument();
  });

  it('withdraws only a rule that has not started, after a confirmation', async () => {
    const user = userEvent.setup();
    serve(undefined, () => Promise.resolve({ ...scheduled, status: 'withdrawn' }));
    renderPanel(panel());
    expect(await screen.findByRole('button', { name: 'Withdraw: 2027-04-01' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Withdraw: 2026-01-01' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Withdraw: 2027-04-01' }));
    expect(writes()).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Withdraw rule' }));
    await waitFor(() => expect(writes()[0]).toEqual(['/admin/franchise/royalty-rules/rrl_2/withdraw', { method: 'POST', body: {} }]));
    expect(await screen.findByText('Withdrew the rule.')).toBeInTheDocument();
  });
});
