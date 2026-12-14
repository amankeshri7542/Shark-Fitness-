import { describe, expect, it } from 'vitest';
import {
  DAY_MS,
  DEFAULT_CLASS_RULES,
  buildSpotLayout,
  classRulesOf,
  compareWaitlist,
  effectiveBookingOpensAt,
  firstFreeSpot,
  noShowBlockUntil,
  planBookingOpensAt,
  spotLayoutOf,
  taxInclusiveBase,
  upcomingCapOf,
  validateClassRules,
  waitlistPlace,
} from '../class-rules.js';
import { evaluateEligibility, type EligibilityInput } from '../booking.js';
import { can } from '../permissions.js';

const HOUR = 3_600_000;

describe('class rules: defaults stay off', () => {
  it('reads a missing or malformed policy as every rule off', () => {
    expect(classRulesOf(undefined)).toEqual(DEFAULT_CLASS_RULES);
    expect(classRulesOf({ planBookingWindow: 'yes', noShow: { strikes: 0, withinDays: 30, blockDays: 7 } })).toEqual(DEFAULT_CLASS_RULES);
    expect(classRulesOf({ invoiceLateCancelFees: true, noShow: { strikes: 3, withinDays: 30, blockDays: 7 } })).toMatchObject({
      invoiceLateCancelFees: true,
      noShow: { strikes: 3, withinDays: 30, blockDays: 7 },
    });
  });

  it('refuses strike numbers outside their bounds', () => {
    expect(validateClassRules({ ...DEFAULT_CLASS_RULES, noShow: { strikes: 21, withinDays: 30, blockDays: 7 } }).ok).toBe(false);
    expect(validateClassRules({ ...DEFAULT_CLASS_RULES, noShow: { strikes: 2, withinDays: 0, blockDays: 7 } }).ok).toBe(false);
    expect(validateClassRules({ ...DEFAULT_CLASS_RULES, noShow: { strikes: 2, withinDays: 30, blockDays: 91 } }).ok).toBe(false);
    expect(validateClassRules({ ...DEFAULT_CLASS_RULES, noShow: { strikes: 2, withinDays: 30, blockDays: 7 } }).ok).toBe(true);
  });

  it('gives managers and the owner the override, and not reception or trainers', () => {
    expect(can('owner', 'booking.rules_override')).toBe(true);
    expect(can('regional_manager', 'booking.rules_override')).toBe(true);
    expect(can('branch_manager', 'booking.rules_override')).toBe(true);
    expect(can('reception', 'booking.rules_override')).toBe(false);
    expect(can('trainer', 'booking.rules_override')).toBe(false);
    expect(can('member', 'booking.rules_override')).toBe(false);
  });
});

describe('the plan’s booking window and cap', () => {
  const startsAt = Date.UTC(2026, 11, 20, 13, 0);

  it('opens a plan window only when the gym turns the rule on and the plan states hours', () => {
    expect(planBookingOpensAt(startsAt, 48, false)).toBeNull();
    expect(planBookingOpensAt(startsAt, null, true)).toBeNull();
    expect(planBookingOpensAt(startsAt, 0, true)).toBeNull();
    expect(planBookingOpensAt(startsAt, 48, true)).toBe(startsAt - 48 * HOUR);
  });

  it('takes the later of the class’s own opening and the plan’s, and says which', () => {
    expect(effectiveBookingOpensAt(null, null)).toEqual({ at: null, source: null });
    expect(effectiveBookingOpensAt(100, null)).toEqual({ at: 100, source: 'session' });
    expect(effectiveBookingOpensAt(100, 200)).toEqual({ at: 200, source: 'plan' });
    expect(effectiveBookingOpensAt(300, 200)).toEqual({ at: 300, source: 'session' });
  });

  it('reads no cap from an older snapshot or a nonsense value', () => {
    expect(upcomingCapOf({})).toBeNull();
    expect(upcomingCapOf({ maxUpcomingBookings: null })).toBeNull();
    expect(upcomingCapOf({ maxUpcomingBookings: 0 })).toBeNull();
    expect(upcomingCapOf({ maxUpcomingBookings: 3 })).toBe(3);
  });

  const input: EligibilityInput = {
    now: new Date(Date.UTC(2026, 11, 14, 9, 0)),
    startsAt: new Date(startsAt),
    bookingOpensAt: null,
    cancelDeadlineAt: null,
    capacity: 10,
    booked: 2,
    sessionCancelled: false,
    membershipEntitled: true,
    membershipReason: null,
    branchPermitted: true,
    creditsRequired: 0,
    creditsHeld: 0,
    dropInPriceMinor: null,
    lateCancelFeeMinor: 0,
    alreadyBooked: false,
    onWaitlist: false,
    conflictsWithSessionId: null,
    waitlistEnabled: true,
    timeZone: 'Asia/Kolkata',
  };

  it('names the refusal: plan window, cap, pause', () => {
    expect(evaluateEligibility(input).code).toBe('BOOK');
    const window = evaluateEligibility({ ...input, bookingOpensAt: new Date(startsAt - 48 * HOUR), bookingOpensSource: 'plan', planWindowHours: 48 });
    expect(window).toMatchObject({ code: 'PLAN_BOOKING_WINDOW', action: 'closed' });
    expect(window.reason).toContain('2 days ahead');
    expect(evaluateEligibility({ ...input, bookingOpensAt: new Date(startsAt - 48 * HOUR), bookingOpensSource: 'session' }).code).toBe('NOT_OPEN');
    expect(evaluateEligibility({ ...input, upcomingBookings: 2, maxUpcomingBookings: 2 }).code).toBe('BOOKING_CAP_REACHED');
    expect(evaluateEligibility({ ...input, upcomingBookings: 1, maxUpcomingBookings: 2 }).code).toBe('BOOK');
    expect(evaluateEligibility({ ...input, blockedUntil: new Date(Date.UTC(2026, 11, 16)) })).toMatchObject({ code: 'BOOKING_BLOCKED', action: 'blocked' });
    expect(evaluateEligibility({ ...input, blockedUntil: new Date(Date.UTC(2026, 11, 13)) }).code).toBe('BOOK');
    // A full class at the cap does not offer the waitlist either.
    expect(evaluateEligibility({ ...input, booked: 10, upcomingBookings: 2, maxUpcomingBookings: 2 }).code).toBe('BOOKING_CAP_REACHED');
  });
});

describe('waitlist order', () => {
  const live = [
    { position: 1, priorityTier: 1 },
    { position: 2, priorityTier: 3 },
    { position: 3, priorityTier: 3 },
    { position: 4, priorityTier: 0 },
  ];

  it('is first come, first served with tiers off', () => {
    expect([...live].sort(compareWaitlist(false)).map((e) => e.position)).toEqual([1, 2, 3, 4]);
    expect(waitlistPlace(live[3]!, live, false)).toBe(4);
  });

  it('puts the higher tier first with tiers on, and keeps join order within a tier', () => {
    expect([...live].sort(compareWaitlist(true)).map((e) => e.position)).toEqual([2, 3, 1, 4]);
    expect(waitlistPlace(live[0]!, live, true)).toBe(3);
    expect(waitlistPlace(live[2]!, live, true)).toBe(2);
  });
});

describe('no-show strikes', () => {
  const rule = { strikes: 3, withinDays: 30, blockDays: 7 };
  const nowMs = Date.UTC(2026, 11, 14);

  it('pauses on the strike that reaches the count inside the period', () => {
    const shows = [nowMs - 2 * DAY_MS, nowMs - 10 * DAY_MS];
    expect(noShowBlockUntil(rule, shows, null, nowMs)).toBeNull();
    expect(noShowBlockUntil(rule, [...shows, nowMs - HOUR], null, nowMs)).toBe(nowMs + 7 * DAY_MS);
  });

  it('ignores strikes older than the period and those before the last pause', () => {
    expect(noShowBlockUntil(rule, [nowMs - 40 * DAY_MS, nowMs - 2 * DAY_MS, nowMs - HOUR], null, nowMs)).toBeNull();
    expect(noShowBlockUntil(rule, [nowMs - 9 * DAY_MS, nowMs - 2 * DAY_MS, nowMs - HOUR], nowMs - 5 * DAY_MS, nowMs)).toBeNull();
    expect(noShowBlockUntil(null, [nowMs, nowMs, nowMs], null, nowMs)).toBeNull();
  });
});

describe('a fee with tax inside it', () => {
  it('finds the base whose total with tax is the fee shown', () => {
    for (const fee of [10_000, 20_000, 19_999, 15_050, 1]) {
      const base = taxInclusiveBase(fee, 1_800);
      expect(Math.abs(base + Math.round((base * 1_800) / 10_000) - fee)).toBeLessThanOrEqual(1);
    }
    expect(taxInclusiveBase(20_000, 0)).toBe(20_000);
  });
});

describe('spot layouts', () => {
  it('labels a grid by row letter and seat, leaving out missing spots', () => {
    const built = buildSpotLayout({ kind: 'grid', rows: 2, cols: 3, missing: ['b2'] });
    expect(built.ok && built.layout.spots.map((s) => s.id)).toEqual(['A1', 'A2', 'A3', 'B1', 'B3']);
  });

  it('keeps a list’s names and refuses duplicates, blanks and odd characters', () => {
    const built = buildSpotLayout({ kind: 'named', names: ['Bike 1', 'Bike 2', 'Mat-3'] });
    expect(built.ok && built.layout).toMatchObject({ rows: 1, cols: 3 });
    expect(buildSpotLayout({ kind: 'named', names: ['Bike 1', 'bike 1'] }).ok).toBe(false);
    expect(buildSpotLayout({ kind: 'named', names: [' '] }).ok).toBe(false);
    expect(buildSpotLayout({ kind: 'named', names: ['<script>'] }).ok).toBe(false);
    expect(buildSpotLayout({ kind: 'grid', rows: 27, cols: 1 }).ok).toBe(false);
    expect(buildSpotLayout({ kind: 'grid', rows: 26, cols: 30 }).ok).toBe(false);
  });

  it('reads a stored layout defensively and gives the first free spot in reading order', () => {
    expect(spotLayoutOf(null)).toBeNull();
    expect(spotLayoutOf({ rows: 1, cols: 1, spots: [{ id: 3 }] })).toBeNull();
    const built = buildSpotLayout({ kind: 'grid', rows: 2, cols: 2 });
    const layout = spotLayoutOf(built.ok ? built.layout : null)!;
    expect(firstFreeSpot(layout, new Set(['A1', 'A2']))?.id).toBe('B1');
    expect(firstFreeSpot(layout, new Set(['A1', 'A2', 'B1', 'B2']))).toBeNull();
  });
});
