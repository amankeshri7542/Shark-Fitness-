import { describe, expect, it } from 'vitest';
import {
  NO_TRANSFERS,
  bookingsInPause,
  checkBranchTransfer,
  checkPersonTransfer,
  creditNoteAmounts,
  creditNoteNumber,
  daysRemainingInTerm,
  pauseIsDue,
  pauseStartOutcome,
  pauseWallet,
  pauseWindow,
  planChangeRulesOf,
  planEarlyResume,
  planPause,
  prorate,
  prorateChange,
  startOfZonedDay,
  transferRulesOf,
  zonedDay,
  type PauseRequest,
} from '../index.js';

const IST = 'Asia/Kolkata';
const NEW_YORK = 'America/New_York';

const rules = { allowed: true, maxDaysPerTerm: 30, minDaysPerFreeze: 3 };
const request = (over: Partial<PauseRequest> = {}): PauseRequest => ({
  today: '2026-12-14',
  startOn: '2026-12-14',
  days: 7,
  membershipState: 'active',
  endsOn: '2027-06-30',
  rules,
  usedDays: 0,
  reservedDays: 0,
  hasLivePause: false,
  override: false,
  ...over,
});

describe('branch-local days', () => {
  it('starts an IST day at 18:30 UTC the evening before', () => {
    expect(new Date(startOfZonedDay('2026-12-15', IST)).toISOString()).toBe('2026-12-14T18:30:00.000Z');
    expect(zonedDay(Date.parse('2026-12-14T18:29:59.999Z'), IST)).toBe('2026-12-14');
    expect(zonedDay(Date.parse('2026-12-14T18:30:00.000Z'), IST)).toBe('2026-12-15');
  });

  it('follows a zone with daylight saving (New York, 14 March 2027)', () => {
    // EST until 02:00 local on the 14th, EDT after: that day is 23 hours long.
    expect(new Date(startOfZonedDay('2027-03-14', NEW_YORK)).toISOString()).toBe('2027-03-14T05:00:00.000Z');
    expect(new Date(startOfZonedDay('2027-03-15', NEW_YORK)).toISOString()).toBe('2027-03-15T04:00:00.000Z');
    expect(zonedDay(Date.parse('2027-03-15T03:59:59.000Z'), NEW_YORK)).toBe('2027-03-14');
  });
});

describe('pause wallet and scheduling', () => {
  it('counts used and reserved days against the plan’s allowance', () => {
    expect(pauseWallet({ allowed: true, maxDaysPerTerm: 30 }, 10, 7)).toEqual({ grantedDays: 30, usedDays: 10, reservedDays: 7, remainingDays: 13 });
    expect(pauseWallet({ allowed: false, maxDaysPerTerm: 30 }, 0, 0).remainingDays).toBe(0);
    // An override can take used past the allowance; remaining stays at zero.
    expect(pauseWallet({ allowed: true, maxDaysPerTerm: 10 }, 14, 0).remainingDays).toBe(0);
  });

  it('starts at the end of the chosen day: that day is still usable', () => {
    const plan = planPause(request());
    expect(plan).toMatchObject({ ok: true, startOn: '2026-12-14', pausedFrom: '2026-12-15', resumesOn: '2026-12-22', days: 7 });
    if (!plan.ok) throw new Error('expected a plan');
    const window = pauseWindow(plan, IST);
    expect(new Date(window.effectiveAtMs).toISOString()).toBe('2026-12-14T18:30:00.000Z');
    expect(new Date(window.resumeAtMs).toISOString()).toBe('2026-12-21T18:30:00.000Z');
    expect(pauseIsDue(plan.pausedFrom, '2026-12-14')).toBe(false);
    expect(pauseIsDue(plan.pausedFrom, '2026-12-15')).toBe(true);
  });

  it('runs on the branch’s own midnight outside India', () => {
    const plan = planPause(request({ startOn: '2027-03-13', today: '2027-03-01', days: 3 }));
    if (!plan.ok) throw new Error('expected a plan');
    const window = pauseWindow(plan, NEW_YORK);
    expect(new Date(window.effectiveAtMs).toISOString()).toBe('2027-03-14T05:00:00.000Z');
    expect(new Date(window.resumeAtMs).toISOString()).toBe('2027-03-17T04:00:00.000Z');
  });

  it('refuses each rule with its own reason', () => {
    expect(planPause(request({ rules: { ...rules, allowed: false } }))).toMatchObject({ ok: false, code: 'PAUSE_NOT_ALLOWED' });
    expect(planPause(request({ membershipState: 'frozen' }))).toMatchObject({ ok: false, code: 'PAUSE_STATE' });
    expect(planPause(request({ startOn: '2026-12-13' }))).toMatchObject({ ok: false, code: 'PAUSE_IN_PAST' });
    expect(planPause(request({ hasLivePause: true }))).toMatchObject({ ok: false, code: 'PAUSE_OVERLAP' });
    expect(planPause(request({ days: 2 }))).toMatchObject({ ok: false, code: 'PAUSE_TOO_SHORT', message: expect.stringContaining('3 days') });
    expect(planPause(request({ usedDays: 20, reservedDays: 5, days: 6 }))).toMatchObject({ ok: false, code: 'PAUSE_BALANCE', message: 'Only 5 pause days are left this term.' });
    expect(planPause(request({ usedDays: 30 }))).toMatchObject({ ok: false, code: 'PAUSE_BALANCE', message: 'There are no pause days left this term.' });
    // The last day of the term is the last day a pause can be chosen to end on.
    expect(planPause(request({ endsOn: '2026-12-14' }))).toMatchObject({ ok: false, code: 'PAUSE_AFTER_END' });
    expect(planPause(request({ endsOn: '2026-12-15' }))).toMatchObject({ ok: true });
  });

  it('lets an override lift the minimum and the balance, never the plan or the term', () => {
    expect(planPause(request({ days: 2, usedDays: 30, override: true }))).toMatchObject({ ok: true, overridden: ['min_days', 'balance'] });
    expect(planPause(request({ override: true, rules: { ...rules, allowed: false } }))).toMatchObject({ ok: false, code: 'PAUSE_NOT_ALLOWED' });
    expect(planPause(request({ override: true, endsOn: '2026-12-01' }))).toMatchObject({ ok: false, code: 'PAUSE_AFTER_END' });
  });

  it('extends validity across month ends and 30-day months', () => {
    // From 30 January: 31 January is the first paused day, back on 2 March (2027 is not a leap year).
    expect(planPause(request({ today: '2027-01-30', startOn: '2027-01-30', days: 30, rules: { ...rules, maxDaysPerTerm: 60 } })))
      .toMatchObject({ pausedFrom: '2027-01-31', resumesOn: '2027-03-02' });
    expect(pauseStartOutcome({ endsOn: '2027-03-31', days: 30, extendsExpiry: true })).toEqual({ endsOn: '2027-04-30', extendedDays: 30 });
    expect(pauseStartOutcome({ endsOn: '2027-01-31', days: 1, extendsExpiry: true })).toEqual({ endsOn: '2027-02-01', extendedDays: 1 });
    expect(pauseStartOutcome({ endsOn: '2027-01-31', days: 28, extendsExpiry: true }).endsOn).toBe('2027-02-28');
    expect(pauseStartOutcome({ endsOn: '2027-01-31', days: 28, extendsExpiry: false })).toEqual({ endsOn: '2027-01-31', extendedDays: 0 });
    expect(pauseStartOutcome({ endsOn: null, days: 5, extendsExpiry: true })).toEqual({ endsOn: null, extendedDays: 0 });
  });

  it('counts 29 February 2028 as a paused day', () => {
    const leap = planPause(request({ today: '2028-02-20', startOn: '2028-02-27', days: 3, endsOn: '2028-12-31' }));
    expect(leap).toMatchObject({ pausedFrom: '2028-02-28', resumesOn: '2028-03-02' });
    const common = planPause(request({ today: '2027-02-20', startOn: '2027-02-27', days: 3, endsOn: '2027-12-31' }));
    expect(common).toMatchObject({ pausedFrom: '2027-02-28', resumesOn: '2027-03-03' });
    expect(pauseStartOutcome({ endsOn: '2028-02-28', days: 1, extendsExpiry: true }).endsOn).toBe('2028-02-29');
  });
});

describe('bookings a pause releases', () => {
  const window = pauseWindow({ pausedFrom: '2026-12-15', resumesOn: '2026-12-22' }, IST);
  const at = (iso: string) => ({ id: iso, startsAt: Date.parse(iso) });

  it('releases classes inside the pause and leaves the chosen day alone', () => {
    const bookings = [
      at('2026-12-14T18:29:00.000Z'), // 23:59 IST on the chosen day: kept
      at('2026-12-14T18:30:00.000Z'), // 00:00 IST, first paused day: released
      at('2026-12-21T18:29:59.000Z'), // last second of the pause: released
      at('2026-12-21T18:30:00.000Z'), // resume day: kept
    ];
    const released = bookingsInPause(bookings, window, Date.parse('2026-12-14T12:00:00.000Z')).map((booking) => booking.id);
    expect(released).toEqual(['2026-12-14T18:30:00.000Z', '2026-12-21T18:29:59.000Z']);
  });

  it('never releases a class that has already started', () => {
    expect(bookingsInPause([at('2026-12-16T03:00:00.000Z')], window, Date.parse('2026-12-16T04:00:00.000Z'))).toEqual([]);
  });
});

describe('early resume', () => {
  const base = { pausedFrom: '2026-12-15', resumesOn: '2026-12-25', days: 10, endsOn: '2027-01-24', extendedDays: 10 };

  it('returns unused days and pulls the extension back to the days used', () => {
    expect(planEarlyResume({ ...base, today: '2026-12-18' })).toEqual({ ok: true, daysUsed: 3, daysReturned: 7, endsOn: '2027-01-17', extendedDays: 3 });
  });

  it('returns every day when resumed on the first paused day', () => {
    expect(planEarlyResume({ ...base, today: '2026-12-15' })).toMatchObject({ daysUsed: 0, daysReturned: 10, endsOn: '2027-01-14', extendedDays: 0 });
  });

  it('leaves the end date alone on a plan that never extended it', () => {
    expect(planEarlyResume({ ...base, today: '2026-12-18', extendedDays: 0 })).toMatchObject({ daysReturned: 7, endsOn: '2027-01-24', extendedDays: 0 });
  });

  it('refuses once the pause has ended', () => {
    expect(planEarlyResume({ ...base, today: '2026-12-25' })).toMatchObject({ ok: false, code: 'PAUSE_ALREADY_ENDED' });
  });

  it('pulls back across a month end', () => {
    expect(planEarlyResume({ pausedFrom: '2027-01-31', resumesOn: '2027-03-02', days: 30, endsOn: '2027-03-31', extendedDays: 30, today: '2027-02-01' }))
      .toMatchObject({ daysUsed: 1, daysReturned: 29, endsOn: '2027-03-02' });
  });
});

describe('transfers', () => {
  const branchRules = { allowed: true, maxPerTerm: 2, minGapDays: 30, feeMinor: 0 };
  const transfer = (over: Partial<Parameters<typeof checkBranchTransfer>[0]> = {}) =>
    checkBranchTransfer({ rules: branchRules, membershipState: 'active', fromBranchId: 'a', toBranchId: 'b', targetTrades: true, priorTransfers: [], today: '2026-12-14', ...over });

  it('reads terms bought before S04 as allowing nothing', () => {
    expect(transferRulesOf({})).toEqual(NO_TRANSFERS);
    expect(transferRulesOf({ transfer: { branch: branchRules } as never }).person.allowed).toBe(false);
    expect(planChangeRulesOf({})).toEqual({ upgradeAllowed: false, downgradeAllowed: false });
  });

  it('applies the plan’s count and gap', () => {
    expect(transfer()).toEqual({ ok: true });
    expect(transfer({ rules: NO_TRANSFERS.branch })).toMatchObject({ code: 'TRANSFER_NOT_ALLOWED' });
    expect(transfer({ membershipState: 'frozen' })).toMatchObject({ code: 'TRANSFER_STATE' });
    expect(transfer({ toBranchId: 'a' })).toMatchObject({ code: 'TRANSFER_SAME_BRANCH' });
    expect(transfer({ targetTrades: false })).toMatchObject({ code: 'TRANSFER_BRANCH_CLOSED' });
    expect(transfer({ priorTransfers: ['2026-01-01', '2026-06-01'] })).toMatchObject({ code: 'TRANSFER_LIMIT' });
    expect(transfer({ priorTransfers: ['2026-11-20'] })).toMatchObject({ code: 'TRANSFER_GAP', message: expect.stringContaining('2026-12-20') });
    expect(transfer({ priorTransfers: ['2026-11-14'] })).toEqual({ ok: true });
  });

  it('gates giving a membership to another person', () => {
    const person = { rules: { allowed: true, feeMinor: 0 }, membershipState: 'active', fromMemberId: 'm1', toMemberId: 'm2', recipientHasLiveMembership: false, giverOwes: false };
    expect(checkPersonTransfer(person)).toEqual({ ok: true });
    expect(checkPersonTransfer({ ...person, rules: NO_TRANSFERS.person }).ok).toBe(false);
    expect(checkPersonTransfer({ ...person, toMemberId: 'm1' }).ok).toBe(false);
    expect(checkPersonTransfer({ ...person, recipientHasLiveMembership: true }).ok).toBe(false);
    expect(checkPersonTransfer({ ...person, giverOwes: true }).ok).toBe(false);
  });
});

describe('plan change proration', () => {
  it('matches prorate() for plans of the same length', () => {
    for (const [current, next, days] of [[299_900, 499_900, 17], [499_900, 299_900, 29], [100_000, 100_000, 10], [333_333, 777_777, 1]] as const) {
      const change = prorateChange({ currentPriceMinor: current, currentTermDays: 30, newPriceMinor: next, newTermDays: 30, daysRemaining: days });
      const old = prorate({ currentPriceMinor: current, newPriceMinor: next, daysRemaining: days, termDays: 30 });
      expect({ charge: change.chargeMinor, credit: change.creditMinor }).toEqual({ charge: old.chargeMinor, credit: old.creditMinor });
    }
  });

  it('rounds each side half up once, in whole paise', () => {
    // 101 paise over 2 days for 1 day: 50.5 → 51.
    expect(prorateChange({ currentPriceMinor: 0, currentTermDays: 2, newPriceMinor: 101, newTermDays: 2, daysRemaining: 1 })).toMatchObject({ costOfNewMinor: 51, chargeMinor: 51 });
    // 1 paisa over 3 days for 1 day: 0.33 → 0.
    expect(prorateChange({ currentPriceMinor: 0, currentTermDays: 3, newPriceMinor: 1, newTermDays: 3, daysRemaining: 1 })).toMatchObject({ chargeMinor: 0, direction: 'none' });
    // ₹2,999 monthly → ₹4,999 monthly with 17 of 30 days left.
    expect(prorateChange({ currentPriceMinor: 299_900, currentTermDays: 30, newPriceMinor: 499_900, newTermDays: 30, daysRemaining: 17 }))
      .toEqual({ unusedCurrentMinor: 169_943, costOfNewMinor: 283_277, chargeMinor: 113_334, creditMinor: 0, direction: 'upgrade', daysCounted: 17 });
  });

  it('credits a downgrade and values plans of different lengths at their own daily rate', () => {
    expect(prorateChange({ currentPriceMinor: 2_499_900, currentTermDays: 365, newPriceMinor: 299_900, newTermDays: 30, daysRemaining: 200 }))
      .toEqual({ unusedCurrentMinor: 1_369_808, costOfNewMinor: 1_999_333, chargeMinor: 629_525, creditMinor: 0, direction: 'upgrade', daysCounted: 200 });
    expect(prorateChange({ currentPriceMinor: 499_900, currentTermDays: 30, newPriceMinor: 299_900, newTermDays: 30, daysRemaining: 15 }))
      .toMatchObject({ creditMinor: 100_000, chargeMinor: 0, direction: 'downgrade' });
  });

  it('never counts days a pause added beyond the purchased term', () => {
    expect(prorateChange({ currentPriceMinor: 300_000, currentTermDays: 30, newPriceMinor: 600_000, newTermDays: 30, daysRemaining: 40 }))
      .toMatchObject({ unusedCurrentMinor: 300_000, costOfNewMinor: 600_000, daysCounted: 30 });
    expect(prorateChange({ currentPriceMinor: 1, currentTermDays: 0, newPriceMinor: 1, newTermDays: 30, daysRemaining: 3 }).direction).toBe('none');
  });

  it('counts days remaining after today, through a month end and a leap day', () => {
    expect(daysRemainingInTerm('2026-12-14', '2027-01-13')).toBe(30);
    expect(daysRemainingInTerm('2028-02-28', '2028-03-01')).toBe(2);
    expect(daysRemainingInTerm('2027-02-28', '2027-03-01')).toBe(1);
    expect(daysRemainingInTerm('2027-02-28', '2027-02-01')).toBe(0);
  });
});

describe('credit notes', () => {
  it('taxes the credit at the original rate and numbers it within 16 characters', () => {
    expect(creditNoteAmounts(100_000, 1800)).toEqual({ taxableMinor: 100_000, taxMinor: 18_000, totalMinor: 118_000 });
    expect(creditNoteAmounts(333, 1800)).toEqual({ taxableMinor: 333, taxMinor: 60, totalMinor: 393 });
    const number = creditNoteNumber('2026-27', 42);
    expect(number).toBe('CN/2026-27/00042');
    expect(number.length).toBeLessThanOrEqual(16);
  });
});
