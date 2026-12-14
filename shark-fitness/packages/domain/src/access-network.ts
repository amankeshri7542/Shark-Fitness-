/* ============================================================================
   Network access: which branches of a gym a plan opens, and how often
   (PRD-v3 §3 "network access": any branch, listed branches, N visits per
   period at other branches; GAP-ANALYSIS "Multi-tenant model", "Memberships").

   A plan's `access.allBranches` / `access.branchIds` say where the plan is
   *sold* (`planSoldAt`, the console's "Available at every branch"). They were
   never read by the door, and reading them there now would open every branch
   to every member of a plan sold everywhere: a decision for the owner, not the
   build. So where a member may *enter* is its own setting, `access.network`,
   and a plan without it behaves exactly as before: home branch plus any branch
   staff granted the member (`member_branches`).

   Everything here is pure: the caller counts visits, this module decides.
   ========================================================================= */

import type { AccessBasis } from '@shark/contracts';

export type NetworkMode = 'home' | 'listed' | 'all';
export type NetworkPeriod = 'week' | 'month';

export interface NetworkRules {
  /** `home`: the home branch only; `listed`: home plus `branchIds`;
   *  `all`: every branch of the gym. */
  mode: NetworkMode;
  /** Unlimited branches beyond home, for `listed`. Empty otherwise. */
  branchIds: readonly string[];
  /** Visits allowed at any other branch of the gym, per period. Null: none. */
  visitsElsewhere: { visits: number; period: NetworkPeriod } | null;
}

/** What a plan without `access.network` means: the behaviour before S04. */
export const HOME_ONLY_NETWORK: NetworkRules = { mode: 'home', branchIds: [], visitsElsewhere: null };


export interface NetworkMember {
  homeBranchId: string;
  /** Branches staff granted this member individually (`member_branches`). */
  grantedBranchIds: readonly string[];
}

/** The rules a stored plan carries, or the pre-S04 behaviour when it carries none. */
export function networkRulesOf(access: { network?: NetworkRules | null } | null | undefined): NetworkRules {
  return access?.network ?? HOME_ONLY_NETWORK;
}

/**
 * Whether this branch is open to the member without any count, and why.
 * Null means "not without limit": the visits-elsewhere allowance decides.
 *
 * Home first, then a staff grant, then the plan: the most specific reason is
 * the one reception reads, so a member at home never reads as a network visit.
 */
export function unlimitedBasis(member: NetworkMember, rules: NetworkRules, branchId: string): AccessBasis | null {
  if (branchId === member.homeBranchId) return 'home_branch';
  if (member.grantedBranchIds.includes(branchId)) return 'granted_branch';
  if (rules.mode === 'all') return 'all_branches';
  if (rules.mode === 'listed' && rules.branchIds.includes(branchId)) return 'listed_branch';
  return null;
}

/** Whether a visit at this branch counts against the visits-elsewhere allowance. */
export function countsAsVisitElsewhere(member: NetworkMember, rules: NetworkRules, branchId: string): boolean {
  return unlimitedBasis(member, rules, branchId) === null;
}

export type NetworkVerdict =
  | { allowed: true; basis: AccessBasis }
  | { allowed: false; reason: 'denied_branch_not_permitted' | 'denied_network_visits_used' };

/**
 * The branch step of the door decision.
 *
 * `visitsElsewhereUsed` is the number of entries already let in this period at
 * branches outside the unlimited set, before this one. The Nth visit is
 * allowed; the (N+1)th is refused with its own reason, so reception can tell
 * "your plan does not include this branch" from "you have used this month's
 * visits here".
 */
export function networkVerdict(
  member: NetworkMember,
  rules: NetworkRules,
  branchId: string,
  visitsElsewhereUsed: number,
): NetworkVerdict {
  const basis = unlimitedBasis(member, rules, branchId);
  if (basis) return { allowed: true, basis };
  if (!rules.visitsElsewhere || rules.visitsElsewhere.visits <= 0) {
    return { allowed: false, reason: 'denied_branch_not_permitted' };
  }
  if (visitsElsewhereUsed >= rules.visitsElsewhere.visits) {
    return { allowed: false, reason: 'denied_network_visits_used' };
  }
  return { allowed: true, basis: 'network_visit' };
}

/** A plan's weekly cap (`access.visitsPerWeek`). Null is no cap. */
export function weeklyLimitReached(limit: number | null | undefined, usedThisWeek: number): boolean {
  return limit !== null && limit !== undefined && usedThisWeek >= limit;
}

/* ——— Periods, in a branch's local calendar ———————————————————— */

export interface LocalPeriod {
  /** First local day of the period, inclusive. */
  fromDay: string;
  /** First local day after the period. */
  toDay: string;
  /** The same range as instants: [fromMs, toMs). */
  fromMs: number;
  toMs: number;
}

const dayFormatters = new Map<string, Intl.DateTimeFormat>();
const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

/** The local calendar date of an instant in a zone, `YYYY-MM-DD`. */
export function localDayOf(atMs: number, timeZone: string): string {
  let formatter = dayFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormatters.set(timeZone, formatter);
  }
  return formatter.format(atMs);
}

/** The instant a local calendar day begins. Two passes settle a DST edge. */
export function localDayStartMs(isoDay: string, timeZone: string): number {
  let formatter = offsetFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hour12: false,
    });
    offsetFormatters.set(timeZone, formatter);
  }
  const zoned = formatter;
  const [y, m, d] = isoDay.split('-').map(Number);
  const utcGuess = Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1);
  const offsetAt = (ms: number): number => {
    const parts = zoned.formatToParts(ms);
    const at = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? 0);
    return Date.UTC(at('year'), at('month') - 1, at('day'), at('hour') % 24, at('minute'), at('second')) - ms;
  };
  let ms = utcGuess - offsetAt(utcGuess);
  ms = utcGuess - offsetAt(ms);
  return ms;
}

function shiftDay(isoDay: string, days: number): string {
  const d = new Date(`${isoDay}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The week (Monday to Sunday) or calendar month containing `atMs`, read in
 * `timeZone`. A visit at 23:50 on a Sunday in Bengaluru is in that week even
 * though it is already Monday in some other zone: the boundary is local
 * midnight, never UTC midnight.
 */
export function localPeriod(atMs: number, timeZone: string, period: NetworkPeriod): LocalPeriod {
  const today = localDayOf(atMs, timeZone);
  let fromDay: string;
  let toDay: string;
  if (period === 'week') {
    const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // 0 = Monday
    fromDay = shiftDay(today, -weekday);
    toDay = shiftDay(fromDay, 7);
  } else {
    const [y, m] = today.split('-').map(Number);
    fromDay = `${today.slice(0, 7)}-01`;
    const next = new Date(Date.UTC(y ?? 1970, m ?? 1, 1));
    toDay = next.toISOString().slice(0, 10);
  }
  return { fromDay, toDay, fromMs: localDayStartMs(fromDay, timeZone), toMs: localDayStartMs(toDay, timeZone) };
}
