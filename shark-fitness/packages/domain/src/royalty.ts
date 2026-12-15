/* ============================================================================
   Franchise royalty (S10, PRD-v3 §3 and §9).

   Mechanism only. Whether a branch is a franchise, what its royalty is and on
   what, the fee, the minimum and any GST on the royalty are the owner's
   figures (PRD-v3 §13). Nothing here holds a rate: every rule is null until
   the owner writes one, and a month with no rule has no royalty (null), never
   a royalty of zero.

   A rule has a percentage part, a flat monthly fee, or both ("a mix"):

   - percentage: one rate per revenue category the rule lists, on one basis.
     `collected` is money received in the month (payments less refunds), net
     of GST; `billed` is the taxable value of invoices issued in the month,
     less credit notes issued in the month. Store sales come from the till
     (POS orders less returns, net of GST) under both bases, because a till
     sale is billed and collected at once.
   - flat fee: an amount per calendar month.
   - minimum: the least the month's royalty may be under that rule.

   Decisions (docs/phases/S10/PHASE-NOTES-franchise.md):

   1. Months and days are the branch's local calendar. Every amount is dated
      by the branch-local day it happened on.
   2. A rule change mid-month splits the month into segments, one per rule.
      Percentages need no proration: each amount is charged at the rule in
      force on its own day. The flat fee and the minimum are prorated by the
      days the rule was in force: fee × days ÷ days in the month, rounded half
      up to whole paise. Days covered by no rule owe nothing.
   3. Rounding is per segment and category: basis × rate, rounded half away
      from zero to whole paise. A refund-heavy category can be negative and
      credits its own rate; a segment's percentage royalty is never below
      zero (an overall credit is not carried forward).
   4. Segment royalty = max(percentage + prorated fee, prorated minimum).
   5. GST on the royalty is shown only when the rule carries a rate:
      royalty × rate, rounded half up. No rate means no GST line (null).
   ========================================================================= */

export const REVENUE_CATEGORIES = ['membership', 'credit_packs', 'class_fees', 'store', 'other'] as const;
export type RevenueCategory = (typeof REVENUE_CATEGORIES)[number];

export const ROYALTY_BASES = ['collected', 'billed'] as const;
export type RoyaltyBasis = (typeof ROYALTY_BASES)[number];

/** The most a rate may be: 100 % of the basis. Anything above is refused, not capped. */
export const MAX_ROYALTY_RATE_BP = 10_000;
/** A flat fee or minimum above ₹10 crore a month is a typing error, not a franchise term. */
export const MAX_ROYALTY_AMOUNT_MINOR = 1_000_000_000;

/**
 * The category an invoice's revenue falls in, from what raised it.
 *
 * Invoices raised by the till (`pos_order`, an on-account sale) are not a
 * category of their own: the till's orders are the store category, so those
 * invoices and the payments against them are left out (`null`) rather than
 * counted twice.
 */
export function revenueCategoryOfInvoice(refType: string | null | undefined): RevenueCategory | null {
  switch (refType) {
    case 'membership':
      return 'membership';
    case 'credit_pack':
      return 'credit_packs';
    case 'class_fee':
    case 'bookings':
      return 'class_fees';
    case 'pos_order':
      return null;
    default:
      return 'other';
  }
}

export interface RoyaltyTerms {
  /** The basis of the percentage part; null when the rule has no percentage. */
  basis: RoyaltyBasis | null;
  /** Category → basis points. A category not listed does not count. */
  categoryRatesBp: Partial<Record<RevenueCategory, number>>;
  flatFeeMinor: number | null;
  minimumMinor: number | null;
  gstRateBp: number | null;
}

export interface RoyaltyRuleVersion extends RoyaltyTerms {
  id: string;
  /** First branch-local day, YYYY-MM-DD. */
  effectiveFrom: string;
  /** Last branch-local day, inclusive; null for open-ended. */
  effectiveTo: string | null;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONTH = /^\d{4}-\d{2}$/;

export function isIsoDay(value: string): boolean {
  if (!ISO_DAY.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function isIsoMonth(value: string): boolean {
  return ISO_MONTH.test(value) && isIsoDay(`${value}-01`);
}

/**
 * Why a rule's terms cannot be saved, or null when they can. Refuses rather
 * than corrects: a rate of 0, a negative or absurd rate, a minimum with no
 * percentage to lift, or a rule that charges nothing at all.
 */
export function royaltyTermsProblem(terms: RoyaltyTerms): string | null {
  const rates = Object.entries(terms.categoryRatesBp);
  for (const [category, rate] of rates) {
    if (!(REVENUE_CATEGORIES as readonly string[]).includes(category)) return `${category} is not a revenue category.`;
    if (!Number.isInteger(rate) || rate <= 0 || rate > MAX_ROYALTY_RATE_BP) {
      return 'A royalty rate is a whole number of basis points above 0 and at most 10,000 (100 %).';
    }
  }
  if (terms.basis === null && rates.length > 0) return 'A percentage needs a basis: collected or billed revenue.';
  if (terms.basis !== null && rates.length === 0) return 'A basis needs at least one revenue category with a rate.';
  for (const amount of [terms.flatFeeMinor, terms.minimumMinor]) {
    if (amount !== null && (!Number.isInteger(amount) || amount <= 0 || amount > MAX_ROYALTY_AMOUNT_MINOR)) {
      return 'A fee or minimum is a whole amount in paise above 0 and at most ₹10,00,00,000.';
    }
  }
  if (terms.minimumMinor !== null && terms.basis === null) {
    return 'A minimum applies to a percentage royalty; a flat fee alone needs no minimum.';
  }
  if (terms.basis === null && terms.flatFeeMinor === null) return 'A royalty rule needs a percentage, a flat fee or both.';
  if (terms.gstRateBp !== null && (!Number.isInteger(terms.gstRateBp) || terms.gstRateBp < 0 || terms.gstRateBp > MAX_ROYALTY_RATE_BP)) {
    return 'A GST rate is a whole number of basis points from 0 to 10,000.';
  }
  return null;
}

/** Whether two rules share at least one day. */
export function royaltyRulesOverlap(
  a: { effectiveFrom: string; effectiveTo: string | null },
  b: { effectiveFrom: string; effectiveTo: string | null },
): boolean {
  return a.effectiveFrom <= (b.effectiveTo ?? '9999-12-31') && b.effectiveFrom <= (a.effectiveTo ?? '9999-12-31');
}

/* ---------------------------------------------------------------------------
   Arithmetic
   ------------------------------------------------------------------------- */

/** `value × bp ÷ 10 000`, rounded half away from zero to a whole minor unit. Exact for |value| ≤ 10^11. */
export function applyRateBp(valueMinor: number, rateBp: number): number {
  const product = valueMinor * rateBp;
  const magnitude = Math.floor((Math.abs(product) + 5_000) / 10_000);
  return product < 0 ? -magnitude : magnitude;
}

/** `amount × part ÷ whole`, rounded half up, for non-negative amounts. */
export function prorateMinor(amountMinor: number, part: number, whole: number): number {
  if (part >= whole) return amountMinor;
  return Math.floor((2 * amountMinor * part + whole) / (2 * whole));
}

export function daysInMonth(month: string): number {
  const [year, mon] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, mon, 0)).getUTCDate();
}

/** Every day of a month, YYYY-MM-DD. */
export function daysOfMonth(month: string): string[] {
  return Array.from({ length: daysInMonth(month) }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}

/* ---------------------------------------------------------------------------
   One month
   ------------------------------------------------------------------------- */

/** One amount that may count toward a basis, dated by its branch-local day. Signed: refunds, credit notes and returns are negative. */
export interface RoyaltyAmount {
  /** Branch-local YYYY-MM-DD. */
  day: string;
  basis: RoyaltyBasis;
  category: RevenueCategory;
  /** Net of GST, in minor units. */
  netMinor: number;
}

export type CategoryAmounts = Record<RevenueCategory, number>;

export const emptyCategoryAmounts = (): CategoryAmounts => ({ membership: 0, credit_packs: 0, class_fees: 0, store: 0, other: 0 });

export interface RoyaltySegment {
  ruleId: string;
  /** First and last day of the segment inside the month. */
  from: string;
  to: string;
  days: number;
  basis: RoyaltyBasis | null;
  /** The basis amounts in the segment, every category (counted or not). */
  basisByCategory: CategoryAmounts;
  /** Only the categories the rule lists. */
  countedBasisMinor: number;
  percentMinor: number;
  flatFeeMinor: number;
  minimumMinor: number | null;
  minimumApplied: boolean;
  royaltyMinor: number;
  gstRateBp: number | null;
  gstMinor: number | null;
}

export interface RoyaltyMonth {
  month: string;
  daysInMonth: number;
  /** `no_rule`: no rule covers any day of the month, so no royalty is due or shown. */
  status: 'no_rule' | 'computed';
  segments: RoyaltySegment[];
  /** The month's basis amounts on both bases, whether a rule counts them or not. */
  basisByCategory: Record<RoyaltyBasis, CategoryAmounts>;
  /** Days of the month no rule covers. */
  uncoveredDays: number;
  royaltyMinor: number | null;
  /** Null when no segment's rule carries a GST rate. */
  gstMinor: number | null;
  totalDueMinor: number | null;
}

/**
 * The royalty for one branch and one month, from the rules and the dated
 * amounts. Pure: the caller has already put every amount on its branch-local
 * day and netted out GST.
 */
export function computeRoyaltyMonth(month: string, rules: readonly RoyaltyRuleVersion[], amounts: readonly RoyaltyAmount[]): RoyaltyMonth {
  const days = daysOfMonth(month);
  const dim = days.length;
  const basisByCategory: Record<RoyaltyBasis, CategoryAmounts> = { collected: emptyCategoryAmounts(), billed: emptyCategoryAmounts() };
  for (const amount of amounts) {
    if (!amount.day.startsWith(`${month}-`)) continue;
    basisByCategory[amount.basis][amount.category] += amount.netMinor;
  }

  // Which rule holds each day, then runs of the same rule.
  const ruleOf = (day: string) => rules.find((rule) => rule.effectiveFrom <= day && (rule.effectiveTo === null || day <= rule.effectiveTo)) ?? null;
  const runs: Array<{ rule: RoyaltyRuleVersion; from: string; to: string; days: number }> = [];
  let uncoveredDays = 0;
  for (const day of days) {
    const rule = ruleOf(day);
    if (!rule) {
      uncoveredDays += 1;
      continue;
    }
    const last = runs[runs.length - 1];
    if (last && last.rule.id === rule.id && last.to === previousDay(day)) {
      last.to = day;
      last.days += 1;
    } else runs.push({ rule, from: day, to: day, days: 1 });
  }

  if (runs.length === 0) {
    return { month, daysInMonth: dim, status: 'no_rule', segments: [], basisByCategory, uncoveredDays, royaltyMinor: null, gstMinor: null, totalDueMinor: null };
  }

  const segments: RoyaltySegment[] = runs.map(({ rule, from, to, days: segmentDays }) => {
    const byCategory = emptyCategoryAmounts();
    if (rule.basis) {
      for (const amount of amounts) {
        if (amount.basis === rule.basis && amount.day >= from && amount.day <= to) byCategory[amount.category] += amount.netMinor;
      }
    }
    let countedBasisMinor = 0;
    let percent = 0;
    for (const category of REVENUE_CATEGORIES) {
      const rate = rule.categoryRatesBp[category];
      if (rate === undefined) continue;
      countedBasisMinor += byCategory[category];
      percent += applyRateBp(byCategory[category], rate);
    }
    const percentMinor = Math.max(0, percent);
    const flatFeeMinor = rule.flatFeeMinor === null ? 0 : prorateMinor(rule.flatFeeMinor, segmentDays, dim);
    const minimumMinor = rule.minimumMinor === null ? null : prorateMinor(rule.minimumMinor, segmentDays, dim);
    const beforeMinimum = percentMinor + flatFeeMinor;
    const minimumApplied = minimumMinor !== null && minimumMinor > beforeMinimum;
    const royaltyMinor = minimumApplied ? minimumMinor! : beforeMinimum;
    const gstMinor = rule.gstRateBp === null ? null : applyRateBp(royaltyMinor, rule.gstRateBp);
    return {
      ruleId: rule.id,
      from,
      to,
      days: segmentDays,
      basis: rule.basis,
      basisByCategory: byCategory,
      countedBasisMinor,
      percentMinor,
      flatFeeMinor,
      minimumMinor,
      minimumApplied,
      royaltyMinor,
      gstRateBp: rule.gstRateBp,
      gstMinor,
    };
  });

  const royaltyMinor = segments.reduce((sum, segment) => sum + segment.royaltyMinor, 0);
  const withGst = segments.filter((segment) => segment.gstMinor !== null);
  const gstMinor = withGst.length === 0 ? null : withGst.reduce((sum, segment) => sum + segment.gstMinor!, 0);
  return {
    month,
    daysInMonth: dim,
    status: 'computed',
    segments,
    basisByCategory,
    uncoveredDays,
    royaltyMinor,
    gstMinor,
    totalDueMinor: royaltyMinor + (gstMinor ?? 0),
  };
}

function previousDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** The day before a YYYY-MM-DD day. */
export const dayBefore = previousDay;

/* ---------------------------------------------------------------------------
   Net of GST
   ------------------------------------------------------------------------- */

/**
 * The part of a payment (or refund) that is not GST, by the invoice it was
 * against: amount × taxable value ÷ invoice total, rounded half up. A payment
 * of the whole invoice gives exactly its taxable value.
 */
export function netOfGst(amountMinor: number, invoiceTotalMinor: number, invoiceTaxMinor: number): number {
  if (invoiceTotalMinor <= 0) return amountMinor;
  if (amountMinor === invoiceTotalMinor) return invoiceTotalMinor - invoiceTaxMinor;
  const taxable = invoiceTotalMinor - invoiceTaxMinor;
  const sign = amountMinor < 0 ? -1 : 1;
  const magnitude = Math.floor((2 * Math.abs(amountMinor) * taxable + invoiceTotalMinor) / (2 * invoiceTotalMinor));
  return sign * magnitude;
}

/* ---------------------------------------------------------------------------
   Settlement: net position per branch pair
   ------------------------------------------------------------------------- */

export interface DirectedSettlement {
  month: string;
  owingBranchId: string;
  owedBranchId: string;
  visits: number;
  amountMinor: number;
}

export interface SettlementNetRow {
  month: string;
  /** The pair, in a fixed order (lower id first) so A↔B is one row. */
  branchAId: string;
  branchBId: string;
  /** A owes B. */
  aOwesBMinor: number;
  aVisitsAtB: number;
  /** B owes A. */
  bOwesAMinor: number;
  bVisitsAtA: number;
  /** Who pays whom after netting, or null when they cancel out. */
  netPayerBranchId: string | null;
  netPayeeBranchId: string | null;
  netMinor: number;
}

/** Nets the directed totals of each month into one row per unordered branch pair. */
export function netSettlementPairs(rows: readonly DirectedSettlement[]): SettlementNetRow[] {
  const byKey = new Map<string, SettlementNetRow>();
  for (const row of rows) {
    const [a, b] = row.owingBranchId < row.owedBranchId ? [row.owingBranchId, row.owedBranchId] : [row.owedBranchId, row.owingBranchId];
    const key = `${row.month}|${a}|${b}`;
    const net =
      byKey.get(key) ??
      { month: row.month, branchAId: a, branchBId: b, aOwesBMinor: 0, aVisitsAtB: 0, bOwesAMinor: 0, bVisitsAtA: 0, netPayerBranchId: null, netPayeeBranchId: null, netMinor: 0 };
    if (row.owingBranchId === a) {
      net.aOwesBMinor += row.amountMinor;
      net.aVisitsAtB += row.visits;
    } else {
      net.bOwesAMinor += row.amountMinor;
      net.bVisitsAtA += row.visits;
    }
    byKey.set(key, net);
  }
  for (const net of byKey.values()) {
    const difference = net.aOwesBMinor - net.bOwesAMinor;
    net.netMinor = Math.abs(difference);
    net.netPayerBranchId = difference > 0 ? net.branchAId : difference < 0 ? net.branchBId : null;
    net.netPayeeBranchId = difference > 0 ? net.branchBId : difference < 0 ? net.branchAId : null;
  }
  return [...byKey.values()].sort((x, y) => x.month.localeCompare(y.month) || x.branchAId.localeCompare(y.branchAId) || x.branchBId.localeCompare(y.branchBId));
}
