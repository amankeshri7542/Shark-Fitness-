import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SettlementReport } from '@shark/contracts';
import { ApiError } from '../../../lib/api';
import { translatorFor } from '../../../lib/i18n';
import { useAdmin } from '../../../lib/store';
import { signInAs } from '../../../test/harness';
import { renderPanel } from '../../settings/__tests__/harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import { SettlementPanel, rangeProblem } from '../SettlementPanel';

const t = translatorFor('en');

function report(overrides: Partial<SettlementReport> = {}): SettlementReport {
  return {
    currency: 'INR',
    fromMonth: '2026-11',
    toMonth: '2026-12',
    settings: { mode: 'per_visit', perVisitMinor: 15000 },
    rows: [
      { month: '2026-11', owingBranchId: 'br_kor', owingBranchName: 'Koramangala Depot', owedBranchId: 'br_ind', owedBranchName: 'Indiranagar Reef', visits: 2, amountMinor: 30000 },
      { month: '2026-12', owingBranchId: 'br_kor', owingBranchName: 'Koramangala Depot', owedBranchId: 'br_ind', owedBranchName: 'Indiranagar Reef', visits: 3, amountMinor: 45000 },
    ],
    pairs: [{ owingBranchId: 'br_kor', owingBranchName: 'Koramangala Depot', owedBranchId: 'br_ind', owedBranchName: 'Indiranagar Reef', visits: 5, amountMinor: 75000 }],
    total: { visits: 5, amountMinor: 75000 },
    ...overrides,
  };
}

beforeEach(() => {
  api.mockReset();
  signInAs('owner');
  useAdmin.setState({
    branches: [
      { id: 'br_kor', name: 'Koramangala Depot', timezone: 'Asia/Kolkata' },
      { id: 'br_ind', name: 'Indiranagar Reef', timezone: 'Asia/Kolkata' },
    ] as never,
  });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T06:30:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
  useAdmin.setState({ viewer: null });
});

describe('Settlement range', () => {
  it('needs two months in order, at most 24 apart', () => {
    expect(rangeProblem(t, '2026-01', '2026-12')).toBeNull();
    expect(rangeProblem(t, '', '2026-12')).toBe('Choose a month in both fields.');
    expect(rangeProblem(t, '2026-12', '2026-01')).toBe('The first month must not be after the last.');
    expect(rangeProblem(t, '2024-01', '2026-01')).toBe('A report covers at most 24 months.');
    expect(rangeProblem(t, '2024-02', '2026-01')).toBeNull();
  });
});

describe('Branch settlement panel', () => {
  it('needs both billing and reports: reception sees a state and reads nothing', () => {
    signInAs('reception');
    renderPanel(<SettlementPanel />);
    expect(screen.getByText('Branch settlement needs both the billing and the reports permission.')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('says plainly when the gym’s plan has no Billing', () => {
    signInAs('owner', { modules: ['core', 'members'] });
    renderPanel(<SettlementPanel />);
    expect(screen.getByText('Not included in your plan')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('asks for this month in the branch’s calendar, with a skeleton while it loads', async () => {
    let resolve: (value: SettlementReport) => void = () => undefined;
    api.mockImplementation(() => new Promise((r) => (resolve = r)));
    renderPanel(<SettlementPanel />);
    await waitFor(() => expect(api).toHaveBeenCalledWith('/admin/billing/settlements?fromMonth=2026-12&toMonth=2026-12'));
    expect(screen.getByLabelText('Loading settlement…')).toBeInTheDocument();
    resolve(report({ fromMonth: '2026-12', toMonth: '2026-12' }));
    expect(await screen.findByRole('table', { name: 'Settlement by branch pair' })).toBeInTheDocument();
    // One month: no month-by-month table.
    expect(screen.queryByRole('table', { name: 'Settlement by month' })).not.toBeInTheDocument();
  });

  it('shows who owes whom per branch pair in rupees, the total and each month', async () => {
    api.mockResolvedValue(report());
    renderPanel(<SettlementPanel />);
    const pairs = await screen.findByRole('table', { name: 'Settlement by branch pair' });
    expect(within(pairs).getByText('Koramangala Depot')).toBeInTheDocument();
    expect(within(pairs).getByText('Indiranagar Reef')).toBeInTheDocument();
    expect(within(pairs).getAllByText('₹750')).toHaveLength(2);
    expect(within(pairs).getByText('Total')).toBeInTheDocument();
    expect(screen.getByText('Each settling visit is recorded at ₹150, the rate when it happened.')).toBeInTheDocument();
    const months = screen.getByRole('table', { name: 'Settlement by month' });
    expect(within(months).getByText('2026-11')).toBeInTheDocument();
    expect(within(months).getByText('₹450')).toBeInTheDocument();
  });

  it('filters by month range and branch', async () => {
    api.mockResolvedValue(report());
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPanel(<SettlementPanel />);
    await screen.findByRole('table', { name: 'Settlement by branch pair' });
    fireEvent.change(screen.getByLabelText('From month'), { target: { value: '2026-10' } });
    await user.selectOptions(screen.getByLabelText('Branch'), 'br_ind');
    await waitFor(() => expect(api).toHaveBeenLastCalledWith('/admin/billing/settlements?fromMonth=2026-10&toMonth=2026-12&branchId=br_ind'));
  });

  it('refuses a reversed range before asking the server', async () => {
    api.mockResolvedValue(report());
    renderPanel(<SettlementPanel />);
    await screen.findByRole('table', { name: 'Settlement by branch pair' });
    const before = api.mock.calls.length;
    fireEvent.change(screen.getByLabelText('From month'), { target: { value: '2027-02' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('The first month must not be after the last.');
    expect(api.mock.calls.length).toBe(before);
  });

  it.each([
    ['off', 'Branches do not settle with each other until you turn it on in Settings → Billing.'],
    ['per_visit', 'No member visited another branch under their plan in these months.'],
  ] as const)('says why there is nothing to settle when settlement is %s', async (mode, sentence) => {
    api.mockResolvedValue(report({ settings: { mode, perVisitMinor: mode === 'off' ? 0 : 15000 }, rows: [], pairs: [], total: { visits: 0, amountMinor: 0 } }));
    renderPanel(<SettlementPanel />);
    expect(await screen.findByText('Nothing to settle')).toBeInTheDocument();
    expect(screen.getByText(sentence)).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('shows an error with the reference and retries', async () => {
    api.mockRejectedValueOnce(new ApiError(500, { error: { code: 'INTERNAL', message: 'The server hit a snag.', requestId: 'req_s' } }));
    api.mockResolvedValue(report());
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPanel(<SettlementPanel />);
    expect(await screen.findByText('Could not load branch settlement')).toBeInTheDocument();
    expect(screen.getByText('Ref req_s')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table', { name: 'Settlement by branch pair' })).toBeInTheDocument();
  });

  it('reads a module refusal from the server as not licensed', async () => {
    api.mockRejectedValue(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed.', requestId: 'req_l', details: { module: 'billing' } } }));
    renderPanel(<SettlementPanel />);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });
});
