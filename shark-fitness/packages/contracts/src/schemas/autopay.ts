import { z } from 'zod';
import { Id, IsoDate, IsoDateTime, Money } from './identity.js';

/* ============================================================================
   UPI autopay mandates, test mode only (S04 round 2, ADR 0007). A mock
   provider that never calls the network; off unless the owner turns it on.
   Real mandates need the owner's decision, a provider and a legal review.
   ========================================================================= */

/** `tenants.policy.autopay`. Off and zero until the owner saves something. */
export const AutopaySettings = z
  .object({
    enabled: z.boolean(),
    /** The most one debit may take, in paise. Zero: no debit can run. */
    maxDebitMinor: Money.min(0).max(10_000_000),
  })
  .strict();
export type AutopaySettings = z.infer<typeof AutopaySettings>;

export const AutopaySettingsView = AutopaySettings.extend({
  source: z.enum(['default', 'tenant']),
  /** Always `mock` in this build: no real mandate provider is connected. */
  provider: z.literal('mock'),
  testMode: z.literal(true),
  currency: z.string().length(3),
});
export type AutopaySettingsView = z.infer<typeof AutopaySettingsView>;

export const MandateState = z.enum(['pending', 'active', 'cancelled']);
export type MandateState = z.infer<typeof MandateState>;

export const AutopayMandateRecord = z.object({
  id: Id,
  state: MandateState,
  provider: z.literal('mock'),
  maxAmountMinor: Money,
  currency: z.string().length(3),
  createdAt: IsoDateTime,
  confirmedAt: IsoDateTime.nullable(),
  cancelledAt: IsoDateTime.nullable(),
  cancelReason: z.string().nullable(),
});
export type AutopayMandateRecord = z.infer<typeof AutopayMandateRecord>;

export const AutopayDebitState = z.enum(['notified', 'charging', 'succeeded', 'failed', 'skipped']);
export type AutopayDebitState = z.infer<typeof AutopayDebitState>;

export const AutopayDebitRecord = z.object({
  id: Id,
  dueOn: IsoDate,
  amountMinor: Money,
  currency: z.string().length(3),
  state: AutopayDebitState,
  notifiedAt: IsoDateTime,
  attemptedAt: IsoDateTime.nullable(),
  invoiceId: Id.nullable(),
  paymentId: Id.nullable(),
  /** Why a debit failed or was skipped, as a code (`over_mandate_limit`, `declined`, …). */
  failureCode: z.string().nullable(),
});
export type AutopayDebitRecord = z.infer<typeof AutopayDebitRecord>;

/** `GET /v1/member/billing/autopay` and `GET …/members/:memberId/autopay`. */
export const AutopayView = z.object({
  enabled: z.boolean(),
  testMode: z.literal(true),
  mandate: AutopayMandateRecord.nullable(),
  /** The renewal the next debit would pay for, when one is due. */
  nextDueOn: IsoDate.nullable(),
  debits: z.array(AutopayDebitRecord),
});
export type AutopayView = z.infer<typeof AutopayView>;

/** `POST /v1/member/billing/autopay`: the member's own consent, ticked by them. */
export const CreateMandateInput = z.object({ consent: z.literal(true) }).strict();
export type CreateMandateInput = z.infer<typeof CreateMandateInput>;

/** `POST …/autopay/cancel`. */
export const CancelMandateInput = z.object({ reason: z.string().trim().min(3).max(500).optional() }).strict();
export type CancelMandateInput = z.infer<typeof CancelMandateInput>;
