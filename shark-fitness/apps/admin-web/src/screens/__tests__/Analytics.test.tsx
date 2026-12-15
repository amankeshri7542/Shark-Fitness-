import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  AnalyticsChildRef,
  AnalyticsCrumb,
  AnalyticsMemberList,
  AnalyticsMeta,
  AnalyticsMembers,
  AnalyticsOverview,
  AnalyticsPeakHours,
  AnalyticsScopes,
  AnalyticsUtilisation,
  KeyFigures,
} from '@shark/contracts/analytics';

const apiMock = vi.hoisted(() => vi.fn());
const saveBlobMock = vi.hoisted(() => vi.fn());
const apiDownloadMock = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return { ...actual, api: apiMock, apiDownload: apiDownloadMock, saveBlob: saveBlobMock };
});

import { ApiError } from '../../lib/api';
import AnalyticsScreen from '../Analytics';
import AnalyticsMobileScreen from '../AnalyticsMobile';
import { CohortsView, PeakHoursView } from '../analytics/Views';
import { refuse, renderScreen, setOnline, signInAs } from '../../test/harness';

/* Owner analytics (S10) at /analytics and its phone summary at
   /analytics/today. The server decides every figure; these tests prove the
   screen draws what it is sent, drills by changing the URL, never shows a
   hidden money figure as zero, and has a state for every way a read can go.
   Every name and figure is SAMPLE data. */

const VIEWS = ['overview', 'revenue', 'members', 'cohorts', 'attendance', 'utilisation', 'leads', 'staff', 'dues', 'store'];
const validateSearch = (s: Record<string, unknown>) => ({
  view: VIEWS.includes(s.view as string) ? s.view : 'overview',
  ...(typeof s.from === 'string' ? { from: s.from } : {}),
  ...(typeof s.to === 'string' ? { to: s.to } : {}),
  ...(typeof s.regionId === 'string' ? { regionId: s.regionId } : {}),
  ...(typeof s.branchId === 'string' ? { branchId: s.branchId } : {}),
  ...(typeof s.sort === 'string' ? { sort: s.sort } : {}),
});
const screens = [
  { path: '/analytics', component: AnalyticsScreen, validateSearch },
  { path: '/analytics/today', component: AnalyticsMobileScreen },
];

type Options = { method?: string; body?: unknown };

const GYM: AnalyticsCrumb = { level: 'tenant', regionId: null, branchId: null, name: 'SAMPLE Shark Gym' };
const NORTH: AnalyticsCrumb = { level: 'region', regionId: 'reg_n', branchId: null, name: 'SAMPLE North' };
const ALPHA: AnalyticsCrumb = { level: 'branch', regionId: 'reg_n', branchId: 'br_a', name: 'SAMPLE Alpha' };

const meta = (crumbs: AnalyticsCrumb[], over: Partial<AnalyticsMeta> = {}, partial = false): AnalyticsMeta => {
  const here = crumbs[crumbs.length - 1]!;
  return {
    period: { from: '2030-11-01', to: '2030-11-30', days: 30 },
    scope: { ...here, breadcrumb: crumbs, branchIds: ['br_a', 'br_b'], partial },
    timeZones: ['Asia/Kolkata'],
    currency: 'INR',
    otherCurrencyInvoices: 0,
    computedAt: '2030-12-01T00:00:00.000Z',
    restricted: [],
    canSeeFinancial: true,
    canExport: true,
    ...over,
  };
};

const figures = (over: Partial<KeyFigures> = {}): KeyFigures => ({
  billedMinor: 2_006_900,
  collectedMinor: 990_700,
  taxMinor: 306_300,
  newMembers: 4,
  renewals: 3,
  wonBack: 1,
  churned: 2,
  visits: 57,
  leads: 9,
  leadsWon: 2,
  overdue90Minor: 50_000,
  storeNetMinor: 12_000,
  ...over,
});

const child = (level: 'region' | 'branch', id: string, name: string, partial = false): AnalyticsChildRef =>
  level === 'region' ? { level, regionId: id, branchId: null, name, partial } : { level, regionId: 'reg_n', branchId: id, name, partial };

const overviewAt = (crumbs: AnalyticsCrumb[], over: Partial<AnalyticsOverview> = {}): AnalyticsOverview => {
  const level = crumbs[crumbs.length - 1]!.level;
  return {
    meta: meta(crumbs),
    figures: figures(),
    children:
      level === 'tenant'
        ? [{ ...child('region', 'reg_n', 'SAMPLE North'), figures: figures({ visits: 40 }) }, { ...child('region', 'none', 'No region'), figures: figures({ visits: 17 }) }]
        : level === 'region'
          ? [{ ...child('branch', 'br_a', 'SAMPLE Alpha'), figures: figures({ visits: 30 }) }, { ...child('branch', 'br_b', 'SAMPLE Bravo'), figures: figures({ visits: 10 }) }]
          : [],
    ...over,
  };
};

const scopes: AnalyticsScopes = {
  regions: [{ id: 'reg_n', name: 'SAMPLE North', branchIds: ['br_a', 'br_b'], partial: false }],
  branches: [
    { id: 'br_a', name: 'SAMPLE Alpha', regionId: 'reg_n', timeZone: 'Asia/Kolkata' },
    { id: 'br_b', name: 'SAMPLE Bravo', regionId: 'reg_n', timeZone: 'Asia/Dubai' },
    { id: 'br_c', name: 'SAMPLE Charlie', regionId: null, timeZone: 'Asia/Kolkata' },
  ],
};

const crumbsFor = (path: string): AnalyticsCrumb[] => {
  const params = new URLSearchParams(path.split('?')[1] ?? '');
  if (params.get('branchId')) return [GYM, NORTH, ALPHA];
  if (params.get('regionId')) return [GYM, NORTH];
  return [GYM];
};

/** Answers each endpoint; `over` replaces one by "METHOD /path". */
function serve(over: Record<string, (path: string, options?: Options) => unknown> = {}): void {
  apiMock.mockImplementation((path: string, options?: Options) => {
    const key = `${options?.method ?? 'GET'} ${path.split('?')[0]}`;
    if (over[key]) return Promise.resolve(over[key](path, options));
    if (key === 'GET /admin/reports/analytics/scopes') return Promise.resolve(scopes);
    if (key === 'GET /admin/reports/analytics/overview') return Promise.resolve(overviewAt(crumbsFor(path)));
    throw new Error(`unexpected ${key}`);
  });
}

const calls = (method: string, path: string) =>
  apiMock.mock.calls.filter(([p, o]) => String(p).split('?')[0] === path && ((o as Options | undefined)?.method ?? 'GET') === method) as Array<[string, Options | undefined]>;
const lastQuery = (path: string) => new URLSearchParams(String(calls('GET', path).at(-1)?.[0] ?? '').split('?')[1] ?? '');

const serverError = () => new ApiError(500, { error: { code: 'INTERNAL', message: 'SAMPLE server down', requestId: 'req_1' } } as never);
const forbidden = () => new ApiError(403, { error: { code: 'FORBIDDEN', message: 'SAMPLE no', requestId: 'req_2' } } as never);
const notLicensed = () => new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'x', requestId: 'r', details: { module: 'reports' } } } as never);

const PERIOD = 'from=2030-11-01&to=2030-11-30';

beforeEach(() => {
  apiMock.mockReset();
  saveBlobMock.mockReset();
  apiDownloadMock.mockReset();
  setOnline(true);
  signInAs('owner');
});
afterEach(() => setOnline(true));

describe('states', () => {
  it('is closed to a role without the reports permission and asks the server nothing', async () => {
    signInAs('reception');
    renderScreen('/analytics', screens);
    expect(await screen.findByText('Not available to your role')).toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('loads, then draws', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    apiMock.mockImplementation((path: string) => (String(path).includes('/scopes') ? Promise.resolve(scopes) : new Promise((r) => (resolve = r))));
    renderScreen(`/analytics?${PERIOD}`, screens);
    expect(await screen.findByLabelText('Loading analytics')).toBeInTheDocument();
    resolve(overviewAt([GYM]));
    expect(await screen.findByRole('button', { name: 'Open SAMPLE North' })).toBeInTheDocument();
  });

  it('shows an error with retry, and retries', async () => {
    const user = userEvent.setup();
    serve({ 'GET /admin/reports/analytics/overview': () => refuse(serverError()) });
    renderScreen(`/analytics?${PERIOD}`, screens);
    expect(await screen.findByText('These figures could not be read')).toBeInTheDocument();
    expect(screen.getByText('SAMPLE server down')).toBeInTheDocument();
    serve();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Open SAMPLE North' })).toBeInTheDocument();
  });

  it('says so when reports are not in the plan', async () => {
    serve({ 'GET /admin/reports/analytics/overview': () => refuse(notLicensed()) });
    renderScreen(`/analytics?${PERIOD}`, screens);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });

  it('shows the role state when the server refuses one view', async () => {
    serve({ 'GET /admin/reports/analytics/store': () => refuse(forbidden()) });
    renderScreen(`/analytics?view=store&${PERIOD}`, screens);
    expect(await screen.findByText('Not available to your role')).toBeInTheDocument();
  });

  it('is empty for a scope with no branches in it', async () => {
    serve({ 'GET /admin/reports/analytics/overview': () => ({ ...overviewAt([GYM, NORTH]), meta: { ...meta([GYM, NORTH]), scope: { ...meta([GYM, NORTH]).scope, branchIds: [] } }, children: [] }) });
    renderScreen(`/analytics?regionId=reg_n&${PERIOD}`, screens);
    expect(await screen.findByText('Nothing in this period')).toBeInTheDocument();
  });

  it('says offline in the error rather than guessing', async () => {
    setOnline(false);
    serve({ 'GET /admin/reports/analytics/overview': () => refuse(serverError()) });
    renderScreen(`/analytics?${PERIOD}`, screens);
    expect(await screen.findByText(/^No connection\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
  });
});

describe('tabs follow the role', () => {
  it('gives the owner every view', async () => {
    serve();
    renderScreen(`/analytics?${PERIOD}`, screens);
    const tabs = await screen.findByRole('tablist', { name: 'Analytics' });
    expect(within(tabs).getAllByRole('tab').map((b) => b.textContent)).toEqual([
      'Overview',
      'Revenue',
      'Members',
      'Retention',
      'Peak hours',
      'Utilisation',
      'Leads',
      'Staff',
      'Dues',
      'Store',
    ]);
  });

  it('hides money views from a branch manager and staff from an accountant, and refuses them by URL', async () => {
    signInAs('branch_manager');
    serve();
    const manager = renderScreen(`/analytics?view=revenue&${PERIOD}`, screens);
    const tabs = await screen.findByRole('tablist', { name: 'Analytics' });
    const labels = within(tabs).getAllByRole('tab').map((b) => b.textContent);
    expect(labels).not.toContain('Revenue');
    expect(labels).not.toContain('Dues');
    expect(screen.getByText('Not available to your role')).toBeInTheDocument();
    expect(calls('GET', '/admin/reports/analytics/revenue')).toHaveLength(0);
    manager.unmount();

    signInAs('accountant');
    renderScreen(`/analytics?view=staff&${PERIOD}`, screens);
    const accountantTabs = await screen.findByRole('tablist', { name: 'Analytics' });
    expect(within(accountantTabs).getAllByRole('tab').map((b) => b.textContent)).not.toContain('Staff');
    expect(calls('GET', '/admin/reports/analytics/staff')).toHaveLength(0);
  });
});

describe('drill-down', () => {
  it('goes from the gym to a region to a branch, each step in the URL and the breadcrumb', async () => {
    const user = userEvent.setup();
    serve();
    const rendered = renderScreen(`/analytics?${PERIOD}`, screens);
    await user.click(await screen.findByRole('button', { name: 'Open SAMPLE North' }));
    await waitFor(() => expect(rendered.router.state.location.search).toMatchObject({ regionId: 'reg_n', from: '2030-11-01', to: '2030-11-30' }));
    expect(lastQuery('/admin/reports/analytics/overview').get('regionId')).toBe('reg_n');

    await user.click(await screen.findByRole('button', { name: 'Open SAMPLE Alpha' }));
    await waitFor(() => expect(rendered.router.state.location.search).toMatchObject({ branchId: 'br_a' }));
    // A branch is asked for by its own id, never with a region that could disagree.
    expect(rendered.router.state.location.search).not.toHaveProperty('regionId');
    expect(lastQuery('/admin/reports/analytics/overview').get('branchId')).toBe('br_a');
    expect(await screen.findByText('This is a single branch, so there is no level below it.')).toBeInTheDocument();

    const crumbs = screen.getByRole('navigation', { name: 'Where you are' });
    expect(within(crumbs).getByText('SAMPLE Alpha')).toHaveAttribute('aria-current', 'page');
    await user.click(within(crumbs).getByRole('button', { name: 'Whole gym' }));
    await waitFor(() => expect(rendered.router.state.location.search).not.toHaveProperty('branchId'));
    expect(await screen.findByRole('button', { name: 'Open SAMPLE North' })).toBeInTheDocument();
  });

  it('picks a scope from the list, and the branches in no region as their own group', async () => {
    const user = userEvent.setup();
    serve();
    const rendered = renderScreen(`/analytics?${PERIOD}`, screens);
    const picker = await screen.findByLabelText('Scope');
    expect(within(picker).getByRole('option', { name: 'Region: No region' })).toBeInTheDocument();
    await user.selectOptions(picker, 'b:br_c');
    await waitFor(() => expect(rendered.router.state.location.search).toMatchObject({ branchId: 'br_c' }));
  });

  it('says when a total covers only the reader’s branches, and marks a partial child', async () => {
    signInAs('regional_manager');
    serve({
      'GET /admin/reports/analytics/overview': () => ({
        ...overviewAt([GYM]),
        meta: meta([GYM], {}, true),
        children: [{ ...child('region', 'reg_n', 'SAMPLE North', true), figures: figures() }],
      }),
    });
    renderScreen(`/analytics?${PERIOD}`, screens);
    expect(await screen.findByText('This total covers only the branches you can see.')).toBeInTheDocument();
    expect(screen.getByText('Your branches only')).toBeInTheDocument();
  });

  it('writes a withheld money figure as Hidden, never as zero', async () => {
    signInAs('branch_manager');
    serve({
      'GET /admin/reports/analytics/overview': () => ({
        ...overviewAt([GYM]),
        meta: meta([GYM], { restricted: ['billed', 'collected'], canSeeFinancial: false }),
        figures: figures({ billedMinor: null, collectedMinor: null, taxMinor: null, overdue90Minor: null, storeNetMinor: null }),
        children: [],
      }),
    });
    renderScreen(`/analytics?${PERIOD}`, screens);
    expect((await screen.findAllByText('Hidden')).length).toBe(5);
    expect(screen.getByText(/Money figures need the financial reports permission/)).toBeInTheDocument();
  });

  it('opens the members behind a figure', async () => {
    const user = userEvent.setup();
    const members: AnalyticsMembers = {
      meta: meta([GYM]),
      totals: { newMembers: 1, renewals: 0, wonBack: 0, churned: 1, activeAtStart: 2, activeAtEnd: 2, churnRateBp: 5000 },
      byMonth: [],
      byChild: [],
    };
    const list: AnalyticsMemberList = {
      meta: meta([GYM]),
      kind: 'churned',
      total: 1,
      limit: 500,
      items: [{ memberId: 'mem_1', memberNo: 'SAMPLE-0001', name: 'SAMPLE Member', branchId: 'br_a', branchName: 'SAMPLE Alpha', membershipId: 'ms_1', productName: 'SAMPLE Monthly', on: '2030-11-12' }],
    };
    serve({ 'GET /admin/reports/analytics/members': () => members, 'GET /admin/reports/analytics/members/list': () => list });
    renderScreen(`/analytics?view=members&${PERIOD}`, screens);
    expect(await screen.findByText('50.0%')).toBeInTheDocument();
    const show = screen.getByRole('group', { name: 'Show who' });
    expect(within(show).getByRole('button', { name: 'Renewals' })).toBeDisabled();
    await user.click(within(show).getByRole('button', { name: 'Churned' }));
    expect(await screen.findByText('SAMPLE-0001')).toBeInTheDocument();
    expect(lastQuery('/admin/reports/analytics/members/list').get('kind')).toBe('churned');
  });
});

describe('every view draws what it is sent', () => {
  const zero = { count: 0, amountMinor: 0 };
  const bucket = (amountMinor: number) => ({ current: zero, d1_30: zero, d31_60: zero, d61_90: zero, d90_plus: { count: 1, amountMinor } });
  const store = { orders: 2, units: 3, returns: 0, grossMinor: 25_000, returnedMinor: 0, netMinor: 25_000, taxMinor: 3_814, costMinor: 11_000, marginBp: 4_800 };
  const billed = { invoices: 3, taxableMinor: 1_700_600, cgstMinor: 63_000, sgstMinor: 63_300, igstMinor: 180_000, taxMinor: 306_300, totalMinor: 2_006_900, discountMinor: 0 };
  const collected = { payments: 2, grossMinor: 1_000_000, refundedMinor: 9_300, netMinor: 990_700 };
  const bodies: Record<string, { path: string; body: unknown; expectText: string }> = {
    revenue: {
      path: 'revenue',
      body: {
        meta: meta([GYM]),
        billed,
        collected,
        creditNotes: { count: 0, taxableMinor: 0, taxMinor: 0, totalMinor: 0 },
        unpaidOfBilledMinor: 1_016_200,
        byMonth: [{ month: '2030-11', billedMinor: 2_006_900, taxMinor: 306_300, collectedMinor: 990_700 }],
        byMethod: [{ method: 'upi', payments: 2, amountMinor: 1_000_000 }],
        byChild: [{ ...child('region', 'reg_n', 'SAMPLE North'), billed, collected }],
      },
      expectText: 'Billed in the period',
    },
    cohorts: {
      path: 'cohorts',
      body: { meta: meta([GYM]), cohorts: [{ cohort: '2030-09', joined: 3, points: [{ offset: 0, month: '2030-09', measuredOn: '2030-09-30', retained: 1, retainedBp: 3333 }] }] },
      expectText: '33.3% (1 of 3)',
    },
    leads: {
      path: 'leads',
      body: {
        meta: meta([GYM]),
        stages: ['new', 'contacted', 'qualified', 'trial_booked', 'trial_completed', 'won'],
        totals: { leads: 4, reached: [4, 3, 2, 2, 1, 1], won: 1, lost: 1, conversionBp: 2500, stepConversionBp: [null, 7500, 6667, 10000, 5000, 10000] },
        bySource: [{ source: 'walk_in', leads: 4, reached: [4, 3, 2, 2, 1, 1], won: 1, lost: 1, conversionBp: 2500 }],
        byChild: [],
      },
      expectText: 'Lead funnel',
    },
    staff: {
      path: 'staff',
      body: {
        meta: meta([GYM]),
        rows: [{ staffId: 'stf_1', name: 'SAMPLE Desk', role: 'reception', sales: 2, renewals: 1, paymentsRecorded: 3, collectedMinor: 500_000, storeSales: 1, storeSalesMinor: 2_000, leadsWon: 1, classesLed: 0, ptSessionsAttended: 0, checkInOverrides: 1 }],
        notRecorded: ['SAMPLE calls made'],
      },
      expectText: 'SAMPLE Desk',
    },
    dues: {
      path: 'dues',
      body: {
        meta: meta([GYM]),
        buckets: [
          { key: 'current', fromDays: null, toDays: 0 },
          { key: 'd1_30', fromDays: 1, toDays: 30 },
          { key: 'd31_60', fromDays: 31, toDays: 60 },
          { key: 'd61_90', fromDays: 61, toDays: 90 },
          { key: 'd90_plus', fromDays: 91, toDays: null },
        ],
        total: { buckets: bucket(916_200), total: { count: 1, amountMinor: 916_200 } },
        byChild: [{ ...child('region', 'reg_n', 'SAMPLE North'), buckets: bucket(916_200), total: { count: 1, amountMinor: 916_200 } }],
      },
      expectText: 'Over 90 days',
    },
    store: {
      path: 'store',
      body: { meta: meta([GYM]), totals: store, byProduct: [{ productId: 'prd_1', name: 'SAMPLE Shaker', ...store }], byChild: [] },
      expectText: 'SAMPLE Shaker',
    },
  };

  for (const [view, fixture] of Object.entries(bodies)) {
    it(`draws ${view}`, async () => {
      serve({ [`GET /admin/reports/analytics/${fixture.path}`]: () => fixture.body });
      renderScreen(`/analytics?view=${view}&${PERIOD}`, screens);
      expect((await screen.findAllByText(fixture.expectText)).length).toBeGreaterThan(0);
      expect(screen.queryByText('These figures could not be read')).not.toBeInTheDocument();
    });
  }

  it('asks the staff report in the order chosen', async () => {
    const user = userEvent.setup();
    serve({ 'GET /admin/reports/analytics/staff': () => bodies.staff!.body });
    const rendered = renderScreen(`/analytics?view=staff&${PERIOD}`, screens);
    await screen.findByText('SAMPLE Desk');
    expect(screen.getByText('SAMPLE calls made')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Order by'), 'collected');
    await waitFor(() => expect(rendered.router.state.location.search).toMatchObject({ sort: 'collected' }));
    expect(lastQuery('/admin/reports/analytics/staff').get('sort')).toBe('collected');
  });
});

describe('views on their own', () => {
  it('say there is nothing to show rather than drawing an empty chart', () => {
    const noVisits: AnalyticsPeakHours = { meta: meta([GYM]), visits: 0, uniqueMembers: 0, heatmap: Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0)), busiest: null, byChild: [] };
    const first = render(<PeakHoursView data={noVisits} onDrill={() => undefined} />);
    expect(screen.getByText('Nothing in this period')).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    first.unmount();
    render(<CohortsView data={{ meta: meta([GYM]), cohorts: [{ cohort: '2030-11', joined: 0, points: [] }] }} />);
    expect(screen.getByText('Nothing in this period')).toBeInTheDocument();
  });
});

describe('charts have a table', () => {
  it('names every heatmap cell and shows the same figures as a table', async () => {
    const user = userEvent.setup();
    const heatmap = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
    heatmap[0]![7] = 5;
    heatmap[5]![18] = 9;
    const peak: AnalyticsPeakHours = { meta: meta([GYM]), visits: 14, uniqueMembers: 6, heatmap, busiest: { weekday: 5, hour: 18, visits: 9 }, byChild: [] };
    serve({ 'GET /admin/reports/analytics/peak-hours': () => peak });
    renderScreen(`/analytics?view=attendance&${PERIOD}`, screens);
    expect(await screen.findByText('Busiest hour: Saturday 18:00, 9 visits')).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: 'Monday 07:00, 5 visits' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show as a table' }));
    const table = screen.getByRole('table', { name: 'Visits by weekday and hour' });
    const saturday = within(table).getByText('Saturday').closest('tr')!;
    expect(within(saturday).getAllByRole('cell')[19]).toHaveTextContent('9');
  });
});

describe('export', () => {
  it('exports the scope on screen and offers the file', async () => {
    const user = userEvent.setup();
    serve({
      'POST /admin/reports/analytics/export': () => ({ filename: 'shark-analytics-overview-2030-11-01-to-2030-11-30.csv', contentType: 'text/csv', rows: 3, csv: 'scope,billed\r\nSAMPLE North,1\r\n' }),
    });
    renderScreen(`/analytics?regionId=reg_n&${PERIOD}`, screens);
    await screen.findByRole('button', { name: 'Open SAMPLE Alpha' });
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(calls('POST', '/admin/reports/analytics/export')[0]![1]!.body).toEqual({ kind: 'overview', from: '2030-11-01', to: '2030-11-30', regionId: 'reg_n' });
    expect(await screen.findByText('3 rows for 2030-11-01 to 2030-11-30, recorded in the audit log.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save shark-analytics-overview-2030-11-01-to-2030-11-30.csv' }));
    expect(saveBlobMock).toHaveBeenCalledWith(expect.any(Blob), 'shark-analytics-overview-2030-11-01-to-2030-11-30.csv');
  });

  it('offers classes and PT as two exports, and none to a role without export', async () => {
    const util: AnalyticsUtilisation = {
      meta: meta([GYM]),
      classes: { sessions: 3, capacity: 30, booked: 8, attended: 6, noShows: 2, utilisationBp: 2667, attendanceBp: 7500 },
      byClassType: [],
      pt: { offeredSlots: 12, booked: 2, attended: 2, noShows: 0, utilisationBp: 1667 },
      byTrainer: [],
      byChild: [],
    };
    serve({ 'GET /admin/reports/analytics/utilisation': () => util });
    const owner = renderScreen(`/analytics?view=utilisation&${PERIOD}`, screens);
    expect(await screen.findByRole('button', { name: 'Export Classes CSV' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Export Personal training CSV' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Export Classes Excel' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Export Personal training Excel' })).toBeEnabled();
    expect(screen.getByText('26.7%')).toBeInTheDocument();
    owner.unmount();

    signInAs('trainer');
    renderScreen(`/analytics?view=utilisation&${PERIOD}`, screens);
    expect(await screen.findByText('Not available to your role')).toBeInTheDocument();
  });

  it('downloads the scope on screen as Excel through the report download, and saves it as the server names it', async () => {
    const user = userEvent.setup();
    serve();
    apiDownloadMock.mockResolvedValue({ blob: new Blob(['PK']), filename: 'shark-analytics-overview-2030-11-01-to-2030-11-30.xlsx' });
    renderScreen(`/analytics?regionId=reg_n&${PERIOD}`, screens);
    await screen.findByRole('button', { name: 'Open SAMPLE Alpha' });
    await user.click(screen.getByRole('button', { name: 'Export Excel' }));
    expect(apiDownloadMock).toHaveBeenCalledWith('/admin/reports/download', {
      body: { format: 'xlsx', kind: 'analytics', report: 'overview', from: '2030-11-01', to: '2030-11-30', regionId: 'reg_n' },
      branchId: null,
    });
    expect(saveBlobMock).toHaveBeenCalledWith(expect.any(Blob), 'shark-analytics-overview-2030-11-01-to-2030-11-30.xlsx');
    expect(await screen.findByText('Saved shark-analytics-overview-2030-11-01-to-2030-11-30.xlsx. Recorded in the audit log.')).toBeInTheDocument();
    // The CSV export is a separate act: Excel does not run it.
    expect(calls('POST', '/admin/reports/analytics/export')).toHaveLength(0);
  });

  it('shows the server’s refusal of an Excel download, and saves nothing', async () => {
    const user = userEvent.setup();
    serve();
    apiDownloadMock.mockImplementation(() => refuse(forbidden()));
    renderScreen(`/analytics?${PERIOD}`, screens);
    await screen.findByRole('button', { name: 'Open SAMPLE North' });
    await user.click(screen.getByRole('button', { name: 'Export Excel' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('SAMPLE no');
    expect(saveBlobMock).not.toHaveBeenCalled();
  });

  it('shows the server’s refusal of an export', async () => {
    const user = userEvent.setup();
    serve({ 'POST /admin/reports/analytics/export': () => refuse(forbidden()) });
    renderScreen(`/analytics?${PERIOD}`, screens);
    await screen.findByRole('button', { name: 'Open SAMPLE North' });
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('SAMPLE no');
  });
});

describe('phone summary', () => {
  it('shows today and the month so far in one column, with a link into each branch', async () => {
    serve({
      'GET /admin/reports/analytics/overview': (path) => {
        const q = new URLSearchParams(path.split('?')[1]);
        const today = q.get('from') === q.get('to');
        return { ...overviewAt([GYM, NORTH]), figures: figures({ visits: today ? 7 : 57 }) };
      },
    });
    const rendered = renderScreen('/analytics/today', screens);
    const todayBlock = await screen.findByRole('region', { name: 'Today' });
    expect(within(todayBlock).getByText('7')).toBeInTheDocument();
    const monthBlock = screen.getByRole('region', { name: 'Month to date' });
    expect(within(monthBlock).getByText('57')).toBeInTheDocument();
    // No table and nothing wider than the phone: figures are label-over-number pairs.
    expect(rendered.container.querySelector('table')).toBeNull();
    const today = calls('GET', '/admin/reports/analytics/overview').map(([p]) => new URLSearchParams(p.split('?')[1]));
    expect(today.some((q) => q.get('from') === q.get('to'))).toBe(true);
    expect(today.some((q) => q.get('from')!.endsWith('-01'))).toBe(true);
    const link = screen.getByRole('link', { name: 'Open SAMPLE Alpha' });
    expect(link.getAttribute('href')).toContain('branchId=br_a');
  });

  it('shows it is loading, then draws', async () => {
    const pending: Array<(value: unknown) => void> = [];
    apiMock.mockImplementation(() => new Promise((r) => pending.push(r)));
    renderScreen('/analytics/today', screens);
    expect(await screen.findByLabelText('Loading analytics')).toBeInTheDocument();
    // Today and the month so far are two reads; both answer.
    for (const answer of pending) answer(overviewAt([GYM, NORTH]));
    expect(await screen.findByRole('region', { name: 'Today' })).toBeInTheDocument();
  });

  it('is empty, not a column of zeros, when the reader has no branch in scope', async () => {
    serve({ 'GET /admin/reports/analytics/overview': () => ({ ...overviewAt([GYM, NORTH]), meta: { ...meta([GYM, NORTH]), scope: { ...meta([GYM, NORTH]).scope, branchIds: [] } }, children: [] }) });
    renderScreen('/analytics/today', screens);
    expect(await screen.findByText('Nothing in this period')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Today' })).toBeNull();
  });

  it('has the same closed, error and not-licensed states', async () => {
    signInAs('reception');
    const closed = renderScreen('/analytics/today', screens);
    expect(await screen.findByText('Not available to your role')).toBeInTheDocument();
    closed.unmount();

    signInAs('owner');
    serve({ 'GET /admin/reports/analytics/overview': () => refuse(serverError()) });
    const failed = renderScreen('/analytics/today', screens);
    expect(await screen.findByText('These figures could not be read')).toBeInTheDocument();
    failed.unmount();

    serve({ 'GET /admin/reports/analytics/overview': () => refuse(notLicensed()) });
    renderScreen('/analytics/today', screens);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });
});
