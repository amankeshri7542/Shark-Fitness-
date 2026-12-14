import { useCallback, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { DeskModeSettingsView, DeskOfflineSettings, DeskRoster, OfflineSyncResult } from '@shark/contracts';
import { DESK_OFFLINE_DEFAULTS, offlineDeskVerdict } from '@shark/domain';
import { api } from './api';
import {
  deskOwnerKey,
  enqueueCapture,
  peekPassMemberId,
  readRecentRoster,
  saveRoster,
  startDeskQueue,
  type DeskQueueEntry,
  type DeskSendResult,
} from './desk-outbox';

/* ============================================================================
   The console desk's offline mode (S05): the queue's owner and sender, the
   owner's settings and the saved roster, as one hook for the Floor screen.

   The queue belongs to the signed-in person at one branch: with "All
   branches" selected there is no desk branch, and offline recording asks for
   one rather than guessing.
   ========================================================================= */

const SETTINGS_KEY = 'shark.admin.desk-settings';

function cachedSettings(tenantId: string): DeskOfflineSettings {
  try {
    const raw = localStorage.getItem(`${SETTINGS_KEY}:${tenantId}`);
    return raw ? { ...DESK_OFFLINE_DEFAULTS, ...(JSON.parse(raw) as Partial<DeskOfflineSettings>) } : { ...DESK_OFFLINE_DEFAULTS };
  } catch {
    return { ...DESK_OFFLINE_DEFAULTS };
  }
}

/** What the console makes of a sync answer: refused with its reason, or synced. */
export function deskSendResult(result: OfflineSyncResult): DeskSendResult {
  return result.status === 'refused'
    ? { outcome: 'refused', reason: result.problem ?? result.decision, memberName: result.memberName }
    : { outcome: 'synced', reason: result.status === 'already_checked_in' ? 'already_checked_in' : null, memberName: result.memberName };
}

export type OfflineVerdict = 'admitted_offline' | 'unchecked';

export interface DeskOffline {
  /** The branch attempts are recorded for, or null with "All branches" selected. */
  branchId: string | null;
  settings: DeskOfflineSettings;
  /** The saved roster when recent, null when there is none to search. */
  roster: DeskRoster | null;
  captureScan: (token: string) => Promise<{ verdict: OfflineVerdict; entry: DeskQueueEntry }>;
  captureCheckIn: (member: { memberId: string; name: string }) => Promise<{ verdict: OfflineVerdict; entry: DeskQueueEntry }>;
}

export function useDeskOffline(input: {
  tenantId: string | null;
  userId: string | null;
  branchId: string | null;
  online: boolean;
  canCheckIn: boolean;
}): DeskOffline {
  const { tenantId, userId, branchId, online, canCheckIn } = input;
  const ownerKey = tenantId && userId && branchId ? deskOwnerKey({ tenantId, principal: userId, branchId }) : null;
  const [roster, setRoster] = useState<DeskRoster | null>(null);
  const [settings, setSettings] = useState<DeskOfflineSettings>(() => (tenantId ? cachedSettings(tenantId) : { ...DESK_OFFLINE_DEFAULTS }));

  // The queue runs for this person at this branch, and sends through the console session.
  useEffect(() => {
    if (!ownerKey || !canCheckIn) return undefined;
    return startDeskQueue(ownerKey, async (entry) =>
      deskSendResult(
        await api<OfflineSyncResult>('/admin/attendance/offline-sync', {
          method: 'POST',
          body: entry.capture,
          branchId: entry.capture.branchId,
          idempotencyKey: entry.clientId,
        }),
      ),
    );
  }, [ownerKey, canCheckIn]);

  const remoteSettings = useQuery({
    queryKey: ['floor', 'desk-settings'],
    queryFn: () => api<DeskModeSettingsView>('/admin/attendance/desk-settings'),
    enabled: online && Boolean(tenantId),
    staleTime: 5 * 60_000,
  });
  useEffect(() => {
    const next = remoteSettings.data?.offline;
    if (!next || !tenantId) return;
    setSettings(next);
    try {
      localStorage.setItem(`${SETTINGS_KEY}:${tenantId}`, JSON.stringify(next));
    } catch {
      /* the defaults apply offline */
    }
  }, [remoteSettings.data, tenantId]);

  // Saved while online, for offline search and the cached-pass check.
  const remoteRoster = useQuery({
    queryKey: ['floor', 'roster', branchId],
    queryFn: () => api<DeskRoster>(`/admin/attendance/roster?branchId=${encodeURIComponent(branchId ?? '')}`, { branchId }),
    enabled: online && canCheckIn && Boolean(ownerKey),
    staleTime: 15 * 60_000,
    refetchInterval: 30 * 60_000,
  });
  useEffect(() => {
    if (remoteRoster.data && ownerKey) {
      setRoster(remoteRoster.data);
      void saveRoster(ownerKey, remoteRoster.data);
    }
  }, [remoteRoster.data, ownerKey]);
  useEffect(() => {
    if (online || !ownerKey) return;
    let alive = true;
    void readRecentRoster(ownerKey).then((saved) => {
      if (alive) setRoster(saved);
    });
    return () => {
      alive = false;
    };
  }, [online, ownerKey]);

  const passStateOf = useCallback(
    (memberId: string | null) => (memberId ? (roster?.items.find((m) => m.memberId === memberId)?.passState ?? null) : null),
    [roster],
  );

  const captureScan = useCallback(
    async (token: string) => {
      if (!branchId) throw new Error('No desk branch');
      const memberId = peekPassMemberId(token);
      const verdict = offlineDeskVerdict({ settings, cachedPassState: passStateOf(memberId) });
      const label = memberId ? (roster?.items.find((m) => m.memberId === memberId)?.name ?? null) : null;
      const entry = await enqueueCapture(
        { kind: 'scan', token, branchId, capturedAt: new Date().toISOString(), admittedOffline: verdict === 'admitted_offline' },
        label,
      );
      return { verdict, entry };
    },
    [branchId, settings, passStateOf, roster],
  );

  const captureCheckIn = useCallback(
    async (member: { memberId: string; name: string }) => {
      if (!branchId) throw new Error('No desk branch');
      const verdict = offlineDeskVerdict({ settings, cachedPassState: passStateOf(member.memberId) });
      const entry = await enqueueCapture(
        {
          kind: 'check_in',
          memberId: member.memberId,
          branchId,
          capturedAt: new Date().toISOString(),
          admittedOffline: verdict === 'admitted_offline',
        },
        member.name,
      );
      return { verdict, entry };
    },
    [branchId, settings, passStateOf],
  );

  return { branchId: ownerKey ? branchId : null, settings, roster, captureScan, captureCheckIn };
}
