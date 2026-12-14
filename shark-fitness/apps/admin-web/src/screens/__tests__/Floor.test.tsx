import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiMock = vi.hoisted(() => vi.fn());
const network = vi.hoisted(() => ({ online: true }));
// The desk's IndexedDB (S05), in memory.
const idbStore = vi.hoisted(() => new Map<string, Record<string, unknown>>());
vi.mock('idb', () => ({
  openDB: async () => ({
    getAllFromIndex: async (_store: string, _index: string, owner: string) => [...idbStore.values()].filter((e) => e.ownerKey === owner),
    getAll: async () => [...idbStore.values()],
    put: async (_store: string, entry: Record<string, unknown>) => {
      if (typeof entry.key === 'string') idbStore.set(entry.key, entry);
    },
    get: async () => undefined,
    delete: async (_store: string, key: string) => {
      idbStore.delete(key);
    },
    clear: async () => undefined,
  }),
}));

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return { ...actual, api: apiMock };
});

vi.mock('../../lib/store', () => ({
  usePermission: () => true,
  useBranchScope: () => ({ branchId: 'br_kor', branchName: 'Koramangala Depot' }),
  useBranchTimeZone: () => 'Asia/Kolkata',
  useViewer: () => ({ tenantId: 'ten_shark', userId: 'usr_reception' }),
  // S05 front desk (screens/floor/FrontDesk.tsx) reads branches and licences from the store.
  useAdmin: (select: (state: { branches: unknown[]; activeBranchId: string | null; viewer: { modules?: string[] } | null }) => unknown) =>
    select({ branches: [], activeBranchId: 'br_kor', viewer: { modules: [] } }),
}));

vi.mock('../../lib/realtime', () => ({ useOnline: () => network.online }));

vi.mock('../../ui/shell', () => ({
  Page: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import FloorScreen from '../Floor';

const refusal = {
  checkInId: 'chk_refused',
  memberId: 'mbr_rohit',
  memberNo: 'SF-40188',
  name: 'Rohit Bhaskar',
  initials: 'RB',
  method: 'staff',
  decision: 'denied_grace_outstanding',
  granted: false,
  canOverride: true,
  enteredAt: '2026-10-22T12:00:00.000Z',
  exitedAt: null,
  durationMin: null,
  autoClosed: false,
  inside: false,
  overrideByName: null,
  overrideReason: null,
  visitNumber: null,
};

function routeApi(feedItems: unknown[]) {
  apiMock.mockImplementation((raw: unknown) => {
    const path = String(raw);
    if (path.startsWith('/admin/attendance/current')) {
      return Promise.resolve({ at: '2026-10-22T12:00:00.000Z', totals: { inside: 0, capacity: 120 }, branches: [], items: [] });
    }
    if (path.startsWith('/admin/attendance/search')) {
      return Promise.resolve({
        // Rohit's home is another branch: the desk still records him here (S05).
        items: [{ memberId: 'mbr_rohit', memberNo: 'SF-40188', name: 'Rohit Bhaskar', initials: 'RB', homeBranchId: 'br_ind', lifecycle: 'grace', insideSince: null }],
      });
    }
    if (path === '/admin/attendance/check-in') {
      return Promise.resolve({
        granted: false,
        decision: 'denied_grace_outstanding',
        checkInId: 'chk_refused',
        canOverride: true,
        message: 'There is an unpaid balance on your account. Settle it here or at reception to get back in.',
        member: { name: 'Rohit Bhaskar' },
        replayed: false,
      });
    }
    if (path.startsWith('/admin/attendance?')) {
      return Promise.resolve({ date: null, filter: 'all', total: feedItems.length, hasMore: false, breakdown: {}, items: feedItems });
    }
    return Promise.resolve({});
  });
}

function renderFloor() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <FloorScreen />
    </QueryClientProvider>,
  );
}

describe('desk check-in refusal', () => {
  beforeEach(() => apiMock.mockReset());

  it('tells the desk who was refused and why, and opens the override', async () => {
    let feed: unknown[] = [];
    routeApi(feed);
    const user = userEvent.setup();
    renderFloor();

    await user.type(await screen.findByPlaceholderText(/name, member number or phone/i), 'Rohit');
    const result = await screen.findByText('Rohit Bhaskar');
    feed = [refusal];
    routeApi(feed);
    await user.click(within(result.closest('li')!).getByRole('button', { name: /check in/i }));

    expect(await screen.findByText(/Rohit Bhaskar was refused: Balance outstanding\./)).toBeInTheDocument();
    // The member-facing sentence is for the member's phone, not the desk.
    expect(screen.queryByText(/your account/i)).not.toBeInTheDocument();
    expect(await screen.findByText(/This lets Rohit Bhaskar in against the refusal/)).toBeInTheDocument();
  });
});

describe('desk check-in at the desk’s own branch (S05)', () => {
  beforeEach(() => {
    apiMock.mockReset();
    network.online = true;
  });

  it('records a search check-in at the desk’s branch, not the member’s home branch, in one tap after typing', async () => {
    routeApi([]);
    const user = userEvent.setup();
    renderFloor();

    await user.type(await screen.findByPlaceholderText(/name, member number or phone/i), 'Rohit');
    const result = await screen.findByText('Rohit Bhaskar');
    await user.click(within(result.closest('li')!).getByRole('button', { name: /check in/i }));

    const call = apiMock.mock.calls.find(([path]) => path === '/admin/attendance/check-in');
    expect(call?.[1]).toMatchObject({
      method: 'POST',
      body: { memberId: 'mbr_rohit', branchId: 'br_kor', method: 'staff' },
      branchId: 'br_kor',
      idempotencyKey: expect.stringContaining('checkin'),
    });
  });

  it('checks a scanned pass with no tap at all (a USB scanner presses Enter), or one tap on Check pass', async () => {
    routeApi([]);
    const user = userEvent.setup();
    renderFloor();
    const box = await screen.findByLabelText(/pass code/i);

    await user.type(box, `${'a'.repeat(30)}.sig{Enter}`);
    await vi.waitFor(() => expect(apiMock.mock.calls.filter(([path]) => path === '/admin/attendance/scan')).toHaveLength(1));

    await user.type(box, `${'b'.repeat(30)}.sig`);
    await user.click(screen.getByRole('button', { name: /check pass/i }));
    await vi.waitFor(() => expect(apiMock.mock.calls.filter(([path]) => path === '/admin/attendance/scan')).toHaveLength(2));
    const [, options] = apiMock.mock.calls.filter(([path]) => path === '/admin/attendance/scan')[1]!;
    expect(options).toMatchObject({ body: { branchId: 'br_kor' }, idempotencyKey: expect.any(String) });
  });

  it('no longer says camera scanning is not part of this screen', async () => {
    routeApi([]);
    renderFloor();
    await screen.findByPlaceholderText(/name, member number or phone/i);
    expect(screen.queryByText(/Camera scanning is not part of this screen/)).not.toBeInTheDocument();
  });
});

describe('the desk offline (S05)', () => {
  beforeEach(() => {
    apiMock.mockReset();
    idbStore.clear();
    network.online = true;
  });

  it('records a scan as "not yet checked" and shows it in the offline queue, without claiming admission', async () => {
    routeApi([]);
    const user = userEvent.setup();
    const view = renderFloor();
    await screen.findByLabelText(/pass code/i);

    network.online = false;
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    view.rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <FloorScreen />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(/This machine is offline\. .*checked when the connection returns/)).toBeInTheDocument();
    const box = await screen.findByLabelText(/pass code/i);
    await user.type(box, `${'c'.repeat(30)}.sig{Enter}`);

    expect(await screen.findByText(/Pass recorded, not yet checked/)).toBeInTheDocument();
    expect(apiMock.mock.calls.some(([path]) => path === '/admin/attendance/scan')).toBe(false);
    expect(await screen.findByText('1 waiting')).toBeInTheDocument();
    expect(screen.getAllByText('Not yet checked').length).toBeGreaterThan(0);
    const [entry] = [...idbStore.values()];
    expect(entry).toMatchObject({ status: 'queued', capture: { kind: 'scan', branchId: 'br_kor', admittedOffline: false } });
    expect(apiMock.mock.calls.some(([path]) => path === '/admin/attendance/offline-sync')).toBe(false);
    onLine.mockRestore();
  });

  it('still shows what became of offline attempts when the floor itself cannot be read', async () => {
    // Back online after an offline start: the floor read failed, but the queue already synced.
    const ownerKey = 'ten_shark:usr_reception:br_kor';
    idbStore.set(`${ownerKey}:desk-1`, {
      key: `${ownerKey}:desk-1`,
      ownerKey,
      clientId: 'desk-1',
      capture: { kind: 'scan', token: 'c'.repeat(30), branchId: 'br_kor', capturedAt: '2026-12-14T04:30:00.000Z', admittedOffline: false },
      label: null,
      createdAt: Date.now(),
      attempts: 1,
      status: 'synced',
      memberName: 'Aman Mehra',
      reason: null,
      lastError: null,
    });
    routeApi([]);
    const routed = apiMock.getMockImplementation()!;
    apiMock.mockImplementation((raw: unknown, ...rest: unknown[]) =>
      String(raw).startsWith('/admin/attendance/current') ? Promise.reject(new Error('network down')) : routed(raw, ...rest),
    );
    renderFloor();
    expect(await screen.findByText('Could not read the floor')).toBeInTheDocument();
    expect(await screen.findByText('Synced: admitted')).toBeInTheDocument();
  });

  it('says there is no saved member list when offline search has none', async () => {
    network.online = false;
    routeApi([]);
    renderFloor();
    expect(await screen.findByText(/no recent saved member list on this desk/)).toBeInTheDocument();
  });
});
