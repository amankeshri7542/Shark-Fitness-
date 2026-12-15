import { z } from 'zod';

/* ============================================================================
   Owner analytics (S10): the roll-up dashboard and its reports.

   Every read takes a period (two calendar dates) and a scope: the whole gym,
   one region (`regionId`, or `none` for branches in no region) or one branch.
   Money is integer minor units in `meta.currency`; a figure the caller may not
   see is null and named in `meta.restricted`, never 0.
   ========================================================================= */

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a calendar date (YYYY-MM-DD).');
/** Ids are prefixed base-36; anything else is refused before it reaches a query. */
const ScopeId = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, 'That is not an id.');

export const AnalyticsQuery = z
  .object({ from: Day, to: Day, regionId: ScopeId.optional(), branchId: ScopeId.optional() })
  .strict();
export type AnalyticsQuery = z.infer<typeof AnalyticsQuery>;

export const STAFF_SORT_KEYS = ['name', 'sales', 'renewals', 'collected', 'store', 'leads_won', 'classes', 'pt', 'overrides'] as const;
export const AnalyticsStaffQuery = AnalyticsQuery.extend({ sort: z.enum(STAFF_SORT_KEYS).optional() }).strict();

export const MEMBER_LIST_KINDS = ['new', 'renewed', 'won_back', 'churned'] as const;
export type MemberListKind = (typeof MEMBER_LIST_KINDS)[number];
export const AnalyticsMemberListQuery = AnalyticsQuery.extend({ kind: z.enum(MEMBER_LIST_KINDS) }).strict();

export const ANALYTICS_EXPORT_KINDS = [
  'overview',
  'revenue',
  'members',
  'cohorts',
  'peak_hours',
  'class_utilisation',
  'pt_utilisation',
  'leads',
  'staff',
  'dues',
  'store',
] as const;
export type AnalyticsExportKind = (typeof ANALYTICS_EXPORT_KINDS)[number];
export const AnalyticsExportBody = AnalyticsQuery.extend({ kind: z.enum(ANALYTICS_EXPORT_KINDS) }).strict();
export type AnalyticsExportBody = z.infer<typeof AnalyticsExportBody>;

/* ——— Scope ——————————————————————————————————————————————————— */

export type AnalyticsLevel = 'tenant' | 'region' | 'branch';

export interface AnalyticsCrumb {
  level: AnalyticsLevel;
  regionId: string | null;
  branchId: string | null;
  name: string;
}

export interface AnalyticsScope {
  level: AnalyticsLevel;
  regionId: string | null;
  branchId: string | null;
  name: string;
  /** From the whole gym down to this scope. */
  breadcrumb: AnalyticsCrumb[];
  /** The branches the figures cover: only branches the caller may see. */
  branchIds: string[];
  /**
   * True when this scope (the gym, or a region) holds branches the caller may
   * not see. Its totals then cover the caller's branches only, and say so.
   */
  partial: boolean;
}

export interface AnalyticsMeta {
  period: { from: string; to: string; days: number };
  scope: AnalyticsScope;
  /** Each branch's days are its own local days; these are the zones involved. */
  timeZones: string[];
  currency: string;
  /** Invoices in another currency than the gym's, left out of every money figure. */
  otherCurrencyInvoices: number;
  computedAt: string;
  restricted: string[];
  canSeeFinancial: boolean;
  canExport: boolean;
}

export interface AnalyticsChildRef {
  level: 'region' | 'branch';
  regionId: string | null;
  branchId: string | null;
  name: string;
  partial: boolean;
}

/* ——— Overview ———————————————————————————————————————————————— */

export interface KeyFigures {
  billedMinor: number | null;
  collectedMinor: number | null;
  taxMinor: number | null;
  newMembers: number;
  renewals: number;
  wonBack: number;
  churned: number;
  visits: number;
  leads: number;
  leadsWon: number;
  /** Unpaid balance more than 90 days past due today (not period-bound). */
  overdue90Minor: number | null;
  storeNetMinor: number | null;
}

export interface AnalyticsOverview {
  meta: AnalyticsMeta;
  figures: KeyFigures;
  children: Array<AnalyticsChildRef & { figures: KeyFigures }>;
}

/* ——— Revenue ————————————————————————————————————————————————— */

export interface BilledBlock {
  invoices: number;
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  taxMinor: number;
  totalMinor: number;
  discountMinor: number;
}

export interface CollectedBlock {
  payments: number;
  grossMinor: number;
  refundedMinor: number;
  netMinor: number;
}

export interface AnalyticsRevenue {
  meta: AnalyticsMeta;
  billed: BilledBlock;
  collected: CollectedBlock;
  creditNotes: { count: number; taxableMinor: number; taxMinor: number; totalMinor: number };
  /** Of what was billed in the period, the part still unpaid now. */
  unpaidOfBilledMinor: number;
  byMonth: Array<{ month: string; billedMinor: number; taxMinor: number; collectedMinor: number }>;
  byMethod: Array<{ method: string; payments: number; amountMinor: number }>;
  byChild: Array<AnalyticsChildRef & { billed: BilledBlock; collected: CollectedBlock }>;
}

/* ——— Members ————————————————————————————————————————————————— */

export interface MemberFlow {
  newMembers: number;
  renewals: number;
  wonBack: number;
  churned: number;
  /** Members holding a term that covered the day before the period. */
  activeAtStart: number;
  /** Members holding a term that covers the period's last day. */
  activeAtEnd: number;
  /** churned / activeAtStart, null when nobody was active. */
  churnRateBp: number | null;
}

export interface AnalyticsMembers {
  meta: AnalyticsMeta;
  totals: MemberFlow;
  byMonth: Array<{ month: string; newMembers: number; renewals: number; wonBack: number; churned: number }>;
  byChild: Array<AnalyticsChildRef & MemberFlow>;
}

export interface AnalyticsMemberList {
  meta: AnalyticsMeta;
  kind: MemberListKind;
  total: number;
  /** At most `limit` rows, newest first. */
  limit: number;
  items: Array<{
    memberId: string;
    memberNo: string;
    name: string;
    branchId: string;
    branchName: string;
    membershipId: string;
    productName: string;
    on: string;
  }>;
}

/* ——— Cohorts ————————————————————————————————————————————————— */

export interface AnalyticsCohorts {
  meta: AnalyticsMeta;
  /** Cohort = the month a member joined (`members.joined_on`), months of the period. */
  cohorts: Array<{
    cohort: string;
    joined: number;
    points: Array<{ offset: number; month: string; measuredOn: string; retained: number; retainedBp: number | null }>;
  }>;
}

/* ——— Attendance and peak hours —————————————————————————————— */

export interface AnalyticsPeakHours {
  meta: AnalyticsMeta;
  visits: number;
  uniqueMembers: number;
  /** Seven rows, Monday first, of 24 hourly counts, in each branch's local time. */
  heatmap: number[][];
  busiest: { weekday: number; hour: number; visits: number } | null;
  byChild: Array<AnalyticsChildRef & { visits: number; uniqueMembers: number }>;
}

/* ——— Utilisation ————————————————————————————————————————————— */

export interface ClassUtilisation {
  sessions: number;
  capacity: number;
  booked: number;
  attended: number;
  noShows: number;
  utilisationBp: number | null;
  attendanceBp: number | null;
}

export interface PtUtilisation {
  /** Bookable PT slots offered by trainers' availability in the period. */
  offeredSlots: number;
  booked: number;
  attended: number;
  noShows: number;
  utilisationBp: number | null;
}

export interface AnalyticsUtilisation {
  meta: AnalyticsMeta;
  classes: ClassUtilisation;
  byClassType: Array<{ classTypeId: string; name: string } & ClassUtilisation>;
  pt: PtUtilisation;
  byTrainer: Array<{ trainerId: string; name: string } & PtUtilisation>;
  byChild: Array<AnalyticsChildRef & { classes: ClassUtilisation; pt: PtUtilisation }>;
}

/* ——— Leads ——————————————————————————————————————————————————— */

export interface LeadFunnelRow {
  leads: number;
  /** How many reached each funnel stage, in `stages` order. */
  reached: number[];
  won: number;
  lost: number;
  conversionBp: number | null;
}

export interface AnalyticsLeads {
  meta: AnalyticsMeta;
  stages: string[];
  totals: LeadFunnelRow & { stepConversionBp: Array<number | null> };
  bySource: Array<{ source: string } & LeadFunnelRow>;
  byChild: Array<AnalyticsChildRef & LeadFunnelRow>;
}

/* ——— Staff ——————————————————————————————————————————————————— */

export interface AnalyticsStaffRow {
  staffId: string;
  name: string;
  role: string;
  /** Terms whose activation this person carried out (new or won back). */
  sales: number;
  renewals: number;
  paymentsRecorded: number;
  collectedMinor: number | null;
  storeSales: number;
  /** Store sales this person rang up, tax included, before any return. */
  storeSalesMinor: number | null;
  leadsWon: number;
  classesLed: number;
  ptSessionsAttended: number;
  checkInOverrides: number;
}

export interface AnalyticsStaff {
  meta: AnalyticsMeta;
  rows: AnalyticsStaffRow[];
  /** Figures the data does not record per person, named so nobody reads them as zero. */
  notRecorded: string[];
}

/* ——— Dues ———————————————————————————————————————————————————— */

export type AnalyticsAgeingKey = 'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus';

export interface AnalyticsDuesCell {
  count: number;
  amountMinor: number;
}

export interface AnalyticsDues {
  meta: AnalyticsMeta;
  buckets: Array<{ key: AnalyticsAgeingKey; fromDays: number | null; toDays: number | null }>;
  total: { buckets: Record<AnalyticsAgeingKey, AnalyticsDuesCell>; total: AnalyticsDuesCell };
  byChild: Array<AnalyticsChildRef & { buckets: Record<AnalyticsAgeingKey, AnalyticsDuesCell>; total: AnalyticsDuesCell }>;
}

/* ——— Store ——————————————————————————————————————————————————— */

export interface StoreBlock {
  orders: number;
  units: number;
  returns: number;
  grossMinor: number | null;
  returnedMinor: number | null;
  netMinor: number | null;
  taxMinor: number | null;
  costMinor: number | null;
  marginBp: number | null;
}

export interface AnalyticsStore {
  meta: AnalyticsMeta;
  totals: StoreBlock;
  byProduct: Array<{ productId: string; name: string } & StoreBlock>;
  byChild: Array<AnalyticsChildRef & StoreBlock>;
}

/* ——— Scopes and export ——————————————————————————————————————— */

export interface AnalyticsScopes {
  regions: Array<{ id: string; name: string; branchIds: string[]; partial: boolean }>;
  /** Branches the caller may see, with their region (null: none). */
  branches: Array<{ id: string; name: string; regionId: string | null; timeZone: string }>;
}

export interface AnalyticsExport {
  filename: string;
  contentType: 'text/csv';
  rows: number;
  csv: string;
}
