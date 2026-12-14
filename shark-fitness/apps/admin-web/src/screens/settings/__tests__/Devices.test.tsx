import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api';
import { refuse, signInAs } from '../../../test/harness';
import { renderPanel } from './harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/api')>();
  return { ...actual, api };
});

import Devices from '../Devices';

const device = (overrides: Record<string, unknown> = {}) => ({
  id: 'dev_1',
  branchId: 'br_kor',
  branchName: 'Koramangala',
  vendor: 'mock_essl',
  name: 'Front turnstile',
  state: 'active',
  keyHint: 'ab12',
  keyRotatedAt: '2026-12-14T04:30:00.000Z',
  lastSeenAt: null,
  lastSync: null,
  enrolled: 1,
  createdAt: '2026-12-14T04:30:00.000Z',
  ...overrides,
});

const detail = (overrides: Record<string, unknown> = {}) => ({
  device: device(),
  enrollments: [
    { id: 'den_1', memberId: 'mbr_aman', memberNo: 'SF-1001', memberName: 'Aman Mehra', deviceUserId: '1001', state: 'enrolled', lastPushedAt: null },
    { id: 'den_2', memberId: 'mbr_old', memberNo: 'SF-1002', memberName: 'Old Member', deviceUserId: '1002', state: 'removed', lastPushedAt: null },
  ],
  punches: [
    {
      id: 'dpn_1',
      deviceUserId: '1001',
      memberId: 'mbr_aman',
      memberName: 'Aman Mehra',
      punchedAt: '2026-12-14T05:00:00.000Z',
      receivedAt: '2026-12-14T05:00:01.000Z',
      outcome: 'admitted',
      decision: 'granted',
      checkInId: 'chk_1',
    },
    {
      id: 'dpn_2',
      deviceUserId: '7777',
      memberId: null,
      memberName: null,
      punchedAt: '2026-12-14T05:10:00.000Z',
      receivedAt: '2026-12-14T05:10:01.000Z',
      outcome: 'unknown_user',
      decision: null,
      checkInId: null,
    },
  ],
  ...overrides,
});

type Call = { path: string; method?: string; body?: unknown };
let calls: Call[] = [];

function serve(overrides: Record<string, (body?: unknown) => unknown> = {}) {
  api.mockImplementation((path: string, options: { method?: string; body?: unknown } = {}) => {
    calls.push({ path, ...options });
    const key = `${options.method ?? 'GET'} ${path.split('?')[0]}`;
    if (overrides[key]) return Promise.resolve().then(() => overrides[key]!(options.body));
    if (key === 'GET /admin/access/devices') return Promise.resolve({ devices: [device()] });
    if (key === 'GET /admin/access/devices/dev_1') return Promise.resolve(detail());
    if (key === 'GET /admin/attendance/search') return Promise.resolve({ items: [{ memberId: 'mbr_new', memberNo: 'SF-2001', name: 'Neha Singh' }] });
    return Promise.reject(new Error(`unexpected ${key}`));
  });
}

beforeEach(() => {
  api.mockReset();
  calls = [];
  serve();
  signInAs('owner');
});

describe('Settings → devices', () => {
  it('renders nothing and asks nothing without settings permission', () => {
    renderPanel(<Devices canManage={false} />);
    expect(screen.queryByText('Door and biometric devices')).not.toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('says plainly that these are mock devices, then lists them', async () => {
    renderPanel(<Devices canManage />);
    expect(screen.getByText(/Test devices only/)).toBeInTheDocument();
    expect(screen.getByLabelText('Loading devices…')).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'Door and biometric devices' });
    expect(within(table).getByText('Front turnstile')).toBeInTheDocument();
    expect(within(table).getByText('Mock eSSL-style')).toBeInTheDocument();
    expect(within(table).getByText('Never')).toBeInTheDocument();
  });

  it('shows the empty state with the add form', async () => {
    serve({ 'GET /admin/access/devices': () => ({ devices: [] }) });
    renderPanel(<Devices canManage />);
    expect(await screen.findByText('No devices yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add device' })).toBeDisabled();
  });

  it('adds a mock device and shows its key once', async () => {
    serve({ 'POST /admin/access/devices': () => ({ device: device({ id: 'dev_2', name: 'Side door' }), key: 'sfd_secret_key_value' }) });
    renderPanel(<Devices canManage />);
    await screen.findByRole('table');
    await userEvent.type(screen.getByLabelText('Device name'), 'Side door');
    await userEvent.selectOptions(screen.getByLabelText('Kind of mock'), 'mock_zkteco');
    await userEvent.click(screen.getByRole('button', { name: 'Add device' }));
    expect(await screen.findByTestId('device-key')).toHaveTextContent('sfd_secret_key_value');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'Side door', vendor: 'mock_zkteco', branchId: 'br_kor' });
    await userEvent.click(screen.getByRole('button', { name: 'I have copied it' }));
    await waitFor(() => expect(screen.queryByTestId('device-key')).not.toBeInTheDocument());
  });

  it('opens a device: enrolments, punches, sync, enrol and remove', async () => {
    serve({
      'POST /admin/access/devices/dev_1/sync': () =>
        detail({ device: device({ lastSync: { at: '2026-12-14T06:00:00.000Z', pushed: 1, removed: 0, unchanged: 0, failed: 0, error: null } }) }),
      'POST /admin/access/devices/dev_1/enrollments': () => ({ enrollment: { deviceUserId: '1003' } }),
      'DELETE /admin/access/devices/dev_1/enrollments/mbr_aman': () => ({ enrollment: {} }),
    });
    renderPanel(<Devices canManage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open Front turnstile' }));
    expect(await screen.findByText(/Aman Mehra · SF-1001 · #1001/)).toBeInTheDocument();
    expect(screen.queryByText(/Old Member/)).not.toBeInTheDocument();
    expect(screen.getByText('Unknown user number')).toBeInTheDocument();
    expect(screen.getByText(/Key ending ab12/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Synced: 1 added, 0 removed, 0 unchanged, 0 failed.');

    await userEvent.type(screen.getByLabelText('Enrol a member'), 'Neha');
    await userEvent.click(await screen.findByRole('button', { name: 'Enrol Neha Singh' }));
    expect(await screen.findByText('Enrolled with user number 1003.')).toBeInTheDocument();
    expect(calls.find((c) => c.path.endsWith('/enrollments') && c.method === 'POST')?.body).toEqual({ memberId: 'mbr_new' });

    await userEvent.click(screen.getByRole('button', { name: 'Remove Aman Mehra' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
  });

  it('says when the device did not answer a sync, and shows a refused enrolment', async () => {
    serve({
      'POST /admin/access/devices/dev_1/sync': () =>
        detail({ device: device({ lastSync: { at: '2026-12-14T06:00:00.000Z', pushed: 0, removed: 0, unchanged: 0, failed: 0, error: 'unreachable' } }) }),
      'POST /admin/access/devices/dev_1/enrollments': () =>
        refuse(new ApiError(409, { error: { code: 'CONFLICT', message: 'That user number is taken on this device.', requestId: 'req_1' } } as never)),
    });
    renderPanel(<Devices canManage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open Front turnstile' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Sync now' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The device did not answer. Nothing on it changed.');
    await userEvent.type(screen.getByLabelText('Enrol a member'), 'Neha');
    await userEvent.click(await screen.findByRole('button', { name: 'Enrol Neha Singh' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('That user number is taken on this device.'));
  });

  it('rotates the key and shows the new one once; turns the device off', async () => {
    serve({
      'POST /admin/access/devices/dev_1/rotate-key': () => ({ device: device({ keyHint: 'zz99' }), key: 'sfd_rotated' }),
      'PATCH /admin/access/devices/dev_1': () => ({ device: device({ state: 'disabled' }) }),
    });
    renderPanel(<Devices canManage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open Front turnstile' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Rotate key' }));
    expect(await screen.findByTestId('device-key')).toHaveTextContent('sfd_rotated');
    await userEvent.click(screen.getByRole('button', { name: 'I have copied it' }));
    await userEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ state: 'disabled' }));
  });

  it('shows an error with a retry, and the plan line when access is not included', async () => {
    serve({ 'GET /admin/access/devices': () => refuse(new Error('down')) });
    const first = renderPanel(<Devices canManage />);
    expect(await screen.findByText('Could not load devices')).toBeInTheDocument();
    first.unmount();

    serve({
      'GET /admin/access/devices': () =>
        refuse(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not in plan.', requestId: 'req_2', details: { module: 'access' } } } as never)),
    });
    renderPanel(<Devices canManage />);
    expect(await screen.findByText('Not included in your plan')).toBeInTheDocument();
  });
});
