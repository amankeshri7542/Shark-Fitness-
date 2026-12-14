import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { KioskResult, KioskSessionView } from '@shark/contracts';
import { ApiError, OfflineError } from '../../lib/api';

const kioskApi = vi.hoisted(() => vi.fn());
const network = vi.hoisted(() => ({ online: true }));
const idbStore = vi.hoisted(() => new Map<string, Record<string, unknown>>());

vi.mock('../../lib/kiosk', async (original) => ({ ...(await original<typeof import('../../lib/kiosk')>()), kioskApi }));
vi.mock('../../lib/realtime', () => ({ useOnline: () => network.online }));
vi.mock('idb', () => ({
  openDB: async () => ({
    getAllFromIndex: async (_store: string, _index: string, owner: string) => [...idbStore.values()].filter((e) => e.ownerKey === owner),
    getAll: async () => [...idbStore.values()],
    put: async (_store: string, entry: Record<string, unknown>) => {
      if (typeof entry.key === 'string') idbStore.set(entry.key, structuredClone(entry));
    },
    get: async () => undefined,
    delete: async (_store: string, key: string) => {
      idbStore.delete(key);
    },
    clear: async () => undefined,
  }),
}));

import KioskScreen, { KIOSK_RESET_MS, kioskTenantOf } from '../Kiosk';
import { stopDeskQueue } from '../../lib/desk-outbox';

const payload = btoa(JSON.stringify({ v: 1, sid: 'ses_k', tid: 'ten_shark', bid: 'br_kor', exp: 9_999_999_999 }))
  .replace(/=+$/, '')
  .replace(/\+/g, '-')
  .replace(/\//g, '_');
const TOKEN = `${payload}.signature`;
const PASS = `${'p'.repeat(40)}.sig`;

function session(overrides: Partial<KioskSessionView['settings']> = {}): KioskSessionView {
  return {
    branch: { id: 'br_kor', name: 'Koramangala Depot', timezone: 'Asia/Kolkata' },
    unlockedBy: 'Meera Manager',
    expiresAt: '2026-12-14T20:00:00.000Z',
    settings: { selfSearch: false, showRefusalReason: false, ...overrides },
    offline: { admitOnCachedPass: false, maxCaptureAgeHours: null },
  };
}
const result = (overrides: Partial<KioskResult> = {}): KioskResult => ({ outcome: 'admitted', firstName: 'Rohit', reason: null, message: null, ...overrides });

function respond(view: KioskSessionView | Error, routes: Record<string, (options?: { body?: unknown }) => Promise<unknown>> = {}) {
  kioskApi.mockImplementation((_token: string, path: string, options?: { body?: unknown }) => {
    if (path === '/session') {
      if (view instanceof Error) {
        const rejected = Promise.reject(view);
        rejected.catch(() => undefined);
        return rejected;
      }
      return Promise.resolve(view);
    }
    const route = routes[path.split('?')[0]!];
    return route ? route(options) : Promise.reject(new Error(`unexpected ${path}`));
  });
}

function renderKiosk() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <KioskScreen />
    </QueryClientProvider>,
  );
}

function unlockThisDevice(): void {
  localStorage.setItem('shark.kiosk', JSON.stringify({ token: TOKEN, branchId: 'br_kor', branchName: 'Koramangala Depot' }));
}

function setOnline(value: boolean): void {
  network.online = value;
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => value });
}

beforeEach(() => {
  kioskApi.mockReset();
  localStorage.clear();
  idbStore.clear();
  setOnline(true);
});

afterEach(() => {
  stopDeskQueue();
  vi.useRealTimers();
});

describe('the self-scan kiosk: states', () => {
  it('says a device that was never unlocked is not a kiosk', () => {
    renderKiosk();
    expect(screen.getByRole('heading', { name: 'This device is not a kiosk' })).toBeInTheDocument();
    expect(kioskApi).not.toHaveBeenCalled();
  });

  it('shows that it is getting ready while the session loads', () => {
    unlockThisDevice();
    kioskApi.mockReturnValue(new Promise(() => undefined));
    renderKiosk();
    expect(screen.getByText('Getting the kiosk ready…')).toBeInTheDocument();
  });

  it('locks, and forgets its credential, when the server says it is no longer a kiosk', async () => {
    unlockThisDevice();
    respond(new ApiError(401, { error: { code: 'UNAUTHENTICATED', message: 'This kiosk is locked.', requestId: 'r1' } }));
    renderKiosk();
    expect(await screen.findByRole('heading', { name: 'This kiosk is locked' })).toBeInTheDocument();
    expect(localStorage.getItem('shark.kiosk')).toBeNull();
  });

  it('says self check-in is not in the plan when access control is not licensed', async () => {
    unlockThisDevice();
    respond(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed', requestId: 'r1' } }));
    renderKiosk();
    expect(await screen.findByRole('heading', { name: 'Self check-in is not part of this gym’s plan' })).toBeInTheDocument();
  });

  it('offers a retry when the server cannot be reached and nothing was saved', async () => {
    unlockThisDevice();
    respond(new ApiError(500, { error: { code: 'INTERNAL', message: 'Down', requestId: 'r1' } }));
    renderKiosk();
    expect(await screen.findByRole('heading', { name: 'The kiosk could not reach the server' })).toBeInTheDocument();
    respond(session());
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Scan your pass' })).toBeInTheDocument();
  });

  it('reads the gym from its credential to key its queue', () => {
    expect(kioskTenantOf(TOKEN)).toBe('ten_shark');
    expect(kioskTenantOf('garbage')).toBe('unknown');
  });
});

describe('the self-scan kiosk: scanning', () => {
  it('checks a scanned pass with no tap (the scanner presses Enter) and welcomes the member by first name', async () => {
    unlockThisDevice();
    const scan = vi.fn(async () => result());
    respond(session(), { '/scan': scan });
    const user = userEvent.setup();
    renderKiosk();
    const box = await screen.findByLabelText('Pass code');
    expect(box).toHaveFocus();
    await user.type(box, `${PASS}{Enter}`);
    expect(await screen.findByRole('heading', { name: 'Welcome, Rohit' })).toBeInTheDocument();
    expect(kioskApi).toHaveBeenCalledWith(TOKEN, '/scan', { body: { token: PASS }, idempotencyKey: expect.stringMatching(/^kiosk-scan:/) });
    // Scan only by default: no name search.
    expect(screen.queryByRole('button', { name: 'No phone? Find your name' })).not.toBeInTheDocument();
  });

  it('asks a refused member to see the front desk, without the reason by default', async () => {
    unlockThisDevice();
    respond(session(), { '/scan': async () => result({ outcome: 'refused', firstName: null }) });
    const user = userEvent.setup();
    renderKiosk();
    await user.type(await screen.findByLabelText('Pass code'), `${PASS}{Enter}`);
    const card = await screen.findByRole('status', { name: '' });
    expect(within(card).getByRole('heading', { name: 'Please see the front desk' })).toBeInTheDocument();
    expect(card.querySelector('p')).toBeNull();
  });

  it('shows the reason when the owner chose to', async () => {
    unlockThisDevice();
    respond(session({ showRefusalReason: true }), {
      '/scan': async () => result({ outcome: 'refused', firstName: null, reason: 'denied_membership_inactive', message: 'Your membership is not active.' }),
    });
    const user = userEvent.setup();
    renderKiosk();
    await user.type(await screen.findByLabelText('Pass code'), `${PASS}{Enter}`);
    expect(await screen.findByRole('heading', { name: 'Please see the front desk' })).toBeInTheDocument();
    expect(screen.getByText('membership inactive')).toBeInTheDocument();
  });

  it('clears the result by itself, ready for the next member', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    unlockThisDevice();
    respond(session(), { '/scan': async () => result() });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderKiosk();
    await user.type(await screen.findByLabelText('Pass code'), `${PASS}{Enter}`);
    expect(await screen.findByRole('heading', { name: 'Welcome, Rohit' })).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(KIOSK_RESET_MS + 10);
    });
    expect(screen.queryByRole('heading', { name: 'Welcome, Rohit' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Pass code')).toHaveValue('');
  });

  it('offline: records the scan, never says come in, and shows it waiting', async () => {
    unlockThisDevice();
    respond(session(), {});
    const user = userEvent.setup();
    const view = renderKiosk();
    await screen.findByLabelText('Pass code');
    setOnline(false);
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <KioskScreen />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/Offline: passes are recorded/)).toBeInTheDocument();
    await user.type(await screen.findByLabelText('Pass code'), `${PASS}{Enter}`);
    expect(await screen.findByRole('heading', { name: 'Recorded. Please see the front desk to be let in.' })).toBeInTheDocument();
    expect(kioskApi.mock.calls.some(([, path]) => path === '/scan')).toBe(false);
    expect(await screen.findByText('1 attempt waiting to be checked')).toBeInTheDocument();
    expect([...idbStore.values()][0]).toMatchObject({ ownerKey: 'ten_shark:kiosk:br_kor', status: 'queued', capture: { kind: 'scan', admittedOffline: false } });
  });

  it('syncs what it recorded offline to /sync with the attempt’s own key', async () => {
    idbStore.set('ten_shark:kiosk:br_kor:desk-1', {
      key: 'ten_shark:kiosk:br_kor:desk-1',
      ownerKey: 'ten_shark:kiosk:br_kor',
      clientId: 'desk-1',
      capture: { kind: 'scan', token: PASS, branchId: 'br_kor', capturedAt: '2026-12-14T09:00:00.000Z', admittedOffline: false },
      label: null,
      createdAt: 1,
      attempts: 0,
      status: 'queued',
      memberName: null,
      reason: null,
      lastError: null,
    });
    unlockThisDevice();
    const sync = vi.fn(async () => result());
    respond(session(), { '/sync': sync });
    renderKiosk();
    await vi.waitFor(() =>
      expect(kioskApi).toHaveBeenCalledWith(TOKEN, '/sync', {
        body: { kind: 'scan', token: PASS, capturedAt: '2026-12-14T09:00:00.000Z', admittedOffline: false },
        idempotencyKey: 'desk-1',
      }),
    );
  });

  it('records a scan when the connection drops mid-request', async () => {
    unlockThisDevice();
    respond(session(), { '/scan': async () => Promise.reject(new OfflineError()) });
    setOnline(true);
    const user = userEvent.setup();
    renderKiosk();
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => false });
    await user.type(await screen.findByLabelText('Pass code'), `${PASS}{Enter}`);
    expect(await screen.findByRole('heading', { name: 'Recorded. Please see the front desk to be let in.' })).toBeInTheDocument();
  });
});

describe('the self-scan kiosk: finding your name', () => {
  it('lets a member find their name and check in with one tap, when the gym allows it', async () => {
    unlockThisDevice();
    const checkIn = vi.fn(async () => result());
    respond(session({ selfSearch: true }), {
      '/search': async () => ({
        items: [
          { memberId: 'mbr_rohit', label: 'Rohit B. · ••188', insideNow: false },
          { memberId: 'mbr_ravi', label: 'Ravi K. · ••201', insideNow: true },
        ],
      }),
      '/check-in': checkIn,
    });
    const user = userEvent.setup();
    renderKiosk();
    await user.click(await screen.findByRole('button', { name: 'No phone? Find your name' }));
    await user.type(screen.getByRole('textbox', { name: 'Your name or member number' }), 'Roh');
    const row = (await screen.findByText('Rohit B. · ••188')).closest('li')!;
    expect(within((await screen.findByText('Ravi K. · ••201')).closest('li')!).getByText('Already in')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'This is me' }));
    expect(await screen.findByRole('heading', { name: 'Welcome, Rohit' })).toBeInTheDocument();
    expect(kioskApi).toHaveBeenCalledWith(TOKEN, '/check-in', { body: { memberId: 'mbr_rohit' }, idempotencyKey: expect.stringMatching(/^kiosk-checkin:mbr_rohit:/) });
  });

  it('says nobody matches', async () => {
    unlockThisDevice();
    respond(session({ selfSearch: true }), { '/search': async () => ({ items: [] }) });
    const user = userEvent.setup();
    renderKiosk();
    await user.click(await screen.findByRole('button', { name: 'No phone? Find your name' }));
    await user.type(screen.getByRole('textbox', { name: 'Your name or member number' }), 'Zed');
    expect(await screen.findByText('Nobody matches. Please see the front desk.')).toBeInTheDocument();
  });
});

describe('the self-scan kiosk: leaving kiosk mode', () => {
  it('needs a manager or owner to sign in, and refuses other details', async () => {
    unlockThisDevice();
    const exit = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(401, { error: { code: 'UNAUTHENTICATED', message: 'Those details do not unlock this kiosk.', requestId: 'r1' } }))
      .mockResolvedValueOnce({ ok: true });
    respond(session(), { '/exit': exit });
    const user = userEvent.setup();
    renderKiosk();
    await user.click(await screen.findByRole('button', { name: 'Staff' }));
    const form = screen.getByRole('form', { name: 'Leave kiosk mode' });
    await user.type(within(form).getByLabelText('Email'), 'member@example.com');
    await user.type(within(form).getByLabelText('Password'), 'guess');
    await user.click(within(form).getByRole('button', { name: 'Leave kiosk mode' }));
    expect(await screen.findByText('Those details do not unlock this kiosk.')).toBeInTheDocument();
    expect(localStorage.getItem('shark.kiosk')).not.toBeNull();

    await user.clear(within(form).getByLabelText('Email'));
    await user.type(within(form).getByLabelText('Email'), 'manager@sharkfitness.in');
    await user.type(within(form).getByLabelText('Authenticator code (if you use one)'), '123456');
    await user.click(within(form).getByRole('button', { name: 'Leave kiosk mode' }));
    expect(await screen.findByText('Kiosk mode has ended on this device. Sign in to the console to continue.')).toBeInTheDocument();
    expect(exit).toHaveBeenLastCalledWith({ body: { email: 'manager@sharkfitness.in', password: 'guess', code: '123456' } });
    expect(localStorage.getItem('shark.kiosk')).toBeNull();
  });
});
