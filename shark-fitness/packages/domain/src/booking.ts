import type { BookingEligibility, BookingEligibilityCode } from '@shark/contracts';
import { formatDateTime, formatTime } from './format.js';

/**
 * Booking rules — PF-SCH. Pure decisions; the transactional last-seat claim
 * lives in the repository layer, which is the single concurrency authority.
 * This module decides *whether* a claim should be attempted and why not.
 */

export interface EligibilityInput {
  now: Date;
  startsAt: Date;
  /** Branch-local policy, evaluated against branch-local class time. */
  bookingOpensAt: Date | null;
  cancelDeadlineAt: Date | null;
  capacity: number;
  booked: number;
  sessionCancelled: boolean;
  membershipEntitled: boolean;
  membershipReason: string | null;
  branchPermitted: boolean;
  creditsRequired: number;
  creditsHeld: number;
  dropInPriceMinor: number | null;
  lateCancelFeeMinor: number;
  alreadyBooked: boolean;
  onWaitlist: boolean;
  conflictsWithSessionId: string | null;
  waitlistEnabled: boolean;
  /** IANA zone the sentences speak in — the branch's, never the server's. */
  timeZone?: string;
  /** S07: which rule `bookingOpensAt` comes from, when it is the plan's window (`class-rules.ts`). */
  bookingOpensSource?: 'session' | 'plan' | null;
  /** S07: the member's plan window in hours, for the sentence. */
  planWindowHours?: number | null;
  /** S07: booking paused after missed classes, until this instant. */
  blockedUntil?: Date | null;
  /** S07: live bookings the member holds for classes that have not started. */
  upcomingBookings?: number;
  /** S07: the plan's cap on those; null or absent means no cap. */
  maxUpcomingBookings?: number | null;
}

export function evaluateEligibility(i: EligibilityInput): BookingEligibility {
  const base = {
    code: undefined as BookingEligibilityCode | undefined,
    creditsRequired: i.creditsRequired,
    creditsHeld: i.creditsHeld,
    dropInPriceMinor: i.dropInPriceMinor,
    bookingOpensAt: i.bookingOpensAt?.toISOString() ?? null,
    cancelDeadlineAt: i.cancelDeadlineAt?.toISOString() ?? null,
    lateCancelFeeMinor: i.lateCancelFeeMinor,
    conflictsWithSessionId: i.conflictsWithSessionId,
  };

  if (i.alreadyBooked) {
    const canCancelFree = i.cancelDeadlineAt ? i.now < i.cancelDeadlineAt : true;
    return {
      ...base,
      code: 'BOOKED',
      canBook: false,
      action: 'cancel',
      reason: canCancelFree
        ? `Booked. Free cancellation until ${cancelUntil(i.cancelDeadlineAt, i.timeZone)}.`
        : `Booked. Cancelling now counts as a late cancellation.`,
    };
  }

  if (i.sessionCancelled) {
    return { ...base, code: 'SESSION_CANCELLED', canBook: false, action: 'blocked', reason: 'This class was cancelled.' };
  }

  if (i.startsAt <= i.now) {
    return { ...base, code: 'STARTED', canBook: false, action: 'closed', reason: 'This class has already started.' };
  }

  if (!i.membershipEntitled) {
    return {
      ...base,
      code: 'MEMBERSHIP',
      canBook: false,
      action: 'blocked',
      reason: i.membershipReason ?? 'Your membership does not cover bookings right now.',
    };
  }

  if (i.blockedUntil && i.now < i.blockedUntil) {
    return {
      ...base,
      code: 'BOOKING_BLOCKED',
      canBook: false,
      action: 'blocked',
      reason: `Booking is paused until ${opensWhen(i.blockedUntil, i.timeZone)} after missed classes. Reception can lift it.`,
    };
  }

  if (!i.branchPermitted) {
    return {
      ...base,
      code: 'BRANCH',
      canBook: false,
      action: 'blocked',
      reason: 'Your membership does not include this branch.',
    };
  }

  if (i.bookingOpensAt && i.now < i.bookingOpensAt) {
    const byPlan = i.bookingOpensSource === 'plan';
    return {
      ...base,
      code: byPlan ? 'PLAN_BOOKING_WINDOW' : 'NOT_OPEN',
      canBook: false,
      action: 'closed',
      reason: byPlan && i.planWindowHours
        ? `Your plan books up to ${planWindow(i.planWindowHours)} ahead. Booking opens ${opensWhen(i.bookingOpensAt, i.timeZone)}.`
        : `Booking opens ${opensWhen(i.bookingOpensAt, i.timeZone)}.`,
    };
  }

  if (i.conflictsWithSessionId) {
    return {
      ...base,
      code: 'CONFLICT',
      canBook: false,
      action: 'blocked',
      reason: 'You already have a booking that overlaps this time.',
    };
  }

  const cap = i.maxUpcomingBookings ?? null;
  if (cap !== null && (i.upcomingBookings ?? 0) >= cap) {
    return {
      ...base,
      code: 'BOOKING_CAP_REACHED',
      canBook: false,
      action: 'blocked',
      reason: `Your plan allows ${cap} upcoming ${cap === 1 ? 'class' : 'classes'} at a time. Cancel one or wait until one has run.`,
    };
  }

  const full = i.booked >= i.capacity;
  if (full) {
    if (i.onWaitlist) {
      return { ...base, code: 'WAITLISTED', canBook: false, action: 'blocked', reason: 'You are on the waitlist.' };
    }
    return i.waitlistEnabled
      ? { ...base, code: 'FULL_WAITLIST', canBook: true, action: 'waitlist', reason: 'Class is full. Join the waitlist.' }
      : { ...base, code: 'FULL', canBook: false, action: 'blocked', reason: 'Class is full.' };
  }

  if (i.creditsRequired > 0 && i.creditsHeld < i.creditsRequired) {
    if (i.dropInPriceMinor !== null) {
      return {
        ...base,
        code: 'PAY',
        canBook: true,
        action: 'pay',
        reason: `Needs ${i.creditsRequired} class ${i.creditsRequired === 1 ? 'credit' : 'credits'} · you have ${i.creditsHeld}.`,
      };
    }
    return {
      ...base,
      code: 'CREDITS',
      canBook: false,
      action: 'blocked',
      reason: `Needs ${i.creditsRequired} class ${i.creditsRequired === 1 ? 'credit' : 'credits'} · you have ${i.creditsHeld}.`,
    };
  }

  const left = i.capacity - i.booked;
  return {
    ...base,
    code: 'BOOK',
    canBook: true,
    action: 'book',
    reason: left <= 3 ? `${left} ${left === 1 ? 'seat' : 'seats'} left.` : 'Included in your membership.',
  };
}

/** Cancelling after the deadline is a late cancellation, which may carry a fee
 *  and always consumes the credit. Evaluated against branch-local class time. */
export function classifyCancellation(now: Date, cancelDeadlineAt: Date | null): {
  state: 'cancelled' | 'late_cancelled';
  refundCredit: boolean;
} {
  if (!cancelDeadlineAt || now < cancelDeadlineAt) {
    return { state: 'cancelled', refundCredit: true };
  }
  return { state: 'late_cancelled', refundCredit: false };
}

/**
 * Waitlist promotion. Promotion re-checks eligibility from scratch — a member
 * who lost their credits or membership while waiting is skipped, not promoted
 * into a broken booking (PF-SCH "Promotion must re-check eligibility").
 */
export interface WaitlistCandidate {
  id: string;
  memberId: string;
  position: number;
  eligible: boolean;
  skipReason: string | null;
}

export interface PromotionPlan {
  offer: WaitlistCandidate | null;
  skipped: Array<{ id: string; reason: string }>;
  offerWindowMin: number;
}

export function planPromotion(
  queue: WaitlistCandidate[],
  offerWindowMin = 15,
): PromotionPlan {
  const ordered = [...queue].sort((a, b) => a.position - b.position);
  const skipped: Array<{ id: string; reason: string }> = [];
  for (const c of ordered) {
    if (c.eligible) return { offer: c, skipped, offerWindowMin };
    skipped.push({ id: c.id, reason: c.skipReason ?? 'No longer eligible' });
  }
  return { offer: null, skipped, offerWindowMin };
}

/**
 * When a waitlist offer made now must be answered by (decision 12): the
 * earlier of the offer window and the cut-off before class. `null` means it is
 * too late to offer the seat at all — the member would have no real time to
 * take it, so the seat stays open for anyone to book directly.
 */
export function offerExpiresAt(
  nowMs: number,
  startsAtMs: number,
  offerWindowMin: number,
  cutoffBeforeStartMin: number,
): number | null {
  const byWindow = nowMs + Math.max(1, offerWindowMin) * 60_000;
  const byCutoff = startsAtMs - Math.max(0, cutoffBeforeStartMin) * 60_000;
  const deadline = Math.min(byWindow, byCutoff);
  // Less than a minute to answer is not an offer.
  return deadline - nowMs >= 60_000 ? deadline : null;
}

/** A hold that has expired does not occupy a seat. Capacity maths must use
 *  this rather than counting rows blindly. */
export function holdIsLive(heldAt: Date, now: Date, holdSeconds = 120): boolean {
  return now.getTime() - heldAt.getTime() < holdSeconds * 1000;
}

/**
 * The zone a sentence speaks in when the caller gave none: the tenant default,
 * the same one the API uses for a branch with no zone and the member app uses
 * before it knows the home branch. Never the host's: the server runs in UTC.
 */
const FALLBACK_ZONE = 'Asia/Kolkata';

/* The sentences format through format.ts, so an instant reads the same in a
 * booking reason as everywhere else (P09 "one formatting module"). */

function cancelUntil(d: Date | null, timeZone = FALLBACK_ZONE): string {
  if (!d) return 'the start of class';
  return formatTime(d, timeZone, '24h');
}

function planWindow(hours: number): string {
  return hours % 24 === 0 ? `${hours / 24} ${hours === 24 ? 'day' : 'days'}` : `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

function opensWhen(d: Date, timeZone = FALLBACK_ZONE): string {
  return formatDateTime(d, timeZone, 'weekday', '24h');
}
