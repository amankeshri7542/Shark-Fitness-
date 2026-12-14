import { useMemo, useRef } from 'react';
import { ApiError, OfflineError, idempotencyKey } from './api';
import type { MessageKey, T } from './i18n';

/**
 * The member's own membership changes (S04): pause days, moving branch, the
 * credit notes a change raised, who is on their family plan (read only) and
 * their test-mode autopay mandate (round 2). Every write here is online only: a pause
 * or a move changes what the member may do at the door and what they owe, so
 * it is never queued in the outbox to happen later without them seeing it.
 *
 * Query keys sit under ['billing'] so the realtime events that refresh
 * billing (membership.state_changed, member.profile_updated) refresh these too.
 */

export const MEMBERSHIP_API = '/member/billing/membership';

export const MEMBERSHIP_QK = {
  pause: ['billing', 'membership', 'pause'],
  transferOptions: ['billing', 'membership', 'transfer-options'],
  transferQuote: (branchId: string, productId: string | null) => ['billing', 'membership', 'transfer-quote', branchId, productId ?? ''],
  creditNotes: ['billing', 'membership', 'credit-notes'],
  family: ['billing', 'membership', 'family'],
  autopay: ['billing', 'autopay'],
} as const;

/** The member's test-mode autopay mandate (ADR 0007). */
export const AUTOPAY_API = '/member/billing/autopay';

/** The plain sentence for each refusal the server can give (`error.details.code`). */
const REFUSALS: Record<string, MessageKey> = {
  PAUSE_NOT_ALLOWED: 'refusal.pauseNotAllowed',
  PAUSE_STATE: 'refusal.pauseState',
  PAUSE_IN_PAST: 'refusal.pauseInPast',
  PAUSE_OVERLAP: 'refusal.pauseOverlap',
  PAUSE_AFTER_END: 'refusal.pauseAfterEnd',
  PAUSE_TOO_SHORT: 'refusal.pauseTooShort',
  PAUSE_BALANCE: 'refusal.pauseBalance',
  PAUSE_STARTED: 'refusal.pauseStarted',
  PAUSE_NOT_STARTED: 'refusal.pauseNotStarted',
  PAUSE_ALREADY_ENDED: 'refusal.pauseAlreadyEnded',
  TRANSFER_NOT_ALLOWED: 'refusal.transferNotAllowed',
  TRANSFER_STATE: 'refusal.transferState',
  TRANSFER_SAME_BRANCH: 'refusal.transferSameBranch',
  TRANSFER_BRANCH_CLOSED: 'refusal.transferBranchClosed',
  TRANSFER_LIMIT: 'refusal.transferLimit',
  TRANSFER_GAP: 'refusal.transferGap',
  TRANSFER_PLAN_NOT_SOLD: 'refusal.transferPlanNotSold',
  TRANSFER_NEEDS_STAFF: 'refusal.transferNeedsStaff',
  CREDIT_NEEDS_PAID_INVOICE: 'refusal.creditNeedsPaidInvoice',
  FAMILY_DEPENDENT: 'refusal.familyDependent',
  FAMILY_HAS_DEPENDENTS: 'refusal.familyHasDependents',
  AUTOPAY_DISABLED: 'refusal.autopayDisabled',
  AUTOPAY_LIMIT_NOT_SET: 'refusal.autopayLimitNotSet',
  AUTOPAY_NO_PROVIDER: 'refusal.autopayNoProvider',
  AUTOPAY_NO_MEMBERSHIP: 'refusal.autopayNoMembership',
  AUTOPAY_NOT_APPROVED: 'refusal.autopayNotApproved',
};

/** The refusal code the server attached to a 412, if any. */
export function refusalCode(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status !== 412) return null;
  const code = error.details.code;
  return typeof code === 'string' ? code : null;
}

/** The request never reached the server, or the phone says it is offline. */
export function isOffline(error: unknown): boolean {
  return error instanceof OfflineError;
}

/**
 * What to tell the member when a change was refused or failed. A known
 * refusal is said in their language; anything else keeps the server's own
 * sentence, and a failure with no answer at all says nothing changed.
 */
export function failureText(t: T, error: unknown): string {
  if (isOffline(error)) return t('membership.offline.body');
  const code = refusalCode(error);
  const key = code ? REFUSALS[code] : undefined;
  if (key) return t(key);
  // The quote expired or the terms moved since the member looked.
  if (error instanceof ApiError && error.status === 409) return t('membership.quoteChanged');
  if (error instanceof ApiError) return error.message;
  return t('membership.failed');
}

/** A request with no current membership behind it (`404 A current membership`). */
export function isNoMembership(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

/** The server's request id, for the "Ref …" line under an error. */
export function requestIdOf(error: unknown): string | undefined {
  return error instanceof ApiError ? error.requestId : undefined;
}

/**
 * One logical write, one Idempotency-Key: the key stays the same while the
 * body does, so pressing again after a lost answer is replayed by the server
 * rather than scheduling a second pause. `retire()` once the write landed.
 */
export function useAttemptKey(scope: string): { keyFor: (body: unknown) => string; retire: () => void } {
  const held = useRef<{ fingerprint: string; key: string } | null>(null);
  return useMemo(
    () => ({
      keyFor: (body: unknown) => {
        const fingerprint = JSON.stringify(body ?? null);
        if (held.current?.fingerprint !== fingerprint) held.current = { fingerprint, key: idempotencyKey(scope) };
        return held.current.key;
      },
      retire: () => {
        held.current = null;
      },
    }),
    [scope],
  );
}
