import { api } from './api';
import { openingScreen } from './paths';

/**
 * The opening screen's data, requested at boot beside /me (S12, K-73).
 *
 * Without this, a member who opens Home, Pass, Book or Workout waits for the
 * main chunk, then /me, then the screen's chunk and render, and only then does
 * the screen ask for its data: three round trips before the largest paint.
 * main.tsx starts the screen's read as soon as the main chunk runs (only when
 * this browser has signed in before), and the screen's query takes that
 * answer instead of asking again.
 *
 * The early read never ends the session on its own: a 401 is left to /me,
 * and any failure makes the screen ask again the normal way, so the error it
 * shows (offline, refused, not licensed) is the usual one.
 */
const OPENING_DATA: Array<[RegExp, string]> = [
  [/^\/$/, '/member/home'],
  [/^\/pass\/?$/, '/member/pass'],
  [/^\/book\/?$/, '/member/schedule'],
  [/^\/workout\/?$/, '/member/training/plan'],
];

/** An early answer is used only this long after it was asked for. */
const FRESH_MS = 30_000;

const pending = new Map<string, { at: number; answer: Promise<unknown> }>();

/** Starts the read for the screen this URL opens, if it is one of the above. Never throws. */
export function prefetchOpeningData(pathname: string, now = Date.now()): void {
  // A link with a query (?mode=freestyle, a chosen date) wants other data.
  if (typeof window !== 'undefined' && window.location.search) return;
  const path = openingScreen(pathname, OPENING_DATA);
  if (!path) return;
  const answer = api<unknown>(path, { beforeSession: true });
  answer.catch(() => undefined);
  pending.set(path, { at: now, answer });
}

/**
 * The screen's read: the early answer for this path if there is a fresh one
 * (used once), otherwise a normal request. A failed early read is asked again.
 */
export function openingData<T>(path: string, now = Date.now()): Promise<T> {
  const early = pending.get(path);
  pending.delete(path);
  if (!early || now - early.at > FRESH_MS) return api<T>(path);
  return (early.answer as Promise<T>).catch(() => api<T>(path));
}

/** Tests only. */
export function forgetOpeningData(): void {
  pending.clear();
}
