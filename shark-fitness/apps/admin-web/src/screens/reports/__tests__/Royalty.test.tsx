import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RoyaltyBranchStatement, RoyaltyLinesPage, RoyaltyMonthView, RoyaltyReport } from '@shark/contracts';
import { ApiError } from '../../../lib/api';
import { useAdmin } from '../../../lib/store';
import { refuse, signInAs } from '../../../test/harness';
import { renderPanel } from './harness';

const api = vi.hoisted(() => vi.fn());
const apiDownload = vi.hoisted(() => vi.fn());
const saveBlob = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/api')>()),
  api,
  apiDownload,
  saveBlob,
}));

import RoyaltyReportPanel from '../Royalty';

const zero = { membership: 0, credit_packs: 0, class_fees: 0, store: 0, other: 0 };

const november: RoyaltyMonthView = {
  month: '2026-11',
  status: 'computed',
  segments: [
    {
      ruleId: 'rrl_1',
      from: '2026-11-01',
      to: '2026-11-30',
      days: 30,
      basis: 'collected',
      countedBasisMinor: 95_000,
      percentMinor: 8_100,
      flatFeeMinor: 0,
      minimumMinor: null,
      minimumApplied: false,
      royaltyMinor: 8_100,
      gstRateBp: null,
      gstMinor: null,
    },
  ],
  basisByCategory: { collected: { ...zero, membership: 95_000 }, billed: { ...zero, membership: 90_000 } },
  uncoveredDays: 0,
  royaltyMinor: 8_100,
  gstMinor: null,
  totalDueMinor: 8_100,
  unattributedPaymentsMinor: 4_321,
};
const october: RoyaltyMonthView = {
  month: '2026-10',
  status: 'no_rule',
  segments: [],
  basisByCategory: { collected: zero, billed: zero },
  uncoveredDays: 31,
  royaltyMinor: null,
  gstMinor: null,
  totalDueMinor: null,
  unattributedPaymentsMinor: 0,
};

const ruled: RoyaltyBranchStatement = {
  branchId: 'br_hsr',
  branchName: 'HSR Trench',
  timeZone: 'Asia/Kolkata',
  franchiseeName: 'SAMPLE Trench Fitness LLP',
  rules: [],
  noRuleSet: false,
  months: [october, november],
};
const unruled: RoyaltyBranchStatement = {
  branchId: 'br_wf',
  branchName: 'Whitefield Shoal',
  timeZone: 'Asia/Kolkata',
  franchiseeName: 'Shoal Partners',
  rules: [],
  noRuleSet: true,
  months: [{ ...october }, { ...october, month: '2026-11', uncoveredDays: 30 }],
};

function report(overrides: Partial<RoyaltyReport> = {}): RoyaltyReport {
  return {
    currency: 'INR',
    fromMonth: '2026-10',
    toMonth: '2026-11',
    branches: [ruled, unruled],
    canExport: true,
    ownStatementOnly: false,
    computedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}
const lines: RoyaltyLinesPage = {
  branchId: 'br_hsr',
  month: '2026-11',
  items: [
    { kind: 'payment', id: 'pay_1', day: '2026-11-03', basis: 'collected', category: 'membership', reference: 'INV-0042', invoiceId: 'inv_1', grossMinor: 118_000, netMinor: 100_000 },
    { kind: 'refund', id: 'rfd_1', day: '2026-11-09', basis: 'collected', category: 'membership', reference: 'INV-0042', invoiceId: 'inv_1', grossMinor: -5_900, netMinor: -5_000 },
  ],
  total: 7,
  offset: 0,
  limit: 200,
};

function serve(data: RoyaltyReport = report()) {
  api.mockImplementation((path: string) => {
    if (path.startsWith('/admin/reports/royalty?')) return Promise.resolve(data);
    if (path === '/admin/reports/royalty/br_hsr/2026-11/lines?limit=200') return Promise.resolve(lines);
    return refuse(new Error(`unexpected ${path}`));
  });
}

const props = { fromMonth: '2026-10', toMonth: '2026-11', branchId: '', online: true };

beforeEach(() => {
  api.mockReset();
  apiDownload.mockReset();
  saveBlob.mockReset();
  signInAs('owner');
});
afterEach(() => useAdmin.setState({ viewer: null }));

describe('Reports → Royalty: states', () => {
  it('refuses a role with neither royalty permission, and reads nothing', () => {
    signInAs('regional_manager');
    renderPanel(<RoyaltyReportPanel {...props} />);
    expect(screen.getByText('Not available to your role')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows a loading state rather than an empty statement', async () => {
    api.mockImplementation(() => new Promise(() => undefined));
    renderPanel(<RoyaltyReportPanel {...props} />);
    expect(await screen.findByLabelText('Loading the royalty statement…')).toBeInTheDocument();
    expect(screen.queryByText('No franchised branches')).not.toBeInTheDocument();
  });

  it('says the statement could not be read, never a zero', async () => {
    api.mockImplementation(() => refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'Ledger unavailable.', requestId: 'req_y' } })));
    renderPanel(<RoyaltyReportPanel {...props} />);
    expect(await screen.findByText('The royalty statement could not be read')).toBeInTheDocument();
    expect(screen.getByText('Ref req_y')).toBeInTheDocument();
  });

  it('says reports are not in the plan', async () => {
    api.mockImplementation(() =>
      refuse(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed.', requestId: 'req_l', details: { module: 'reports' } } })),
    );
    renderPanel(<RoyaltyReportPanel {...props} />);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });

  it('says there are no franchised branches', async () => {
    serve(report({ branches: [] }));
    renderPanel(<RoyaltyReportPanel {...props} />);
    expect(await screen.findByText('No franchised branches')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Excel' })).toBeDisabled();
  });
});

describe('Reports → Royalty: the statement', () => {
  it('shows exact figures, a dash for a month with no rule, and what was left out', async () => {
    serve();
    renderPanel(<RoyaltyReportPanel {...props} />);
    const table = await screen.findByRole('table', { name: 'Royalty by month for HSR Trench' });
    const [, oct, nov] = within(table).getAllByRole('row');
    expect(oct).toHaveTextContent('No rule this month');
    expect(oct).not.toHaveTextContent('₹0.00');
    expect(nov).toHaveTextContent('₹950.00');
    expect(nov).toHaveTextContent('₹81.00');
    expect(nov).toHaveTextContent('₹43.21 paid without an invoice is not counted');
    expect(screen.getByText('Franchisee: SAMPLE Trench Fitness LLP')).toBeInTheDocument();
  });

  it('says "No royalty rule set" for a branch that never had one, with no table of zeros', async () => {
    serve();
    renderPanel(<RoyaltyReportPanel {...props} />);
    const section = await screen.findByRole('region', { name: 'Whitefield Shoal' });
    expect(within(section).getByText('No royalty rule set')).toBeInTheDocument();
    expect(within(section).queryByRole('table')).not.toBeInTheDocument();
  });

  it('opens the documents behind a month', async () => {
    serve();
    renderPanel(<RoyaltyReportPanel {...props} />);
    await screen.findByRole('table', { name: 'Royalty by month for HSR Trench' });
    await userEvent.setup().click(screen.getAllByRole('button', { name: 'Documents behind 2026-11' })[0]!);
    const table = await screen.findByRole('table', { name: 'Documents for 2026-11' });
    const rows = within(table).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Payment');
    expect(rows[1]).toHaveTextContent('INV-0042');
    expect(rows[2]).toHaveTextContent('−₹50.00');
    expect(screen.getByText('Showing 2 of 7.')).toBeInTheDocument();
  });

  it('gives a franchise manager their statement read-only, with no download', async () => {
    signInAs('branch_manager');
    serve(report({ branches: [ruled], ownStatementOnly: true, canExport: false }));
    renderPanel(<RoyaltyReportPanel {...props} />);
    expect(await screen.findByText('Your branch’s statement, read-only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'CSV' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Excel' })).not.toBeInTheDocument();
  });

  it('downloads the statement as Excel through the audited download', async () => {
    serve();
    apiDownload.mockResolvedValue({ blob: new Blob(['x']), filename: 'shark-royalty-2026-10-to-2026-11.xlsx' });
    renderPanel(<RoyaltyReportPanel {...props} branchId="br_hsr" />);
    await screen.findByRole('table', { name: 'Royalty by month for HSR Trench' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Excel' }));
    expect(apiDownload).toHaveBeenCalledWith('/admin/reports/download', {
      body: { kind: 'royalty', fromMonth: '2026-10', toMonth: '2026-11', branchId: 'br_hsr', format: 'xlsx' },
      branchId: 'br_hsr',
    });
    expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), 'shark-royalty-2026-10-to-2026-11.xlsx');
    expect(await screen.findByText(/Saved shark-royalty-2026-10-to-2026-11.xlsx/)).toBeInTheDocument();
  });

  it('says export is not permitted when the server says so', async () => {
    signInAs('accountant');
    serve(report({ canExport: false }));
    renderPanel(<RoyaltyReportPanel {...props} />);
    expect(await screen.findByRole('button', { name: 'Export not permitted' })).toBeDisabled();
  });
});
