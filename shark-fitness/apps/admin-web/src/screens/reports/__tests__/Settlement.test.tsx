import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SettlementNetReport, SettlementNetRowView } from '@shark/contracts';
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

import SettlementReportPanel from '../Settlement';

const kor = { id: 'br_kor', name: 'Koramangala', ownershipType: 'company_owned' as const };
const hsr = { id: 'br_hsr', name: 'HSR Trench', ownershipType: 'franchise' as const };
const ind = { id: 'br_ind', name: 'Indiranagar', ownershipType: 'company_owned' as const };

const crossing: SettlementNetRowView = {
  month: '2026-11',
  branchA: kor,
  branchB: hsr,
  aOwesBMinor: 30_000,
  aVisitsAtB: 3,
  bOwesAMinor: 10_000,
  bVisitsAtA: 1,
  netPayerBranchId: 'br_kor',
  netPayeeBranchId: 'br_hsr',
  netMinor: 20_000,
  involvesFranchise: true,
};
const even: SettlementNetRowView = {
  month: '2026-11',
  branchA: kor,
  branchB: ind,
  aOwesBMinor: 5_000,
  aVisitsAtB: 1,
  bOwesAMinor: 5_000,
  bVisitsAtA: 1,
  netPayerBranchId: null,
  netPayeeBranchId: null,
  netMinor: 0,
  involvesFranchise: false,
};

function report(overrides: Partial<SettlementNetReport> = {}): SettlementNetReport {
  return { currency: 'INR', fromMonth: '2026-10', toMonth: '2026-11', mode: 'per_visit', rows: [crossing, even], canExport: true, ...overrides };
}
function serve(data: SettlementNetReport = report()) {
  api.mockImplementation((path: string) =>
    path.startsWith('/admin/reports/settlement?') ? Promise.resolve(data) : refuse(new Error(`unexpected ${path}`)),
  );
}
const props = { fromMonth: '2026-10', toMonth: '2026-11', branchId: '', online: true };

beforeEach(() => {
  api.mockReset();
  apiDownload.mockReset();
  saveBlob.mockReset();
  signInAs('owner');
});
afterEach(() => useAdmin.setState({ viewer: null }));

describe('Reports → Settlement: states', () => {
  it('refuses a role without billing access, and reads nothing', () => {
    signInAs('trainer');
    renderPanel(<SettlementReportPanel {...props} />);
    expect(screen.getByText('Not available to your role')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows a loading state', async () => {
    api.mockImplementation(() => new Promise(() => undefined));
    renderPanel(<SettlementReportPanel {...props} />);
    expect(await screen.findByLabelText('Loading the settlement report…')).toBeInTheDocument();
  });

  it('says the report could not be read', async () => {
    api.mockImplementation(() => refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'Ledger unavailable.', requestId: 'req_s' } })));
    renderPanel(<SettlementReportPanel {...props} />);
    expect(await screen.findByText('The settlement report could not be read')).toBeInTheDocument();
    expect(screen.getByText('Ledger unavailable.')).toBeInTheDocument();
  });

  it('says reports are not in the plan', async () => {
    api.mockImplementation(() =>
      refuse(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed.', requestId: 'req_l', details: { module: 'reports' } } })),
    );
    renderPanel(<SettlementReportPanel {...props} />);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });

  it('says nothing was settled, and that settlement is off when it is', async () => {
    serve(report({ rows: [], mode: 'off' }));
    renderPanel(<SettlementReportPanel {...props} />);
    expect(await screen.findByText('No settlement in this period')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('Branch settlement is off');
    expect(screen.getByRole('button', { name: 'CSV' })).toBeDisabled();
  });
});

describe('Reports → Settlement: netted pairs', () => {
  it('shows both directions, the net and who pays, and flags a pair that crosses into a franchise', async () => {
    serve();
    renderPanel(<SettlementReportPanel {...props} />);
    const [, first, second] = within(await screen.findByRole('table', { name: 'Settlement by branch pair' })).getAllByRole('row');
    expect(first).toHaveTextContent('Koramangala and HSR Trench');
    expect(first).toHaveTextContent('Franchise');
    expect(first).toHaveTextContent('₹300.00');
    expect(first).toHaveTextContent('3 visits');
    expect(first).toHaveTextContent('₹100.00');
    expect(first).toHaveTextContent('1 visit');
    expect(first).toHaveTextContent('₹200.00');
    expect(first).toHaveTextContent('Koramangala pays HSR Trench');
    expect(second).toHaveTextContent('Even');
    expect(second).not.toHaveTextContent('Franchise');
  });

  it('downloads the netted report as CSV', async () => {
    serve();
    apiDownload.mockResolvedValue({ blob: new Blob(['x']), filename: null });
    renderPanel(<SettlementReportPanel {...props} />);
    await screen.findByRole('table', { name: 'Settlement by branch pair' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'CSV' }));
    expect(apiDownload).toHaveBeenCalledWith('/admin/reports/download', {
      body: { kind: 'settlement', fromMonth: '2026-10', toMonth: '2026-11', format: 'csv' },
      branchId: null,
    });
    expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), 'shark-settlement.csv');
  });

  it('shows why a download was refused', async () => {
    serve();
    apiDownload.mockImplementation(() => refuse(new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Too many rows for one file.', requestId: 'req_d' } })));
    renderPanel(<SettlementReportPanel {...props} />);
    await screen.findByRole('table', { name: 'Settlement by branch pair' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Excel' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many rows for one file.');
    expect(saveBlob).not.toHaveBeenCalled();
  });
});
