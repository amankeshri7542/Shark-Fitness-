import { z } from 'zod';
import { ANALYTICS_EXPORT_KINDS, AnalyticsQuery } from './analytics.js';
import { Id, IsoDate, Money, Phone } from './identity.js';

/* ============================================================================
   Franchise and royalty (S10, PRD-v3 §13).

   A branch is company-owned unless the owner marks it franchised. A franchised
   branch carries its franchisee's details and, once the owner sets one, a
   royalty rule. Every rate, fee and minimum is the owner's number: nothing
   here has a default value, and a branch with no rule shows "no royalty rule
   set", never a royalty of zero.
   ========================================================================= */

export const OwnershipType = z.enum(['company_owned', 'franchise']);
export type OwnershipType = z.infer<typeof OwnershipType>;

export const RevenueCategory = z.enum(['membership', 'credit_packs', 'class_fees', 'store', 'other']);
export type RevenueCategory = z.infer<typeof RevenueCategory>;

/** `collected`: money received, net of GST and refunds. `billed`: invoices issued, net of GST and credit notes. */
export const RoyaltyBasis = z.enum(['collected', 'billed']);
export type RoyaltyBasis = z.infer<typeof RoyaltyBasis>;

export const RoyaltyMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'expected YYYY-MM');

const trimmed = (max: number) => z.string().trim().min(1).max(max);

export const FranchiseeInput = z
  .object({
    legalName: trimmed(200),
    /** Optional. Checked against the GSTIN format and check digit by the API. */
    gstin: z.string().trim().max(20).nullable().optional(),
    contactName: trimmed(120),
    contactPhone: Phone,
    contactEmail: z.string().trim().email().max(200).nullable().optional(),
  })
  .strict();
export type FranchiseeInput = z.infer<typeof FranchiseeInput>;

/** `PUT /v1/admin/franchise/branches/:branchId`. Owner only, with a fresh sign-in. */
export const SetBranchOwnershipInput = z.discriminatedUnion('ownershipType', [
  z.object({ ownershipType: z.literal('company_owned') }).strict(),
  z.object({ ownershipType: z.literal('franchise'), franchisee: FranchiseeInput }).strict(),
]);
export type SetBranchOwnershipInput = z.infer<typeof SetBranchOwnershipInput>;

export interface FranchiseeView {
  legalName: string;
  gstin: string | null;
  contactName: string;
  contactPhone: string;
  contactEmail: string | null;
  updatedAt: string;
}

export interface BranchOwnershipView {
  branchId: string;
  branchName: string;
  timeZone: string;
  ownershipType: OwnershipType;
  franchisee: FranchiseeView | null;
  /** The rule in force today in the branch's zone, or null. */
  currentRuleId: string | null;
  /** True when a rule is in force today or starts later: the branch cannot go back to company-owned while it is. */
  hasOpenRule: boolean;
}

/**
 * Category rates in basis points (1 % = 100). Only the listed categories
 * count toward the basis; an empty object means no percentage part.
 */
export const CategoryRatesBp = z
  .object({
    membership: z.number().int().optional(),
    credit_packs: z.number().int().optional(),
    class_fees: z.number().int().optional(),
    store: z.number().int().optional(),
    other: z.number().int().optional(),
  })
  .strict();
export type CategoryRatesBp = z.infer<typeof CategoryRatesBp>;

/**
 * `POST /v1/admin/franchise/branches/:branchId/royalty-rules`. A new rule
 * that starts after an open-ended rule ends that rule the day before; any
 * other overlap is refused. The range checks (rates 1..10,000 bp, amounts
 * above zero, a basis exactly when there is a percentage) are the API's, so
 * the message comes from one place.
 */
export const RoyaltyRuleInput = z
  .object({
    effectiveFrom: IsoDate,
    effectiveTo: IsoDate.nullable().optional(),
    basis: RoyaltyBasis.nullable(),
    categoryRatesBp: CategoryRatesBp,
    flatFeeMinor: Money.nullable(),
    minimumMinor: Money.nullable(),
    gstRateBp: z.number().int().nullable(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
export type RoyaltyRuleInput = z.infer<typeof RoyaltyRuleInput>;

/** `POST /v1/admin/franchise/royalty-rules/:ruleId/end`. Ends an open-ended rule on that day. */
export const EndRoyaltyRuleInput = z.object({ effectiveTo: IsoDate }).strict();
export type EndRoyaltyRuleInput = z.infer<typeof EndRoyaltyRuleInput>;

/** `POST /v1/admin/franchise/royalty-rules/:ruleId/withdraw`. Only a rule that has not started yet. */
export const WithdrawRoyaltyRuleInput = z.object({ reason: z.string().trim().max(500).optional() }).strict();
export type WithdrawRoyaltyRuleInput = z.infer<typeof WithdrawRoyaltyRuleInput>;

export interface RoyaltyRuleView {
  id: string;
  branchId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  basis: RoyaltyBasis | null;
  categoryRatesBp: CategoryRatesBp;
  flatFeeMinor: number | null;
  minimumMinor: number | null;
  gstRateBp: number | null;
  note: string | null;
  /** `withdrawn` rules are kept for the record and never count. */
  status: 'scheduled' | 'in_force' | 'ended' | 'withdrawn';
  createdAt: string;
  withdrawnAt: string | null;
}

export const RoyaltyReportQuery = z
  .object({
    fromMonth: RoyaltyMonth,
    toMonth: RoyaltyMonth,
    branchId: Id.optional(),
  })
  .strict();
export type RoyaltyReportQuery = z.infer<typeof RoyaltyReportQuery>;

export type CategoryAmountsView = Record<RevenueCategory, number>;

export interface RoyaltySegmentView {
  ruleId: string;
  from: string;
  to: string;
  days: number;
  basis: RoyaltyBasis | null;
  countedBasisMinor: number;
  percentMinor: number;
  flatFeeMinor: number;
  minimumMinor: number | null;
  minimumApplied: boolean;
  royaltyMinor: number;
  gstRateBp: number | null;
  gstMinor: number | null;
}

export interface RoyaltyMonthView {
  month: string;
  /** `no_rule`: no rule covered any day of this month. */
  status: 'no_rule' | 'computed';
  segments: RoyaltySegmentView[];
  basisByCategory: Record<RoyaltyBasis, CategoryAmountsView>;
  uncoveredDays: number;
  royaltyMinor: number | null;
  gstMinor: number | null;
  totalDueMinor: number | null;
  /** Payments at this branch with no invoice: not in any basis, shown so nothing is hidden. */
  unattributedPaymentsMinor: number;
}

export interface RoyaltyBranchStatement {
  branchId: string;
  branchName: string;
  timeZone: string;
  franchiseeName: string | null;
  /** Every rule the branch has had, newest first, withdrawn ones included. */
  rules: RoyaltyRuleView[];
  /** True when the branch has never had a live rule: the console says "no royalty rule set". */
  noRuleSet: boolean;
  months: RoyaltyMonthView[];
}

/** `GET /v1/admin/reports/royalty`. */
export interface RoyaltyReport {
  currency: string;
  fromMonth: string;
  toMonth: string;
  branches: RoyaltyBranchStatement[];
  /** False for a branch manager reading their own statement. */
  canExport: boolean;
  /** True when the caller sees only their own branch's statement. */
  ownStatementOnly: boolean;
  computedAt: string;
}

export const RoyaltyLinesQuery = z
  .object({
    basis: RoyaltyBasis.optional(),
    category: RevenueCategory.optional(),
    offset: z.coerce.number().int().min(0).max(1_000_000).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  })
  .strict();
export type RoyaltyLinesQuery = z.infer<typeof RoyaltyLinesQuery>;

export type RoyaltyLineKind = 'payment' | 'refund' | 'invoice' | 'credit_note' | 'pos_sale' | 'pos_return';

/** One document behind a basis amount: the drill-down from a month. */
export interface RoyaltyLine {
  kind: RoyaltyLineKind;
  id: string;
  day: string;
  basis: RoyaltyBasis;
  category: RevenueCategory;
  /** The invoice, credit note or till reference a person can look up. */
  reference: string;
  invoiceId: string | null;
  /** Signed, GST included. */
  grossMinor: number;
  /** Signed, GST taken out: the amount the basis counts. */
  netMinor: number;
}

/** `GET /v1/admin/reports/royalty/:branchId/:month/lines`. */
export interface RoyaltyLinesPage {
  branchId: string;
  month: string;
  items: RoyaltyLine[];
  total: number;
  offset: number;
  limit: number;
}

export const SettlementNetQuery = z
  .object({
    fromMonth: RoyaltyMonth,
    toMonth: RoyaltyMonth,
    branchId: Id.optional(),
  })
  .strict();
export type SettlementNetQuery = z.infer<typeof SettlementNetQuery>;

export interface SettlementBranchRef {
  id: string;
  name: string;
  ownershipType: OwnershipType;
}

export interface SettlementNetRowView {
  month: string;
  branchA: SettlementBranchRef;
  branchB: SettlementBranchRef;
  aOwesBMinor: number;
  aVisitsAtB: number;
  bOwesAMinor: number;
  bVisitsAtA: number;
  /** Null when the two directions cancel out. */
  netPayerBranchId: string | null;
  netPayeeBranchId: string | null;
  netMinor: number;
  /** True when either branch is franchised: this money crosses a company line. */
  involvesFranchise: boolean;
}

/** `GET /v1/admin/reports/settlement`: the settlement ledger netted per branch pair per month. */
export interface SettlementNetReport {
  currency: string;
  fromMonth: string;
  toMonth: string;
  mode: 'off' | 'per_visit';
  rows: SettlementNetRowView[];
  canExport: boolean;
}

export const DownloadFormat = z.enum(['csv', 'xlsx']);
export type DownloadFormat = z.infer<typeof DownloadFormat>;

const DayRangeDownload = z
  .object({
    format: DownloadFormat,
    kind: z.enum(['revenue', 'membership', 'attendance', 'trainer', 'retention']),
    from: IsoDate,
    to: IsoDate,
    branchId: Id.optional(),
  })
  .strict();

const MonthRangeDownload = z
  .object({
    format: DownloadFormat,
    kind: z.enum(['royalty', 'settlement']),
    fromMonth: RoyaltyMonth,
    toMonth: RoyaltyMonth,
    branchId: Id.optional(),
  })
  .strict();

/**
 * An owner-analytics report (S10, part A) as a file: the same period, scope
 * and report kinds as `POST /v1/admin/reports/analytics/export`, whose CSV
 * this matches byte for byte.
 */
const AnalyticsDownload = AnalyticsQuery.extend({
  format: DownloadFormat,
  kind: z.literal('analytics'),
  report: z.enum(ANALYTICS_EXPORT_KINDS),
}).strict();

/**
 * `POST /v1/admin/reports/download`: any exportable report as a CSV or XLSX
 * file. The same permission, fresh sign-in and audit as the CSV export.
 */
export const ReportDownloadInput = z.union([DayRangeDownload, MonthRangeDownload, AnalyticsDownload]);
export type ReportDownloadInput = z.infer<typeof ReportDownloadInput>;
