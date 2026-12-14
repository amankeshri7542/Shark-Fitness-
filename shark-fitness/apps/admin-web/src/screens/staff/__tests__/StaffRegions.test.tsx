import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Region } from '@shark/contracts';
import { ApiError } from '../../../lib/api';
import { refuse, renderScreen, signInAs } from '../../../test/harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/api')>();
  return { ...actual, api };
});

import { StaffRegions } from '../StaffRegions';

const south: Region = { id: 'reg_south', name: 'Bengaluru South', branchIds: ['br_kor'], staffCount: 1 };
const north: Region = { id: 'reg_north', name: 'Bengaluru North', branchIds: [], staffCount: 0 };

type Call = { method?: string; body?: unknown };
function respond(regions: Region[] | Promise<never>, write?: (path: string, options: Call) => Promise<unknown>) {
  api.mockImplementation((path: string, options?: Call) => {
    if (!options?.method && path === '/admin/settings/regions') return Array.isArray(regions) ? Promise.resolve({ items: regions }) : regions;
    if (options?.method && write) return write(path, options);
    return Promise.reject(new Error(`unexpected ${path}`));
  });
}

const onSaved = vi.fn();

function show(regionIds: string[] | undefined = ['reg_south'], online = true) {
  return renderScreen('/staff/stf_meera', [
    {
      path: '/staff/$staffId',
      component: () => (
        <>
          <h1>Meera Iyer</h1>
          <StaffRegions staffId="stf_meera" regionIds={regionIds} online={online} onSaved={onSaved} />
        </>
      ),
    },
    { path: '/settings', component: () => <p>Settings screen</p>, validateSearch: (s) => ({ tab: typeof s.tab === 'string' ? s.tab : 'business' }) },
  ]);
}

beforeEach(() => {
  api.mockReset();
  onSaved.mockReset();
  signInAs('owner');
});

describe('StaffRegions', () => {
  it('is not there at all for anyone but the owner, and reads nothing', async () => {
    for (const role of ['regional_manager', 'branch_manager', 'reception'] as const) {
      signInAs(role);
      const view = show();
      expect(await screen.findByRole('heading', { name: 'Meera Iyer' })).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Regions' })).not.toBeInTheDocument();
      view.unmount();
    }
    expect(api).not.toHaveBeenCalled();
  });

  it('says it is loading, then shows the regions with the current ones chosen', async () => {
    let resolve: (value: { items: Region[] }) => void = () => undefined;
    api.mockImplementation(() => new Promise((r) => (resolve = r)));
    show();
    const panel = await screen.findByRole('region', { name: 'Regions' });
    expect(within(panel).getByText('Loading regions…')).toBeInTheDocument();
    resolve({ items: [south, north] });
    expect(await within(panel).findByRole('button', { name: 'Bengaluru South' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('button', { name: 'Bengaluru North' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(panel).getByText('Their branches follow 1 region.')).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Save regions' })).toBeDisabled();
  });

  it('says the regions could not be read, and recovers on retry', async () => {
    respond(refuse(new ApiError(500, { error: { code: 'INTERNAL', message: 'Region store unavailable.', requestId: 'r' } })));
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('Region store unavailable.');
    respond([south]);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Bengaluru South' })).toBeInTheDocument();
  });

  it('points to Settings when the gym has no regions yet', async () => {
    respond([]);
    show([]);
    expect(await screen.findByText('This gym has no regions yet.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Set up regions' })).toHaveAttribute('href', '/settings?tab=regions');
  });

  it('saves the chosen regions and says their branches now follow them', async () => {
    const user = userEvent.setup();
    respond([south, north], async () => ({ staffId: 'stf_meera', regionIds: ['reg_south', 'reg_north'], branchIds: ['br_kor', 'br_hsr'] }));
    show();
    await user.click(await screen.findByRole('button', { name: 'Bengaluru North' }));
    await user.click(screen.getByRole('button', { name: 'Save regions' }));
    expect(await screen.findByText('Regions saved. Their branches now follow them.')).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith('/admin/settings/staff/stf_meera/regions', { method: 'PUT', body: { regionIds: ['reg_south', 'reg_north'] } });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('clears every region to go back to branch-by-branch reach', async () => {
    const user = userEvent.setup();
    respond([south], async () => ({ staffId: 'stf_meera', regionIds: [], branchIds: ['br_kor'] }));
    show();
    await user.click(await screen.findByRole('button', { name: 'Bengaluru South' }));
    await user.click(screen.getByRole('button', { name: 'Save regions' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith('/admin/settings/staff/stf_meera/regions', { method: 'PUT', body: { regionIds: [] } }));
  });

  it('shows the refusal for a region with no open branches (422)', async () => {
    const user = userEvent.setup();
    respond([south, north], () =>
      refuse(new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Those regions have no open branches yet. Add a branch to a region first.', requestId: 'r' } })),
    );
    show([]);
    await user.click(await screen.findByRole('button', { name: 'Bengaluru North' }));
    await user.click(screen.getByRole('button', { name: 'Save regions' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Those regions have no open branches yet.');
    expect(onSaved).not.toHaveBeenCalled();
    // The choice is kept so it can be changed and saved again.
    expect(screen.getByRole('button', { name: 'Bengaluru North' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps the regions read-only while offline', async () => {
    respond([south]);
    show(['reg_south'], false);
    expect(await screen.findByRole('button', { name: 'Bengaluru South' })).toBeDisabled();
  });
});
