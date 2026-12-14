import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { BranchDetail, Region } from '@shark/contracts';
import { ApiError } from '../../../lib/api';
import { refuse } from '../../../test/harness';
import { branch, renderPanel } from './harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/api')>();
  return { ...actual, api };
});

import Regions from '../Regions';

const south: Region = { id: 'reg_south', name: 'Bengaluru South', branchIds: ['br_kor'], staffCount: 1 };
const north: Region = { id: 'reg_north', name: 'Bengaluru North', branchIds: [], staffCount: 0 };

const koramangala = branch({ regionId: 'reg_south' });
const indiranagar = branch({ id: 'br_ind', name: 'Indiranagar Reef', regionId: null });
const whitefield = branch({ id: 'br_wf', name: 'Whitefield Shoal', state: 'archived', regionId: null });

const conflict = (message: string) => new ApiError(409, { error: { code: 'CONFLICT', message, requestId: 'req_c' } });

type Call = { method?: string; body?: unknown };
function respond({
  regions = [south, north],
  branches = [koramangala, indiranagar, whitefield],
  write,
}: { regions?: Region[]; branches?: BranchDetail[]; write?: (path: string, options: Call) => Promise<unknown> } = {}) {
  api.mockImplementation((path: string, options?: Call) => {
    if (!options?.method && path === '/admin/settings/regions') return Promise.resolve({ items: regions });
    if (!options?.method && path === '/admin/settings/branches') return Promise.resolve({ items: branches });
    if (options?.method && write) return write(path, options);
    return Promise.reject(new Error(`unexpected ${options?.method ?? 'GET'} ${path}`));
  });
}

const writes = () => api.mock.calls.filter(([, options]) => (options as Call | undefined)?.method);

beforeEach(() => {
  api.mockReset();
});

describe('Regions: states', () => {
  it('tells a role without settings access that regions are the owner’s, and reads nothing', () => {
    renderPanel(<Regions canManage={false} />);
    expect(screen.getByText('Not available to your role')).toBeInTheDocument();
    expect(screen.getByText('Only the gym owner can set up regions.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows neither an empty list nor an error while loading', async () => {
    let resolve: (value: { items: Region[] }) => void = () => undefined;
    api.mockImplementation((path: string) =>
      path === '/admin/settings/regions' ? new Promise((r) => (resolve = r)) : Promise.resolve({ items: [koramangala] }),
    );
    renderPanel(<Regions canManage />);
    await waitFor(() => expect(api).toHaveBeenCalledWith('/admin/settings/regions'));
    expect(screen.queryByText('No regions yet')).not.toBeInTheDocument();
    expect(screen.queryByText('Your regions could not be read')).not.toBeInTheDocument();
    resolve({ items: [south] });
    expect(await screen.findByRole('table', { name: 'Regions' })).toBeInTheDocument();
  });

  it('says the regions could not be read, and recovers on retry', async () => {
    api.mockImplementation((path: string) =>
      path === '/admin/settings/regions'
        ? refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'Region store unavailable.', requestId: 'req_r' } }))
        : Promise.resolve({ items: [koramangala] }),
    );
    renderPanel(<Regions canManage />);
    expect(await screen.findByText('Your regions could not be read')).toBeInTheDocument();
    expect(screen.getByText('Region store unavailable.')).toBeInTheDocument();
    expect(screen.getByText('Ref req_r')).toBeInTheDocument();

    respond();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table', { name: 'Regions' })).toBeInTheDocument();
  });

  it('explains regions when there are none, and still offers to add one', async () => {
    respond({ regions: [] });
    renderPanel(<Regions canManage />);
    expect(await screen.findByText('No regions yet')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'New region' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('lists each region with its branches and the staff placed in it', async () => {
    respond();
    renderPanel(<Regions canManage />);
    const table = await screen.findByRole('table', { name: 'Regions' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(within(rows[1]!).getByText('Bengaluru South')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('1 branch')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Koramangala Depot')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('1 person')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('No branches')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Nobody')).toBeInTheDocument();
  });
});

describe('Regions: changes', () => {
  it('adds a region and says so', async () => {
    const user = userEvent.setup();
    respond({ write: async () => ({ id: 'reg_east', name: 'Bengaluru East', branchIds: [], staffCount: 0 }) });
    renderPanel(<Regions canManage />);
    const field = await screen.findByRole('textbox', { name: 'New region' });
    expect(screen.getByRole('button', { name: 'Add region' })).toBeDisabled();
    await user.type(field, '  Bengaluru East ');
    await user.click(screen.getByRole('button', { name: 'Add region' }));
    expect(await screen.findByText('Bengaluru East added.')).toBeInTheDocument();
    expect(writes()).toEqual([['/admin/settings/regions', { method: 'POST', body: { name: 'Bengaluru East' } }]]);
    expect(field).toHaveValue('');
  });

  it('shows a duplicate name refusal beside the field and keeps what was typed', async () => {
    const user = userEvent.setup();
    respond({ write: () => refuse(conflict('Another region already has that name.')) });
    renderPanel(<Regions canManage />);
    const field = await screen.findByRole('textbox', { name: 'New region' });
    await user.type(field, 'bengaluru south');
    await user.click(screen.getByRole('button', { name: 'Add region' }));
    expect(await screen.findByText('Another region already has that name.')).toBeInTheDocument();
    expect(field).toHaveValue('bengaluru south');
  });

  it('renames a region in place, and shows a refused rename', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    respond({
      write: async (_path, options) => {
        attempt += 1;
        if (attempt === 1) return refuse(conflict('Another region already has that name.'));
        return { ...south, name: (options.body as { name: string }).name };
      },
    });
    renderPanel(<Regions canManage />);
    await user.click(await screen.findByRole('button', { name: 'Rename Bengaluru South' }));
    const field = screen.getByRole('textbox', { name: 'Name for Bengaluru South' });
    expect(field).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Save name' })).toBeDisabled();
    await user.clear(field);
    await user.type(field, 'Bengaluru North');
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByText('Another region already has that name.')).toBeInTheDocument();

    await user.clear(field);
    await user.type(field, 'South Bengaluru');
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByText('Renamed to South Bengaluru.')).toBeInTheDocument();
    expect(writes().at(-1)).toEqual(['/admin/settings/regions/reg_south', { method: 'PATCH', body: { name: 'South Bengaluru' } }]);
    expect(screen.queryByRole('textbox', { name: /Name for/ })).not.toBeInTheDocument();
  });

  it('confirms a delete and shows the server’s refusal when it would strand someone', async () => {
    const user = userEvent.setup();
    respond({ write: () => refuse(conflict('1 staff member reaches branches only through this region and would be left with none. Change their regions first.')) });
    renderPanel(<Regions canManage />);
    await user.click(await screen.findByRole('button', { name: 'Delete Bengaluru South' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete Bengaluru South?' });
    expect(writes()).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Delete region' }));
    expect(await within(dialog).findByText(/would be left with none/)).toBeInTheDocument();
    expect(writes()).toEqual([['/admin/settings/regions/reg_south', { method: 'DELETE' }]]);
    // Nothing was deleted: the region is still listed behind the dialog.
    expect(screen.getByRole('table', { name: 'Regions' })).toHaveTextContent('Bengaluru South');
  });

  it('deletes a region nobody depends on', async () => {
    const user = userEvent.setup();
    respond({ write: async () => ({ deleted: true }) });
    renderPanel(<Regions canManage />);
    await user.click(await screen.findByRole('button', { name: 'Delete Bengaluru North' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete region' }));
    expect(await screen.findByText('Bengaluru North deleted.')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(writes()).toEqual([['/admin/settings/regions/reg_north', { method: 'DELETE' }]]);
  });
});

describe('Regions: branches', () => {
  it('lists open branches only, each with its region', async () => {
    respond();
    renderPanel(<Regions canManage />);
    expect(await screen.findByRole('combobox', { name: 'Region for Koramangala Depot' })).toHaveValue('reg_south');
    expect(screen.getByRole('combobox', { name: 'Region for Indiranagar Reef' })).toHaveValue('');
    expect(screen.queryByRole('combobox', { name: 'Region for Whitefield Shoal' })).not.toBeInTheDocument();
  });

  it('moves a branch into a region, and takes one out', async () => {
    const user = userEvent.setup();
    respond({ write: async (path, options) => ({ branchId: path.split('/')[4], regionId: (options.body as { regionId: string | null }).regionId }) });
    renderPanel(<Regions canManage />);
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Region for Indiranagar Reef' }), 'reg_north');
    expect(await screen.findByText('Indiranagar Reef is now in Bengaluru North.')).toBeInTheDocument();
    expect(writes().at(-1)).toEqual(['/admin/settings/branches/br_ind/region', { method: 'PUT', body: { regionId: 'reg_north' } }]);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Region for Koramangala Depot' }), '');
    expect(await screen.findByText('Koramangala Depot has no region now.')).toBeInTheDocument();
    expect(writes().at(-1)).toEqual(['/admin/settings/branches/br_kor/region', { method: 'PUT', body: { regionId: null } }]);
  });

  it('shows the refusal when moving a branch would leave a manager with none', async () => {
    const user = userEvent.setup();
    respond({ write: () => refuse(conflict('1 staff member reaches branches only through this region and would be left with none. Change their regions first.')) });
    renderPanel(<Regions canManage />);
    const select = await screen.findByRole('combobox', { name: 'Region for Koramangala Depot' });
    await user.selectOptions(select, '');
    expect(await screen.findByRole('alert')).toHaveTextContent('would be left with none');
    // The branch stays where the server has it.
    expect(select).toHaveValue('reg_south');
  });

  it('says so when there are no open branches', async () => {
    respond({ branches: [whitefield] });
    renderPanel(<Regions canManage />);
    expect(await screen.findByText('No open branches yet. Add one under Locations first.')).toBeInTheDocument();
  });
});
