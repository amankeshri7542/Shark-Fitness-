import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DeskRoster, KioskUnlockResult } from '@shark/contracts';
import { DESK_OFFLINE_DEFAULTS } from '@shark/domain';
import { ApiError } from '../../../lib/api';
import type { DeskOffline } from '../../../lib/desk-mode';
import type { DeskQueueEntry } from '../../../lib/desk-outbox';

const queue = vi.hoisted(() => ({ entries: [] as DeskQueueEntry[] }));
const outbox = vi.hoisted(() => ({ flush: vi.fn(), retry: vi.fn(), clear: vi.fn(), clearData: vi.fn() }));
vi.mock('../../../lib/desk-outbox', async (original) => {
  const actual = await original<typeof import('../../../lib/desk-outbox')>();
  return {
    ...actual,
    useDeskQueue: () => ({ entries: queue.entries, counts: actual.countByStatus(queue.entries) }),
    flushDeskQueue: outbox.flush,
    retryFailed: outbox.retry,
    clearFinished: outbox.clear,
    clearDeskData: outbox.clearData,
  };
});
const api = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', async (original) => ({ ...(await original<typeof import('../../../lib/api')>()), api }));

import { OfflineQueue } from '../OfflineQueue';
import { OfflineCheckIn } from '../OfflineCheckIn';
import { KioskLaunch } from '../KioskLaunch';

function entry(overrides: Partial<DeskQueueEntry> = {}): DeskQueueEntry {
  return {
    key: `own:${overrides.clientId ?? 'desk-1'}`,
    ownerKey: 'own',
    clientId: 'desk-1',
    capture: { kind: 'scan', token: 'x'.repeat(30), branchId: 'br_kor', capturedAt: '2026-12-14T04:30:00.000Z', admittedOffline: false },
    label: null,
    createdAt: 1,
    attempts: 0,
    status: 'queued',
    memberName: null,
    reason: null,
    lastError: null,
    ...overrides,
  };
}

function wrap(element: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
}

beforeEach(() => {
  queue.entries = [];
  Object.values(outbox).forEach((fn) => fn.mockReset());
  api.mockReset();
});

describe('the offline queue on the Floor', () => {
  it('is hidden online with nothing in it, and says it is empty offline', () => {
    const { rerender } = wrap(<OfflineQueue online timeZone="Asia/Kolkata" />);
    expect(screen.queryByText('Offline queue')).not.toBeInTheDocument();
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <OfflineQueue online={false} timeZone="Asia/Kolkata" />
      </QueryClientProvider>,
    );
    expect(screen.getByText('Nothing waiting. Attempts recorded while offline appear here.')).toBeInTheDocument();
  });

  it('counts each status and says what became of each attempt, a refusal with its reason', () => {
    queue.entries = [
      entry({ clientId: 'a', status: 'queued' }),
      entry({ clientId: 'b', status: 'synced', memberName: 'Aman Mehra' }),
      entry({ clientId: 'c', status: 'synced', memberName: 'Ravi Kumar', reason: 'already_checked_in' }),
      entry({ clientId: 'd', status: 'refused', memberName: 'Rohit Bhaskar', reason: 'denied_membership_inactive' }),
      entry({ clientId: 'e', status: 'refused', reason: 'capture_too_old' }),
      entry({ clientId: 'f', status: 'failed', lastError: 'Server trouble' }),
      entry({ clientId: 'g', status: 'sending', capture: { ...entry().capture, admittedOffline: true } }),
    ];
    wrap(<OfflineQueue online timeZone="Asia/Kolkata" />);
    for (const text of ['1 waiting', '1 sending', '2 synced', '2 refused', '1 failed']) expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getByText('Not yet checked')).toBeInTheDocument();
    expect(screen.getByText('Synced: admitted')).toBeInTheDocument();
    expect(screen.getByText('Synced: already checked in')).toBeInTheDocument();
    expect(screen.getByText('Synced: refused — membership inactive')).toBeInTheDocument();
    expect(screen.getByText('Synced: refused — recorded too long ago to check')).toBeInTheDocument();
    expect(screen.getByText('Failed — Server trouble')).toBeInTheDocument();
    expect(screen.getByText(/Recorded 10:00.*Let in while offline/i)).toBeInTheDocument();
  });

  it('retries failed attempts, sends now and clears finished ones', async () => {
    queue.entries = [entry({ clientId: 'a', status: 'queued' }), entry({ clientId: 'b', status: 'failed' }), entry({ clientId: 'c', status: 'synced' })];
    const user = userEvent.setup();
    wrap(<OfflineQueue online timeZone="Asia/Kolkata" />);
    await user.click(screen.getByRole('button', { name: 'Send now' }));
    await user.click(screen.getByRole('button', { name: 'Retry failed' }));
    await user.click(screen.getByRole('button', { name: 'Clear finished' }));
    expect(outbox.flush).toHaveBeenCalledTimes(1);
    expect(outbox.retry).toHaveBeenCalledTimes(1);
    expect(outbox.clear).toHaveBeenCalledTimes(1);
  });
});

describe('offline check-in by name', () => {
  const roster: DeskRoster = {
    branchId: 'br_kor',
    savedAt: '2026-12-14T03:30:00.000Z',
    truncated: false,
    items: [{ memberId: 'mbr_rohit', memberNo: 'SF-40188', name: 'Rohit Bhaskar', initials: 'RB', homeBranchId: 'br_kor', passState: 'active' }],
  };
  function desk(overrides: Partial<DeskOffline> = {}): DeskOffline {
    return {
      branchId: 'br_kor',
      settings: { ...DESK_OFFLINE_DEFAULTS },
      roster,
      captureScan: vi.fn(),
      captureCheckIn: vi.fn(async () => ({ verdict: 'unchecked' as const, entry: entry() })),
      ...overrides,
    };
  }

  it('asks for a branch when "All branches" is selected', () => {
    wrap(<OfflineCheckIn desk={desk({ branchId: null })} timeZone="Asia/Kolkata" />);
    expect(screen.getByText(/Choose the branch you are at/)).toBeInTheDocument();
  });

  it('says there is no recent saved list to search', () => {
    wrap(<OfflineCheckIn desk={desk({ roster: null })} timeZone="Asia/Kolkata" />);
    expect(screen.getByText(/no recent saved member list on this desk/)).toBeInTheDocument();
  });

  it('records a check-in from the saved list as "not yet checked" by default', async () => {
    const d = desk();
    const user = userEvent.setup();
    wrap(<OfflineCheckIn desk={d} timeZone="Asia/Kolkata" />);
    await user.type(screen.getByLabelText('Find a member on this desk’s saved list'), 'Rohit');
    await user.click(screen.getByRole('button', { name: 'Record check-in' }));
    expect(d.captureCheckIn).toHaveBeenCalledWith({ memberId: 'mbr_rohit', name: 'Rohit Bhaskar' });
    expect(await screen.findByText(/Rohit Bhaskar: recorded, not yet checked/)).toBeInTheDocument();
  });

  it('says so when the owner lets members in on their saved pass', async () => {
    const d = desk({ captureCheckIn: vi.fn(async () => ({ verdict: 'admitted_offline' as const, entry: entry() })) });
    const user = userEvent.setup();
    wrap(<OfflineCheckIn desk={d} timeZone="Asia/Kolkata" />);
    await user.type(screen.getByLabelText('Find a member on this desk’s saved list'), 'SF-40188');
    await user.click(screen.getByRole('button', { name: 'Record check-in' }));
    expect(await screen.findByText(/Rohit Bhaskar: let in on their saved pass/)).toBeInTheDocument();
  });

  it('says nobody matches, and says when the browser could not save', async () => {
    const d = desk({ captureCheckIn: vi.fn(async () => Promise.reject(new Error('no IndexedDB'))) });
    const user = userEvent.setup();
    wrap(<OfflineCheckIn desk={d} timeZone="Asia/Kolkata" />);
    const box = screen.getByLabelText('Find a member on this desk’s saved list');
    await user.type(box, 'Zed');
    expect(screen.getByText('Nobody on the saved list matches “Zed”.')).toBeInTheDocument();
    await user.clear(box);
    await user.type(box, 'Rohit');
    await user.click(screen.getByRole('button', { name: 'Record check-in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This browser could not save the attempt.');
  });
});

describe('starting a kiosk from the Floor', () => {
  const unlocked: KioskUnlockResult = {
    branch: { id: 'br_kor', name: 'Koramangala Depot', timezone: 'Asia/Kolkata' },
    unlockedBy: 'Meera Manager',
    expiresAt: '2026-12-14T20:00:00.000Z',
    settings: { selfSearch: false, showRefusalReason: false },
    offline: { admitOnCachedPass: false, maxCaptureAgeHours: null },
    kioskToken: 'payload.sig',
  };

  it('unlocks the chosen branch, keeps only the kiosk credential and opens the kiosk', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    api.mockResolvedValue(unlocked);
    outbox.clearData.mockResolvedValue(undefined);
    localStorage.clear();
    const user = userEvent.setup();
    wrap(
      <KioskLaunch
        branches={[
          { branchId: 'br_kor', branchName: 'Koramangala Depot' },
          { branchId: 'br_ind', branchName: 'Indiranagar' },
        ]}
        defaultBranchId={null}
        online
      />,
    );
    await user.selectOptions(screen.getByLabelText('Kiosk for'), 'br_ind');
    await user.click(screen.getByRole('button', { name: 'Start kiosk on this device' }));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(expect.stringMatching(/kiosk$/)));
    expect(api).toHaveBeenCalledWith('/admin/attendance/kiosk/unlock', { method: 'POST', body: { branchId: 'br_ind' }, branchId: 'br_ind' });
    expect(JSON.parse(localStorage.getItem('shark.kiosk')!)).toEqual({ token: 'payload.sig', branchId: 'br_kor', branchName: 'Koramangala Depot' });
    expect(outbox.clearData).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('cannot start offline, and says why a start failed', async () => {
    api.mockRejectedValue(new ApiError(401, { error: { code: 'STEP_UP_REQUIRED', message: 'Confirm your password to continue.', requestId: 'r1' } }));
    const user = userEvent.setup();
    const { rerender } = wrap(<KioskLaunch branches={[{ branchId: 'br_kor', branchName: 'Koramangala Depot' }]} defaultBranchId="br_kor" online={false} />);
    expect(screen.getByRole('button', { name: 'Start kiosk on this device' })).toBeDisabled();
    expect(screen.getByText('A kiosk can only be started while online.')).toBeInTheDocument();
    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
        <KioskLaunch branches={[{ branchId: 'br_kor', branchName: 'Koramangala Depot' }]} defaultBranchId="br_kor" online />
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Start kiosk on this device' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Confirm your password to continue.');
  });
});
