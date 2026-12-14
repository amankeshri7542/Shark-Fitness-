import { openDB, type IDBPDatabase } from 'idb';
import { useEffect, useState } from 'react';
import type { DeskRoster } from '@shark/contracts';
import { ApiError, OfflineError } from './api';

/* ============================================================================
   The desk's offline queue (S05, PRD-v3 §6).

   Adapted from the member app's outbox (apps/member-pwa/src/lib/outbox.ts),
   not shared with it: the member outbox deletes an entry once it is sent,
   while the desk keeps every result, because a refusal at sync is something
   staff must see ("Synced: refused — reason"). The two also send to different
   places (the console's session, or a kiosk's credential), so the sender is
   passed in rather than fixed.

   Entries live in IndexedDB under an owner key (gym, person or kiosk session,
   branch), so two people on one desk PC never send each other's attempts.
   Each entry's `clientId` is sent as the Idempotency-Key: a retry, a reload
   mid-send or a second tab replays the first answer and never opens a second
   visit. The queue sends on start, after each capture while online, when the
   connection returns, when the desk tab is shown again, and every 15 seconds
   while attempts are waiting (as the member app's outbox does): a desk must
   not stay stuck because one send went out a moment before the network was
   really back. A failed entry (the server answered with an error) waits for
   the Retry button.
   ========================================================================= */

export type DeskQueueStatus = 'queued' | 'sending' | 'synced' | 'refused' | 'failed';

export interface DeskCapture {
  kind: 'scan' | 'check_in';
  /** The pass code for a scan; never shown. */
  token?: string;
  memberId?: string;
  branchId: string;
  capturedAt: string;
  admittedOffline: boolean;
}

export interface DeskQueueEntry {
  key: string;
  ownerKey: string;
  clientId: string;
  capture: DeskCapture;
  /** Who the desk thought it was, when it knew (a roster match); never a code. */
  label: string | null;
  createdAt: number;
  attempts: number;
  status: DeskQueueStatus;
  /** The server's answer, once synced: the member's name and, for a refusal, the reason code. */
  memberName: string | null;
  reason: string | null;
  lastError: string | null;
}

/** What the sender makes of the server's answer. */
export interface DeskSendResult {
  outcome: 'synced' | 'refused';
  /** The decision or problem code for a refusal. */
  reason: string | null;
  memberName: string | null;
}

export type DeskSender = (entry: DeskQueueEntry) => Promise<DeskSendResult>;

const DB_NAME = 'shark-desk-v1';
const QUEUE = 'queue';
const CACHE = 'cache';
/** Synced results stay on show this long, then go. */
export const SYNCED_KEEP_MS = 24 * 3_600_000;

let dbPromise: Promise<IDBPDatabase> | null = null;

/** Rejects (never throws) where the browser has no IndexedDB, so every caller can fail soft. */
function database(): Promise<IDBPDatabase> {
  dbPromise ??= (async () =>
    openDB(DB_NAME, 1, {
      upgrade(db) {
        const store = db.createObjectStore(QUEUE, { keyPath: 'key' });
        store.createIndex('ownerKey', 'ownerKey');
        db.createObjectStore(CACHE);
      },
    }))();
  return dbPromise;
}

let activeOwner: string | null = null;
let sender: DeskSender | null = null;
let onlineHandler: (() => void) | null = null;
let visibilityHandler: (() => void) | null = null;
let flushTimer: number | null = null;
/** How often waiting attempts are tried again while the desk is online. */
export const DESK_QUEUE_RETRY_MS = 15_000;
let flushing = false;
/** A flush asked for while one was running: run once more after it. */
let flushAgain = false;

const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach((listener) => listener());

export function subscribeToDeskQueue(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function deskOwnerKey(parts: { tenantId: string; principal: string; branchId: string }): string {
  return `${parts.tenantId}:${parts.principal}:${parts.branchId}`;
}

function newClientId(): string {
  return `desk-${crypto.randomUUID()}`;
}

/** Record an attempt. Sends it straight away when the browser says it is online. */
export async function enqueueCapture(capture: DeskCapture, label: string | null = null): Promise<DeskQueueEntry> {
  if (!activeOwner) throw new Error('The desk queue is not running for anyone.');
  const db = await database();
  const clientId = newClientId();
  const entry: DeskQueueEntry = {
    key: `${activeOwner}:${clientId}`,
    ownerKey: activeOwner,
    clientId,
    capture,
    label,
    createdAt: Date.now(),
    attempts: 0,
    status: 'queued',
    memberName: null,
    reason: null,
    lastError: null,
  };
  await db.put(QUEUE, entry);
  notify();
  if (navigator.onLine) void flushDeskQueue();
  return entry;
}

export async function deskQueueEntries(): Promise<DeskQueueEntry[]> {
  if (!activeOwner) return [];
  try {
    const db = await database();
    const all = (await db.getAllFromIndex(QUEUE, 'ownerKey', activeOwner)) as DeskQueueEntry[];
    return all.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

/** Send every waiting attempt, oldest first. A sync once on reconnect calls this. */
export async function flushDeskQueue(): Promise<void> {
  const owner = activeOwner;
  const send = sender;
  if (!owner || !send || !navigator.onLine) return;
  if (flushing) {
    flushAgain = true;
    return;
  }
  flushing = true;
  try {
    const db = await database();
    const all = (await db.getAllFromIndex(QUEUE, 'ownerKey', owner)) as DeskQueueEntry[];
    // A closed tab can leave an entry marked sending; its key makes the replay safe.
    const due = all.filter((e) => e.status === 'queued' || e.status === 'sending').sort((a, b) => a.createdAt - b.createdAt);
    for (const entry of due) {
      if (activeOwner !== owner) break;
      await db.put(QUEUE, { ...entry, status: 'sending' });
      notify();
      try {
        const result = await send(entry);
        await db.put(QUEUE, {
          ...entry,
          attempts: entry.attempts + 1,
          status: result.outcome === 'refused' ? 'refused' : 'synced',
          memberName: result.memberName ?? entry.label,
          reason: result.reason,
          lastError: null,
        });
      } catch (error) {
        // No connection, or the session ended: the attempt is untouched and
        // goes out once the same person (or kiosk) is back.
        if (error instanceof OfflineError || (error instanceof ApiError && error.status === 401)) {
          await db.put(QUEUE, { ...entry, status: 'queued' });
          notify();
          break;
        }
        await db.put(QUEUE, {
          ...entry,
          attempts: entry.attempts + 1,
          status: 'failed',
          lastError: error instanceof ApiError ? error.message : null,
        });
      }
      notify();
    }
    await pruneSynced(db, owner);
  } catch {
    // No IndexedDB here, or it failed: nothing was sent, nothing is lost.
  } finally {
    flushing = false;
    notify();
  }
  if (flushAgain) {
    flushAgain = false;
    await flushDeskQueue();
  }
}

async function pruneSynced(db: IDBPDatabase, owner: string): Promise<void> {
  const all = (await db.getAllFromIndex(QUEUE, 'ownerKey', owner)) as DeskQueueEntry[];
  const cutoff = Date.now() - SYNCED_KEEP_MS;
  for (const entry of all) {
    if ((entry.status === 'synced' || entry.status === 'refused') && entry.createdAt < cutoff) await db.delete(QUEUE, entry.key);
  }
}

/** Put failed attempts back in the queue and send them. */
export async function retryFailed(): Promise<void> {
  if (!activeOwner) return;
  const db = await database();
  const all = (await db.getAllFromIndex(QUEUE, 'ownerKey', activeOwner)) as DeskQueueEntry[];
  for (const entry of all) {
    if (entry.status === 'failed') await db.put(QUEUE, { ...entry, status: 'queued', lastError: null });
  }
  notify();
  await flushDeskQueue();
}

/** Take results that staff have seen off the list. Waiting attempts stay. */
export async function clearFinished(): Promise<void> {
  if (!activeOwner) return;
  const db = await database();
  const all = (await db.getAllFromIndex(QUEUE, 'ownerKey', activeOwner)) as DeskQueueEntry[];
  for (const entry of all) {
    if (entry.status === 'synced' || entry.status === 'refused') await db.delete(QUEUE, entry.key);
  }
  notify();
}

export function startDeskQueue(ownerKey: string, send: DeskSender): () => void {
  stopDeskQueue();
  activeOwner = ownerKey;
  sender = send;
  // On reconnect, on return to the tab, and on a timer for attempts still
  // waiting (a send can fail just as the connection comes back). Only waiting
  // attempts go out, each with its own idempotency key.
  onlineHandler = () => void flushDeskQueue();
  visibilityHandler = () => {
    if (document.visibilityState === 'visible') void flushDeskQueue();
  };
  window.addEventListener('online', onlineHandler);
  document.addEventListener('visibilitychange', visibilityHandler);
  flushTimer = window.setInterval(() => void flushDeskQueue(), DESK_QUEUE_RETRY_MS);
  void flushDeskQueue();
  notify();
  return stopDeskQueue;
}

export function stopDeskQueue(): void {
  if (onlineHandler) window.removeEventListener('online', onlineHandler);
  if (visibilityHandler) document.removeEventListener('visibilitychange', visibilityHandler);
  if (flushTimer !== null) window.clearInterval(flushTimer);
  onlineHandler = null;
  visibilityHandler = null;
  flushTimer = null;
  activeOwner = null;
  sender = null;
  notify();
}

export interface DeskQueueCounts {
  queued: number;
  sending: number;
  synced: number;
  refused: number;
  failed: number;
}

export function countByStatus(entries: DeskQueueEntry[]): DeskQueueCounts {
  const counts: DeskQueueCounts = { queued: 0, sending: 0, synced: 0, refused: 0, failed: 0 };
  for (const entry of entries) counts[entry.status] += 1;
  return counts;
}

export function useDeskQueue(): { entries: DeskQueueEntry[]; counts: DeskQueueCounts } {
  const [entries, setEntries] = useState<DeskQueueEntry[]>([]);
  useEffect(() => {
    let alive = true;
    const read = (): void => {
      void deskQueueEntries().then((next) => {
        if (alive) setEntries(next);
      });
    };
    read();
    const unsubscribe = subscribeToDeskQueue(read);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);
  return { entries, counts: countByStatus(entries) };
}

/* — The saved roster, for offline search and the cached-pass check ———— */

/** A roster older than this is not "recent": offline search says there is none. */
export const ROSTER_FRESH_MS = 24 * 3_600_000;

const rosterKey = (ownerKey: string): string => `roster:${ownerKey}`;

export async function saveRoster(ownerKey: string, roster: DeskRoster): Promise<void> {
  try {
    const db = await database();
    await db.put(CACHE, roster, rosterKey(ownerKey));
  } catch {
    /* without IndexedDB there is simply no offline search */
  }
}

/** The saved roster when it is recent enough to search, otherwise null. */
export async function readRecentRoster(ownerKey: string, nowMs = Date.now()): Promise<DeskRoster | null> {
  try {
    const db = await database();
    const roster = (await db.get(CACHE, rosterKey(ownerKey))) as DeskRoster | undefined;
    if (!roster) return null;
    return nowMs - Date.parse(roster.savedAt) <= ROSTER_FRESH_MS ? roster : null;
  } catch {
    return null;
  }
}

/** Name, member number; at most `limit` matches. */
export function searchRoster(roster: DeskRoster, query: string, limit = 12): DeskRoster['items'] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  return roster.items.filter((m) => m.name.toLowerCase().includes(q) || m.memberNo.toLowerCase().includes(q)).slice(0, limit);
}

/**
 * Sign-out on a shared desk PC: forget every saved roster and every result.
 * Attempts not yet sent stay, under their owner's key, so they go out when
 * that person (or kiosk) is back; nobody else can send or see them.
 */
export async function clearDeskData(): Promise<void> {
  stopDeskQueue();
  const db = await database();
  await db.clear(CACHE);
  const all = (await db.getAll(QUEUE)) as DeskQueueEntry[];
  for (const entry of all) {
    if (entry.status === 'synced' || entry.status === 'refused') await db.delete(QUEUE, entry.key);
  }
  notify();
}

/**
 * The member a pass code names, read without checking its signature: only to
 * find them in the saved roster for the owner's "admit on cached pass" rule.
 * The server checks the signature at sync, and a forged code is refused then.
 */
export function peekPassMemberId(token: string): string | null {
  const [encoded] = token.trim().split('.');
  if (!encoded) return null;
  try {
    const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))) as { memberId?: unknown };
    return typeof payload.memberId === 'string' ? payload.memberId : null;
  } catch {
    return null;
  }
}
