import { useEffect } from 'react';
import type { Viewer } from '@shark/contracts';
import { isLocale, type Locale } from '@shark/i18n';
import { ApiError, api } from './api';
import { useLocale } from './i18n';
import { useSession } from './store';

/**
 * The member's language, saved on the server (S08).
 *
 * - Choosing on Profile switches the screen at once, remembers the choice on
 *   this phone (Hindi too, although it is a draft translation: the member
 *   picked it), and saves it to `viewer.preferences.locale`.
 * - Offline, or when the save fails on the way, the choice stays on the phone
 *   and is marked unsent for this person. It is sent when the phone is back
 *   online, or on the next start.
 * - Signed in, the saved choice wins over this phone's (a member who chose
 *   Hindi on another phone gets Hindi here), except for this person's own
 *   unsent choice, which is newer.
 * - A choice is never made for the member: with nothing saved, the phone's own
 *   choice (or the browser's language, which never selects Hindi while it is a
 *   draft) stays, and nothing is sent.
 */

export const LOCALE_PENDING_KEY = 'shark.member.locale.pending';

interface Pending {
  userId: string;
  locale: Locale;
}

function readPending(): Pending | null {
  try {
    const raw = localStorage.getItem(LOCALE_PENDING_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<Pending>;
    return typeof value.userId === 'string' && isLocale(value.locale) ? { userId: value.userId, locale: value.locale } : null;
  } catch {
    return null;
  }
}

function writePending(pending: Pending | null): void {
  try {
    if (pending) localStorage.setItem(LOCALE_PENDING_KEY, JSON.stringify(pending));
    else localStorage.removeItem(LOCALE_PENDING_KEY);
  } catch {
    /* Private mode: the choice still applies for this visit. */
  }
}

/** This person's unsent choice, if any. */
export function pendingLocaleFor(userId: string): Locale | null {
  const pending = readPending();
  return pending && pending.userId === userId ? pending.locale : null;
}

export type SaveOutcome = 'saved' | 'queued' | 'failed';

let inFlight: Promise<SaveOutcome> | null = null;

async function send(userId: string, locale: Locale): Promise<SaveOutcome> {
  try {
    const { viewer } = await api<{ viewer: Viewer }>('/me/preferences', { method: 'PATCH', body: { locale } });
    const current = useSession.getState().viewer;
    // Only clear what was sent: a later choice made while this was in flight stays unsent.
    if (pendingLocaleFor(userId) === locale) writePending(null);
    if (current && current.userId === viewer.userId) useSession.getState().setViewer({ ...current, preferences: viewer.preferences });
    return 'saved';
  } catch (error) {
    // The server refused it outright (not a connection problem): sending again will not help.
    if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
      if (pendingLocaleFor(userId) === locale) writePending(null);
      return 'failed';
    }
    return 'queued';
  }
}

/**
 * The member chose a language on Profile. The screen switches whatever
 * happens; the answer says whether the server has it yet.
 */
export async function chooseLanguage(locale: Locale): Promise<SaveOutcome> {
  void useLocale.getState().setLocale(locale, { persistence: 'device' });
  const viewer = useSession.getState().viewer;
  if (!viewer) return 'queued';
  writePending({ userId: viewer.userId, locale });
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'queued';
  return send(viewer.userId, locale);
}

/** Send this person's unsent choice, once at a time. */
export function flushPendingLocale(): Promise<SaveOutcome> | null {
  const viewer = useSession.getState().viewer;
  if (!viewer) return null;
  const locale = pendingLocaleFor(viewer.userId);
  if (!locale) return null;
  if (!inFlight) {
    inFlight = send(viewer.userId, locale).finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

/**
 * What language a signed-in member should see: their own unsent choice, else
 * the one saved on the server, else nothing (leave the phone's choice alone).
 */
export function preferredLocale(viewer: Pick<Viewer, 'userId' | 'preferences'>): Locale | null {
  const pending = pendingLocaleFor(viewer.userId);
  if (pending) return pending;
  const saved = viewer.preferences.locale;
  return saved && isLocale(saved) ? saved : null;
}

/** Keeps the app's language in step with the signed-in member's saved choice. */
export function useLocalePreference(): void {
  const userId = useSession((s) => s.viewer?.userId ?? null);
  const saved = useSession((s) => s.viewer?.preferences.locale ?? null);

  useEffect(() => {
    const viewer = useSession.getState().viewer;
    if (!viewer || !userId) return;
    const wanted = preferredLocale(viewer);
    if (wanted && wanted !== useLocale.getState().locale) void useLocale.getState().setLocale(wanted, { persistence: 'device' });
    if (pendingLocaleFor(userId)) void flushPendingLocale();
  }, [userId, saved]);

  useEffect(() => {
    if (!userId) return;
    const retry = (): void => void flushPendingLocale();
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [userId]);
}
