import type { Branch, Viewer } from '@shark/contracts';

/* ============================================================================
   Opening the console without a connection (S05).

   The console boots by asking the server who is signed in. A desk that loses
   its connection and then reloads would otherwise land on the sign-in screen
   with no way to record anyone. After each successful boot the console keeps
   who was signed in and their branches; a reload that cannot reach the server
   at all (not one the server refused) opens on that, so the desk can keep
   recording attempts for the offline queue. The server still decides every
   attempt at sync, and the session is checked again the moment it answers.

   Not kept during a support session, and forgotten at sign-out.
   ========================================================================= */

const KEY = 'shark.admin.offline-boot';
/** A snapshot older than this does not open the console: sign in again. */
export const OFFLINE_BOOT_MAX_AGE_MS = 12 * 3_600_000;

interface Snapshot {
  savedAt: number;
  viewer: Viewer;
  branches: Branch[];
}

export function saveOfflineBoot(viewer: Viewer, branches: Branch[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ savedAt: Date.now(), viewer, branches } satisfies Snapshot));
  } catch {
    /* private mode: the console simply needs a connection to open */
  }
}

export function readOfflineBoot(nowMs = Date.now()): { viewer: Viewer; branches: Branch[] } | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const snapshot = JSON.parse(raw) as Snapshot;
    if (!snapshot.viewer || !Array.isArray(snapshot.branches) || nowMs - snapshot.savedAt > OFFLINE_BOOT_MAX_AGE_MS) return null;
    return { viewer: snapshot.viewer, branches: snapshot.branches };
  } catch {
    return null;
  }
}

export function clearOfflineBoot(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing stored */
  }
}
