import { describe, expect, it } from 'vitest';
import {
  instantOfWallClock,
  zonedWallClock,
  clockBoardStatus,
  clockedInLate,
  frontDeskSettingsOf,
  guestAllowance,
  guestPolicyOf,
  minutesBetween,
  monthOf,
  phoneLast4,
  staffClockPolicyOf,
} from '../front-desk.js';
import { can } from '../permissions.js';

const MIN = 60_000;

describe('front desk policies (S05): the owner decides, the default requires nothing', () => {
  it('reads no guest requirement and no lateness rule from an empty policy', () => {
    expect(guestPolicyOf({})).toEqual({ waiverRequired: false, idCheckRequired: false });
    expect(guestPolicyOf(null)).toEqual({ waiverRequired: false, idCheckRequired: false });
    expect(staffClockPolicyOf(undefined)).toEqual({ lateAfterMinutes: null, geofence: { enabled: false, radiusMeters: 0 } });
    expect(frontDeskSettingsOf({ settlement: { mode: 'off' } })).toEqual({
      guests: { waiverRequired: false, idCheckRequired: false },
      staffClock: { lateAfterMinutes: null, geofence: { enabled: false, radiusMeters: 0 } },
    });
  });

  it('reads saved values and refuses malformed ones back to the default', () => {
    expect(guestPolicyOf({ guests: { waiverRequired: true, idCheckRequired: 'yes' } })).toEqual({ waiverRequired: true, idCheckRequired: false });
    expect(staffClockPolicyOf({ staffClock: { lateAfterMinutes: 10, geofence: { enabled: true, radiusMeters: 150 } } })).toEqual({
      lateAfterMinutes: 10,
      geofence: { enabled: true, radiusMeters: 150 },
    });
    expect(staffClockPolicyOf({ staffClock: { lateAfterMinutes: -5, geofence: { radiusMeters: 1.5 } } })).toEqual({
      lateAfterMinutes: null,
      geofence: { enabled: false, radiusMeters: 0 },
    });
    expect(staffClockPolicyOf({ staffClock: { lateAfterMinutes: 999 } }).lateAfterMinutes).toBeNull();
  });
});

describe('guest allowance', () => {
  it('lets no guest in on a plan that brings none (the default)', () => {
    expect(guestAllowance(0, 0)).toEqual({ allowed: false, code: 'GUEST_NOT_IN_PLAN' });
    expect(guestAllowance(null, 0)).toEqual({ allowed: false, code: 'GUEST_NOT_IN_PLAN' });
    expect(guestAllowance(-2, 0)).toEqual({ allowed: false, code: 'GUEST_NOT_IN_PLAN' });
    expect(guestAllowance(1.5, 0)).toEqual({ allowed: false, code: 'GUEST_NOT_IN_PLAN' });
  });

  it('counts down to the plan’s number and refuses the one over', () => {
    expect(guestAllowance(2, 0)).toEqual({ allowed: true, remainingAfter: 1 });
    expect(guestAllowance(2, 1)).toEqual({ allowed: true, remainingAfter: 0 });
    expect(guestAllowance(2, 2)).toEqual({ allowed: false, code: 'GUEST_ALLOWANCE_USED' });
    expect(guestAllowance(2, 7)).toEqual({ allowed: false, code: 'GUEST_ALLOWANCE_USED' });
  });

  it('names the month from the branch-local day, and shows only four digits of a phone', () => {
    expect(monthOf('2026-12-31')).toBe('2026-12');
    expect(monthOf('2027-01-01')).toBe('2027-01');
    expect(phoneLast4('+91 98450 12345')).toBe('2345');
    expect(phoneLast4('12')).toBeNull();
    expect(phoneLast4(null)).toBeNull();
  });
});

describe('staff clock', () => {
  const shift = { startsAt: 1_000 * MIN, endsAt: 1_480 * MIN };

  it('marks lateness only by the gym’s own threshold, and only against a shift', () => {
    expect(clockedInLate(shift.startsAt + 30 * MIN, shift, null)).toBeNull();
    expect(clockedInLate(shift.startsAt + 30 * MIN, null, 5)).toBeNull();
    expect(clockedInLate(shift.startsAt + 5 * MIN, shift, 5)).toBe(false);
    expect(clockedInLate(shift.startsAt + 5 * MIN + 1, shift, 5)).toBe(true);
    expect(clockedInLate(shift.startsAt - 10 * MIN, shift, 0)).toBe(false);
  });

  it('says where each person stands on the board', () => {
    const during = shift.startsAt + 60 * MIN;
    expect(clockBoardStatus({ atMs: during, shift, openSince: during - MIN })).toBe('clocked_in');
    expect(clockBoardStatus({ atMs: during, shift, openSince: null })).toBe('not_clocked_in');
    expect(clockBoardStatus({ atMs: during, shift: null, openSince: during - MIN })).toBe('clocked_in_no_shift');
    expect(clockBoardStatus({ atMs: shift.endsAt + MIN, shift, openSince: shift.startsAt })).toBe('shift_over_still_in');
    expect(clockBoardStatus({ atMs: shift.endsAt + MIN, shift, openSince: null })).toBeNull();
    expect(clockBoardStatus({ atMs: during, shift: null, openSince: null })).toBeNull();
  });

  it('counts whole minutes and never a negative', () => {
    expect(minutesBetween(0, 90 * MIN + 59_000)).toBe(90);
    expect(minutesBetween(10 * MIN, 0)).toBe(0);
  });

  it('lets every staff role clock itself, and only managers correct the clock', () => {
    for (const role of ['owner', 'regional_manager', 'branch_manager', 'reception', 'trainer', 'accountant'] as const) {
      expect(can(role, 'staff.clock'), role).toBe(true);
    }
    expect(can('member', 'staff.clock')).toBe(false);
    expect(can('platform_support', 'staff.clock')).toBe(false);
    for (const role of ['owner', 'regional_manager', 'branch_manager'] as const) expect(can(role, 'staff.attendance.manage'), role).toBe(true);
    for (const role of ['reception', 'trainer', 'accountant'] as const) expect(can(role, 'staff.attendance.manage'), role).toBe(false);
  });
});

describe('branch wall clock for corrections', () => {
  it('reads and writes the branch clock, not the browser one', () => {
    const at = Date.parse('2026-12-14T03:30:00.000Z');
    expect(zonedWallClock(at, 'Asia/Kolkata')).toBe('2026-12-14T09:00');
    expect(zonedWallClock(at, 'Asia/Dubai')).toBe('2026-12-14T07:30');
    expect(instantOfWallClock('2026-12-14T09:00', 'Asia/Kolkata')).toBe(at);
    expect(instantOfWallClock('2026-12-14T07:30', 'Asia/Dubai')).toBe(at);
  });

  it('round-trips across local midnight', () => {
    const at = Date.parse('2026-12-13T19:15:00.000Z');
    expect(zonedWallClock(at, 'Asia/Kolkata')).toBe('2026-12-14T00:45');
    expect(instantOfWallClock(zonedWallClock(at, 'Asia/Kolkata'), 'Asia/Kolkata')).toBe(at);
  });

  it('refuses what is not a wall-clock value', () => {
    expect(instantOfWallClock('', 'Asia/Kolkata')).toBeNull();
    expect(instantOfWallClock('2026-12-14 09:00', 'Asia/Kolkata')).toBeNull();
    expect(instantOfWallClock('2026-12-14T25:00', 'Asia/Kolkata')).toBeNull();
  });
});
