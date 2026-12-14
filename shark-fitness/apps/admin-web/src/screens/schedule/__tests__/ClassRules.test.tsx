import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/api')>();
  return { ...actual, api: apiMock };
});

import { ApiError } from '../../../lib/api';
import { useLocale } from '../../../lib/i18n';
import { refuse, signInAs } from '../../../test/harness';
import { renderPanel } from '../../store/__tests__/harness';
import ClassRulesSurface from '../ClassRules';

/* Schedule → Rules and spots (S07). Fixtures follow classRulesView,
   listClassFees, listBookingBlocks and /admin/schedule/resources in the API. */

const rulesOff = { planBookingWindow: false, waitlistByPlanTier: false, invoiceLateCancelFees: false, noShow: null, source: 'default', canEdit: true };

const fee = {
  id: 'cfee_1', kind: 'late_cancel', state: 'invoiced', amountMinor: 20000, memberId: 'mem_1', memberName: 'Asha Rao (SAMPLE)', branchId: 'br_kor',
  sessionId: 'ses_1', className: 'Spin', startsAt: '2026-11-26T13:00:00.000Z', invoiceId: 'inv_1', invoiceNumber: 'SF/26-27/0101',
  createdAt: '2026-11-26T12:00:00.000Z', waivedAt: null, waivedReason: null,
};

const block = {
  id: 'bblk_1', memberId: 'mem_2', memberName: 'Ravi Kumar (SAMPLE)', branchId: 'br_kor', startsAt: '2026-11-20T00:00:00.000Z',
  endsAt: '2026-11-27T00:00:00.000Z', strikes: 3, active: true, clearedAt: null, clearedReason: null,
};

const room = { id: 'rm_cycle', name: 'Cycle Studio', branchId: 'br_kor', capacity: 4, spotLayout: null };

type Handler = (options?: { method?: string; body?: unknown }) => unknown;

function routeApi(overrides: Record<string, Handler> = {}) {
  const routes: Record<string, Handler> = {
    'GET /admin/schedule/rules': () => rulesOff,
    'GET /admin/schedule/class-fees': () => ({ items: [], canWaive: true }),
    'GET /admin/schedule/blocks': () => ({ items: [], canClear: true }),
    'GET /admin/schedule/resources': () => ({ classTypes: [], rooms: [room], trainers: [], branches: [] }),
    ...overrides,
  };
  apiMock.mockImplementation((path: string, options?: { method?: string; body?: unknown }) => {
    const handler = routes[`${options?.method ?? 'GET'} ${path}`];
    if (!handler) throw new Error(`Unexpected API call: ${options?.method ?? 'GET'} ${path}`);
    return Promise.resolve().then(() => handler(options));
  });
}

const notLicensed = () => refuse(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed', requestId: 'r', details: { module: 'classes' } } }));
const calls = (method: string, path: string) => apiMock.mock.calls.filter(([p, o]) => p === path && (o?.method ?? 'GET') === method);

beforeEach(() => {
  apiMock.mockReset();
  signInAs('owner');
  routeApi();
});

afterEach(() => act(() => useLocale.setState({ locale: 'en' })));

describe('Rules and spots: states', () => {
  it('shows a permission state, and reads nothing, for a role without the schedule', () => {
    signInAs('accountant');
    renderPanel(<ClassRulesSurface />);
    expect(screen.getByText('Not available to your role')).toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('holds each panel back while it loads', async () => {
    routeApi({ 'GET /admin/schedule/rules': () => new Promise(() => undefined) });
    renderPanel(<ClassRulesSurface />);
    expect(await screen.findAllByLabelText('Loading class rules')).not.toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Save rules' })).toBeNull();
  });

  it('says the module is not in the gym’s plan in every panel', async () => {
    routeApi({
      'GET /admin/schedule/rules': notLicensed,
      'GET /admin/schedule/class-fees': notLicensed,
      'GET /admin/schedule/blocks': notLicensed,
      'GET /admin/schedule/resources': notLicensed,
    });
    renderPanel(<ClassRulesSurface />);
    await waitFor(() => expect(screen.getAllByText('Not included in your plan')).toHaveLength(4));
  });

  it('shows empty fees and pauses, and says why when a list is not the role’s to see', async () => {
    routeApi({
      'GET /admin/schedule/class-fees': () => refuse(new ApiError(403, { error: { code: 'FORBIDDEN', message: 'No', requestId: 'r' } })),
    });
    renderPanel(<ClassRulesSurface />);
    expect(await screen.findByText('Seeing class fees needs access to billing.')).toBeInTheDocument();
    expect(await screen.findByText('No booking pauses in the last 30 days.')).toBeInTheDocument();
  });

  it('reports a failed list with its reference and tries again', async () => {
    const user = userEvent.setup();
    routeApi({ 'GET /admin/schedule/blocks': () => refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'Something broke.', requestId: 'req_blocks' } })) });
    renderPanel(<ClassRulesSurface />);
    expect(await screen.findByText('Could not load the booking pauses')).toBeInTheDocument();
    expect(screen.getByText('Ref req_blocks')).toBeInTheDocument();
    routeApi({ 'GET /admin/schedule/blocks': () => ({ items: [block], canClear: true }) });
    await user.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Ravi Kumar (SAMPLE)')).toBeInTheDocument();
  });
});

describe('Booking rules', () => {
  it('starts with every rule off and saves the switches the owner turns on', async () => {
    const user = userEvent.setup();
    routeApi({ 'PUT /admin/schedule/rules': (options) => ({ ...rulesOff, ...(options!.body as object), source: 'tenant' }) });
    renderPanel(<ClassRulesSurface />);
    const window = await screen.findByRole('checkbox', { name: /Use each plan’s booking window/ });
    expect(window).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Invoice late cancellation fees/ })).not.toBeChecked();
    expect(screen.getByText('Using the defaults: nothing is enforced yet.')).toBeInTheDocument();

    await user.click(window);
    await user.click(screen.getByRole('checkbox', { name: /Invoice late cancellation fees/ }));
    await user.click(screen.getByRole('button', { name: 'Save rules' }));
    await waitFor(() => expect(calls('PUT', '/admin/schedule/rules')).toHaveLength(1));
    expect(calls('PUT', '/admin/schedule/rules')[0]![1].body).toEqual({ planBookingWindow: true, waitlistByPlanTier: false, invoiceLateCancelFees: true, noShow: null });
    expect(await screen.findByText('Booking rules saved.')).toBeInTheDocument();
  });

  it('leaves the pause numbers for the gym to set and will not save until they are valid', async () => {
    const user = userEvent.setup();
    routeApi({ 'PUT /admin/schedule/rules': (options) => ({ ...rulesOff, ...(options!.body as object), source: 'tenant' }) });
    renderPanel(<ClassRulesSurface />);
    await user.click(await screen.findByRole('checkbox', { name: /Pause booking after missed classes/ }));
    const strikes = screen.getByLabelText('No-shows');
    expect(strikes).toHaveValue(null);
    expect(screen.getByRole('button', { name: 'Save rules' })).toBeDisabled();

    await user.type(strikes, '3');
    await user.type(screen.getByLabelText('Within days'), '30');
    await user.type(screen.getByLabelText('Pause for days'), '500');
    expect(screen.getByText('A whole number from 1 to 90.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save rules' })).toBeDisabled();
    await user.clear(screen.getByLabelText('Pause for days'));
    await user.type(screen.getByLabelText('Pause for days'), '7');
    await user.click(screen.getByRole('button', { name: 'Save rules' }));
    await waitFor(() => expect(calls('PUT', '/admin/schedule/rules')).toHaveLength(1));
    expect(calls('PUT', '/admin/schedule/rules')[0]![1].body).toMatchObject({ noShow: { strikes: 3, withinDays: 30, blockDays: 7 } });
  });

  it('is read-only for a manager who cannot change settings', async () => {
    signInAs('branch_manager');
    routeApi({ 'GET /admin/schedule/rules': () => ({ ...rulesOff, canEdit: false }) });
    renderPanel(<ClassRulesSurface />);
    expect(await screen.findByText('Only someone who manages settings can change these rules.')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Use each plan’s booking window/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save rules' })).toBeNull();
  });

  it('reads in Hindi (draft) when the console is in Hindi', async () => {
    act(() => useLocale.setState({ locale: 'hi' }));
    renderPanel(<ClassRulesSurface />);
    expect(await screen.findByText('बुकिंग के नियम')).toBeInTheDocument();
  });
});

describe('Fees and pauses', () => {
  it('waives a fee only with a reason, and says the invoice is void', async () => {
    const user = userEvent.setup();
    routeApi({
      'GET /admin/schedule/class-fees': () => ({ items: [fee], canWaive: true }),
      'POST /admin/schedule/class-fees/cfee_1/waive': () => ({ waived: true }),
    });
    renderPanel(<ClassRulesSurface />);
    const table = await screen.findByRole('table', { name: 'Late cancellation fees' });
    expect(within(table).getByText('SF/26-27/0101')).toBeInTheDocument();
    await user.click(within(table).getByRole('button', { name: 'Waive' }));
    const dialog = await screen.findByRole('dialog', { name: 'Waive Asha Rao (SAMPLE)’s fee?' });
    const confirm = within(dialog).getByRole('button', { name: 'Confirm' });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Reason'), 'Doctor’s note');
    await user.click(confirm);
    await waitFor(() => expect(calls('POST', '/admin/schedule/class-fees/cfee_1/waive')).toHaveLength(1));
    expect(calls('POST', '/admin/schedule/class-fees/cfee_1/waive')[0]![1].body).toEqual({ reason: 'Doctor’s note' });
    expect(await screen.findByText('Fee waived. The invoice is void.')).toBeInTheDocument();
  });

  it('keeps the dialog open with the server’s reason when a paid fee cannot be waived', async () => {
    const user = userEvent.setup();
    routeApi({
      'GET /admin/schedule/class-fees': () => ({ items: [fee], canWaive: true }),
      'POST /admin/schedule/class-fees/cfee_1/waive': () =>
        refuse(new ApiError(409, { error: { code: 'CONFLICT', message: 'This fee has been paid. Refund it in Billing instead.', requestId: 'r', details: { code: 'CLASS_FEE_PAID' } } })),
    });
    renderPanel(<ClassRulesSurface />);
    await user.click(await screen.findByRole('button', { name: 'Waive' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Reason'), 'Goodwill');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('This fee has been paid.');
  });

  it('offers no waive or lift to a role without the override', async () => {
    signInAs('reception');
    routeApi({
      'GET /admin/schedule/class-fees': () => ({ items: [fee], canWaive: false }),
      'GET /admin/schedule/blocks': () => ({ items: [block], canClear: false }),
    });
    renderPanel(<ClassRulesSurface />);
    expect(await screen.findByText('Asha Rao (SAMPLE)')).toBeInTheDocument();
    expect(await screen.findByText('Ravi Kumar (SAMPLE)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Waive' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Lift' })).toBeNull();
    expect(screen.getAllByText('Waiving fees and lifting pauses needs a branch manager or the owner.')).toHaveLength(2);
  });

  it('lifts a booking pause with a reason', async () => {
    const user = userEvent.setup();
    routeApi({
      'GET /admin/schedule/blocks': () => ({ items: [block], canClear: true }),
      'POST /admin/schedule/blocks/bblk_1/clear': () => ({ cleared: true }),
    });
    renderPanel(<ClassRulesSurface />);
    await user.click(await screen.findByRole('button', { name: 'Lift' }));
    const dialog = await screen.findByRole('dialog', { name: 'Lift Ravi Kumar (SAMPLE)’s booking pause?' });
    await user.type(within(dialog).getByLabelText('Reason'), 'Was unwell, called ahead');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(calls('POST', '/admin/schedule/blocks/bblk_1/clear')).toHaveLength(1));
    expect(await screen.findByText('Booking pause lifted.')).toBeInTheDocument();
  });
});

describe('Spot maps', () => {
  it('saves a grid with gaps, previewed against the room’s capacity', async () => {
    const user = userEvent.setup();
    routeApi({ 'PUT /admin/schedule/rooms/rm_cycle/spot-layout': () => ({ ok: true }) });
    renderPanel(<ClassRulesSurface />);
    expect(await screen.findByText('No map')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit map: Cycle Studio' }));
    const dialog = await screen.findByRole('dialog', { name: 'Spot map for Cycle Studio' });
    await user.selectOptions(within(dialog).getByLabelText('Map type'), 'grid');
    const rows = within(dialog).getByLabelText('Rows');
    await user.clear(rows);
    await user.type(rows, '2');
    const cols = within(dialog).getByLabelText('Columns');
    await user.clear(cols);
    await user.type(cols, '3');
    await user.type(within(dialog).getByLabelText('Gaps'), 'b3');
    expect(within(dialog).getByText('Preview: 5 spots for a room of 4.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save map' }));
    await waitFor(() => expect(calls('PUT', '/admin/schedule/rooms/rm_cycle/spot-layout')).toHaveLength(1));
    expect(calls('PUT', '/admin/schedule/rooms/rm_cycle/spot-layout')[0]![1].body).toEqual({ layout: { kind: 'grid', rows: 2, cols: 3, missing: ['B3'] } });
    expect(await screen.findByText(/Spot map saved for Cycle Studio/)).toBeInTheDocument();
  });

  it('will not save fewer spots than the room holds', async () => {
    const user = userEvent.setup();
    renderPanel(<ClassRulesSurface />);
    await user.click(await screen.findByRole('button', { name: 'Edit map: Cycle Studio' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Map type'), 'named');
    await user.type(within(dialog).getByLabelText('Spot names'), 'Bike 1{enter}Bike 2');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('A room of 4 needs at least 4 spots.');
    expect(within(dialog).getByRole('button', { name: 'Save map' })).toBeDisabled();
  });

  it('shows the map but no edit button to a role that cannot manage the schedule', async () => {
    signInAs('reception');
    routeApi({ 'GET /admin/schedule/resources': () => ({ classTypes: [], rooms: [{ ...room, spotLayout: { rows: 1, cols: 4, spots: [0, 1, 2, 3].map((col) => ({ id: `A${col + 1}`, label: `A${col + 1}`, row: 0, col })) } }], trainers: [], branches: [] }) });
    renderPanel(<ClassRulesSurface />);
    expect(await screen.findByText('4 spots')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit map/ })).toBeNull();
    expect(screen.getByText('Only someone who manages the schedule can change spot maps.')).toBeInTheDocument();
  });
});
