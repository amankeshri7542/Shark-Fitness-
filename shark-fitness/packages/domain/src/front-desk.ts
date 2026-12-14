import type { FrontDeskSettings, GuestPolicy, StaffClockPolicy } from '@shark/contracts';
import { startOfZonedDay, zonedDay } from './membership-changes.js';

/* ============================================================================
   Front desk rules (S05, PRD-v3 §6): guest allowance, the gym's guest and
   staff clock policies, and what the clock board says about each person.

   Pure functions. Every number is the owner's (PRD-v3 §13); the defaults
   require nothing and allow no guests until a plan says how many.
   ========================================================================= */

export const GUEST_POLICY_DEFAULT: GuestPolicy = Object.freeze({ waiverRequired: false, idCheckRequired: false });

export const STAFF_CLOCK_POLICY_DEFAULT: StaffClockPolicy = Object.freeze({
  lateAfterMinutes: null,
  geofence: Object.freeze({ enabled: false, radiusMeters: 0 }),
}) as StaffClockPolicy;

/** `tenants.policy.guests`, with the default for anything missing or malformed. */
export function guestPolicyOf(policy: Record<string, unknown> | null | undefined): GuestPolicy {
  const raw = policy?.guests as Partial<GuestPolicy> | undefined;
  if (!raw || typeof raw !== 'object') return { ...GUEST_POLICY_DEFAULT };
  return { waiverRequired: raw.waiverRequired === true, idCheckRequired: raw.idCheckRequired === true };
}

/** `tenants.policy.staffClock`, with the default for anything missing or malformed. */
export function staffClockPolicyOf(policy: Record<string, unknown> | null | undefined): StaffClockPolicy {
  const raw = policy?.staffClock as Partial<StaffClockPolicy> | undefined;
  if (!raw || typeof raw !== 'object') return { lateAfterMinutes: null, geofence: { enabled: false, radiusMeters: 0 } };
  const late = raw.lateAfterMinutes;
  const lateAfterMinutes = Number.isInteger(late) && (late as number) >= 0 && (late as number) <= 240 ? (late as number) : null;
  const fence = raw.geofence as Partial<StaffClockPolicy['geofence']> | undefined;
  const radius = fence?.radiusMeters;
  return {
    lateAfterMinutes,
    geofence: {
      enabled: fence?.enabled === true,
      radiusMeters: Number.isInteger(radius) && (radius as number) >= 0 && (radius as number) <= 5000 ? (radius as number) : 0,
    },
  };
}

export function frontDeskSettingsOf(policy: Record<string, unknown> | null | undefined): FrontDeskSettings {
  return { guests: guestPolicyOf(policy), staffClock: staffClockPolicyOf(policy) };
}

/* — Guests ——————————————————————————————————————————————————————————————— */

export type GuestAllowanceVerdict =
  | { allowed: true; remainingAfter: number }
  | { allowed: false; code: 'GUEST_NOT_IN_PLAN' | 'GUEST_ALLOWANCE_USED' };

/**
 * Whether one more guest fits the host's plan this month.
 * `perMonth` is the plan's `access.guestPassesPerMonth`; 0 (or anything that
 * is not a positive whole number) means the plan brings no guests.
 */
export function guestAllowance(perMonth: number | null | undefined, usedThisMonth: number): GuestAllowanceVerdict {
  const allowed = Number.isInteger(perMonth) && (perMonth as number) > 0 ? (perMonth as number) : 0;
  if (allowed === 0) return { allowed: false, code: 'GUEST_NOT_IN_PLAN' };
  if (usedThisMonth >= allowed) return { allowed: false, code: 'GUEST_ALLOWANCE_USED' };
  return { allowed: true, remainingAfter: allowed - usedThisMonth - 1 };
}

/** The YYYY-MM a local YYYY-MM-DD falls in. */
export function monthOf(isoDay: string): string {
  return isoDay.slice(0, 7);
}

/** Last four digits of a phone number, for showing a guest without their number. */
export function phoneLast4(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
}

/* — Staff clock ———————————————————————————————————————————————————————— */

export interface ClockShift {
  startsAt: number;
  endsAt: number;
}

/**
 * Whether a clock-in was late for its shift, by the gym's own threshold.
 * Null when the gym marks no lateness, or there is no shift to be late for.
 */
export function clockedInLate(clockInAt: number, shift: ClockShift | null, lateAfterMinutes: number | null): boolean | null {
  if (lateAfterMinutes === null || !shift) return null;
  return clockInAt > shift.startsAt + lateAfterMinutes * 60_000;
}

export type ClockBoardStatus = 'clocked_in' | 'clocked_in_no_shift' | 'not_clocked_in' | 'shift_over_still_in';

/**
 * One person on the manager's board: rostered now and clocked in, rostered
 * and not clocked in, clocked in without a shift, or still clocked in after
 * their shift ended. Someone with neither is not on the board (null).
 */
export function clockBoardStatus(input: { atMs: number; shift: ClockShift | null; openSince: number | null }): ClockBoardStatus | null {
  const { atMs, shift, openSince } = input;
  if (openSince !== null) {
    if (!shift) return 'clocked_in_no_shift';
    return atMs >= shift.endsAt ? 'shift_over_still_in' : 'clocked_in';
  }
  if (shift && shift.startsAt <= atMs && atMs < shift.endsAt) return 'not_clocked_in';
  return null;
}

/** Whole minutes between two instants, never negative. */
export function minutesBetween(fromMs: number, toMs: number): number {
  return Math.max(0, Math.floor((toMs - fromMs) / 60_000));
}

/**
 * A correction form's `datetime-local` value on the branch's own clock
 * (`YYYY-MM-DDTHH:mm`), so a manager in another city still corrects "09:00 at
 * Koramangala". Counted from the branch's local midnight: on a day a zone
 * changes its clocks the hour after the change reads one hour off, which no
 * zone Shark runs in today does.
 */
export function zonedWallClock(ms: number, timeZone: string): string {
  const day = zonedDay(ms, timeZone);
  const minutes = Math.floor((ms - startOfZonedDay(day, timeZone)) / 60_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${day}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** The instant a `YYYY-MM-DDTHH:mm` wall-clock value names in `timeZone`; null when it is not one. */
export function instantOfWallClock(value: string, timeZone: string): number | null {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (hours > 23 || minutes > 59) return null;
  const start = startOfZonedDay(match[1]!, timeZone);
  if (!Number.isFinite(start)) return null;
  return start + (hours * 60 + minutes) * 60_000;
}
