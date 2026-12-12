/**
 * Time helpers. Every stored timestamp is epoch milliseconds UTC; every
 * user-facing date is computed in the *branch's* timezone, never the server's.
 */

import { formatCalendarDate } from '@shark/domain';

export const now = (): number => Date.now();

export const iso = (ms: number): string => new Date(ms).toISOString();

// Intl formatter construction is materially more expensive than formatting.
// These are pure timezone rules, not cached business decisions, and can be
// safely reused for the life of the process.
const zonedFormatters = new Map<string, Intl.DateTimeFormat>();
function zonedFormatter(key: string, timeZone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const cacheKey = `${key}\u0000${timeZone}`;
  const existing = zonedFormatters.get(cacheKey);
  if (existing) return existing;
  const created = new Intl.DateTimeFormat(key === 'date' || key === 'offset' ? 'en-CA' : 'en-GB', { timeZone, ...options });
  zonedFormatters.set(cacheKey, created);
  return created;
}

/** Whether this runtime can resolve an IANA timezone name or accepted alias.
 *
 * `Intl` is deliberately the authority: a copied timezone list goes stale as
 * governments change rules, while this preserves valid stored aliases (for
 * example both Asia/Kolkata and Asia/Calcutta) exactly as supplied.
 */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function isoDate(ms: number, timeZone: string): string {
  return zonedFormatter('date', timeZone, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ms);
}

export function localTime(ms: number, timeZone: string): string {
  return zonedFormatter('time', timeZone, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(ms);
}

/** Minutes past midnight in the given zone. Drives opening-hours checks. */
export function localMinutes(ms: number, timeZone: string): number {
  const [h, m] = localTime(ms, timeZone).split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** 0 = Monday. */
export function localDayIndex(ms: number, timeZone: string): number {
  const name = zonedFormatter('weekday', timeZone, { weekday: 'short' }).format(ms);
  const order = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const idx = order.indexOf(name);
  return idx === -1 ? 0 : idx;
}

export function localHour(ms: number, timeZone: string): number {
  return Number(zonedFormatter('hour', timeZone, { hour: '2-digit', hour12: false }).format(ms));
}

/**
 * The instant a local calendar day begins, as epoch milliseconds.
 *
 * Reporting periods are stated as dates — "1 to 31 August" — but every stored
 * timestamp is epoch ms UTC, so a range has to be turned into two instants
 * before anything can be summed. Doing that in the server's zone is how a
 * 23:30 sale in Bengaluru lands in the previous day's takings when the process
 * happens to run in UTC, and why the same report gives two answers depending
 * on where it is run.
 *
 * The offset is found by asking `Intl` what the wall clock reads in that zone
 * at a candidate instant and correcting by the difference. Two passes settle
 * it, which matters on the days a zone shifts: the first guess can land on the
 * wrong side of a DST boundary and the second pass pulls it back.
 */
export function startOfLocalDay(isoDay: string, timeZone: string): number {
  const [y, m, d] = isoDay.split('-').map(Number);
  const utcGuess = Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1);

  const offsetAt = (ms: number): number => {
    // What the wall clock in `timeZone` reads at this instant, read back as if
    // it were UTC. The gap between the two is the zone's offset there.
    const parts = zonedFormatter('offset', timeZone, {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hour12: false,
    }).formatToParts(ms);
    const at = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? 0);
    // `hour12: false` yields 24 for midnight in some environments.
    const hour = at('hour') % 24;
    return Date.UTC(at('year'), at('month') - 1, at('day'), hour, at('minute'), at('second')) - ms;
  };

  let ms = utcGuess - offsetAt(utcGuess);
  ms = utcGuess - offsetAt(ms);
  return ms;
}

/** Resolve a wall-clock minute on a local calendar day to its UTC instant.
 *
 * The correction loop handles ordinary offset changes without assuming every
 * local day is 24 hours. If the requested minute is skipped by a spring DST
 * transition, the bounded fallback returns the first real local minute after
 * the gap. During an autumn fold it returns the first occurrence.
 */
export function localClockOnDay(isoDay: string, clock: string, timeZone: string): number {
  const [hour, minute] = clock.split(':').map(Number);
  if (
    !Number.isInteger(hour) || !Number.isInteger(minute) ||
    hour! < 0 || hour! > 23 || minute! < 0 || minute! > 59
  ) {
    throw new RangeError(`Invalid local clock: ${clock}`);
  }

  const targetMinutes = hour! * 60 + minute!;
  let candidate = startOfLocalDay(isoDay, timeZone) + targetMinutes * MINUTE;
  const seen = new Set<number>();
  for (let pass = 0; pass < 4; pass += 1) {
    if (isoDate(candidate, timeZone) === isoDay && localMinutes(candidate, timeZone) === targetMinutes) return candidate;
    if (seen.has(candidate)) break;
    seen.add(candidate);
    const actualDay = isoDate(candidate, timeZone);
    const correction = daysBetween(actualDay, isoDay) * DAY + (targetMinutes - localMinutes(candidate, timeZone)) * MINUTE;
    candidate += correction;
  }

  const from = startOfLocalDay(isoDay, timeZone);
  const to = startOfLocalDay(addDays(isoDay, 1), timeZone);
  for (let instant = from; instant < to; instant += MINUTE) {
    if (isoDate(instant, timeZone) === isoDay && localMinutes(instant, timeZone) >= targetMinutes) return instant;
  }
  throw new RangeError(`Could not resolve ${isoDay} ${clock} in ${timeZone}.`);
}

/** The half-open range [from, to) covering whole local days, inclusive of `toDay`. */
export function localDayRange(fromDay: string, toDay: string, timeZone: string): { from: number; to: number } {
  return { from: startOfLocalDay(fromDay, timeZone), to: startOfLocalDay(addDays(toDay, 1), timeZone) };
}

/** The next local calendar day as a half-open UTC instant range.
 *
 * This intentionally does not add 24 hours. On DST transitions a local day
 * can be 23 or 25 hours, while "tomorrow's class" still means the next date
 * on the branch calendar.
 */
export function nextLocalDayRange(atMs: number, timeZone: string): { day: string; from: number; to: number } {
  const day = addDays(isoDate(atMs, timeZone), 1);
  return { day, from: startOfLocalDay(day, timeZone), to: startOfLocalDay(addDays(day, 1), timeZone) };
}

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
}

export function startOfWeek(isoDay: string): string {
  const d = new Date(`${isoDay}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/** "2h ago", "yesterday" — used wherever the exact stamp is noise.
 *
 *  Under an hour it is elapsed time ("just now", "45m ago"). From an hour on
 *  it names the calendar day in `timeZone`, the branch's (lib/branch-time.ts):
 *  earlier today is "5h ago", the previous local date is "yesterday", two to
 *  six dates back is "3 days ago", and from the seventh date back it is the
 *  date itself. "Yesterday" is a date, not 24–48 hours elapsed: 23:30 on the
 *  13th seen at 00:30 on the 15th is two days ago, and 22:00 seen at 00:30 the
 *  next morning is yesterday. The zone is required because every one of those
 *  boundaries is a local midnight; a UTC default dated a 05:15 IST visit the
 *  day before. */
export function relativeTime(ms: number, from: number, timeZone: string): string {
  const delta = from - ms;
  if (delta < MINUTE) return 'just now';
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)}m ago`;
  const day = isoDate(ms, timeZone);
  const daysBack = daysBetween(day, isoDate(from, timeZone));
  // <= 0, not === 0: a zone that falls back across midnight repeats an hour of
  // the previous date, and a 25-hour local day can hold 24h of elapsed time.
  if (daysBack <= 0) return `${Math.floor(delta / HOUR)}h ago`;
  if (daysBack === 1) return 'yesterday';
  if (daysBack < 7) return `${daysBack} days ago`;
  return formatCalendarDate(day, 'short');
}

export function durationLabel(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function clock(sec: number): string {
  const m = Math.floor(sec / 60);
  return `${m}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
}
