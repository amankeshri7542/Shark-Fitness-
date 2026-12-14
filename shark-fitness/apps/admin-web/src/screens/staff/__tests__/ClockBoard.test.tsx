import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api';
import { refuse, renderScreen, signInAs } from '../../../test/harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/api')>();
  return { ...actual, api };
});

import ClockBoard from '../ClockBoard';

const entry = (overrides: Record<string, unknown> = {}) => ({
  id: 'sce_1',
  staffId: 'stf_rhea',
  staffName: 'Rhea Kapoor',
  branchId: 'br_kor',
  branchName: 'Koramangala',
  clockInAt: '2026-12-14T03:30:00.000Z',
  clockOutAt: '2026-12-14T11:30:00.000Z',
  source: 'self',
  shiftId: null,
  note: null,
  minutes: 480,
  corrected: false,
  late: null,
  ...overrides,
});
const shift = { id: 'shf_1', branchId: 'br_kor', startsAt: '2026-12-14T03:30:00.000Z', endsAt: '2026-12-14T11:30:00.000Z', role: 'reception', state: 'in_progress' };

const board = (overrides: Record<string, unknown> = {}) => ({
  at: '2026-12-14T06:00:00.000Z',
  rows: [
    { staffId: 'stf_rhea', staffName: 'Rhea Kapoor', role: 'reception', shift, entry: entry({ clockOutAt: null, late: true }), status: 'clocked_in' },
    { staffId: 'stf_rehan', staffName: 'Rehan Shaikh', role: 'trainer', shift, entry: null, status: 'not_clocked_in' },
  ],
  recent: [entry()],
  ...overrides,
});

const show = () => renderScreen('/staff', [{ path: '/staff', component: ClockBoard }]);

beforeEach(() => {
  api.mockReset();
  signInAs('branch_manager');
});

describe('Staff → clock', () => {
  it('is not available to reception, and asks the server nothing', async () => {
    signInAs('reception');
    show();
    expect(await screen.findByText('Managers see who is on shift and correct clock entries.')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows a loading state, then rostered shifts beside clock-ins', async () => {
    api.mockResolvedValue(board());
    show();
    expect(await screen.findByLabelText('Loading the clock…')).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'Who is on shift' });
    expect(within(table).getByText('Clocked in')).toBeInTheDocument();
    expect(within(table).getByText('Late')).toBeInTheDocument();
    expect(within(table).getByText('Not clocked in')).toBeInTheDocument();
    expect(within(table).getAllByText('09:00 to 17:00')).toHaveLength(2);
    expect(within(table).getByText('Since 09:00')).toBeInTheDocument();
  });

  it('shows the empty states', async () => {
    api.mockResolvedValue(board({ rows: [], recent: [] }));
    show();
    expect(await screen.findByText('Nobody is rostered or clocked in right now.')).toBeInTheDocument();
    expect(screen.getByText('No clock entries in the last two days.')).toBeInTheDocument();
  });

  it('corrects an entry on the branch clock with a reason', async () => {
    api.mockImplementation((_path: string, options?: { method?: string }) =>
      Promise.resolve(options?.method === 'PATCH' ? { entry: entry({ corrected: true }) } : board()),
    );
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Correct Rhea Kapoor' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Clock-in time')).toHaveValue('2026-12-14T09:00');
    const save = within(dialog).getByRole('button', { name: 'Save correction' });
    expect(save).toBeDisabled();
    await userEvent.clear(within(dialog).getByLabelText('Clock-out time'));
    await userEvent.type(within(dialog).getByLabelText('Clock-out time'), '2026-12-14T18:15');
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Forgot to clock out');
    await userEvent.click(save);
    expect(await screen.findByRole('status')).toHaveTextContent('Correction saved.');
    const patch = api.mock.calls.find(([, options]) => options?.method === 'PATCH')!;
    expect(patch[0]).toBe('/admin/access/clock/entries/sce_1');
    expect(patch[1].body).toEqual({ reason: 'Forgot to clock out', clockOutAt: '2026-12-14T12:45:00.000Z' });
  });

  it('keeps the dialog open with the server’s reason when a correction is refused', async () => {
    api.mockImplementation((_path: string, options?: { method?: string }) =>
      options?.method === 'PATCH'
        ? refuse(new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Clock-out must be after clock-in.', requestId: 'req_1' } } as never))
        : Promise.resolve(board()),
    );
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Correct Rhea Kapoor' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Wrong day');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save correction' }));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('Clock-out must be after clock-in.'));
  });

  it('shows an error with a retry, and the plan line when access is not included', async () => {
    api.mockReturnValueOnce(refuse(new Error('down')));
    const first = show();
    expect(await screen.findByText('Could not read the clock')).toBeInTheDocument();
    first.unmount();

    api.mockReturnValue(
      refuse(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not in plan.', requestId: 'req_2', details: { module: 'access' } } } as never)),
    );
    show();
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });
});
