import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeskRoster } from '@shark/contracts';
import { ApiError, OfflineError } from '../api';

// IndexedDB, in memory: the queue store keyed by `key`, the cache store by its own key.
const queue = vi.hoisted(() => new Map<string, Record<string, unknown>>());
const cache = vi.hoisted(() => new Map<string, unknown>());
vi.mock('idb', () => ({
  openDB: async () => ({
    getAllFromIndex: async (_store: string, _index: string, owner: string) => [...queue.values()].filter((e) => e.ownerKey === owner),
    getAll: async () => [...queue.values()],
    put: async (store: string, value: Record<string, unknown>, key?: string) => {
      if (store === 'queue') queue.set(value.key as string, structuredClone(value));
      else cache.set(key!, structuredClone(value));
    },
    get: async (_store: string, key: string) => cache.get(key),
    delete: async (_store: string, key: string) => {
      queue.delete(key);
    },
    clear: async () => {
      cache.clear();
    },
  }),
}));

import {
  clearDeskData,
  clearFinished,
  countByStatus,
  deskOwnerKey,
  DESK_QUEUE_RETRY_MS,
  deskQueueEntries,
  enqueueCapture,
  flushDeskQueue,
  peekPassMemberId,
  readRecentRoster,
  retryFailed,
  saveRoster,
  searchRoster,
  startDeskQueue,
  stopDeskQueue,
  type DeskQueueEntry,
  type DeskSendResult,
} from '../desk-outbox';

const ALICE = deskOwnerKey({ tenantId: 'ten_shark', principal: 'usr_alice', branchId: 'br_kor' });
const BOB = deskOwnerKey({ tenantId: 'ten_shark', principal: 'usr_bob', branchId: 'br_kor' });
const capture = (overrides: Partial<DeskQueueEntry['capture']> = {}): DeskQueueEntry['capture'] => ({
  kind: 'scan',
  token: 'payload.signature-that-is-long-enough',
  branchId: 'br_kor',
  capturedAt: '2026-12-14T09:00:00.000Z',
  admittedOffline: false,
  ...overrides,
});
const admitted: DeskSendResult = { outcome: 'synced', reason: null, memberName: 'Rohit Bhaskar' };

function setOnline(value: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => value });
}

beforeEach(() => {
  setOnline(false);
});

afterEach(() => {
  stopDeskQueue();
  queue.clear();
  cache.clear();
  setOnline(true);
});

describe('the desk’s offline queue', () => {
  it('records an attempt offline as queued, under its owner, with a client id of its own', async () => {
    const send = vi.fn();
    startDeskQueue(ALICE, send);
    const entry = await enqueueCapture(capture(), 'Rohit Bhaskar');
    expect(entry).toMatchObject({ ownerKey: ALICE, status: 'queued', label: 'Rohit Bhaskar', attempts: 0 });
    expect(entry.clientId).toMatch(/^desk-/);
    expect(send).not.toHaveBeenCalled();
    expect(countByStatus(await deskQueueEntries())).toEqual({ queued: 1, sending: 0, synced: 0, refused: 0, failed: 0 });
  });

  it('refuses to record for nobody', async () => {
    await expect(enqueueCapture(capture())).rejects.toThrow(/not running/);
  });

  it('sends each attempt once, with its client id as the idempotency key, and keeps the result', async () => {
    const send = vi.fn(async (_entry: DeskQueueEntry) => admitted);
    startDeskQueue(ALICE, send);
    const first = await enqueueCapture(capture());
    const second = await enqueueCapture({ kind: 'check_in', memberId: 'mbr_rohit', branchId: 'br_kor', capturedAt: '2026-12-14T09:00:00.000Z', admittedOffline: false });
    setOnline(true);
    await flushDeskQueue();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.map(([entry]) => entry.clientId)).toEqual([first.clientId, second.clientId]);
    const entries = await deskQueueEntries();
    expect(entries.every((e) => e.status === 'synced' && e.memberName === 'Rohit Bhaskar')).toBe(true);
    await flushDeskQueue();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('shows a refusal at sync with its reason', async () => {
    startDeskQueue(ALICE, async () => ({ outcome: 'refused', reason: 'membership_expired', memberName: 'Rohit Bhaskar' }));
    await enqueueCapture(capture());
    setOnline(true);
    await flushDeskQueue();
    const [entry] = await deskQueueEntries();
    expect(entry).toMatchObject({ status: 'refused', reason: 'membership_expired', attempts: 1 });
  });

  it('puts an attempt back when the connection drops mid-send or the session ended, and marks other errors failed for a retry', async () => {
    const send = vi.fn<(entry: DeskQueueEntry) => Promise<DeskSendResult>>().mockRejectedValueOnce(new OfflineError());
    startDeskQueue(ALICE, send);
    await enqueueCapture(capture());
    setOnline(true);
    await flushDeskQueue();
    expect((await deskQueueEntries())[0]).toMatchObject({ status: 'queued', attempts: 0 });

    send.mockRejectedValueOnce(new ApiError(401, { error: { code: 'UNAUTHENTICATED', message: 'Sign in again', requestId: 'r1' } }));
    await flushDeskQueue();
    expect((await deskQueueEntries())[0]).toMatchObject({ status: 'queued' });

    send.mockRejectedValueOnce(new ApiError(500, { error: { code: 'INTERNAL', message: 'Server trouble', requestId: 'r2' } }));
    await flushDeskQueue();
    expect((await deskQueueEntries())[0]).toMatchObject({ status: 'failed', lastError: 'Server trouble', attempts: 1 });

    // A failed attempt waits for Retry; Retry sends it with the same client id.
    send.mockResolvedValueOnce(admitted);
    await retryFailed();
    const [entry] = await deskQueueEntries();
    expect(entry).toMatchObject({ status: 'synced' });
    expect(new Set(send.mock.calls.map(([e]) => e.clientId)).size).toBe(1);
  });

  it('replays an entry a closed tab left as sending, with the same key', async () => {
    const send = vi.fn(async () => admitted);
    queue.set(`${ALICE}:desk-left`, {
      key: `${ALICE}:desk-left`,
      ownerKey: ALICE,
      clientId: 'desk-left',
      capture: capture(),
      label: null,
      createdAt: 1,
      attempts: 0,
      status: 'sending',
      memberName: null,
      reason: null,
      lastError: null,
    });
    setOnline(true);
    startDeskQueue(ALICE, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ clientId: 'desk-left' })));
  });

  it('never sends or shows another person’s attempts', async () => {
    const send = vi.fn(async () => admitted);
    startDeskQueue(BOB, send);
    await enqueueCapture(capture());
    stopDeskQueue();
    startDeskQueue(ALICE, send);
    expect(await deskQueueEntries()).toEqual([]);
    setOnline(true);
    await flushDeskQueue();
    expect(send).not.toHaveBeenCalled();
    expect([...queue.values()][0]).toMatchObject({ ownerKey: BOB, status: 'queued' });
  });

  it('sends once when the connection returns', async () => {
    const send = vi.fn(async () => admitted);
    startDeskQueue(ALICE, send);
    await enqueueCapture(capture());
    setOnline(true);
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });

  it('tries a waiting attempt again on its own when the first send after reconnect still found no connection', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      let calls = 0;
      const send = vi.fn(async () => {
        calls += 1;
        if (calls === 1) throw new OfflineError();
        return admitted;
      });
      startDeskQueue(ALICE, send);
      await enqueueCapture(capture());
      setOnline(true);
      window.dispatchEvent(new Event('online'));
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await vi.waitFor(async () => expect((await deskQueueEntries())[0]?.status).toBe('queued'));

      vi.advanceTimersByTime(DESK_QUEUE_RETRY_MS);
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      await vi.waitFor(async () => expect((await deskQueueEntries())[0]?.status).toBe('synced'));
      // The same attempt, with the same key: a replay can never open a second visit.
      const keys = send.mock.calls.map((call) => (call as unknown as [DeskQueueEntry])[0].clientId);
      expect(new Set(keys).size).toBe(1);

      // Nothing left waiting: the timer sends nothing more.
      vi.advanceTimersByTime(DESK_QUEUE_RETRY_MS * 3);
      await Promise.resolve();
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops trying once the desk queue is stopped', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const send = vi.fn(async () => admitted);
      startDeskQueue(ALICE, send);
      stopDeskQueue();
      await enqueueCapture(capture()).catch(() => undefined);
      setOnline(true);
      vi.advanceTimersByTime(DESK_QUEUE_RETRY_MS * 2);
      await Promise.resolve();
      expect(send).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears finished results but keeps waiting attempts, and sign-out keeps only unsent ones', async () => {
    startDeskQueue(ALICE, async () => admitted);
    await enqueueCapture(capture());
    setOnline(true);
    await flushDeskQueue();
    setOnline(false);
    await enqueueCapture(capture());
    await clearFinished();
    expect(countByStatus(await deskQueueEntries())).toMatchObject({ queued: 1, synced: 0 });

    await saveRoster(ALICE, { branchId: 'br_kor', savedAt: new Date().toISOString(), truncated: false, items: [] });
    await clearDeskData();
    expect(cache.size).toBe(0);
    expect([...queue.values()]).toHaveLength(1);
  });
});

describe('the saved member list', () => {
  const roster = (savedAt: string): DeskRoster => ({
    branchId: 'br_kor',
    savedAt,
    truncated: false,
    items: [
      { memberId: 'mbr_rohit', memberNo: 'SF-40188', name: 'Rohit Bhaskar', initials: 'RB', homeBranchId: 'br_kor', passState: 'active' },
      { memberId: 'mbr_anya', memberNo: 'SF-40200', name: 'Anya Rao', initials: 'AR', homeBranchId: 'br_ind', passState: 'expired' },
    ],
  });

  it('is searchable while recent, and is "none" once it is a day old', async () => {
    const now = Date.parse('2026-12-14T10:00:00.000Z');
    await saveRoster(ALICE, roster('2026-12-14T08:00:00.000Z'));
    expect(await readRecentRoster(ALICE, now)).not.toBeNull();
    expect(await readRecentRoster(BOB, now)).toBeNull();
    expect(await readRecentRoster(ALICE, now + 25 * 3_600_000)).toBeNull();
  });

  it('matches names and member numbers from two characters', () => {
    const saved = roster('2026-12-14T08:00:00.000Z');
    expect(searchRoster(saved, 'r').length).toBe(0);
    expect(searchRoster(saved, 'rohit').map((m) => m.memberId)).toEqual(['mbr_rohit']);
    expect(searchRoster(saved, '40200').map((m) => m.memberId)).toEqual(['mbr_anya']);
  });
});

describe('reading a pass code without checking it', () => {
  it('finds the member it names, or nothing', () => {
    const payload = btoa(JSON.stringify({ memberId: 'mbr_rohit', w: 1 })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    expect(peekPassMemberId(`${payload}.sig`)).toBe('mbr_rohit');
    expect(peekPassMemberId('not-a-pass')).toBeNull();
    expect(peekPassMemberId('')).toBeNull();
  });
});
