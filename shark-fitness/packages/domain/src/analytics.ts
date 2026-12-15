/* ============================================================================
   Owner analytics (S10): the pure rules behind the roll-up dashboard.

   Every definition here is stated so that a figure can be recomputed by hand
   from the rows, and none of them carries a business number: there is no
   "inactive for N days" threshold anywhere (PRD-v3 §13 numbers are the
   owner's). Where a threshold would usually be invented, the definition uses
   an event that really happened instead.
   ========================================================================= */

import { rateBp } from './reports.js';

/* ---------------------------------------------------------------------------
   Membership coverage
   ------------------------------------------------------------------------- */

/** The membership fields coverage is decided from. Dates are branch-local `YYYY-MM-DD`. */
export interface CoverageTerm {
  state: string;
  startedOn: string;
  endsOn: string | null;
  cancelEffectiveOn: string | null;
}

/** States of a term that was never sold: a draft, or a renewal still waiting for its payment. */
export const UNSOLD_MEMBERSHIP_STATES: readonly string[] = ['draft', 'pending_payment'];

/**
 * Whether a term covers a calendar day: it was sold, it had started, it had
 * not ended, and any cancellation had not yet taken effect. A frozen (paused)
 * term still covers the day: the person is still a member, which is what
 * retention asks. Coverage is read from the dates the term carries, so the
 * answer for a past day does not depend on what state the term is in today.
 */
export function coversDay(term: CoverageTerm, day: string): boolean {
  if (UNSOLD_MEMBERSHIP_STATES.includes(term.state)) return false;
  if (term.startedOn > day) return false;
  if (term.endsOn !== null && term.endsOn < day) return false;
  if (term.cancelEffectiveOn !== null && term.cancelEffectiveOn <= day) return false;
  return true;
}

/* ---------------------------------------------------------------------------
   New, renewed, won back, churned
   ------------------------------------------------------------------------- */

export type JoinKind = 'new' | 'renewed' | 'won_back';

/**
 * What kind of sale a term is.
 *
 * - `renewed`: it continues an earlier term (`previousMembershipId` is set).
 * - `new`: the member had no sold term before this one.
 * - `won_back`: the member had an earlier term, and this one does not continue it.
 */
export function joinKindOf(term: { previousMembershipId: string | null }, hadEarlierTerm: boolean): JoinKind {
  if (term.previousMembershipId) return 'renewed';
  return hadEarlierTerm ? 'won_back' : 'new';
}

/**
 * Whether a member churned when a term ended on `endedOn` (its move into
 * `expired` or `cancelled`), judged on `asOf` (the last day of the report).
 *
 * Churned means: by `asOf` the member has no other sold term that covers
 * `asOf` or any day after `endedOn` up to it. A renewal bought before the old
 * term ran out, or a new term started inside the period, means they stayed.
 * There is no grace threshold: a member who comes back later is counted as
 * won back in the period they return, so no number has to be invented.
 */
export function churnedAfter(endedOn: string, asOf: string, otherTerms: readonly CoverageTerm[]): boolean {
  for (const term of otherTerms) {
    if (UNSOLD_MEMBERSHIP_STATES.includes(term.state)) continue;
    if (term.startedOn > asOf) continue;
    const lastDay = minDay(term.endsOn, term.cancelEffectiveOn ? previousDay(term.cancelEffectiveOn) : null);
    if (lastDay === null || lastDay > endedOn) return false;
  }
  return true;
}

function minDay(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return a < b ? a : b;
}

function previousDay(day: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() - 1);
  return at.toISOString().slice(0, 10);
}

/* ---------------------------------------------------------------------------
   Months and cohorts
   ------------------------------------------------------------------------- */

/** `YYYY-MM` of a date. */
export const monthOfDay = (day: string): string => day.slice(0, 7);

/** The month `offset` months after `month` (`YYYY-MM`). */
export function addMonths(month: string, offset: number): string {
  const [y, m] = month.split('-').map(Number);
  const index = (y ?? 1970) * 12 + ((m ?? 1) - 1) + offset;
  const year = Math.floor(index / 12);
  return `${String(year).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/** Whole months from `from` to `to` (`YYYY-MM`); negative when `to` is earlier. */
export function monthSpan(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return ((ty ?? 0) - (fy ?? 0)) * 12 + ((tm ?? 0) - (fm ?? 0));
}

/** The last calendar day of a month (`YYYY-MM` → `YYYY-MM-DD`). */
export function lastDayOfMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, m ?? 1, 0)).toISOString().slice(0, 10);
}

/** Every month from `from` to `to` inclusive. */
export function monthsInRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let k = 0; k <= monthSpan(from, to); k += 1) out.push(addMonths(from, k));
  return out;
}

/** At most this many join months in one cohort table, and this many months on a curve. */
export const COHORT_MAX_MONTHS = 24;

export interface CohortPoint {
  /** Months since the join month (0 = the join month itself). */
  offset: number;
  month: string;
  /** The day coverage was read on: the month's last day, or today for the current month. */
  measuredOn: string;
  retained: number;
  retainedBp: number | null;
}

export interface CohortCurve {
  cohort: string;
  joined: number;
  points: CohortPoint[];
}

/**
 * One join month's retention curve: for each month from the join month to
 * the month of `today`, how many of the cohort held a term that covered the
 * last day of that month (or `today`, for the current month). Months after
 * `today` are not projected.
 */
export function cohortCurve(cohort: string, members: ReadonlyArray<readonly CoverageTerm[]>, today: string): CohortCurve {
  const last = Math.min(monthSpan(cohort, monthOfDay(today)), COHORT_MAX_MONTHS - 1);
  const points: CohortPoint[] = [];
  for (let offset = 0; offset <= last; offset += 1) {
    const month = addMonths(cohort, offset);
    const end = lastDayOfMonth(month);
    const measuredOn = end > today ? today : end;
    const retained = members.filter((terms) => terms.some((term) => coversDay(term, measuredOn))).length;
    points.push({ offset, month, measuredOn, retained, retainedBp: rateBp(retained, members.length) });
  }
  return { cohort, joined: members.length, points };
}

/* ---------------------------------------------------------------------------
   Peak hours
   ------------------------------------------------------------------------- */

/** Seven rows (Monday first) of 24 hourly counts, all zero. */
export function emptyHeatmap(): number[][] {
  return Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
}

/** The busiest weekday and hour, the earliest one on a tie; null when the map is empty. */
export function busiestSlot(heatmap: readonly (readonly number[])[]): { weekday: number; hour: number; visits: number } | null {
  let best: { weekday: number; hour: number; visits: number } | null = null;
  heatmap.forEach((row, weekday) =>
    row.forEach((visits, hour) => {
      if (visits > 0 && (!best || visits > best.visits)) best = { weekday, hour, visits };
    }),
  );
  return best;
}

/** Monday = 0, from a calendar date (a date's weekday does not depend on any zone). */
export function weekdayOfDay(day: string): number {
  return (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
}

/* ---------------------------------------------------------------------------
   Money
   ------------------------------------------------------------------------- */

/** Margin on a store sale: what it sold for (net of tax) less what it cost. Null without a sale. */
export function marginBp(netExTaxMinor: number, costMinor: number): number | null {
  return rateBp(netExTaxMinor - costMinor, netExTaxMinor);
}
