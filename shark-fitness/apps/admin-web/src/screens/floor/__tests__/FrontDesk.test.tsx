import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api';
import { refuse, renderScreen, signInAs } from '../../../test/harness';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/api')>();
  return { ...actual, api };
});

import { FrontDeskPanel, MyShiftCard } from '../FrontDesk';

const entry = (overrides: Record<string, unknown> = {}) => ({
  id: 'sce_1',
  staffId: 'stf_me',
  staffName: 'Test Person',
  branchId: 'br_kor',
  branchName: 'Koramangala',
  clockInAt: '2026-12-14T03:30:00.000Z',
  clockOutAt: null,
  source: 'self',
  shiftId: 'shf_1',
  note: null,
  minutes: 42,
  corrected: false,
  late: null,
  ...overrides,
});
const shift = { id: 'shf_1', branchId: 'br_kor', startsAt: '2026-12-14T03:30:00.000Z', endsAt: '2026-12-14T11:30:00.000Z', role: 'reception', state: 'planned' };
const mine = (overrides: Record<string, unknown> = {}) => ({ isStaff: true, open: null, today: [], shift, branchIds: ['br_kor'], ...overrides });

const settings = (guests = { waiverRequired: false, idCheckRequired: false }) => ({
  guests,
  staffClock: { lateAfterMinutes: null, geofence: { enabled: false, radiusMeters: 0 } },
  source: { guests: 'default', staffClock: 'default' },
});
const host = { memberId: 'mbr_host', memberNo: 'SF-1001', name: 'Aman Mehra' };
const visit = {
  id: 'gvi_1',
  branchId: 'br_kor',
  hostMemberId: 'mbr_host',
  hostName: 'Aman Mehra',
  hostMemberNo: 'SF-1001',
  guestName: 'Kiran Rao',
  guestPhoneLast4: null,
  visitOn: '2026-12-14',
  checkInId: 'chk_1',
  waiverRecorded: false,
  idChecked: false,
  staffName: 'Test Person',
  createdAt: '2026-12-14T05:00:00.000Z',
};

const refused = (code: string) => new ApiError(412, { error: { code: 'PRECONDITION_FAILED', message: 'Refused.', requestId: 'req_1', details: { code } } } as never);

let calls: Array<{ path: string; method?: string; body?: unknown; idempotencyKey?: string }> = [];

function serve(overrides: Record<string, (body?: unknown) => unknown> = {}) {
  api.mockImplementation((path: string, options: { method?: string; body?: unknown; idempotencyKey?: string } = {}) => {
    calls.push({ path, ...options });
    const key = `${options.method ?? 'GET'} ${path.split('?')[0]}`;
    if (overrides[key]) return Promise.resolve().then(() => overrides[key]!(options.body));
    if (key === 'GET /admin/access/clock/me') return Promise.resolve(mine());
    if (key === 'GET /admin/access/settings') return Promise.resolve(settings());
    if (key === 'GET /admin/attendance/search') return Promise.resolve({ items: [host] });
    if (key === 'GET /admin/access/guests/allowance') return Promise.resolve({ allowance: { month: '2026-12', used: 1, allowed: 2 } });
    if (key === 'GET /admin/access/guests') return Promise.resolve({ visits: [] });
    if (key === 'POST /admin/access/guests') return Promise.resolve({ visit, allowance: { month: '2026-12', used: 2, allowed: 2 } });
    if (key === 'POST /admin/leads') return Promise.resolve({ id: 'led_1' });
    return Promise.reject(new Error(`unexpected ${key}`));
  });
}

const showCard = () => renderScreen('/', [{ path: '/', component: () => <MyShiftCard defaultBranchId="br_kor" /> }]);
const showPanel = () =>
  renderScreen('/', [
    { path: '/', component: () => <FrontDeskPanel defaultBranchId="br_kor" /> },
    { path: '/store', component: () => <p>Store register</p> },
  ]);

beforeEach(() => {
  api.mockReset();
  calls = [];
  serve();
  signInAs('reception');
});

describe('My shift card', () => {
  it('shows nothing when the gym lacks the access module, and asks the server nothing', async () => {
    signInAs('reception', { modules: ['core'] } as never);
    showCard();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('My shift')).not.toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('shows a loading state, then the rostered shift and a clock-in button', async () => {
    showCard();
    expect(screen.getByLabelText('Loading your shift…')).toBeInTheDocument();
    expect(await screen.findByText(/Your shift: 09:00 to 17:00/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clock in' })).toBeEnabled();
  });

  it('clocks in at the desk branch and then offers clock out', async () => {
    serve({ 'POST /admin/access/clock/in': () => mine({ open: entry({ late: true }) }) });
    showCard();
    await userEvent.click(await screen.findByRole('button', { name: 'Clock in' }));
    expect(await screen.findByText(/Clocked in at Koramangala since 09:00/)).toBeInTheDocument();
    expect(screen.getByText('Late by your gym’s rule')).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/admin/access/clock/in')?.body).toEqual({ branchId: 'br_kor' });
    expect(screen.getByRole('button', { name: 'Clock out' })).toBeInTheDocument();
  });

  it('says why a clock-in was refused and keeps the button', async () => {
    serve({
      'POST /admin/access/clock/in': () => {
        throw new ApiError(409, { error: { code: 'CONFLICT', message: 'You are clocked in at another branch.', requestId: 'req_2' } } as never);
      },
    });
    showCard();
    await userEvent.click(await screen.findByRole('button', { name: 'Clock in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You are clocked in at another branch.');
    expect(screen.getByRole('button', { name: 'Clock in' })).toBeInTheDocument();
  });

  it('shows an error with a retry, and an account with no staff record', async () => {
    serve({ 'GET /admin/access/clock/me': () => refuse(new Error('down')) });
    const first = showCard();
    expect(await screen.findByText('Could not read your clock. Nothing has changed.')).toBeInTheDocument();
    first.unmount();

    serve({ 'GET /admin/access/clock/me': () => mine({ isStaff: false }) });
    showCard();
    expect(await screen.findByText('This account has no staff record, so it cannot clock in.')).toBeInTheDocument();
  });
});

describe('Front desk panel', () => {
  it('shows nothing to a role without any desk permission', async () => {
    signInAs('trainer');
    showPanel();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Front desk')).not.toBeInTheDocument();
  });

  it('offers only what the plan includes: no guests, walk-ins or sale without their modules', async () => {
    signInAs('reception', { modules: ['core'] } as never);
    showPanel();
    expect(await screen.findByText('Front desk')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Guest' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add visitor with a plan' })).toBeInTheDocument();
  });

  it('admits a guest with a host, once, with an idempotency key, and lists them', async () => {
    let admitted = false;
    serve({
      'POST /admin/access/guests': () => {
        admitted = true;
        return { visit, allowance: { month: '2026-12', used: 2, allowed: 2 } };
      },
      'GET /admin/access/guests': () => ({ visits: admitted ? [visit] : [] }),
    });
    showPanel();
    await userEvent.type(await screen.findByLabelText('Find the host member'), 'Aman');
    await userEvent.click(await screen.findByRole('button', { name: 'Choose Aman Mehra' }));
    expect(await screen.findByText('Guest passes used this month: 1 of 2.')).toBeInTheDocument();
    const admit = screen.getByRole('button', { name: 'Admit guest' });
    expect(admit).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Guest’s full name'), 'Kiran Rao');
    await userEvent.click(admit);
    expect(await screen.findByRole('status')).toHaveTextContent('Kiran Rao is in with Aman Mehra.');
    const post = calls.find((c) => c.method === 'POST' && c.path === '/admin/access/guests')!;
    expect(post.body).toEqual({ hostMemberId: 'mbr_host', branchId: 'br_kor', guestName: 'Kiran Rao' });
    expect(post.idempotencyKey).toMatch(/guest/);
    expect(await screen.findByText(/Kiran Rao with Aman Mehra at 10:30/)).toBeInTheDocument();
  });

  it('names the refusal in plain words', async () => {
    serve({ 'POST /admin/access/guests': () => Promise.reject(refused('GUEST_ALLOWANCE_USED')) });
    showPanel();
    await userEvent.type(await screen.findByLabelText('Find the host member'), 'Aman');
    await userEvent.click(await screen.findByRole('button', { name: 'Choose Aman Mehra' }));
    await userEvent.type(screen.getByLabelText('Guest’s full name'), 'Kiran Rao');
    await userEvent.click(screen.getByRole('button', { name: 'Admit guest' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not admitted: the host has used all guest passes for this month.');
  });

  it('asks for the waiver and ID only when the gym requires them', async () => {
    serve({ 'GET /admin/access/settings': () => settings({ waiverRequired: true, idCheckRequired: true }) });
    showPanel();
    await userEvent.type(await screen.findByLabelText('Find the host member'), 'Aman');
    await userEvent.click(await screen.findByRole('button', { name: 'Choose Aman Mehra' }));
    await userEvent.type(screen.getByLabelText('Guest’s full name'), 'Kiran Rao');
    const admit = screen.getByRole('button', { name: 'Admit guest' });
    expect(admit).toBeDisabled();
    await userEvent.click(await screen.findByRole('checkbox', { name: /The guest signed the waiver/ }));
    expect(admit).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: /I checked the guest’s ID/ }));
    await waitFor(() => expect(admit).toBeEnabled());
    await userEvent.click(admit);
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path === '/admin/access/guests')?.body).toMatchObject({ waiverRecorded: true, idChecked: true }),
    );
  });

  it('saves a walk-in as a lead with source walk_in', async () => {
    showPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Walk-in lead' }));
    await userEvent.type(screen.getByLabelText('Full name'), 'Neha Singh');
    await userEvent.type(screen.getByLabelText('Phone'), '+91 98450 12345');
    await userEvent.click(screen.getByRole('button', { name: 'Save lead' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved Neha Singh as a walk-in lead.');
    expect(calls.find((c) => c.path === '/admin/leads')?.body).toEqual({ name: 'Neha Singh', phone: '+91 98450 12345', source: 'walk_in', branchId: 'br_kor' });
  });

  it('opens the store register for a quick sale', async () => {
    const shown = showPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Quick sale' }));
    await userEvent.click(screen.getByRole('button', { name: 'Open the register' }));
    expect(await screen.findByText('Store register')).toBeInTheDocument();
    expect(shown.router.state.location.search).toMatchObject({ tab: 'register' });
  });
});
