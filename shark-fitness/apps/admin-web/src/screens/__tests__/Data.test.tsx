import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  AccountingExportResult,
  DataImportPreview,
  DataImportResult,
  DataImportRunView,
  DataMappingView,
  SyncConflictView,
  SyncConnectionView,
} from '@shark/contracts/data-exchange';

const apiMock = vi.hoisted(() => vi.fn());
const saveBlobMock = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return { ...actual, api: apiMock, saveBlob: saveBlobMock };
});

import { ApiError } from '../../lib/api';
import DataScreen from '../Data';
import { DataImport, autoMapping } from '../exchange/DataImport';
import { DataExport } from '../exchange/DataExport';
import { SyncConflicts } from '../exchange/SyncConflicts';
import { AccountingExport } from '../exchange/AccountingExport';
import { refuse, renderScreen, setOnline, signInAs } from '../../test/harness';

/* The console's data exchange (S09) at /data: CSV import with a dry run and
   a confirmed commit, CSV export, sync connections and the conflict queue,
   and the accounting export with the owner's ledger names. Every value here
   is SAMPLE data. */

const TABS = ['import', 'export', 'sync', 'accounting'];
const screens = [
  { path: '/data', component: DataScreen, validateSearch: (s: Record<string, unknown>) => ({ tab: TABS.includes(s.tab as string) ? s.tab : 'import' }) },
];

type Options = { method?: string; body?: unknown; idempotencyKey?: string };
type Handler = (path: string, options?: Options) => unknown;

const summary = (over: Partial<DataImportPreview['summary']> = {}) => ({ create: 0, update: 0, unchanged: 0, rejected: 0, skipped: 0, ...over });

const dryRun = (over: Partial<DataImportPreview> = {}): DataImportPreview => ({
  entity: 'members',
  headers: ['Member ID', 'firstName', 'Mobile'],
  mapping: { externalId: 'Member ID', firstName: 'firstName' },
  rows: [
    { row: 2, externalSource: 'legacy-app', externalId: 'L-1', action: 'create', changes: [], messages: [] },
    { row: 3, externalSource: 'legacy-app', externalId: 'L-2', action: 'update', changes: [{ field: 'firstName', from: 'SAMPLE Old', to: 'SAMPLE New' }], messages: [] },
    { row: 4, externalSource: 'legacy-app', externalId: 'L-3', action: 'rejected', changes: [], messages: ['SAMPLE phone is not a phone number.'] },
  ],
  summary: summary({ create: 1, update: 1, rejected: 1 }),
  previewToken: 'SAMPLE-token',
  expiresAt: '2030-12-16T02:00:00.000Z',
  ...over,
});

const savedMapping: DataMappingView = {
  id: 'dim_1',
  entity: 'members',
  name: 'SAMPLE legacy members',
  externalSource: 'legacy-app',
  mapping: { externalId: 'Member ID', firstName: 'firstName' },
  planMap: {},
  stateMap: {},
  updatedAt: '2030-12-01T00:00:00.000Z',
};

const run: DataImportRunView = {
  id: 'dir_1',
  entity: 'members',
  branchId: 'br_kor',
  externalSource: 'legacy-app',
  actorName: 'SAMPLE Owner',
  rowCount: 3,
  summary: summary({ create: 2, update: 1 }),
  createdAt: '2030-12-15T04:30:00.000Z',
};

const connection = (over: Partial<SyncConnectionView> = {}): SyncConnectionView => ({
  id: 'syc_1',
  adapter: 'mock_gym_software',
  adapterLabel: 'Practice',
  label: 'SAMPLE old software',
  externalSource: 'other-gym',
  branchId: 'br_kor',
  state: 'active',
  scheduleEnabled: false,
  planMap: {},
  lastSyncedAt: null,
  openConflicts: 1,
  lastRun: null,
  ...over,
});

const conflict: SyncConflictView = {
  id: 'syx_1',
  connectionId: 'syc_1',
  connectionLabel: 'SAMPLE old software',
  entity: 'members',
  externalId: 'O-1',
  localId: 'mbr_1',
  label: 'SAMPLE Asha',
  reason: 'both_changed',
  fields: [
    { field: 'firstName', base: 'SAMPLE Asha', ours: 'SAMPLE Asha K', theirs: 'SAMPLE Asha R' },
    { field: 'phone', base: null, ours: '+919800000001', theirs: '+919800000002' },
  ],
  state: 'open',
  resolution: null,
  createdAt: '2030-12-15T04:30:00.000Z',
  resolvedAt: null,
};

const emptyLedgers = { sales: null, debtors: null, cgst: null, sgst: null, igst: null, cash: null, card: null, upi: null, bank: null, online: null, other: null };

const register = (over: Partial<AccountingExportResult> = {}): AccountingExportResult => ({
  filename: 'sales-register.csv',
  csv: '﻿Date\r\n',
  layout: 'tally',
  totals: {
    invoices: 4,
    creditNotes: 1,
    payments: 3,
    refunds: 0,
    voidedExcluded: 2,
    taxableMinor: 100_000,
    cgstMinor: 9_000,
    sgstMinor: 9_000,
    igstMinor: 0,
    invoiceTotalMinor: 118_000,
    creditNoteTotalMinor: 0,
    paymentsMinor: 0,
    refundsMinor: 0,
  },
  missingLedgers: ['sales', 'cgst'],
  ...over,
});

function serve(overrides: Record<string, Handler> = {}) {
  apiMock.mockImplementation((path: string, options?: Options) => {
    const key = `${options?.method ?? 'GET'} ${path.split('?')[0]}`;
    if (overrides[key]) return Promise.resolve().then(() => overrides[key]!(path, options));
    if (key === 'GET /admin/data/mappings') return Promise.resolve({ items: [] });
    if (key === 'GET /admin/data/imports') return Promise.resolve({ items: [] });
    if (key === 'GET /admin/billing/products') return Promise.resolve({ items: [] });
    if (key === 'GET /admin/data/sync/connections') return Promise.resolve({ items: [] });
    if (key === 'GET /admin/data/sync/conflicts') return Promise.resolve({ items: [] });
    if (key === 'GET /admin/data/accounting/settings') return Promise.resolve({ ledgers: emptyLedgers });
    return Promise.resolve({ ok: true });
  });
}

const calls = (method: string, path: string) =>
  apiMock.mock.calls.filter(([p, o]) => String(p).split('?')[0] === path && ((o as Options | undefined)?.method ?? 'GET') === method) as Array<[string, Options]>;

const serverError = () => new ApiError(500, { error: { code: 'INTERNAL', message: 'SAMPLE server down', requestId: 'req_1' } } as never);
const notLicensed = () => new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'x', requestId: 'r', details: { module: 'integrations' } } } as never);

const csvFile = (text: string, name = 'members.csv') => new File([text], name, { type: 'text/csv' });

beforeEach(() => {
  apiMock.mockReset();
  saveBlobMock.mockReset();
  setOnline(true);
  signInAs('owner');
});
afterEach(() => setOnline(true));

describe('states', () => {
  it('is not open to a role with none of the data permissions', async () => {
    signInAs('reception');
    renderScreen('/data', screens);
    expect(await screen.findByText('Not available to your role')).toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('gives the owner every tab, and the accountant only the accounting export', async () => {
    serve();
    const owner = renderScreen('/data', screens);
    const tabs = await screen.findByRole('group', { name: 'Data' });
    expect(within(tabs).getAllByRole('button').map((button) => button.textContent)).toEqual(['Import', 'Export', 'Sync and conflicts', 'Accounting export']);
    owner.unmount();
    apiMock.mockClear();

    signInAs('accountant');
    renderScreen('/data?tab=import', screens);
    // The import tab is not theirs, so the screen opens on the one they have.
    expect(await screen.findByText(/GST sales register/)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Data' })).not.toBeInTheDocument();
    expect(calls('GET', '/admin/data/mappings')).toHaveLength(0);
  });

  it('loads, then says when nothing was imported yet', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    apiMock.mockReturnValue(new Promise((r) => (resolve = r)));
    renderScreen('/data', screens);
    expect((await screen.findAllByLabelText('Loading imports…')).length).toBeGreaterThan(0);
    resolve({ items: [] });
    expect(await screen.findByText('No imports yet')).toBeInTheDocument();
  });

  it('shows an error with retry, and the plan state when integrations are not licensed', async () => {
    apiMock.mockImplementation(() => refuse(serverError()));
    const first = renderScreen('/data', screens);
    expect(await screen.findByText('Could not load the imports')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    first.unmount();
    apiMock.mockImplementation(() => refuse(notLicensed()));
    renderScreen('/data', screens);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });

  it('warns offline and checks nothing', async () => {
    setOnline(false);
    serve();
    renderScreen('/data', screens);
    expect(await screen.findByText(/^Offline\. Nothing can be imported/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check the file' })).toBeDisabled();
  });
});

describe('Import', () => {
  it('maps a file, shows the dry run row by row, and commits the checked body once with a step-up-ready key', async () => {
    const user = userEvent.setup();
    serve({
      'POST /admin/data/imports/preview': () => dryRun(),
      'POST /admin/data/imports/commit': (): DataImportResult => ({ importId: 'dir_2', entity: 'members', rows: [], summary: summary({ create: 1, update: 1, rejected: 1 }) }),
    });
    renderScreen('/data', screens);
    await user.upload(await screen.findByLabelText('CSV file'), csvFile('Member ID,firstName,Mobile\nL-1,SAMPLE A,\nL-2,SAMPLE New,\nL-3,SAMPLE C,=1+1\n'));
    // firstName names itself; Member ID needs choosing.
    expect(await screen.findByText('members.csv, 3 lines')).toBeInTheDocument();
    expect((screen.getByLabelText('First name') as HTMLSelectElement).value).toBe('firstName');
    expect((screen.getByLabelText('External ID') as HTMLSelectElement).value).toBe('');
    await user.selectOptions(screen.getByLabelText('External ID'), 'Member ID');
    // No source yet: nothing to check.
    expect(screen.getByRole('button', { name: 'Check the file' })).toBeDisabled();
    await user.type(screen.getByLabelText('Source name'), 'legacy-app');
    await user.click(screen.getByRole('button', { name: 'Check the file' }));

    expect(await screen.findByText('1 to add, 1 to update, 0 unchanged, 1 with errors and 0 skipped.')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Rows in the dry run' });
    expect(within(table).getByText('First name: SAMPLE Old to SAMPLE New')).toBeInTheDocument();
    expect(within(table).getByText('SAMPLE phone is not a phone number.')).toBeInTheDocument();
    expect(within(table).getByText('Error')).toBeInTheDocument();
    const sent = calls('POST', '/admin/data/imports/preview')[0]![1].body as Record<string, unknown>;
    expect(sent).toMatchObject({ entity: 'members', branchId: 'br_kor', externalSource: 'legacy-app', mapping: { externalId: 'Member ID', firstName: 'firstName' }, planMap: {}, stateMap: {} });
    expect(String(sent.csv)).toContain('L-3,SAMPLE C,=1+1');

    await user.click(screen.getByRole('button', { name: 'Import 2 rows' }));
    expect(await screen.findByText('Imported: 1 added and 1 updated.')).toBeInTheDocument();
    const committed = calls('POST', '/admin/data/imports/commit');
    expect(committed).toHaveLength(1);
    expect(committed[0]![1].body).toEqual({ ...sent, previewToken: 'SAMPLE-token', confirmed: true });
    expect(committed[0]![1].idempotencyKey).toBeTruthy();
    // The dry run is spent: confirming again needs a new check.
    expect(screen.queryByRole('button', { name: /^Import \d/ })).not.toBeInTheDocument();
  });

  it('asks for a new check when anything changes after the dry run', async () => {
    const user = userEvent.setup();
    serve({ 'POST /admin/data/imports/preview': () => dryRun() });
    renderScreen('/data', screens);
    await user.upload(await screen.findByLabelText('CSV file'), csvFile('externalId,firstName\nL-1,SAMPLE A\n'));
    await user.type(await screen.findByLabelText('Source name'), 'legacy-app');
    await user.click(screen.getByRole('button', { name: 'Check the file' }));
    expect(await screen.findByRole('button', { name: 'Import 2 rows' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Source name'), '-2');
    expect(screen.getByText('The file or the mapping changed since the check, so check it again before importing.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Import 2 rows' })).not.toBeInTheDocument();
  });

  it('says plainly when a re-import would change nothing, and offers no commit', async () => {
    const user = userEvent.setup();
    serve({
      'POST /admin/data/imports/preview': () =>
        dryRun({ rows: [{ row: 2, externalSource: 'legacy-app', externalId: 'L-1', action: 'unchanged', changes: [], messages: [] }], summary: summary({ unchanged: 1 }) }),
    });
    renderScreen('/data', screens);
    await user.upload(await screen.findByLabelText('CSV file'), csvFile('externalId,firstName\nL-1,SAMPLE A\n'));
    await user.type(await screen.findByLabelText('Source name'), 'legacy-app');
    await user.click(screen.getByRole('button', { name: 'Check the file' }));
    expect(await screen.findByText('Nothing in this file would change a record.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Import \d/ })).not.toBeInTheDocument();
  });

  it('refuses a file over 750 KB before sending it', async () => {
    const user = userEvent.setup();
    serve();
    renderScreen('/data', screens);
    await user.upload(await screen.findByLabelText('CSV file'), csvFile(`externalId\n${'x'.repeat(750_001)}`));
    expect(await screen.findByText('That file is over 750 KB. Split it into smaller files.')).toBeInTheDocument();
    expect(calls('POST', '/admin/data/imports/preview')).toHaveLength(0);
  });

  it('applies a saved mapping, saves a new one, and lists past imports', async () => {
    const user = userEvent.setup();
    serve({
      'GET /admin/data/mappings': () => ({ items: [savedMapping] }),
      'GET /admin/data/imports': () => ({ items: [run] }),
      'POST /admin/data/mappings': () => ({ ...savedMapping, id: 'dim_2', name: 'SAMPLE copy' }),
    });
    renderScreen('/data', screens);
    expect(await screen.findByText('Members from legacy-app')).toBeInTheDocument();
    expect(screen.getByText('2 added, 1 updated and 0 with errors.')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Saved column mapping'), 'dim_1');
    expect((screen.getByLabelText('Source name') as HTMLInputElement).value).toBe('legacy-app');
    await user.upload(screen.getByLabelText('CSV file'), csvFile('Member ID,firstName\nL-1,SAMPLE A\n'));
    // A saved mapping is kept when the file arrives, not replaced by the automatic one.
    expect(await screen.findByLabelText('External ID')).toHaveValue('Member ID');
    await user.clear(screen.getByLabelText('Mapping name'));
    await user.type(screen.getByLabelText('Mapping name'), 'SAMPLE copy');
    await user.click(screen.getByRole('button', { name: 'Save mapping' }));
    expect(await screen.findByText('Mapping saved.')).toBeInTheDocument();
    expect(calls('POST', '/admin/data/mappings')[0]![1].body).toEqual({
      entity: 'members',
      name: 'SAMPLE copy',
      externalSource: 'legacy-app',
      mapping: { externalId: 'Member ID', firstName: 'firstName' },
      planMap: {},
      stateMap: {},
    });
  });

  it('matches plan names and state words for memberships', async () => {
    const user = userEvent.setup();
    serve({
      'GET /admin/billing/products': () => ({ items: [{ id: 'prd_gold', name: 'SAMPLE Gold', kind: 'membership', status: 'active' }, { id: 'prd_shake', name: 'SAMPLE Shake', kind: 'retail', status: 'active' }] }),
      'POST /admin/data/imports/preview': () => dryRun({ entity: 'memberships' }),
    });
    renderScreen('/data', screens);
    await user.click(await screen.findByRole('button', { name: 'Memberships' }));
    await user.upload(screen.getByLabelText('CSV file'), csvFile('externalId,memberExternalId,plan,state,startedOn\nM-1,L-1,Gold 12m,Live,2030-01-01\nM-2,L-2,Gold 12m,active,2030-01-01\n'));
    const plan = await screen.findByLabelText('Plan for “Gold 12m”');
    expect(within(plan).queryByRole('option', { name: 'SAMPLE Shake' })).not.toBeInTheDocument();
    await user.selectOptions(plan, 'prd_gold');
    // `active` is already ours; only `Live` needs a match.
    expect(screen.queryByLabelText('State for “active”')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('State for “Live”'), 'active');
    await user.type(screen.getByLabelText('Source name'), 'legacy-app');
    await user.click(screen.getByRole('button', { name: 'Check the file' }));
    await waitFor(() => expect(calls('POST', '/admin/data/imports/preview')).toHaveLength(1));
    expect(calls('POST', '/admin/data/imports/preview')[0]![1].body).toMatchObject({ entity: 'memberships', planMap: { 'Gold 12m': 'prd_gold' }, stateMap: { Live: 'active' } });
  });

  it('names columns that match a field exactly, in any case', () => {
    expect(autoMapping(['EXTERNALID', ' firstName ', 'Mobile'], ['externalId', 'firstName', 'phone'])).toEqual({ externalId: 'EXTERNALID', firstName: ' firstName ' });
  });

  it('renders on its own too', async () => {
    serve();
    renderScreen('/x', [{ path: '/x', component: DataImport }]);
    expect(await screen.findByText(/Bring members, memberships and visits in/)).toBeInTheDocument();
  });
});

describe('Export', () => {
  it('downloads the file the server wrote, with a range only for visits', async () => {
    const user = userEvent.setup();
    serve({ 'POST /admin/data/exports': () => ({ filename: 'visits.csv', csv: '﻿externalSource\r\n', rows: 3 }) });
    renderScreen('/data?tab=export', screens);
    expect(await screen.findByText(/without changing anything/)).toBeInTheDocument();
    expect(screen.queryByLabelText('From')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Visits' }));
    await user.type(screen.getByLabelText('From'), '2030-12-01');
    // Every branch is the default; the picker shows only without a branch in the frame.
    await user.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(await screen.findByText('Downloaded 3 rows.')).toBeInTheDocument();
    expect(calls('POST', '/admin/data/exports')[0]![1].body).toEqual({ entity: 'attendance', branchId: 'br_kor', from: '2030-12-01', to: null });
    expect(saveBlobMock).toHaveBeenCalledWith(expect.any(Blob), 'visits.csv');
  });

  it('says when there is nothing to export, and shows the plan state when not licensed', async () => {
    const user = userEvent.setup();
    serve({ 'POST /admin/data/exports': () => ({ filename: 'members.csv', csv: '﻿externalSource\r\n', rows: 0 }) });
    const first = renderScreen('/x', [{ path: '/x', component: DataExport }]);
    await user.click(await screen.findByRole('button', { name: 'Download CSV' }));
    expect(await screen.findByText('The file has only the header row, because there is nothing to export.')).toBeInTheDocument();
    first.unmount();
    serve({ 'POST /admin/data/exports': () => refuse(notLicensed()) });
    renderScreen('/x', [{ path: '/x', component: DataExport }]);
    await user.click(await screen.findByRole('button', { name: 'Download CSV' }));
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });

  it('keeps the server’s reason when the export is refused', async () => {
    const user = userEvent.setup();
    serve({ 'POST /admin/data/exports': () => refuse(new ApiError(422, { error: { code: 'VALIDATION', message: 'SAMPLE too many rows', requestId: 'r' } } as never)) });
    renderScreen('/x', [{ path: '/x', component: DataExport }]);
    await user.click(await screen.findByRole('button', { name: 'Download CSV' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('SAMPLE too many rows');
  });
});

describe('Sync and conflicts', () => {
  it('loads, then shows empty connections and an empty queue', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    apiMock.mockReturnValueOnce(new Promise((r) => (resolve = r))).mockResolvedValue({ items: [] });
    renderScreen('/data?tab=sync', screens);
    expect(await screen.findByLabelText('Loading connections…')).toBeInTheDocument();
    resolve({ items: [] });
    expect(await screen.findByText('No connections yet')).toBeInTheDocument();
    expect(await screen.findByText('No conflicts')).toBeInTheDocument();
  });

  it('shows an error with retry, and the plan state when not licensed', async () => {
    apiMock.mockImplementation(() => refuse(serverError()));
    const first = renderScreen('/x', [{ path: '/x', component: SyncConflicts }]);
    expect(await screen.findByText('Could not load the connections')).toBeInTheDocument();
    first.unmount();
    apiMock.mockImplementation(() => refuse(notLicensed()));
    renderScreen('/x', [{ path: '/x', component: SyncConflicts }]);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });

  it('syncs on demand, and turns the hourly schedule on only when asked', async () => {
    const user = userEvent.setup();
    serve({
      'GET /admin/data/sync/connections': () => ({
        items: [connection({ lastSyncedAt: '2030-12-15T04:30:00.000Z', lastRun: { id: 'syr_1', trigger: 'manual', state: 'succeeded', counts: { created: 2, updated: 1, pushed: 0, conflicts: 1 }, problems: [], error: null, startedAt: '2030-12-15T04:30:00.000Z', finishedAt: '2030-12-15T04:30:01.000Z' } })],
      }),
    });
    renderScreen('/data?tab=sync', screens);
    expect(await screen.findByText('SAMPLE old software')).toBeInTheDocument();
    expect(screen.getByText('Last run: 2 added, 1 updated, 0 sent and 1 conflicts.')).toBeInTheDocument();
    expect(screen.getByText('1 conflict waits for you.')).toBeInTheDocument();
    const schedule = screen.getByLabelText(/Sync every hour/);
    expect(schedule).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Sync now' }));
    await waitFor(() => expect(calls('POST', '/admin/data/sync/connections/syc_1/run')).toHaveLength(1));
    await user.click(schedule);
    await waitFor(() => expect(calls('PATCH', '/admin/data/sync/connections/syc_1')[0]![1].body).toEqual({ scheduleEnabled: true }));
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(calls('PATCH', '/admin/data/sync/connections/syc_1')[1]![1].body).toEqual({ state: 'paused' }));
  });

  it('adds a practice connection for the branch', async () => {
    const user = userEvent.setup();
    serve();
    renderScreen('/data?tab=sync', screens);
    const add = await screen.findByRole('button', { name: 'Add connection' });
    expect(add).toBeDisabled();
    await user.type(screen.getByLabelText('Name'), 'SAMPLE old software');
    await user.type(screen.getAllByLabelText('Source name')[0]!, 'other-gym');
    await user.click(add);
    await waitFor(() =>
      expect(calls('POST', '/admin/data/sync/connections')[0]![1].body).toEqual({ adapter: 'mock_gym_software', label: 'SAMPLE old software', externalSource: 'other-gym', branchId: 'br_kor' }),
    );
  });

  it('resolves a conflict by keeping ours, taking theirs, field by field, or dismissing it', async () => {
    const user = userEvent.setup();
    serve({
      'GET /admin/data/sync/connections': () => ({ items: [connection()] }),
      'GET /admin/data/sync/conflicts': () => ({ items: [conflict] }),
    });
    renderScreen('/data?tab=sync', screens);
    expect(await screen.findByText('SAMPLE Asha · SAMPLE old software')).toBeInTheDocument();
    expect(screen.getByText('Changed on both sides since the last sync.')).toBeInTheDocument();
    expect(calls('GET', '/admin/data/sync/conflicts')[0]![0]).toBe('/admin/data/sync/conflicts?state=open');

    await user.click(screen.getByRole('button', { name: 'Keep ours' }));
    await waitFor(() => expect(calls('POST', '/admin/data/sync/conflicts/syx_1/resolve')[0]![1].body).toEqual({ resolution: 'keep_ours' }));
    await user.click(screen.getByRole('button', { name: 'Take theirs' }));
    await waitFor(() => expect(calls('POST', '/admin/data/sync/conflicts/syx_1/resolve')[1]![1].body).toEqual({ resolution: 'take_theirs' }));

    // Field by field: only once every field has a side.
    const merge = screen.getByRole('button', { name: 'Keep my choices' });
    expect(merge).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: 'Which value to keep for First name: Other software' }));
    expect(merge).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: 'Which value to keep for Phone: Here' }));
    await user.click(merge);
    await waitFor(() =>
      expect(calls('POST', '/admin/data/sync/conflicts/syx_1/resolve')[2]![1].body).toEqual({ resolution: 'merge', choices: { firstName: 'theirs', phone: 'ours' } }),
    );

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(calls('POST', '/admin/data/sync/conflicts/syx_1/dismiss')).toHaveLength(1));
  });

  it('keeps the server’s reason when a resolution is refused', async () => {
    const user = userEvent.setup();
    serve({
      'GET /admin/data/sync/conflicts': () => ({ items: [conflict] }),
      'POST /admin/data/sync/conflicts/syx_1/resolve': () => refuse(new ApiError(409, { error: { code: 'CONFLICT', message: 'SAMPLE already resolved', requestId: 'r' } } as never)),
    });
    renderScreen('/x', [{ path: '/x', component: SyncConflicts }]);
    await user.click(await screen.findByRole('button', { name: 'Keep ours' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('SAMPLE already resolved');
  });
});

describe('Accounting export', () => {
  it('loads, exports a register, says which ledger names are missing and never fills them in', async () => {
    const user = userEvent.setup();
    let resolve: (value: unknown) => void = () => undefined;
    serve({
      'GET /admin/data/accounting/settings': () => new Promise((r) => (resolve = r)),
      'POST /admin/data/accounting/export': () => register(),
    });
    renderScreen('/data?tab=accounting', screens);
    expect(await screen.findByLabelText('Loading ledger names…')).toBeInTheDocument();
    resolve({ ledgers: emptyLedgers });
    const sales = await screen.findByLabelText('Sales');
    expect(sales).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Plain CSV' }));
    await user.click(screen.getByRole('button', { name: 'Download register' }));
    expect(await screen.findByText('Downloaded 4 invoices, 1 credit notes, 3 receipts and 0 refunds.')).toBeInTheDocument();
    expect(screen.getByText(/^Invoiced .*1,180.*, of which tax is .*180/)).toBeInTheDocument();
    expect(screen.getByText('2 voided invoices were left out.')).toBeInTheDocument();
    expect(screen.getByText('These ledger names are not set, so their cells are blank: Sales, CGST.')).toBeInTheDocument();
    const body = calls('POST', '/admin/data/accounting/export')[0]![1].body as Record<string, unknown>;
    expect(body).toMatchObject({ branchId: 'br_kor', layout: 'generic' });
    expect(String(body.from)).toMatch(/^\d{4}-\d{2}-01$/);
    expect(saveBlobMock).toHaveBeenCalledWith(expect.any(Blob), 'sales-register.csv');
    // Ledger names stay as they were: empty.
    expect(sales).toHaveValue('');
  });

  it('saves the owner’s ledger names, sending blanks as unset', async () => {
    const user = userEvent.setup();
    serve({ 'PUT /admin/data/accounting/settings': () => ({ ledgers: { ...emptyLedgers, sales: 'SAMPLE Sales' } }) });
    renderScreen('/x', [{ path: '/x', component: AccountingExport }]);
    await user.type(await screen.findByLabelText('Sales'), 'SAMPLE Sales');
    await user.click(screen.getByRole('button', { name: 'Save ledger names' }));
    expect(await screen.findByText('Ledger names saved.')).toBeInTheDocument();
    expect(calls('PUT', '/admin/data/accounting/settings')[0]![1].body).toEqual({ ledgers: { ...emptyLedgers, sales: 'SAMPLE Sales' } });
  });

  it('lets the accountant export but not change ledger names, and refuses a range over a year', async () => {
    const user = userEvent.setup();
    signInAs('accountant');
    serve();
    renderScreen('/data?tab=accounting', screens);
    expect(await screen.findByText('Only someone who manages settings can change these.')).toBeInTheDocument();
    expect(screen.getByLabelText('Sales')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: 'Save ledger names' })).not.toBeInTheDocument();
    const from = screen.getByLabelText('From');
    await user.clear(from);
    await user.type(from, '2020-01-01');
    expect(screen.getByRole('button', { name: 'Download register' })).toBeDisabled();
  });

  it('shows an error with retry, and the plan state when not licensed', async () => {
    apiMock.mockImplementation(() => refuse(serverError()));
    const first = renderScreen('/x', [{ path: '/x', component: AccountingExport }]);
    expect(await screen.findByText('Could not load the ledger names')).toBeInTheDocument();
    first.unmount();
    apiMock.mockImplementation(() => refuse(notLicensed()));
    renderScreen('/x', [{ path: '/x', component: AccountingExport }]);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });
});
