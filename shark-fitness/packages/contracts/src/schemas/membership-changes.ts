import { z } from 'zod';
import { Id, IsoDate, IsoDateTime, Money } from './identity.js';
import { BranchTransferRules } from './membership.js';

/* ============================================================================
   Memberships and billing v2 (S04): the pause-days wallet, branch and person
   transfers, plan changes with proration, and GST credit notes.

   Inputs are strict (unknown fields refused, ENGINEERING-STANDARDS §1 mass
   assignment). Money is integer paise; dates are the branch's local
   calendar day, `YYYY-MM-DD`.
   ========================================================================= */

const Reason = z.string().trim().min(4).max(500);

/** Staff only: lift the plan's minimum, maximum and balance limits for one pause. */
export const PauseOverride = z.object({ reason: Reason }).strict();
export type PauseOverride = z.infer<typeof PauseOverride>;

/**
 * Schedule a pause. `startOn` is the chosen day: the member keeps access for
 * the whole of it and the pause takes effect at the end of that day in the
 * branch's zone, so the first paused day is the day after (PRD-v3 §5).
 */
export const SchedulePauseInput = z
  .object({
    startOn: IsoDate,
    days: z.number().int().min(1).max(366),
    reason: Reason.optional(),
  })
  .strict();
export type SchedulePauseInput = z.infer<typeof SchedulePauseInput>;

export const StaffSchedulePauseInput = SchedulePauseInput.extend({
  reason: Reason,
  override: PauseOverride.optional(),
}).strict();
export type StaffSchedulePauseInput = z.infer<typeof StaffSchedulePauseInput>;

export const ResumePauseInput = z.object({ reason: Reason.optional() }).strict();
export type ResumePauseInput = z.infer<typeof ResumePauseInput>;

export const PauseState = z.enum(['scheduled', 'active', 'completed', 'resumed_early', 'cancelled']);
export type PauseState = z.infer<typeof PauseState>;

export const PauseRecord = z.object({
  id: Id,
  state: PauseState,
  /** The chosen day; access continues through it. */
  startOn: IsoDate,
  /** First day without access. */
  pausedFrom: IsoDate,
  /** First day with access again, as planned. */
  resumesOn: IsoDate,
  days: z.number().int(),
  daysUsed: z.number().int().nullable(),
  /** Days added to the end date when the pause started. */
  extendedDays: z.number().int(),
  effectiveAt: IsoDateTime,
  override: z.boolean(),
  reason: z.string().nullable(),
  source: z.enum(['staff', 'member', 'system']),
});
export type PauseRecord = z.infer<typeof PauseRecord>;

export const PauseWallet = z.object({
  membershipId: Id,
  allowed: z.boolean(),
  grantedDays: z.number().int(),
  usedDays: z.number().int(),
  /** Held by a scheduled pause that has not started. */
  reservedDays: z.number().int(),
  remainingDays: z.number().int(),
  minDaysPerPause: z.number().int(),
  extendsExpiry: z.boolean(),
  endsOn: IsoDate.nullable(),
  today: IsoDate,
  timeZone: z.string(),
  current: PauseRecord.nullable(),
  history: z.array(PauseRecord),
});
export type PauseWallet = z.infer<typeof PauseWallet>;

/* — Transfers and plan changes ———————————————————————————————— */

export const BranchTransferInput = z
  .object({
    targetBranchId: Id,
    /** A plan sold at the target branch, when the current one is not. */
    targetProductId: Id.optional(),
    quoteToken: z.string().length(64),
    reason: Reason.optional(),
  })
  .strict();
export type BranchTransferInput = z.infer<typeof BranchTransferInput>;

export const StaffBranchTransferInput = BranchTransferInput.extend({ reason: Reason }).strict();
export type StaffBranchTransferInput = z.infer<typeof StaffBranchTransferInput>;

export const PersonTransferInput = z.object({ toMemberId: Id, reason: Reason }).strict();
export type PersonTransferInput = z.infer<typeof PersonTransferInput>;

export const PlanChangeInput = z
  .object({ productId: Id, quoteToken: z.string().length(64), reason: Reason })
  .strict();
export type PlanChangeInput = z.infer<typeof PlanChangeInput>;

/** What a change will cost or credit, bound to today's terms by `quoteToken`. */
export const ChangeQuote = z.object({
  quoteToken: z.string(),
  kind: z.enum(['branch_transfer', 'plan_change']),
  membershipId: Id,
  fromProductId: Id,
  toProductId: Id,
  fromBranchId: Id.nullable(),
  toBranchId: Id.nullable(),
  today: IsoDate,
  endsOn: IsoDate.nullable(),
  daysRemaining: z.number().int(),
  direction: z.enum(['none', 'upgrade', 'downgrade']),
  /** Taxable amounts; tax is added at the plan's rate. */
  chargeMinor: Money,
  creditMinor: Money,
  feeMinor: Money,
  /** What the invoice will total, tax included; 0 when nothing is charged. */
  invoiceTotalMinor: Money,
  /** What the credit note will total, tax included. */
  creditNoteTotalMinor: Money,
  currency: z.string().length(3),
  consequence: z.string(),
});
export type ChangeQuote = z.infer<typeof ChangeQuote>;

export const CreditNoteRecord = z.object({
  id: Id,
  number: z.string(),
  kind: z.enum(['gst_credit_note', 'credit_note']),
  issuedOn: IsoDate,
  invoiceId: Id,
  invoiceNumber: z.string(),
  currency: z.string().length(3),
  taxableMinor: Money,
  taxRateBp: z.number().int(),
  cgstMinor: Money,
  sgstMinor: Money,
  igstMinor: Money,
  taxMinor: Money,
  totalMinor: Money,
  reason: z.string(),
});
export type CreditNoteRecord = z.infer<typeof CreditNoteRecord>;

/* — Read models the apps render (S04 UI) ———————————————————————— */

/** `GET …/transfer-options`: the plan's branch rules, how many are used, and where it could go. */
export const BranchTransferOptions = z.object({
  membershipId: Id,
  homeBranchId: Id,
  rules: BranchTransferRules.extend({ used: z.number().int() }),
  branches: z.array(
    z.object({
      id: Id,
      name: z.string(),
      /** The member's own plan is sold there, so it can move without changing plan. */
      samePlan: z.boolean(),
      plans: z.array(
        z.object({ id: Id, name: z.string(), priceMinor: Money, durationDays: z.number().int().nullable(), currency: z.string() }),
      ),
    }),
  ),
});
export type BranchTransferOptions = z.infer<typeof BranchTransferOptions>;

/** One row of `GET …/membership-changes`. */
export const MembershipChangeRecord = z.object({
  id: Id,
  kind: z.enum(['branch_transfer', 'person_transfer', 'plan_change']),
  membershipId: Id,
  fromBranchId: Id.nullable(),
  toBranchId: Id.nullable(),
  fromProductId: Id.nullable(),
  toProductId: Id.nullable(),
  toMemberId: Id.nullable(),
  invoiceId: Id.nullable(),
  creditNoteId: Id.nullable(),
  chargeMinor: Money,
  creditMinor: Money,
  feeMinor: Money,
  daysRemaining: z.number().int(),
  effectiveOn: IsoDate,
  reason: z.string(),
  source: z.enum(['staff', 'member']),
  actorName: z.string(),
});
export type MembershipChangeRecord = z.infer<typeof MembershipChangeRecord>;
