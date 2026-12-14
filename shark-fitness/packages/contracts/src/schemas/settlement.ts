import { z } from 'zod';
import { Id, Money } from './identity.js';

/* ============================================================================
   Cross-branch settlement ledger (S04 round 2, PRD-v3 §3 "cross-branch
   settlement"). When a member is admitted at a branch other than their home
   branch, the home branch owes the visited branch. A ledger for the owner:
   no money moves. The rate is the owner's decision; the default writes nothing.
   ========================================================================= */

export const SettlementMode = z.enum(['off', 'per_visit']);
export type SettlementMode = z.infer<typeof SettlementMode>;

/** `tenants.policy.settlement`. `perVisitMinor` is paise per admitted visit. */
export const SettlementSettings = z
  .object({
    mode: SettlementMode,
    /** 1,00,00,000 paise is a technical bound on input, not a suggested rate. */
    perVisitMinor: Money.min(0).max(10_000_000),
  })
  .strict();
export type SettlementSettings = z.infer<typeof SettlementSettings>;

export const SettlementSettingsView = SettlementSettings.extend({
  /** `default`: the owner has not saved a setting (off, zero). */
  source: z.enum(['default', 'tenant']),
  currency: z.string().length(3),
});
export type SettlementSettingsView = z.infer<typeof SettlementSettingsView>;

export const SettlementMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'expected YYYY-MM');

export const SettlementReportQuery = z
  .object({
    fromMonth: SettlementMonth,
    toMonth: SettlementMonth,
    /** Only pairs involving this branch (it must be in the caller's scope). */
    branchId: Id.optional(),
  })
  .strict();
export type SettlementReportQuery = z.infer<typeof SettlementReportQuery>;

export const SettlementPairTotal = z.object({
  /** The member's home branch: it owes. */
  owingBranchId: Id,
  owingBranchName: z.string(),
  /** The branch that admitted the member: it is owed. */
  owedBranchId: Id,
  owedBranchName: z.string(),
  visits: z.number().int(),
  amountMinor: Money,
});
export type SettlementPairTotal = z.infer<typeof SettlementPairTotal>;

export const SettlementReportRow = SettlementPairTotal.extend({
  /** The visited branch's local month the visit fell in. */
  month: SettlementMonth,
});
export type SettlementReportRow = z.infer<typeof SettlementReportRow>;

/** `GET /v1/admin/billing/settlements`. */
export const SettlementReport = z.object({
  currency: z.string().length(3),
  fromMonth: SettlementMonth,
  toMonth: SettlementMonth,
  settings: SettlementSettings,
  /** Per month, per pair, ordered by month then branch names. */
  rows: z.array(SettlementReportRow),
  /** Per pair across the range. */
  pairs: z.array(SettlementPairTotal),
  total: z.object({ visits: z.number().int(), amountMinor: Money }),
});
export type SettlementReport = z.infer<typeof SettlementReport>;
