import type { AutopaySettings } from '@shark/contracts';
import { addDays } from './membership.js';

/**
 * UPI autopay, test mode only (S04 round 2, ADR 0007).
 *
 * A member with an active mandate has their next term bought and debited on
 * the day it is due: the day after the current term ends, on the member's
 * home-branch calendar. The member is told the amount the day before, and the
 * debit runs no sooner than 24 hours after that notice (pre-debit
 * notification). Everything that is a business number is the owner's: the
 * feature is off and the debit limit zero until they save otherwise.
 *
 * What is decided here is only *when* and *whether*; the provider (a mock that
 * never calls the network) and the money path live in the API.
 */

export const AUTOPAY_OFF: AutopaySettings = { enabled: false, maxDebitMinor: 0 };

/** The notice must be at least this long before the debit. */
export const PRE_DEBIT_NOTICE_MS = 24 * 60 * 60 * 1000;

export function autopaySettingsOf(policy: Record<string, unknown> | null | undefined): AutopaySettings {
  const raw = policy?.autopay as Partial<AutopaySettings> | undefined;
  if (!raw || typeof raw !== 'object') return { ...AUTOPAY_OFF };
  const maxDebitMinor = Number.isSafeInteger(raw.maxDebitMinor) && (raw.maxDebitMinor ?? 0) >= 0 ? (raw.maxDebitMinor as number) : 0;
  return { enabled: raw.enabled === true, maxDebitMinor };
}

/** The renewal falls due the day after the term's last day. */
export function renewalDueOn(endsOn: string): string {
  return addDays(endsOn, 1);
}

/** The day the member is told about the debit: the day before it is due. */
export function preDebitNoticeOn(dueOn: string): string {
  return addDays(dueOn, -1);
}

export type MandateAction = 'confirm' | 'cancel';
export type MandateStateName = 'pending' | 'active' | 'cancelled';

export function nextMandateState(from: MandateStateName, action: MandateAction): MandateStateName | null {
  if (action === 'confirm') return from === 'pending' ? 'active' : null;
  return from === 'cancelled' ? null : 'cancelled';
}

export type AutopayStep =
  | { kind: 'wait'; reason: 'not_yet' | 'before_mandate' | 'notice_period' }
  | { kind: 'notify' }
  | { kind: 'debit' };

/**
 * What the renewal job does today for one due date.
 *
 * - A due date before the mandate became active is never debited: a mandate
 *   does not reach back over a term that ended before it existed.
 * - From the day before the due date, the notice goes out (once).
 * - On or after the due date, and at least 24 hours after the notice, the
 *   debit runs.
 */
export function autopayStep(input: {
  dueOn: string;
  today: string;
  atMs: number;
  mandateActiveOn: string;
  notifiedAtMs: number | null;
}): AutopayStep {
  if (input.dueOn < input.mandateActiveOn) return { kind: 'wait', reason: 'before_mandate' };
  if (input.notifiedAtMs === null) {
    return input.today >= preDebitNoticeOn(input.dueOn) ? { kind: 'notify' } : { kind: 'wait', reason: 'not_yet' };
  }
  if (input.today < input.dueOn) return { kind: 'wait', reason: 'not_yet' };
  if (input.atMs < input.notifiedAtMs + PRE_DEBIT_NOTICE_MS) return { kind: 'wait', reason: 'notice_period' };
  return { kind: 'debit' };
}

export type DebitRefusal = 'over_mandate_limit' | 'amount_changed' | 'limit_not_set';

/** Whether a debit may run for `amountMinor`, given what was notified and the mandate's limit. */
export function checkDebit(input: { amountMinor: number; notifiedAmountMinor: number; maxAmountMinor: number }):
  | { ok: true }
  | { ok: false; code: DebitRefusal } {
  if (input.maxAmountMinor <= 0) return { ok: false, code: 'limit_not_set' };
  if (input.amountMinor !== input.notifiedAmountMinor) return { ok: false, code: 'amount_changed' };
  if (input.amountMinor > input.maxAmountMinor) return { ok: false, code: 'over_mandate_limit' };
  return { ok: true };
}
