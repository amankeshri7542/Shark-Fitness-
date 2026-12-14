import type { AccessBasis, SettlementSettings } from '@shark/contracts';
import { localDayOf } from './access-network.js';

/**
 * Cross-branch settlement (S04 round 2, PRD-v3 §3).
 *
 * When a member is let in at a branch that is not their home branch, under a
 * rule that allows it (listed branch, every branch, a staff grant or one of the
 * plan's visits elsewhere), the home branch, which holds the member's money,
 * owes the visited branch. Each such visit is one ledger entry.
 *
 * - The rate is the owner's decision (PRD-v3 §13), kept in
 *   `tenants.policy.settlement`. The default is off: no entries at all.
 * - The amount is fixed on the entry when the visit happens, so a later rate
 *   change never rewrites what was owed.
 * - An entry belongs to the **visited branch's local month**: the service was
 *   delivered there, on that branch's calendar.
 * - Overrides do not settle: reception let the member in against the rules,
 *   and the audit log, not the ledger, is the record of that.
 * - No money moves. It is a ledger for the owner to settle between branches.
 */

export const SETTLEMENT_OFF: SettlementSettings = { mode: 'off', perVisitMinor: 0 };

/** The grant bases that are a visit at another branch under the plan's rules. */
export const SETTLING_BASES: readonly AccessBasis[] = ['listed_branch', 'all_branches', 'granted_branch', 'network_visit'];

export function settlementSettingsOf(policy: Record<string, unknown> | null | undefined): SettlementSettings {
  const raw = policy?.settlement as Partial<SettlementSettings> | undefined;
  if (!raw || typeof raw !== 'object') return { ...SETTLEMENT_OFF };
  const mode = raw.mode === 'per_visit' ? 'per_visit' : 'off';
  const perVisitMinor = Number.isSafeInteger(raw.perVisitMinor) && (raw.perVisitMinor ?? 0) >= 0 ? (raw.perVisitMinor as number) : 0;
  return { mode, perVisitMinor };
}

export interface SettlementVisit {
  homeBranchId: string;
  branchId: string;
  basis: string | null | undefined;
}

/** The entry a visit writes, or null when it writes none. */
export function settlementEntryFor(
  settings: SettlementSettings,
  visit: SettlementVisit,
): { owingBranchId: string; owedBranchId: string; amountMinor: number } | null {
  if (settings.mode !== 'per_visit') return null;
  if (visit.branchId === visit.homeBranchId) return null;
  if (!visit.basis || !(SETTLING_BASES as readonly string[]).includes(visit.basis)) return null;
  return { owingBranchId: visit.homeBranchId, owedBranchId: visit.branchId, amountMinor: settings.perVisitMinor };
}

/** The local month (`YYYY-MM`) an instant falls in at a branch. */
export function settlementMonth(atMs: number, timeZone: string): string {
  return localDayOf(atMs, timeZone).slice(0, 7);
}

/** Every month from `fromMonth` to `toMonth`, inclusive; empty when reversed. */
export function monthsBetween(fromMonth: string, toMonth: string): string[] {
  const months: string[] = [];
  let [year, month] = fromMonth.split('-').map(Number) as [number, number];
  const [endYear, endMonth] = toMonth.split('-').map(Number) as [number, number];
  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push(`${year}-${String(month).padStart(2, '0')}`);
    month += 1;
    if (month === 13) { month = 1; year += 1; }
    if (months.length > 240) break;
  }
  return months;
}

export interface SettlementLedgerRow {
  month: string;
  owingBranchId: string;
  owedBranchId: string;
  amountMinor: number;
}

export interface SettlementBucket {
  month: string;
  owingBranchId: string;
  owedBranchId: string;
  visits: number;
  amountMinor: number;
}

/** Per month and branch pair, plus per pair across the range and the total. */
export function summariseSettlements(rows: readonly SettlementLedgerRow[]): {
  byMonth: SettlementBucket[];
  byPair: Array<Omit<SettlementBucket, 'month'>>;
  total: { visits: number; amountMinor: number };
} {
  const byMonth = new Map<string, SettlementBucket>();
  const byPair = new Map<string, Omit<SettlementBucket, 'month'>>();
  const total = { visits: 0, amountMinor: 0 };
  for (const row of rows) {
    const pairKey = `${row.owingBranchId}>${row.owedBranchId}`;
    const monthKey = `${row.month}|${pairKey}`;
    const bucket = byMonth.get(monthKey) ?? { month: row.month, owingBranchId: row.owingBranchId, owedBranchId: row.owedBranchId, visits: 0, amountMinor: 0 };
    bucket.visits += 1;
    bucket.amountMinor += row.amountMinor;
    byMonth.set(monthKey, bucket);
    const pair = byPair.get(pairKey) ?? { owingBranchId: row.owingBranchId, owedBranchId: row.owedBranchId, visits: 0, amountMinor: 0 };
    pair.visits += 1;
    pair.amountMinor += row.amountMinor;
    byPair.set(pairKey, pair);
    total.visits += 1;
    total.amountMinor += row.amountMinor;
  }
  return { byMonth: [...byMonth.values()], byPair: [...byPair.values()], total };
}
