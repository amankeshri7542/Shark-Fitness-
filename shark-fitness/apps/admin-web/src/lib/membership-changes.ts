import { ApiError } from './api';
import type { MessageKey, T } from './i18n';

/* ============================================================================
   Membership changes (S04), staff side: pause days, branch and person
   transfers, plan changes and the credit notes they raise; in round 2,
   family plans and test-mode autopay. The server refuses
   with 412 and the domain's code in `error.details.code`; this maps each code
   to a sentence in the console's language, so a refusal reads the same in
   every sheet. A code this list does not know keeps the server's own words.
   ========================================================================= */

export const memberBillingPath = (memberId: string): string => `/admin/billing/members/${memberId}`;

export const MEMBERSHIP_CHANGE_KEYS = {
  pause: (memberId: string) => ['membership-pause', memberId] as const,
  changes: (memberId: string) => ['membership-changes', memberId] as const,
  creditNotes: (memberId: string) => ['member-credit-notes', memberId] as const,
  transferOptions: (memberId: string) => ['membership-transfer-options', memberId] as const,
  transferQuote: (memberId: string, branchId: string, productId: string | null) =>
    ['membership-transfer-quote', memberId, branchId, productId ?? ''] as const,
  planQuote: (memberId: string, productId: string) => ['membership-plan-quote', memberId, productId] as const,
  family: (memberId: string) => ['membership-family', memberId] as const,
  autopay: (memberId: string) => ['member-autopay', memberId] as const,
};

const REFUSALS: Record<string, MessageKey> = {
  PAUSE_NOT_ALLOWED: 'membershipActions.refusal.pauseNotAllowed',
  PAUSE_STATE: 'membershipActions.refusal.pauseState',
  PAUSE_IN_PAST: 'membershipActions.refusal.pauseInPast',
  PAUSE_OVERLAP: 'membershipActions.refusal.pauseOverlap',
  PAUSE_AFTER_END: 'membershipActions.refusal.pauseAfterEnd',
  PAUSE_TOO_SHORT: 'membershipActions.refusal.pauseTooShort',
  PAUSE_BALANCE: 'membershipActions.refusal.pauseBalance',
  PAUSE_STARTED: 'membershipActions.refusal.pauseStarted',
  PAUSE_NOT_STARTED: 'membershipActions.refusal.pauseNotStarted',
  PAUSE_ALREADY_ENDED: 'membershipActions.refusal.pauseAlreadyEnded',
  TRANSFER_NOT_ALLOWED: 'membershipActions.refusal.transferNotAllowed',
  TRANSFER_STATE: 'membershipActions.refusal.transferState',
  TRANSFER_SAME_BRANCH: 'membershipActions.refusal.transferSameBranch',
  TRANSFER_BRANCH_CLOSED: 'membershipActions.refusal.transferBranchClosed',
  TRANSFER_LIMIT: 'membershipActions.refusal.transferLimit',
  TRANSFER_GAP: 'membershipActions.refusal.transferGap',
  TRANSFER_PLAN_NOT_SOLD: 'membershipActions.refusal.transferPlanNotSold',
  TRANSFER_NEEDS_STAFF: 'membershipActions.refusal.transferNeedsStaff',
  PERSON_TRANSFER_REFUSED: 'membershipActions.refusal.personTransferRefused',
  PLAN_CHANGE_NOT_ALLOWED: 'membershipActions.refusal.planChangeNotAllowed',
  PLAN_CHANGE_SAME: 'membershipActions.refusal.planChangeSame',
  PLAN_CHANGE_KIND: 'membershipActions.refusal.planChangeKind',
  PLAN_CHANGE_STATE: 'membershipActions.refusal.planChangeState',
  PLAN_CHANGE_TERM: 'membershipActions.refusal.planChangeTerm',
  CREDIT_NEEDS_PAID_INVOICE: 'membershipActions.refusal.creditNeedsPaidInvoice',
  // S04 round 2: family plans and test-mode autopay.
  FAMILY_NOT_ALLOWED: 'family.refusal.notAllowed',
  FAMILY_FULL: 'family.refusal.full',
  FAMILY_HAS_MEMBERSHIP: 'family.refusal.hasMembership',
  FAMILY_SELF: 'family.refusal.self',
  FAMILY_PRIMARY_IS_DEPENDENT: 'family.refusal.primaryIsDependent',
  FAMILY_PRIMARY_STATE: 'family.refusal.primaryState',
  FAMILY_TERM_ENDED: 'family.refusal.termEnded',
  FAMILY_DEPENDENT: 'family.refusal.dependent',
  FAMILY_HAS_DEPENDENTS: 'family.refusal.hasDependents',
  AUTOPAY_DISABLED: 'autopay.refusal.disabled',
  AUTOPAY_LIMIT_NOT_SET: 'autopay.refusal.limitNotSet',
  AUTOPAY_NO_PROVIDER: 'autopay.refusal.noProvider',
  AUTOPAY_NO_MEMBERSHIP: 'autopay.refusal.noMembership',
  AUTOPAY_NOT_APPROVED: 'autopay.refusal.notApproved',
};

/** The domain code of a 412 refusal, or null. */
export function refusalCode(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status !== 412) return null;
  const code = error.details?.code;
  return typeof code === 'string' ? code : null;
}

/** The billing module is not part of this gym's plan (403 MODULE_NOT_LICENSED). */
export function isNotLicensed(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.code === 'MODULE_NOT_LICENSED';
}

/** The words for a failed membership change, in the console's language where the code is known. */
export function changeErrorText(t: T, error: unknown): string {
  const code = refusalCode(error);
  const key = code ? REFUSALS[code] : undefined;
  if (key) return t(key);
  if (error instanceof ApiError && error.status === 409) return t('membershipActions.quoteChanged');
  if (error instanceof ApiError && error.status === 403) return t('membershipActions.forbidden');
  if (error instanceof ApiError) return error.message;
  return t('membershipActions.failed');
}
