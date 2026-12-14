import { describe, expect, it } from 'vitest';
import {
  SETTLEMENT_OFF,
  monthsBetween,
  settlementEntryFor,
  settlementMonth,
  settlementSettingsOf,
  summariseSettlements,
} from '../settlement.js';

const PER_VISIT = { mode: 'per_visit' as const, perVisitMinor: 5000 };
const visit = { homeBranchId: 'br_home', branchId: 'br_away', basis: 'network_visit' };

describe('settlement settings', () => {
  it('defaults to off and zero, also for a malformed policy', () => {
    expect(settlementSettingsOf(undefined)).toEqual(SETTLEMENT_OFF);
    expect(settlementSettingsOf({})).toEqual(SETTLEMENT_OFF);
    expect(settlementSettingsOf({ settlement: 'per_visit' })).toEqual(SETTLEMENT_OFF);
    expect(settlementSettingsOf({ settlement: { mode: 'per_visit', perVisitMinor: -5 } })).toEqual({ mode: 'per_visit', perVisitMinor: 0 });
    expect(settlementSettingsOf({ settlement: { mode: 'weird', perVisitMinor: 100 } })).toEqual({ mode: 'off', perVisitMinor: 100 });
  });
});

describe('settlement entries', () => {
  it('writes nothing while off', () => {
    expect(settlementEntryFor(SETTLEMENT_OFF, visit)).toBeNull();
  });

  it('home owes the visited branch at the owner\'s rate', () => {
    expect(settlementEntryFor(PER_VISIT, visit)).toEqual({ owingBranchId: 'br_home', owedBranchId: 'br_away', amountMinor: 5000 });
  });

  it.each(['listed_branch', 'all_branches', 'granted_branch', 'network_visit'])('settles a %s grant', (basis) => {
    expect(settlementEntryFor(PER_VISIT, { ...visit, basis })).not.toBeNull();
  });

  it('does not settle a home visit, an override or an unknown basis', () => {
    expect(settlementEntryFor(PER_VISIT, { ...visit, branchId: 'br_home', basis: 'home_branch' })).toBeNull();
    expect(settlementEntryFor(PER_VISIT, { ...visit, basis: null })).toBeNull();
    expect(settlementEntryFor(PER_VISIT, { ...visit, basis: 'override' })).toBeNull();
  });

  it('records a zero-rate entry when the owner sets per-visit at zero (a count without money)', () => {
    expect(settlementEntryFor({ mode: 'per_visit', perVisitMinor: 0 }, visit)?.amountMinor).toBe(0);
  });
});

describe('settlement month bucketing', () => {
  it('cuts the month at IST midnight, not UTC midnight', () => {
    // 31 Jan 2027 23:59:59 IST is 18:29:59 UTC; a second later it is 1 Feb in IST.
    expect(settlementMonth(Date.parse('2027-01-31T18:29:59Z'), 'Asia/Kolkata')).toBe('2027-01');
    expect(settlementMonth(Date.parse('2027-01-31T18:30:00Z'), 'Asia/Kolkata')).toBe('2027-02');
    // The same instant is still January in UTC.
    expect(settlementMonth(Date.parse('2027-01-31T18:30:00Z'), 'UTC')).toBe('2027-01');
  });

  it('keeps the 30th and 31st in their own month (30-day months, month end)', () => {
    expect(settlementMonth(Date.parse('2027-04-30T18:29:00Z'), 'Asia/Kolkata')).toBe('2027-04');
    expect(settlementMonth(Date.parse('2027-04-30T18:31:00Z'), 'Asia/Kolkata')).toBe('2027-05');
    expect(settlementMonth(Date.parse('2027-03-31T10:00:00Z'), 'Asia/Kolkata')).toBe('2027-03');
  });

  it('puts 29 Feb 2028 in February, and the IST morning of 1 March in March', () => {
    expect(settlementMonth(Date.parse('2028-02-29T12:00:00Z'), 'Asia/Kolkata')).toBe('2028-02');
    expect(settlementMonth(Date.parse('2028-02-29T19:00:00Z'), 'Asia/Kolkata')).toBe('2028-03');
    expect(settlementMonth(Date.parse('2027-02-28T19:00:00Z'), 'Asia/Kolkata')).toBe('2027-03');
  });

  it('reads a non-IST branch on its own calendar', () => {
    // 1 March 03:00 UTC is still 28 Feb evening in New York; 1 March in Dubai.
    const at = Date.parse('2027-03-01T03:00:00Z');
    expect(settlementMonth(at, 'America/New_York')).toBe('2027-02');
    expect(settlementMonth(at, 'Asia/Dubai')).toBe('2027-03');
  });

  it('lists the months of a range, across a year end', () => {
    expect(monthsBetween('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(monthsBetween('2027-02', '2026-11')).toEqual([]);
  });
});

describe('settlement summary', () => {
  it('totals per month and pair, per pair, and overall', () => {
    const summary = summariseSettlements([
      { month: '2027-01', owingBranchId: 'a', owedBranchId: 'b', amountMinor: 100 },
      { month: '2027-01', owingBranchId: 'a', owedBranchId: 'b', amountMinor: 100 },
      { month: '2027-02', owingBranchId: 'a', owedBranchId: 'b', amountMinor: 150 },
      { month: '2027-02', owingBranchId: 'b', owedBranchId: 'a', amountMinor: 150 },
    ]);
    expect(summary.byMonth).toEqual([
      { month: '2027-01', owingBranchId: 'a', owedBranchId: 'b', visits: 2, amountMinor: 200 },
      { month: '2027-02', owingBranchId: 'a', owedBranchId: 'b', visits: 1, amountMinor: 150 },
      { month: '2027-02', owingBranchId: 'b', owedBranchId: 'a', visits: 1, amountMinor: 150 },
    ]);
    // Directions are kept apart: a owes b and b owes a are two lines, never netted silently.
    expect(summary.byPair).toEqual([
      { owingBranchId: 'a', owedBranchId: 'b', visits: 3, amountMinor: 350 },
      { owingBranchId: 'b', owedBranchId: 'a', visits: 1, amountMinor: 150 },
    ]);
    expect(summary.total).toEqual({ visits: 4, amountMinor: 500 });
  });
});
