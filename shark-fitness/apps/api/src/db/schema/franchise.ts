import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/* ============================================================================
   S10 franchise (builder B). Migration 0039.

   - `branches.ownership_type` (core.ts) says whether a branch is the gym's
     own or a franchisee's. Company-owned is the default for every branch.
   - `branch_franchisees`: who runs a franchise branch (legal name, optional
     GSTIN, a contact). One row per franchise branch.
   - `royalty_rules`: what a franchise branch owes the brand, as a history of
     versions with branch-local effective dates that never overlap. Every
     figure is the owner's (PRD-v3 §13) and every one is null until the owner
     sets it; a branch without a rule has no royalty, not a royalty of zero.
   ========================================================================= */

export const branchFranchisees = sqliteTable(
  'branch_franchisees',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    branchId: text('branch_id').notNull(),
    legalName: text('legal_name').notNull(),
    /** Validated with the GSTIN check character; null when not given. */
    gstin: text('gstin'),
    contactName: text('contact_name').notNull(),
    contactPhone: text('contact_phone'),
    contactEmail: text('contact_email'),
    createdByUserId: text('created_by_user_id').notNull(),
    updatedByUserId: text('updated_by_user_id').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ oneForEachBranch: uniqueIndex('branch_franchisees_branch_uq').on(t.tenantId, t.branchId) }),
);

export const royaltyRules = sqliteTable(
  'royalty_rules',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    branchId: text('branch_id').notNull(),
    /** First branch-local day the rule applies, YYYY-MM-DD. */
    effectiveFrom: text('effective_from').notNull(),
    /** Last branch-local day, inclusive; null while it is the rule in force. */
    effectiveTo: text('effective_to'),
    /** `collected` | `billed` for the percentage part; null when the rule has none. */
    basis: text('basis'),
    /** Revenue category → rate in basis points. Only listed categories count. */
    categoryRatesBp: text('category_rates_bp', { mode: 'json' }).$type<Record<string, number>>().notNull(),
    flatFeeMinor: integer('flat_fee_minor'),
    minimumMinor: integer('minimum_minor'),
    /** GST charged on the royalty itself; null means none is shown. */
    gstRateBp: integer('gst_rate_bp'),
    note: text('note'),
    /** The rule whose creation closed this one (its `effective_to` was set to the day before). */
    closedByRuleId: text('closed_by_rule_id'),
    /** A rule withdrawn before it started; never read by a statement. */
    withdrawnAt: integer('withdrawn_at'),
    withdrawnByUserId: text('withdrawn_by_user_id'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ byBranch: index('royalty_rules_branch_idx').on(t.tenantId, t.branchId, t.effectiveFrom) }),
);
