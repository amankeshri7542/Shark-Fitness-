import type {
  BranchTransferRules,
  FreezeRules,
  PersonTransferRules,
  PlanChangeRules,
  TransferRules,
} from '@shark/contracts';
import { addDays, daysBetween } from './membership.js';
import { taxOn } from './money.js';

/* ============================================================================
   Memberships v2 (S04, PRD-v3 §5): the pause-days wallet, branch and person
   transfers, and plan changes with proration.

   Pure and deterministic: every function is given "today" (the branch's local
   calendar day) and, where an instant matters, the time zone and the instant
   itself. Nothing here reads a clock. Every number that limits a member is
   read from the purchased plan; the defaults allow nothing and charge nothing,
   because those numbers are the gym owner's decision (PRD-v3 §13).
   ========================================================================= */

/* ——— Branch-local days as instants ——————————————————————————————— */

const dayFormatters = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = dayFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    dayFormatters.set(timeZone, formatter);
  }
  return formatter;
}

function wallClockAsUtc(ms: number, timeZone: string): number {
  const parts = partsFormatter(timeZone).formatToParts(ms);
  const at = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return Date.UTC(at('year'), at('month') - 1, at('day'), at('hour') % 24, at('minute'), at('second'));
}

/** The calendar day an instant falls on in `timeZone`, `YYYY-MM-DD`. */
export function zonedDay(ms: number, timeZone: string): string {
  return new Date(wallClockAsUtc(ms, timeZone)).toISOString().slice(0, 10);
}

/**
 * The instant a calendar day begins in `timeZone`. Two passes settle the zone
 * offset, so a day that starts next to a daylight-saving change still lands on
 * its own local midnight.
 */
export function startOfZonedDay(isoDay: string, timeZone: string): number {
  const utcGuess = Date.parse(`${isoDay}T00:00:00Z`);
  const offsetAt = (ms: number) => wallClockAsUtc(ms, timeZone) - ms;
  let ms = utcGuess - offsetAt(utcGuess);
  ms = utcGuess - offsetAt(ms);
  return ms;
}

/* ——— Pause-days wallet ———————————————————————————————————————— */

export interface PauseWalletFigures {
  grantedDays: number;
  usedDays: number;
  reservedDays: number;
  remainingDays: number;
}

/**
 * What a term's pause allowance looks like. Used days are pauses that have
 * started; reserved days belong to a pause that is scheduled and has not.
 * Used can exceed granted after a staff override; remaining never goes below 0.
 */
export function pauseWallet(rules: Pick<FreezeRules, 'allowed' | 'maxDaysPerTerm'>, usedDays: number, reservedDays: number): PauseWalletFigures {
  const grantedDays = rules.allowed ? Math.max(0, rules.maxDaysPerTerm) : 0;
  return {
    grantedDays,
    usedDays,
    reservedDays,
    remainingDays: Math.max(0, grantedDays - usedDays - reservedDays),
  };
}

export type PauseRefusalCode =
  | 'PAUSE_NOT_ALLOWED'
  | 'PAUSE_STATE'
  | 'PAUSE_IN_PAST'
  | 'PAUSE_OVERLAP'
  | 'PAUSE_TOO_SHORT'
  | 'PAUSE_BALANCE'
  | 'PAUSE_AFTER_END';

export interface PauseRefusal {
  ok: false;
  code: PauseRefusalCode;
  message: string;
}

export interface PauseRequest {
  /** The branch's local calendar day now. */
  today: string;
  /** The chosen day. Access continues through it; the pause starts at its end. */
  startOn: string;
  days: number;
  membershipState: string;
  /** The last day of the term (inclusive), or null for an open-ended plan. */
  endsOn: string | null;
  rules: Pick<FreezeRules, 'allowed' | 'maxDaysPerTerm' | 'minDaysPerFreeze'>;
  usedDays: number;
  reservedDays: number;
  /** A pause that is scheduled or running already. One at a time. */
  hasLivePause: boolean;
  /** Staff with the override permission and a reason: lifts min, max and balance. */
  override: boolean;
}

export interface PausePlan {
  ok: true;
  startOn: string;
  /** First day without access. */
  pausedFrom: string;
  /** First day with access again. */
  resumesOn: string;
  days: number;
  /** The limits the override lifted for this pause, for the audit trail. */
  overridden: Array<'min_days' | 'balance'>;
}

/**
 * Decides whether a pause may be scheduled, and when it runs.
 *
 * End-of-day start (PRD-v3 §5): pausing "from" a day keeps that day usable and
 * takes effect at its end, at local midnight, so `days` paused days run from
 * the next day. Asked for today, the member can still train tonight.
 */
export function planPause(input: PauseRequest): PausePlan | PauseRefusal {
  const refuse = (code: PauseRefusalCode, message: string): PauseRefusal => ({ ok: false, code, message });
  if (!input.rules.allowed) return refuse('PAUSE_NOT_ALLOWED', 'This plan does not include pause days.');
  if (input.membershipState !== 'active') {
    return refuse('PAUSE_STATE', `A pause can be scheduled only on an active membership. This one is ${input.membershipState.replace('_', ' ')}.`);
  }
  if (input.startOn < input.today) return refuse('PAUSE_IN_PAST', 'Choose today or a later day for the pause to start.');
  if (input.hasLivePause) {
    return refuse('PAUSE_OVERLAP', 'A pause is already scheduled or running. Cancel it or resume first.');
  }
  const pausedFrom = addDays(input.startOn, 1);
  if (input.endsOn !== null && pausedFrom > input.endsOn) {
    return refuse('PAUSE_AFTER_END', `The membership ends on ${input.endsOn}, so a pause has to start before then.`);
  }

  const overridden: PausePlan['overridden'] = [];
  if (input.days < input.rules.minDaysPerFreeze) {
    if (!input.override) {
      return refuse('PAUSE_TOO_SHORT', `A pause on this plan runs for at least ${input.rules.minDaysPerFreeze} days.`);
    }
    overridden.push('min_days');
  }
  const wallet = pauseWallet(input.rules, input.usedDays, input.reservedDays);
  if (input.days > wallet.remainingDays) {
    if (!input.override) {
      return refuse(
        'PAUSE_BALANCE',
        wallet.remainingDays === 0
          ? 'There are no pause days left this term.'
          : `Only ${wallet.remainingDays} pause ${wallet.remainingDays === 1 ? 'day is' : 'days are'} left this term.`,
      );
    }
    overridden.push('balance');
  }
  return { ok: true, startOn: input.startOn, pausedFrom, resumesOn: addDays(pausedFrom, input.days), days: input.days, overridden };
}

/** The instants a pause runs between, in the branch's zone: [effectiveAt, resumeAt). */
export function pauseWindow(
  plan: { pausedFrom: string; resumesOn: string },
  timeZone: string,
): { effectiveAtMs: number; resumeAtMs: number } {
  return { effectiveAtMs: startOfZonedDay(plan.pausedFrom, timeZone), resumeAtMs: startOfZonedDay(plan.resumesOn, timeZone) };
}

/** A scheduled pause starts once its first paused day has begun locally. */
export function pauseIsDue(pausedFrom: string, today: string): boolean {
  return today >= pausedFrom;
}

/** Where the end date goes when a pause starts. The purchased terms decide. */
export function pauseStartOutcome(input: { endsOn: string | null; days: number; extendsExpiry: boolean }): {
  endsOn: string | null;
  extendedDays: number;
} {
  if (!input.extendsExpiry || input.endsOn === null) return { endsOn: input.endsOn, extendedDays: 0 };
  return { endsOn: addDays(input.endsOn, input.days), extendedDays: input.days };
}

/**
 * Bookings a starting pause gives up: classes that begin inside the pause and
 * have not begun yet. Anything before the start is left alone.
 */
export function bookingsInPause<T extends { startsAt: number }>(
  bookings: readonly T[],
  window: { effectiveAtMs: number; resumeAtMs: number },
  nowMs: number,
): T[] {
  return bookings.filter(
    (booking) => booking.startsAt >= window.effectiveAtMs && booking.startsAt < window.resumeAtMs && booking.startsAt > nowMs,
  );
}

export type ResumeRefusal = { ok: false; code: 'PAUSE_ALREADY_ENDED'; message: string };

export interface ResumeOutcome {
  ok: true;
  /** Paused days actually taken, up to and excluding today. */
  daysUsed: number;
  /** Days that go back to the wallet. */
  daysReturned: number;
  /** The end date after the unused extension is pulled back. */
  endsOn: string | null;
  /** What remains of the extension. */
  extendedDays: number;
}

/**
 * Early resume: access is back today, unused days return to the wallet, and
 * the end date keeps only the extension the days actually paused earned.
 */
export function planEarlyResume(input: {
  pausedFrom: string;
  resumesOn: string;
  days: number;
  today: string;
  endsOn: string | null;
  extendedDays: number;
}): ResumeOutcome | ResumeRefusal {
  if (input.today >= input.resumesOn) {
    return { ok: false, code: 'PAUSE_ALREADY_ENDED', message: 'This pause has already ended.' };
  }
  const daysUsed = Math.min(input.days, Math.max(0, daysBetween(input.pausedFrom, input.today)));
  const daysReturned = input.days - daysUsed;
  const pullBack = Math.min(daysReturned, input.extendedDays);
  return {
    ok: true,
    daysUsed,
    daysReturned,
    endsOn: input.endsOn !== null && pullBack > 0 ? addDays(input.endsOn, -pullBack) : input.endsOn,
    extendedDays: input.extendedDays - pullBack,
  };
}

/* ——— Transfers ———————————————————————————————————————————————— */

export const NO_TRANSFERS: TransferRules = {
  branch: { allowed: false, maxPerTerm: 0, minGapDays: 0, feeMinor: 0 },
  person: { allowed: false, feeMinor: 0 },
};

export const NO_PLAN_CHANGES: PlanChangeRules = { upgradeAllowed: false, downgradeAllowed: false };

/** The transfer terms a membership was bought on; none before S04. */
export function transferRulesOf(terms: { transfer?: Partial<TransferRules> | null }): TransferRules {
  return {
    branch: { ...NO_TRANSFERS.branch, ...(terms.transfer?.branch ?? {}) },
    person: { ...NO_TRANSFERS.person, ...(terms.transfer?.person ?? {}) },
  };
}

export function planChangeRulesOf(terms: { planChange?: Partial<PlanChangeRules> | null }): PlanChangeRules {
  return { ...NO_PLAN_CHANGES, ...(terms.planChange ?? {}) };
}

export type TransferRefusalCode =
  | 'TRANSFER_NOT_ALLOWED'
  | 'TRANSFER_STATE'
  | 'TRANSFER_SAME_BRANCH'
  | 'TRANSFER_BRANCH_CLOSED'
  | 'TRANSFER_LIMIT'
  | 'TRANSFER_GAP';

export type TransferCheck = { ok: true } | { ok: false; code: TransferRefusalCode; message: string };

/**
 * Whether a membership's home branch may move today. `priorTransfers` are the
 * local days earlier transfers of this term took effect, in any order.
 */
export function checkBranchTransfer(input: {
  rules: BranchTransferRules;
  membershipState: string;
  fromBranchId: string;
  toBranchId: string;
  targetTrades: boolean;
  priorTransfers: readonly string[];
  today: string;
}): TransferCheck {
  const refuse = (code: TransferRefusalCode, message: string): TransferCheck => ({ ok: false, code, message });
  if (!input.rules.allowed) return refuse('TRANSFER_NOT_ALLOWED', 'This plan does not allow moving to another branch.');
  if (input.membershipState !== 'active') {
    return refuse('TRANSFER_STATE', `Only an active membership can move branch. This one is ${input.membershipState.replace('_', ' ')}.`);
  }
  if (input.fromBranchId === input.toBranchId) return refuse('TRANSFER_SAME_BRANCH', 'This is already the home branch.');
  if (!input.targetTrades) return refuse('TRANSFER_BRANCH_CLOSED', 'That branch is not open for new members.');
  if (input.priorTransfers.length >= input.rules.maxPerTerm) {
    return refuse(
      'TRANSFER_LIMIT',
      input.rules.maxPerTerm === 0
        ? 'This plan allows no branch transfers.'
        : `This plan allows ${input.rules.maxPerTerm} branch ${input.rules.maxPerTerm === 1 ? 'transfer' : 'transfers'} a term, and that is used.`,
    );
  }
  const last = [...input.priorTransfers].sort().at(-1);
  if (last !== undefined && daysBetween(last, input.today) < input.rules.minGapDays) {
    return refuse('TRANSFER_GAP', `The next branch transfer is possible from ${addDays(last, input.rules.minGapDays)}.`);
  }
  return { ok: true };
}

export function checkPersonTransfer(input: {
  rules: PersonTransferRules;
  membershipState: string;
  fromMemberId: string;
  toMemberId: string;
  recipientHasLiveMembership: boolean;
  giverOwes: boolean;
}): { ok: true } | { ok: false; message: string } {
  if (!input.rules.allowed) return { ok: false, message: 'This gym does not allow giving this membership to another person.' };
  if (input.membershipState !== 'active') {
    return { ok: false, message: `Only an active membership can be given to someone else. This one is ${input.membershipState.replace('_', ' ')}.` };
  }
  if (input.fromMemberId === input.toMemberId) return { ok: false, message: 'Choose a different person to receive the membership.' };
  if (input.recipientHasLiveMembership) {
    return { ok: false, message: 'That person already has a membership. It has to end before they can receive this one.' };
  }
  if (input.giverOwes) return { ok: false, message: 'Settle the outstanding invoices before giving this membership away.' };
  return { ok: true };
}

/* ——— Plan changes with proration ———————————————————————————————— */

/** `a * b / c` rounded half up, in integers, for non-negative inputs. */
function mulDivRound(a: number, b: number, c: number): number {
  return Math.floor((2 * a * b + c) / (2 * c));
}

export interface ChangeProration {
  /** The unused part of what the current plan cost. */
  unusedCurrentMinor: number;
  /** The new plan for the same days. */
  costOfNewMinor: number;
  chargeMinor: number;
  creditMinor: number;
  direction: 'none' | 'upgrade' | 'downgrade';
  /** Remaining days the calculation used (never beyond the current term). */
  daysCounted: number;
}

/**
 * The price difference of moving the rest of a term to another plan, taxable
 * amounts in minor units. The end date does not move: the remaining days are
 * valued at each plan's own daily rate, so plans of different lengths compare
 * fairly. Days past the purchased term (added by pauses) were never paid for,
 * so they count for neither side. Each side is rounded half up once.
 */
export function prorateChange(input: {
  currentPriceMinor: number;
  currentTermDays: number;
  newPriceMinor: number;
  newTermDays: number;
  daysRemaining: number;
}): ChangeProration {
  if (input.currentTermDays <= 0 || input.newTermDays <= 0) {
    return { unusedCurrentMinor: 0, costOfNewMinor: 0, chargeMinor: 0, creditMinor: 0, direction: 'none', daysCounted: 0 };
  }
  const days = Math.min(Math.max(0, input.daysRemaining), input.currentTermDays);
  const unusedCurrentMinor = mulDivRound(Math.max(0, input.currentPriceMinor), days, input.currentTermDays);
  const costOfNewMinor = mulDivRound(Math.max(0, input.newPriceMinor), days, input.newTermDays);
  const diff = costOfNewMinor - unusedCurrentMinor;
  return {
    unusedCurrentMinor,
    costOfNewMinor,
    chargeMinor: Math.max(0, diff),
    creditMinor: Math.max(0, -diff),
    direction: diff > 0 ? 'upgrade' : diff < 0 ? 'downgrade' : 'none',
    daysCounted: days,
  };
}

/**
 * Days of a term still to come after today. The end date is the last day of
 * access, and today is treated as used, so on the day of purchase this equals
 * the plan's length.
 */
export function daysRemainingInTerm(today: string, endsOn: string): number {
  return Math.max(0, daysBetween(today, endsOn));
}

/** A credit note's tax, at the rate the original supply was taxed at. */
export function creditNoteAmounts(taxableMinor: number, taxRateBp: number): { taxableMinor: number; taxMinor: number; totalMinor: number } {
  const taxMinor = taxOn(taxableMinor, taxRateBp);
  return { taxableMinor, taxMinor, totalMinor: taxableMinor + taxMinor };
}

/**
 * Credit note numbers: one series per gym and financial year, `CN/2026-27/00001`,
 * 16 characters, the most a GST document number may be.
 */
export function creditNoteNumber(financialYearLabel: string, sequence: number): string {
  return `CN/${financialYearLabel}/${String(sequence).padStart(5, '0')}`;
}
