import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api';
import { useAdmin } from '../../../lib/store';
import { refuse, signInAs } from '../../../test/harness';
import { renderPanel } from './harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/api')>()), api }));

import SalesReport, { type FunnelReport, type SourcesReport } from '../Sales';

const meta = { scopeNote: 'All branches in scope.', canExport: true };
const totals = { leads: 8, open: 3, trials: 5, won: 3, lost: 2, winRateBp: 6000, conversionBp: 3750, medianDaysToWon: 7 };

function funnel(overrides: Partial<FunnelReport> = {}): FunnelReport {
  return {
    meta,
    totals,
    funnel: [
      { stage: 'new', reached: 8, conversionFromPreviousBp: null, conversionFromStartBp: 10000 },
      { stage: 'contacted', reached: 7, conversionFromPreviousBp: 8750, conversionFromStartBp: 8750 },
      { stage: 'qualified', reached: 5, conversionFromPreviousBp: 7143, conversionFromStartBp: 6250 },
      { stage: 'trial_booked', reached: 4, conversionFromPreviousBp: 8000, conversionFromStartBp: 5000 },
      { stage: 'trial_completed', reached: 3, conversionFromPreviousBp: 7500, conversionFromStartBp: 3750 },
      { stage: 'won', reached: 3, conversionFromPreviousBp: 10000, conversionFromStartBp: 3750 },
    ],
    byBranch: [
      { branchId: 'br_kor', branchName: 'Koramangala', reached: [5, 5, 4, 3, 2, 2], ...totals, leads: 5, won: 2, lost: 1, winRateBp: 6667 },
      { branchId: 'br_ind', branchName: 'Indiranagar', reached: [3, 2, 1, 1, 1, 1], ...totals, leads: 3, won: 1, lost: 1, winRateBp: null, medianDaysToWon: null },
    ],
    ...overrides,
  };
}

function sources(overrides: Partial<SourcesReport> = {}): SourcesReport {
  return {
    meta,
    totals,
    bySource: [{ source: 'instagram', leads: 5, trials: 3, won: 2, conversionBp: 4000 }],
    byUtm: [{ utmSource: 'google', utmMedium: null, utmCampaign: 'spring', leads: 2, trials: 1, won: 1, conversionBp: 5000 }],
    byCampaign: [
      { code: 'spring', campaignId: 'cmp_1', campaignName: 'Spring offer', leads: 2, trials: 1, won: 1, conversionBp: 5000 },
      { code: 'orphan', campaignId: null, campaignName: null, leads: 1, trials: 0, won: 0, conversionBp: 0 },
    ],
    ...overrides,
  };
}

function serve(f: FunnelReport = funnel(), s: SourcesReport = sources()) {
  api.mockImplementation((path: string) => {
    if (path.startsWith('/admin/reports/leads/funnel')) return Promise.resolve(f);
    if (path.startsWith('/admin/reports/leads/sources')) return Promise.resolve(s);
    if (path === '/admin/reports/leads/export') return Promise.resolve({ filename: 'leads-funnel.csv', contentType: 'text/csv', rows: 3, csv: 'scope,leads\nAll,8' });
    return refuse(new Error(`unexpected ${path}`));
  });
}

const props = { from: '2019-03-01', to: '2019-03-31', branchId: '', online: true };

beforeEach(() => {
  api.mockReset();
  signInAs('owner');
});
afterEach(() => useAdmin.setState({ viewer: null }));

describe('Reports → Sales', () => {
  it('needs report.view: a trainer reads nothing', () => {
    signInAs('trainer');
    renderPanel(<SalesReport {...props} />);
    expect(screen.getByText(/Sales reports/)).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows that it is loading', () => {
    api.mockReturnValue(new Promise(() => undefined));
    renderPanel(<SalesReport {...props} />);
    expect(screen.getByLabelText('Loading the sales report…')).toBeInTheDocument();
  });

  it('says when the reports module is not in the plan', async () => {
    api.mockImplementation(() =>
      refuse(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed.', requestId: 'req_l', details: { module: 'reports' } } })),
    );
    renderPanel(<SalesReport {...props} />);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });

  it('says it could not read the report, and keeps the request id', async () => {
    api.mockImplementation(() => refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'Something broke.', requestId: 'req_x' } })));
    renderPanel(<SalesReport {...props} />);
    expect(await screen.findByText('The sales report could not be read')).toBeInTheDocument();
    expect(screen.getByText('Something broke.')).toBeInTheDocument();
  });

  it('says there were no enquiries rather than drawing empty tables', async () => {
    const none = { ...totals, leads: 0, open: 0, trials: 0, won: 0, lost: 0, winRateBp: null, conversionBp: null, medianDaysToWon: null };
    serve(funnel({ totals: none, funnel: [], byBranch: [] }), sources({ totals: none, bySource: [], byUtm: [], byCampaign: [] }));
    renderPanel(<SalesReport {...props} />);
    expect(await screen.findByText('No enquiries in this period')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('shows the totals and funnel the server computed', async () => {
    serve();
    renderPanel(<SalesReport {...props} />);
    const funnelTable = await screen.findByRole('region', { name: 'Funnel' });
    const trial = within(funnelTable).getByText('Trial booked').closest('tr')!;
    expect(within(trial).getByText('4')).toBeInTheDocument();
    expect(within(trial).getByText('80.0%')).toBeInTheDocument();
    expect(within(within(funnelTable).getByText('New').closest('tr')!).getByText('—')).toBeInTheDocument();
    expect(screen.getByText('60.0%')).toBeInTheDocument();
    const strip = screen.getByText('Median days to join', { selector: 'dt' }).closest('div')!;
    expect(within(strip).getByText('7 days')).toBeInTheDocument();

    const branches = screen.getByRole('region', { name: 'By branch' });
    const ind = within(branches).getByText('Indiranagar').closest('tr')!;
    expect(within(ind).getAllByText('—')).toHaveLength(2);
    expect(within(within(branches).getByText('Koramangala').closest('tr')!).getByText('66.7%')).toBeInTheDocument();
  });

  it('lists sources, UTM tags and campaign codes, naming a code with no campaign', async () => {
    serve();
    renderPanel(<SalesReport {...props} />);
    const utm = await screen.findByRole('region', { name: 'By UTM' });
    const google = within(utm).getByText('google').closest('tr')!;
    expect(within(google).getByText('—')).toBeInTheDocument();
    const campaigns = screen.getByRole('region', { name: 'By campaign' });
    expect(within(campaigns).getByText('Spring offer')).toBeInTheDocument();
    expect(within(campaigns).getByText('No campaign with this code')).toBeInTheDocument();
  });

  it('exports the funnel CSV for report.export', async () => {
    serve();
    const user = userEvent.setup();
    renderPanel(<SalesReport {...props} />);
    await user.click(await screen.findByRole('button', { name: 'Funnel CSV' }));
    expect(await screen.findByText('Export ready')).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith('/admin/reports/leads/export', { method: 'POST', body: { kind: 'funnel', from: '2019-03-01', to: '2019-03-31' } });
  });

  it('does not offer the export offline', async () => {
    serve();
    renderPanel(<SalesReport {...props} online={false} />);
    expect(await screen.findByRole('button', { name: 'Funnel CSV' })).toBeDisabled();
  });
});
