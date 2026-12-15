import { describe, expect, it } from 'vitest';
import {
  applyRateBp,
  computeRoyaltyMonth,
  daysInMonth,
  netOfGst,
  netSettlementPairs,
  prorateMinor,
  revenueCategoryOfInvoice,
  royaltyRulesOverlap,
  royaltyTermsProblem,
  type RoyaltyAmount,
  type RoyaltyRuleVersion,
  type RoyaltyTerms,
} from '../royalty.js';

/** Every figure below is a SAMPLE chosen to exercise the arithmetic, not a rate anyone set. */
const rule = (overrides: Partial<RoyaltyRuleVersion>): RoyaltyRuleVersion => ({
  id: 'rr_1',
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  basis: 'collected',
  categoryRatesBp: { membership: 800 },
  flatFeeMinor: null,
  minimumMinor: null,
  gstRateBp: null,
  ...overrides,
});

const amount = (day: string, netMinor: number, category: RoyaltyAmount['category'] = 'membership', basis: RoyaltyAmount['basis'] = 'collected'): RoyaltyAmount => ({
  day,
  netMinor,
  category,
  basis,
});

describe('royalty arithmetic', () => {
  it('rounds basis × rate half away from zero, to whole paise', () => {
    expect(applyRateBp(5, 1000)).toBe(1); // 0.5
    expect(applyRateBp(-5, 1000)).toBe(-1);
    expect(applyRateBp(4, 1250)).toBe(1); // 0.5
    expect(applyRateBp(3, 1250)).toBe(0); // 0.375
    expect(applyRateBp(123_333, 800)).toBe(9_867); // 9,866.64
    expect(applyRateBp(10_000_000_000, 10_000)).toBe(10_000_000_000);
  });

  it('prorates a monthly amount by days, half up, and gives the whole amount for a whole month', () => {
    expect(prorateMinor(1_000_000, 10, 28)).toBe(357_143); // 357,142.86
    expect(prorateMinor(3_000_000, 18, 28)).toBe(1_928_571); // 1,928,571.43
    expect(prorateMinor(1_000, 31, 31)).toBe(1_000);
    expect(prorateMinor(1, 1, 2)).toBe(1); // 0.5 rounds up
    expect(daysInMonth('2026-02')).toBe(28);
    expect(daysInMonth('2028-02')).toBe(29);
    expect(daysInMonth('2026-12')).toBe(31);
  });

  it('takes GST out of a payment by its invoice, exactly for a whole invoice', () => {
    expect(netOfGst(11_800, 11_800, 1_800)).toBe(10_000);
    expect(netOfGst(5_900, 11_800, 1_800)).toBe(5_000);
    expect(netOfGst(1, 11_800, 1_800)).toBe(1); // 0.847
    expect(netOfGst(-5_900, 11_800, 1_800)).toBe(-5_000);
    expect(netOfGst(3_333, 10_000, 0)).toBe(3_333);
  });

  it('files invoices by what raised them, and leaves till invoices to the store category', () => {
    expect(revenueCategoryOfInvoice('membership')).toBe('membership');
    expect(revenueCategoryOfInvoice('credit_pack')).toBe('credit_packs');
    expect(revenueCategoryOfInvoice('class_fee')).toBe('class_fees');
    expect(revenueCategoryOfInvoice('pos_order')).toBeNull();
    expect(revenueCategoryOfInvoice(null)).toBe('other');
    expect(revenueCategoryOfInvoice('product')).toBe('other');
  });
});

describe('royalty terms', () => {
  const terms = (overrides: Partial<RoyaltyTerms>): RoyaltyTerms => ({
    basis: 'collected',
    categoryRatesBp: { membership: 500 },
    flatFeeMinor: null,
    minimumMinor: null,
    gstRateBp: null,
    ...overrides,
  });

  it('accepts a percentage, a flat fee, or a mix', () => {
    expect(royaltyTermsProblem(terms({}))).toBeNull();
    expect(royaltyTermsProblem(terms({ basis: null, categoryRatesBp: {}, flatFeeMinor: 100 }))).toBeNull();
    expect(royaltyTermsProblem(terms({ flatFeeMinor: 100, minimumMinor: 200, gstRateBp: 0 }))).toBeNull();
  });

  it('refuses zero, negative, fractional and absurd rates and amounts', () => {
    expect(royaltyTermsProblem(terms({ categoryRatesBp: { membership: 0 } }))).toMatch(/above 0/);
    expect(royaltyTermsProblem(terms({ categoryRatesBp: { membership: -100 } }))).toMatch(/above 0/);
    expect(royaltyTermsProblem(terms({ categoryRatesBp: { membership: 10_001 } }))).toMatch(/10,000/);
    expect(royaltyTermsProblem(terms({ categoryRatesBp: { membership: 12.5 } }))).toMatch(/whole number/);
    expect(royaltyTermsProblem(terms({ flatFeeMinor: -1 }))).toMatch(/above 0/);
    expect(royaltyTermsProblem(terms({ flatFeeMinor: 1_000_000_001 }))).toMatch(/at most/);
    expect(royaltyTermsProblem(terms({ gstRateBp: -1 }))).toMatch(/GST/);
    expect(royaltyTermsProblem(terms({ categoryRatesBp: { tips: 100 } as never }))).toMatch(/not a revenue category/);
  });

  it('refuses a rule that charges nothing, or parts that do not fit together', () => {
    expect(royaltyTermsProblem(terms({ basis: null, categoryRatesBp: {} }))).toMatch(/percentage, a flat fee or both/);
    expect(royaltyTermsProblem(terms({ basis: null }))).toMatch(/needs a basis/);
    expect(royaltyTermsProblem(terms({ categoryRatesBp: {} }))).toMatch(/at least one revenue category/);
    expect(royaltyTermsProblem(terms({ basis: null, categoryRatesBp: {}, flatFeeMinor: 100, minimumMinor: 50 }))).toMatch(/minimum/);
  });

  it('knows when two rules share a day', () => {
    expect(royaltyRulesOverlap({ effectiveFrom: '2026-01-01', effectiveTo: '2026-01-31' }, { effectiveFrom: '2026-01-31', effectiveTo: null })).toBe(true);
    expect(royaltyRulesOverlap({ effectiveFrom: '2026-01-01', effectiveTo: '2026-01-30' }, { effectiveFrom: '2026-01-31', effectiveTo: null })).toBe(false);
    expect(royaltyRulesOverlap({ effectiveFrom: '2026-02-01', effectiveTo: null }, { effectiveFrom: '2026-01-01', effectiveTo: null })).toBe(true);
  });
});

describe('one month of royalty', () => {
  it('says "no rule" (null, not zero) for a month no rule covers', () => {
    const month = computeRoyaltyMonth('2026-11', [], [amount('2026-11-05', 50_000)]);
    expect(month.status).toBe('no_rule');
    expect(month.royaltyMinor).toBeNull();
    expect(month.gstMinor).toBeNull();
    expect(month.totalDueMinor).toBeNull();
    // The basis is still shown, so the owner sees what a rule would apply to.
    expect(month.basisByCategory.collected.membership).toBe(50_000);
    expect(month.uncoveredDays).toBe(30);
  });

  it('charges each listed category at its rate on the rule basis, and nothing else', () => {
    const month = computeRoyaltyMonth(
      '2026-11',
      [rule({ categoryRatesBp: { membership: 800, store: 500 } })],
      [
        amount('2026-11-01', 100_000),
        amount('2026-11-30', 33_333),
        amount('2026-11-15', -10_000), // a refund in the month
        amount('2026-11-10', 12_345, 'store'),
        amount('2026-11-10', 50_000, 'other'), // not listed
        amount('2026-11-10', 999_999, 'membership', 'billed'), // the other basis
        amount('2026-10-31', 70_000), // the month before
        amount('2026-12-01', 70_000), // the month after
      ],
    );
    expect(month.status).toBe('computed');
    expect(month.segments).toHaveLength(1);
    const [segment] = month.segments;
    expect(segment).toMatchObject({ from: '2026-11-01', to: '2026-11-30', days: 30, countedBasisMinor: 135_678, percentMinor: 10_484 });
    // 123,333 × 8 % = 9,866.64 → 9,867; 12,345 × 5 % = 617.25 → 617.
    expect(month.royaltyMinor).toBe(10_484);
    expect(month.gstMinor).toBeNull();
    expect(month.totalDueMinor).toBe(10_484);
    expect(month.basisByCategory.collected).toEqual({ membership: 123_333, credit_packs: 0, class_fees: 0, store: 12_345, other: 50_000 });
    expect(month.basisByCategory.billed.membership).toBe(999_999);
  });

  it('splits a month at a rule change: percentages by day, fee and minimum prorated, GST only where a rate is set', () => {
    const rules = [
      rule({ id: 'rr_old', effectiveFrom: '2025-12-01', effectiveTo: '2026-02-10', basis: 'billed', categoryRatesBp: { membership: 1_000 }, flatFeeMinor: 1_000_000 }),
      rule({ id: 'rr_new', effectiveFrom: '2026-02-11', basis: 'billed', categoryRatesBp: { membership: 1_200 }, minimumMinor: 3_000_000, gstRateBp: 1_800 }),
    ];
    const month = computeRoyaltyMonth('2026-02', rules, [
      amount('2026-02-10', 500_000, 'membership', 'billed'),
      amount('2026-02-11', 500_000, 'membership', 'billed'),
      amount('2026-02-28', 100_000, 'membership', 'billed'),
      amount('2026-01-31', 777, 'membership', 'billed'),
    ]);
    expect(month.segments.map((s) => [s.ruleId, s.from, s.to, s.days])).toEqual([
      ['rr_old', '2026-02-01', '2026-02-10', 10],
      ['rr_new', '2026-02-11', '2026-02-28', 18],
    ]);
    const [before, after] = month.segments as [NonNullable<(typeof month.segments)[0]>, NonNullable<(typeof month.segments)[0]>];
    // 500,000 × 10 % = 50,000; fee 1,000,000 × 10/28 = 357,142.86 → 357,143.
    expect(before).toMatchObject({ percentMinor: 50_000, flatFeeMinor: 357_143, minimumMinor: null, royaltyMinor: 407_143, gstMinor: null });
    // 600,000 × 12 % = 72,000, below the minimum 3,000,000 × 18/28 = 1,928,571.43 → 1,928,571.
    expect(after).toMatchObject({ percentMinor: 72_000, minimumMinor: 1_928_571, minimumApplied: true, royaltyMinor: 1_928_571 });
    // GST 18 % of 1,928,571 = 347,142.78 → 347,143, on the second segment only.
    expect(after.gstMinor).toBe(347_143);
    expect(month.royaltyMinor).toBe(2_335_714);
    expect(month.gstMinor).toBe(347_143);
    expect(month.totalDueMinor).toBe(2_682_857);
  });

  it('owes nothing for the days between two rules', () => {
    const rules = [
      rule({ id: 'rr_a', effectiveFrom: '2026-03-01', effectiveTo: '2026-03-10', basis: null, categoryRatesBp: {}, flatFeeMinor: 3_100 }),
      rule({ id: 'rr_b', effectiveFrom: '2026-03-21', basis: null, categoryRatesBp: {}, flatFeeMinor: 3_100 }),
    ];
    const month = computeRoyaltyMonth('2026-03', rules, [amount('2026-03-15', 1_000_000)]);
    expect(month.uncoveredDays).toBe(10);
    // 3,100 × 10/31 = 1,000 and 3,100 × 11/31 = 1,100.
    expect(month.segments.map((s) => s.royaltyMinor)).toEqual([1_000, 1_100]);
    expect(month.royaltyMinor).toBe(2_100);
  });

  it('lets a refund-heavy category credit its own rate, but never charges a negative royalty', () => {
    const month = computeRoyaltyMonth('2026-04', [rule({ categoryRatesBp: { membership: 1_000, store: 1_000 } })], [
      amount('2026-04-02', -20_000),
      amount('2026-04-03', 5_000, 'store'),
    ]);
    expect(month.segments[0]!.countedBasisMinor).toBe(-15_000);
    expect(month.segments[0]!.percentMinor).toBe(0);
    expect(month.status).toBe('computed');
    expect(month.royaltyMinor).toBe(0);
  });

  it('applies a minimum only when it is more than the percentage and fee', () => {
    const month = computeRoyaltyMonth('2026-04', [rule({ categoryRatesBp: { membership: 1_000 }, minimumMinor: 5_000, gstRateBp: 0 })], [amount('2026-04-02', 100_000)]);
    expect(month.segments[0]).toMatchObject({ percentMinor: 10_000, minimumMinor: 5_000, minimumApplied: false, royaltyMinor: 10_000, gstMinor: 0 });
    expect(month.gstMinor).toBe(0);
  });
});

describe('settlement: net position per branch pair', () => {
  it('nets both directions of a pair in a month into one row', () => {
    const rows = netSettlementPairs([
      { month: '2026-11', owingBranchId: 'br_b', owedBranchId: 'br_a', visits: 3, amountMinor: 30_000 },
      { month: '2026-11', owingBranchId: 'br_a', owedBranchId: 'br_b', visits: 1, amountMinor: 10_000 },
      { month: '2026-11', owingBranchId: 'br_a', owedBranchId: 'br_c', visits: 2, amountMinor: 5_000 },
      { month: '2026-12', owingBranchId: 'br_a', owedBranchId: 'br_b', visits: 1, amountMinor: 7_000 },
      { month: '2026-12', owingBranchId: 'br_b', owedBranchId: 'br_a', visits: 1, amountMinor: 7_000 },
    ]);
    expect(rows).toEqual([
      { month: '2026-11', branchAId: 'br_a', branchBId: 'br_b', aOwesBMinor: 10_000, aVisitsAtB: 1, bOwesAMinor: 30_000, bVisitsAtA: 3, netPayerBranchId: 'br_b', netPayeeBranchId: 'br_a', netMinor: 20_000 },
      { month: '2026-11', branchAId: 'br_a', branchBId: 'br_c', aOwesBMinor: 5_000, aVisitsAtB: 2, bOwesAMinor: 0, bVisitsAtA: 0, netPayerBranchId: 'br_a', netPayeeBranchId: 'br_c', netMinor: 5_000 },
      { month: '2026-12', branchAId: 'br_a', branchBId: 'br_b', aOwesBMinor: 7_000, aVisitsAtB: 1, bOwesAMinor: 7_000, bVisitsAtA: 1, netPayerBranchId: null, netPayeeBranchId: null, netMinor: 0 },
    ]);
  });
});
