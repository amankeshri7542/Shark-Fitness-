import { deflateRawSync } from 'node:zlib';
import { and, eq, gte, inArray, isNull, lt, lte, ne, or } from 'drizzle-orm';
import type {
  ReportDownloadInput,
  RoyaltyLine,
  RoyaltyLinesPage,
  RoyaltyLinesQuery,
  RoyaltyMonthView,
  RoyaltyReport,
  RoyaltyReportQuery,
  SettlementNetQuery,
  SettlementNetReport,
} from '@shark/contracts/franchise';
import type { ReportKind } from '@shark/contracts';
import {
  can,
  computeRoyaltyMonth,
  daysInMonth,
  monthsBetween,
  netOfGst,
  netSettlementPairs,
  REPORT_EXPORT_MAX_ROWS,
  reportTableToCsv,
  ReportTableError,
  revenueCategoryOfInvoice,
  type ReportColumn,
  type ReportTable,
  type RevenueCategory,
  type RoyaltyAmount,
} from '@shark/domain';
import { writeXlsx, XLSX_CONTENT_TYPE } from '@shark/domain/xlsx';
import { db, schema } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchTimeZone } from '../lib/branch-time.js';
import type { RequestContext } from '../lib/context.js';
import { branchScope, requireBranch, requirePermission } from '../lib/context.js';
import { invalid, notFound } from '../lib/errors.js';
import { requireFreshAuth } from '../lib/step-up.js';
import { iso, isoDate, localDayRange, now } from '../lib/time.js';
import { branchToday, ruleView, ruleVersion, rulesOf } from './franchise.js';
import { buildExport, validateRange } from './reports.js';
import { SETTLEMENT_REPORT_MAX_MONTHS, settlementReport } from './settlement.js';

/* ============================================================================
   Royalty statements, the netted settlement report, and report downloads
   (S10).

   **What the basis is, exactly** (also in docs/phases/S10/PHASE-NOTES-franchise.md):

   - `collected`: succeeded payments against the branch's invoices, dated by
     the branch-local day the payment was recorded, minus succeeded refunds of
     those payments on the day of the refund. GST is taken out of each amount
     in proportion to its invoice (`netOfGst`), so a part payment carries its
     part of the tax.
   - `billed`: the branch's invoices that are not voided, dated by their issue
     date, net of GST, minus credit notes against them (their taxable value)
     on the credit note's date.
   - `store` is the till on both bases: paid POS orders net of GST and
     discount, returns negative, dated by the local day of the sale. Invoices
     the till raises for an `account` tender are left out of both bases so a
     sale is not counted twice (K-123).
   - Each amount is filed under one revenue category by what raised its
     invoice; a rule counts only the categories it lists.
   - Payments with no invoice cannot be attributed to a category and are not
     in any basis; the statement shows their total beside the month so they
     are not invisible (K-122).

   The rules apply day by day (see `computeRoyaltyMonth`): percentages to the
   amounts dated on the days a rule covers, flat fee and minimum prorated by
   those days. Statements are computed when read, never stored (K-121).
   ========================================================================= */

const MAX_LINES_PER_EXPORT_SHEET = REPORT_EXPORT_MAX_ROWS;

/** Lowered only by tests, to prove that an export over the cap is refused rather than cut. */
let exportMaxRows = REPORT_EXPORT_MAX_ROWS;
export function setExportMaxRowsForTest(rows: number | null): void {
  exportMaxRows = rows ?? REPORT_EXPORT_MAX_ROWS;
}

/* — Who may read what ———————————————————————————————————————————— */

interface RoyaltyAccess {
  /** Branches whose statements the caller may read. */
  scope: string[];
  ownOnly: boolean;
  canExport: boolean;
}

/**
 * The owner and the accountant (`royalty.view`) read every franchised branch
 * in their scope and may export. A branch manager (`royalty.statement.own`)
 * reads the statement of the franchised branches they manage, read-only.
 * Anyone else is refused, including a regional manager: what a franchisee owes
 * is the owner's business with the franchisee.
 */
function royaltyAccess(ctx: RequestContext, branchId?: string | null): RoyaltyAccess {
  requirePermission(ctx, 'report.view');
  const all = can(ctx.role, 'royalty.view');
  requirePermission(ctx, all ? 'royalty.view' : 'royalty.statement.own');
  return { scope: branchScope(ctx, branchId ?? null), ownOnly: !all, canExport: all && can(ctx.role, 'report.export') };
}

function tenantCurrency(tenantId: string): string {
  return db.select({ currency: schema.tenants.currency }).from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get()?.currency ?? 'INR';
}

function monthsOf(fromMonth: string, toMonth: string): string[] {
  const months = monthsBetween(fromMonth, toMonth);
  if (months.length === 0) throw invalid('fromMonth must not be after toMonth.');
  if (months.length > SETTLEMENT_REPORT_MAX_MONTHS) throw invalid(`A royalty statement covers at most ${SETTLEMENT_REPORT_MAX_MONTHS} months.`);
  return months;
}

interface StatementBranch {
  id: string;
  name: string;
  timezone: string;
  ownershipType: string;
  franchiseeName: string | null;
}

/** Branches with a statement: franchised now, or with any rule on record (a branch franchised once keeps its history). */
function statementBranches(tenantId: string, scope: string[]): StatementBranch[] {
  if (scope.length === 0) return [];
  const branches = db
    .select({ id: schema.branches.id, name: schema.branches.name, timezone: schema.branches.timezone, ownershipType: schema.branches.ownershipType })
    .from(schema.branches)
    .where(and(eq(schema.branches.tenantId, tenantId), inArray(schema.branches.id, scope)))
    .all();
  const withRules = new Set(rulesOf(tenantId, scope).filter((rule) => rule.withdrawnAt === null).map((rule) => rule.branchId));
  const franchisees = new Map(
    db
      .select({ branchId: schema.branchFranchisees.branchId, legalName: schema.branchFranchisees.legalName })
      .from(schema.branchFranchisees)
      .where(and(eq(schema.branchFranchisees.tenantId, tenantId), inArray(schema.branchFranchisees.branchId, scope)))
      .all()
      .map((row) => [row.branchId, row.legalName]),
  );
  return branches
    .filter((branch) => branch.ownershipType === 'franchise' || withRules.has(branch.id))
    .map((branch) => ({ ...branch, franchiseeName: franchisees.get(branch.id) ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/* — The basis, line by line ———————————————————————————————————————— */

const notTillInvoice = or(isNull(schema.invoices.refType), ne(schema.invoices.refType, 'pos_order'));

/**
 * Every document that counts toward either basis for one branch between two
 * local days (inclusive), as signed lines dated by the branch-local day. The
 * statement and its drill-down both come from here, so they cannot disagree.
 */
export function royaltyLinesBetween(tenantId: string, branchId: string, fromDay: string, toDay: string): { lines: RoyaltyLine[]; unattributed: Array<{ day: string; amountMinor: number }> } {
  const tz = branchTimeZone(tenantId, branchId);
  const { from, to } = localDayRange(fromDay, toDay, tz);
  const lines: RoyaltyLine[] = [];
  const categoryOf = (refType: string | null): RevenueCategory => revenueCategoryOfInvoice(refType) ?? 'other';

  const payments = db
    .select({
      id: schema.payments.id,
      amountMinor: schema.payments.amountMinor,
      createdAt: schema.payments.createdAt,
      invoiceId: schema.invoices.id,
      number: schema.invoices.number,
      refType: schema.invoices.refType,
      totalMinor: schema.invoices.totalMinor,
      taxMinor: schema.invoices.taxMinor,
    })
    .from(schema.payments)
    .innerJoin(schema.invoices, and(eq(schema.invoices.tenantId, schema.payments.tenantId), eq(schema.invoices.id, schema.payments.invoiceId)))
    .where(
      and(
        eq(schema.payments.tenantId, tenantId),
        eq(schema.invoices.branchId, branchId),
        eq(schema.payments.state, 'succeeded'),
        gte(schema.payments.createdAt, from),
        lt(schema.payments.createdAt, to),
        notTillInvoice,
      ),
    )
    .all();
  for (const p of payments) {
    lines.push({
      kind: 'payment',
      id: p.id,
      day: isoDate(p.createdAt, tz),
      basis: 'collected',
      category: categoryOf(p.refType),
      reference: p.number,
      invoiceId: p.invoiceId,
      grossMinor: p.amountMinor,
      netMinor: netOfGst(p.amountMinor, p.totalMinor, p.taxMinor),
    });
  }

  const refunds = db
    .select({
      id: schema.refunds.id,
      amountMinor: schema.refunds.amountMinor,
      createdAt: schema.refunds.createdAt,
      invoiceId: schema.invoices.id,
      number: schema.invoices.number,
      refType: schema.invoices.refType,
      totalMinor: schema.invoices.totalMinor,
      taxMinor: schema.invoices.taxMinor,
    })
    .from(schema.refunds)
    .innerJoin(schema.payments, and(eq(schema.payments.tenantId, schema.refunds.tenantId), eq(schema.payments.id, schema.refunds.paymentId)))
    .innerJoin(schema.invoices, and(eq(schema.invoices.tenantId, schema.payments.tenantId), eq(schema.invoices.id, schema.payments.invoiceId)))
    .where(
      and(
        eq(schema.refunds.tenantId, tenantId),
        eq(schema.invoices.branchId, branchId),
        eq(schema.refunds.state, 'succeeded'),
        gte(schema.refunds.createdAt, from),
        lt(schema.refunds.createdAt, to),
        notTillInvoice,
      ),
    )
    .all();
  for (const r of refunds) {
    lines.push({
      kind: 'refund',
      id: r.id,
      day: isoDate(r.createdAt, tz),
      basis: 'collected',
      category: categoryOf(r.refType),
      reference: r.number,
      invoiceId: r.invoiceId,
      grossMinor: -r.amountMinor,
      netMinor: netOfGst(-r.amountMinor, r.totalMinor, r.taxMinor),
    });
  }

  const invoices = db
    .select({
      id: schema.invoices.id,
      number: schema.invoices.number,
      issuedOn: schema.invoices.issuedOn,
      refType: schema.invoices.refType,
      totalMinor: schema.invoices.totalMinor,
      taxMinor: schema.invoices.taxMinor,
    })
    .from(schema.invoices)
    .where(
      and(
        eq(schema.invoices.tenantId, tenantId),
        eq(schema.invoices.branchId, branchId),
        eq(schema.invoices.voided, false),
        gte(schema.invoices.issuedOn, fromDay),
        lte(schema.invoices.issuedOn, toDay),
        notTillInvoice,
      ),
    )
    .all();
  for (const i of invoices) {
    lines.push({
      kind: 'invoice',
      id: i.id,
      day: i.issuedOn,
      basis: 'billed',
      category: categoryOf(i.refType),
      reference: i.number,
      invoiceId: i.id,
      grossMinor: i.totalMinor,
      netMinor: i.totalMinor - i.taxMinor,
    });
  }

  const creditNotes = db
    .select({
      id: schema.creditNotes.id,
      number: schema.creditNotes.number,
      issuedOn: schema.creditNotes.issuedOn,
      taxableMinor: schema.creditNotes.taxableMinor,
      totalMinor: schema.creditNotes.totalMinor,
      invoiceId: schema.invoices.id,
      refType: schema.invoices.refType,
    })
    .from(schema.creditNotes)
    .innerJoin(schema.invoices, and(eq(schema.invoices.tenantId, schema.creditNotes.tenantId), eq(schema.invoices.id, schema.creditNotes.invoiceId)))
    .where(
      and(
        eq(schema.creditNotes.tenantId, tenantId),
        eq(schema.invoices.branchId, branchId),
        gte(schema.creditNotes.issuedOn, fromDay),
        lte(schema.creditNotes.issuedOn, toDay),
        notTillInvoice,
      ),
    )
    .all();
  for (const c of creditNotes) {
    lines.push({
      kind: 'credit_note',
      id: c.id,
      day: c.issuedOn,
      basis: 'billed',
      category: categoryOf(c.refType),
      reference: c.number,
      invoiceId: c.invoiceId,
      grossMinor: -Math.abs(c.totalMinor),
      netMinor: -Math.abs(c.taxableMinor),
    });
  }

  const orders = db
    .select({
      id: schema.posOrders.id,
      reference: schema.posOrders.reference,
      kind: schema.posOrders.kind,
      subtotalMinor: schema.posOrders.subtotalMinor,
      discountMinor: schema.posOrders.discountMinor,
      totalMinor: schema.posOrders.totalMinor,
      createdAt: schema.posOrders.createdAt,
      invoiceId: schema.posOrders.invoiceId,
    })
    .from(schema.posOrders)
    .where(
      and(
        eq(schema.posOrders.tenantId, tenantId),
        eq(schema.posOrders.branchId, branchId),
        ne(schema.posOrders.state, 'voided'),
        gte(schema.posOrders.createdAt, from),
        lt(schema.posOrders.createdAt, to),
      ),
    )
    .all();
  for (const o of orders) {
    // A return's figures may be stored with either sign; the kind decides.
    const sign = o.kind === 'return' ? -1 : 1;
    const net = sign * Math.abs(o.subtotalMinor - o.discountMinor);
    const gross = sign * Math.abs(o.totalMinor);
    for (const basis of ['collected', 'billed'] as const) {
      lines.push({
        kind: o.kind === 'return' ? 'pos_return' : 'pos_sale',
        id: o.id,
        day: isoDate(o.createdAt, tz),
        basis,
        category: 'store',
        reference: o.reference,
        invoiceId: o.invoiceId,
        grossMinor: gross,
        netMinor: net,
      });
    }
  }

  const unattributed = db
    .select({ amountMinor: schema.payments.amountMinor, createdAt: schema.payments.createdAt })
    .from(schema.payments)
    .where(
      and(
        eq(schema.payments.tenantId, tenantId),
        eq(schema.payments.branchId, branchId),
        isNull(schema.payments.invoiceId),
        eq(schema.payments.state, 'succeeded'),
        gte(schema.payments.createdAt, from),
        lt(schema.payments.createdAt, to),
      ),
    )
    .all()
    .map((p) => ({ day: isoDate(p.createdAt, tz), amountMinor: p.amountMinor }));

  const order: Record<RoyaltyLine['kind'], number> = { invoice: 0, credit_note: 1, payment: 2, refund: 3, pos_sale: 4, pos_return: 5 };
  lines.sort((a, b) => a.day.localeCompare(b.day) || a.basis.localeCompare(b.basis) || order[a.kind] - order[b.kind] || a.reference.localeCompare(b.reference) || a.id.localeCompare(b.id));
  return { lines, unattributed };
}

const firstDay = (month: string) => `${month}-01`;
const lastDay = (month: string) => `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;

/* — The statement ——————————————————————————————————————————————— */

export function royaltyReport(ctx: RequestContext, query: RoyaltyReportQuery): RoyaltyReport {
  const access = royaltyAccess(ctx, query.branchId);
  const months = monthsOf(query.fromMonth, query.toMonth);
  const branches = statementBranches(ctx.tenantId, access.scope);
  const allRules = rulesOf(ctx.tenantId, branches.map((b) => b.id));

  return {
    currency: tenantCurrency(ctx.tenantId),
    fromMonth: query.fromMonth,
    toMonth: query.toMonth,
    canExport: access.canExport,
    ownStatementOnly: access.ownOnly,
    computedAt: iso(now()),
    branches: branches.map((branch) => {
      const rules = allRules.filter((rule) => rule.branchId === branch.id);
      const liveRules = rules.filter((rule) => rule.withdrawnAt === null);
      const today = branchToday(ctx.tenantId, branch.id);
      const { lines, unattributed } = royaltyLinesBetween(ctx.tenantId, branch.id, firstDay(months[0]!), lastDay(months[months.length - 1]!));
      const amounts: RoyaltyAmount[] = lines.map((line) => ({ day: line.day, basis: line.basis, category: line.category, netMinor: line.netMinor }));
      return {
        branchId: branch.id,
        branchName: branch.name,
        timeZone: branch.timezone,
        franchiseeName: branch.franchiseeName,
        rules: rules.map((rule) => ruleView(rule, today)),
        noRuleSet: liveRules.length === 0,
        months: months.map((month): RoyaltyMonthView => {
          const computed = computeRoyaltyMonth(month, liveRules.map(ruleVersion), amounts);
          return {
            month,
            status: computed.status,
            segments: computed.segments.map((segment) => ({
              ruleId: segment.ruleId,
              from: segment.from,
              to: segment.to,
              days: segment.days,
              basis: segment.basis,
              countedBasisMinor: segment.countedBasisMinor,
              percentMinor: segment.percentMinor,
              flatFeeMinor: segment.flatFeeMinor,
              minimumMinor: segment.minimumMinor,
              minimumApplied: segment.minimumApplied,
              royaltyMinor: segment.royaltyMinor,
              gstRateBp: segment.gstRateBp,
              gstMinor: segment.gstMinor,
            })),
            basisByCategory: computed.basisByCategory,
            uncoveredDays: computed.uncoveredDays,
            royaltyMinor: computed.royaltyMinor,
            gstMinor: computed.gstMinor,
            totalDueMinor: computed.totalDueMinor,
            unattributedPaymentsMinor: unattributed.filter((p) => p.day.startsWith(month)).reduce((sum, p) => sum + p.amountMinor, 0),
          };
        }),
      };
    }),
  };
}

/** The documents behind one branch's month: the drill-down from a statement. */
export function royaltyLines(ctx: RequestContext, branchId: string, month: string, query: RoyaltyLinesQuery): RoyaltyLinesPage {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw invalid('Month must be YYYY-MM.');
  const access = royaltyAccess(ctx, null);
  // Another gym's branch is missing; one of this gym's outside the caller's branches is refused.
  const exists = db.select({ id: schema.branches.id }).from(schema.branches).where(and(eq(schema.branches.tenantId, ctx.tenantId), eq(schema.branches.id, branchId))).get();
  if (!exists) throw notFound('That royalty statement');
  requireBranch(ctx, branchId);
  if (!access.scope.includes(branchId) || !statementBranches(ctx.tenantId, [branchId]).length) throw notFound('That royalty statement');
  const { lines } = royaltyLinesBetween(ctx.tenantId, branchId, firstDay(month), lastDay(month));
  const filtered = lines.filter((line) => (!query.basis || line.basis === query.basis) && (!query.category || line.category === query.category));
  const offset = query.offset ?? 0;
  const limit = query.limit ?? 50;
  return { branchId, month, items: filtered.slice(offset, offset + limit), total: filtered.length, offset, limit };
}

/* — Settlement, netted per pair ——————————————————————————————————— */

export function settlementNetReport(ctx: RequestContext, query: SettlementNetQuery): SettlementNetReport {
  // Same permissions and scope as the ledger it nets (billing.view + report.view;
  // pairs where either branch is the caller's).
  const ledger = settlementReport(ctx, query);
  const branches = new Map(
    db
      .select({ id: schema.branches.id, name: schema.branches.name, ownershipType: schema.branches.ownershipType })
      .from(schema.branches)
      .where(eq(schema.branches.tenantId, ctx.tenantId))
      .all()
      .map((row) => [row.id, row]),
  );
  const ref = (branchId: string) => {
    const branch = branches.get(branchId);
    return { id: branchId, name: branch?.name ?? branchId, ownershipType: (branch?.ownershipType ?? 'company_owned') as 'company_owned' | 'franchise' };
  };
  return {
    currency: ledger.currency,
    fromMonth: ledger.fromMonth,
    toMonth: ledger.toMonth,
    mode: ledger.settings.mode,
    canExport: can(ctx.role, 'report.export'),
    rows: netSettlementPairs(ledger.rows).map((row) => {
      const branchA = ref(row.branchAId);
      const branchB = ref(row.branchBId);
      return {
        month: row.month,
        branchA,
        branchB,
        aOwesBMinor: row.aOwesBMinor,
        aVisitsAtB: row.aVisitsAtB,
        bOwesAMinor: row.bOwesAMinor,
        bVisitsAtA: row.bVisitsAtA,
        netPayerBranchId: row.netPayerBranchId,
        netPayeeBranchId: row.netPayeeBranchId,
        netMinor: row.netMinor,
        involvesFranchise: branchA.ownershipType === 'franchise' || branchB.ownershipType === 'franchise',
      };
    }),
  };
}

/* — Tables and downloads ————————————————————————————————————————— */

const col = (key: string, label: string, type: ReportColumn['type']): ReportColumn => ({ key, label, type });

/** The column types and labels of the five reports that exported CSV before S10. Keys are their CSV headers, unchanged. */
const LEGACY_COLUMNS: Record<ReportKind, Record<string, Omit<ReportColumn, 'key'>>> = {
  revenue: {
    date: { label: 'Date', type: 'date' },
    invoices: { label: 'Invoices', type: 'integer' },
    gross_minor: { label: 'Gross', type: 'money' },
    refunded_minor: { label: 'Refunded', type: 'money' },
    net_minor: { label: 'Net', type: 'money' },
    currency: { label: 'Currency', type: 'text' },
  },
  membership: {
    date: { label: 'Date', type: 'date' },
    joins: { label: 'Joins', type: 'integer' },
    cancellations: { label: 'Cancellations', type: 'integer' },
  },
  attendance: {
    date: { label: 'Date', type: 'date' },
    visits: { label: 'Visits', type: 'integer' },
    no_shows: { label: 'No-shows', type: 'integer' },
  },
  trainer: {
    trainer: { label: 'Trainer', type: 'text' },
    sessions_led: { label: 'Sessions led', type: 'integer' },
    seats_booked: { label: 'Seats booked', type: 'integer' },
    seats_capacity: { label: 'Seats available', type: 'integer' },
    utilisation_bp: { label: 'Utilisation', type: 'basis_points' },
    attended: { label: 'Attended', type: 'integer' },
    no_shows: { label: 'No-shows', type: 'integer' },
    members_coached: { label: 'Members coached', type: 'integer' },
    retention_bp: { label: 'Retention', type: 'basis_points' },
  },
  retention: {
    cohort: { label: 'Joined in', type: 'text' },
    joined: { label: 'Joined', type: 'integer' },
    still_active: { label: 'Still active', type: 'integer' },
    retained_bp: { label: 'Retained', type: 'basis_points' },
  },
};

const TITLES: Record<ReportKind | 'royalty' | 'settlement', string> = {
  revenue: 'Revenue',
  membership: 'Membership',
  attendance: 'Attendance',
  trainer: 'Trainers',
  retention: 'Retention',
  royalty: 'Royalty',
  settlement: 'Settlement',
};

/** One of the five pre-S10 reports as a table: the same rows the CSV export writes. */
export function legacyReportTable(ctx: RequestContext, kind: ReportKind, range: { from: string; to: string; branchId?: string }): { table: ReportTable; branchIds: string[] } {
  validateRange(range);
  const built = buildExport(ctx, kind, range);
  const columns = built.headers.map((key) => ({ key, ...LEGACY_COLUMNS[kind][key]! }));
  const rows = built.rows.map((values) => Object.fromEntries(columns.map((column, i) => [column.key, (values[i] ?? null) as string | number | null])));
  // Every money column needs the table's currency (checkReportTable). The revenue CSV names it in its own
  // `currency` column, the same on every row; a period with no invoices has none there, so the gym's is used.
  const hasMoney = columns.some((column) => column.type === 'money');
  const named = rows.find((row) => typeof row.currency === 'string')?.currency as string | undefined;
  const currency = !hasMoney
    ? null
    : (named ?? db.select({ currency: schema.tenants.currency }).from(schema.tenants).where(eq(schema.tenants.id, ctx.tenantId)).get()?.currency ?? null);
  return {
    branchIds: built.branchIds,
    table: { title: TITLES[kind], columns, rows, currency, notes: [`${TITLES[kind]} report, ${range.from} to ${range.to}.`] },
  };
}

const ROYALTY_COLUMNS: ReportColumn[] = [
  col('month', 'Month', 'month'),
  col('branch', 'Branch', 'text'),
  col('franchisee', 'Franchisee', 'text'),
  col('status', 'Status', 'text'),
  col('basis', 'Basis', 'text'),
  col('counted_basis_minor', 'Counted basis', 'money'),
  col('percent_minor', 'Percentage part', 'money'),
  col('flat_fee_minor', 'Flat fee', 'money'),
  col('minimum_minor', 'Minimum', 'money'),
  col('royalty_minor', 'Royalty', 'money'),
  col('gst_minor', 'GST on royalty', 'money'),
  col('total_due_minor', 'Total due', 'money'),
  col('uncovered_days', 'Days without a rule', 'integer'),
  col('unattributed_payments_minor', 'Payments without an invoice', 'money'),
];

const LINE_COLUMNS: ReportColumn[] = [
  col('month', 'Month', 'month'),
  col('branch', 'Branch', 'text'),
  col('day', 'Day', 'date'),
  col('document', 'Document', 'text'),
  col('reference', 'Reference', 'text'),
  col('basis', 'Basis', 'text'),
  col('category', 'Category', 'text'),
  col('gross_minor', 'Amount with GST', 'money'),
  col('net_minor', 'Amount without GST', 'money'),
];

function royaltyTables(report: RoyaltyReport, withLines: boolean, tenantId: string): ReportTable[] {
  const rows: ReportTable['rows'] = [];
  const lineRows: ReportTable['rows'] = [];
  for (const branch of report.branches) {
    for (const month of branch.months) {
      const sum = (pick: (s: RoyaltyMonthView['segments'][number]) => number | null) =>
        month.status === 'no_rule' ? null : month.segments.reduce((total, s) => total + (pick(s) ?? 0), 0);
      rows.push({
        month: month.month,
        branch: branch.branchName,
        franchisee: branch.franchiseeName,
        status: month.status === 'no_rule' ? 'No royalty rule set' : 'Worked out',
        basis: month.status === 'no_rule' ? null : [...new Set(month.segments.map((s) => s.basis ?? 'flat fee only'))].join(', '),
        counted_basis_minor: sum((s) => s.countedBasisMinor),
        percent_minor: sum((s) => s.percentMinor),
        flat_fee_minor: month.segments.some((s) => s.flatFeeMinor !== 0) ? sum((s) => s.flatFeeMinor) : null,
        minimum_minor: month.segments.some((s) => s.minimumMinor !== null) ? sum((s) => s.minimumMinor) : null,
        royalty_minor: month.royaltyMinor,
        gst_minor: month.gstMinor,
        total_due_minor: month.totalDueMinor,
        uncovered_days: month.uncoveredDays,
        unattributed_payments_minor: month.unattributedPaymentsMinor,
      });
    }
    if (withLines) {
      const { lines } = royaltyLinesBetween(tenantId, branch.branchId, firstDay(report.fromMonth), lastDay(report.toMonth));
      for (const line of lines) {
        lineRows.push({
          month: line.day.slice(0, 7),
          branch: branch.branchName,
          day: line.day,
          document: line.kind.replace('_', ' '),
          reference: line.reference,
          basis: line.basis,
          category: line.category.replace('_', ' '),
          gross_minor: line.grossMinor,
          net_minor: line.netMinor,
        });
      }
    }
  }
  const notes = [
    `Royalty statement, ${report.fromMonth} to ${report.toMonth}, in ${report.currency}.`,
    'Amounts are worked out from the rules in force on each day. A blank royalty means no rule was set, not zero.',
    'Collected: payments less refunds, without GST. Billed: invoices less credit notes, without GST. Store: till sales less returns.',
  ];
  const tables: ReportTable[] = [{ title: TITLES.royalty, columns: ROYALTY_COLUMNS, rows, currency: report.currency, notes }];
  if (withLines) tables.push({ title: 'Royalty documents', columns: LINE_COLUMNS, rows: lineRows, currency: report.currency });
  return tables;
}

const SETTLEMENT_COLUMNS: ReportColumn[] = [
  col('month', 'Month', 'month'),
  col('branch_a', 'Branch A', 'text'),
  col('branch_a_ownership', 'Branch A ownership', 'text'),
  col('branch_b', 'Branch B', 'text'),
  col('branch_b_ownership', 'Branch B ownership', 'text'),
  col('a_owes_b_minor', 'A owes B', 'money'),
  col('a_visits_at_b', 'A members visiting B', 'integer'),
  col('b_owes_a_minor', 'B owes A', 'money'),
  col('b_visits_at_a', 'B members visiting A', 'integer'),
  col('net_payer', 'Net payer', 'text'),
  col('net_payee', 'Net payee', 'text'),
  col('net_minor', 'Net amount', 'money'),
  col('involves_franchise', 'Franchise involved', 'text'),
];

function settlementTable(report: SettlementNetReport): ReportTable {
  const ownership = (type: string) => (type === 'franchise' ? 'franchise' : 'company-owned');
  const nameOf = (row: SettlementNetReport['rows'][number], branchId: string | null) =>
    branchId === null ? null : branchId === row.branchA.id ? row.branchA.name : row.branchB.name;
  return {
    title: TITLES.settlement,
    columns: SETTLEMENT_COLUMNS,
    currency: report.currency,
    notes: [`Cross-branch settlement, ${report.fromMonth} to ${report.toMonth}, in ${report.currency}, netted per pair of branches per month. A ledger: no money moves.`],
    rows: report.rows.map((row) => ({
      month: row.month,
      branch_a: row.branchA.name,
      branch_a_ownership: ownership(row.branchA.ownershipType),
      branch_b: row.branchB.name,
      branch_b_ownership: ownership(row.branchB.ownershipType),
      a_owes_b_minor: row.aOwesBMinor,
      a_visits_at_b: row.aVisitsAtB,
      b_owes_a_minor: row.bOwesAMinor,
      b_visits_at_a: row.bVisitsAtA,
      net_payer: nameOf(row, row.netPayerBranchId),
      net_payee: nameOf(row, row.netPayeeBranchId),
      net_minor: row.netMinor,
      involves_franchise: row.involvesFranchise ? 'yes' : 'no',
    })),
  };
}

export interface ReportDownload {
  filename: string;
  contentType: string;
  rows: number;
  bytes: Uint8Array;
}

/**
 * Report tables as one XLSX workbook: a sheet per table, then an "About"
 * sheet with every table's notes and who made the file when. Over the row
 * cap it throws ReportTableError (`too_many_rows`); never a cut file.
 */
export function reportWorkbook(ctx: RequestContext, tables: ReportTable[], maxRows = exportMaxRows): Uint8Array {
  const notes = tables.flatMap((table) => table.notes ?? []);
  const about: ReportTable = {
    title: 'About',
    columns: [col('note', 'About this file', 'text')],
    rows: [...notes, `Made ${iso(now())} by ${ctx.name}.`].map((note) => ({ note })),
  };
  return writeXlsx([...tables, about].map((table) => ({ table })), {
    maxRows: Math.min(maxRows, MAX_LINES_PER_EXPORT_SHEET),
    deflate: (raw) => new Uint8Array(deflateRawSync(raw)),
  });
}

/** The export row cap in force (lowered only by tests). */
export function reportExportMaxRows(): number {
  return exportMaxRows;
}

/** A download this file answers; an owner-analytics one is answered by `services/analytics-export.ts`. */
export type FranchiseReportDownloadInput = Exclude<ReportDownloadInput, { kind: 'analytics' }>;

/**
 * Any exportable report as a CSV or an XLSX file. The same act as the CSV
 * export: `report.view` + `report.export`, a fresh sign-in, and an audit row
 * with the filters, written before the file is handed back. A royalty file
 * also needs `royalty.view` (a branch manager reads their statement but does
 * not export it); a settlement file needs `billing.view`, as the ledger does.
 */
export function reportDownload(ctx: RequestContext, input: FranchiseReportDownloadInput): ReportDownload {
  requirePermission(ctx, 'report.view');
  requirePermission(ctx, 'report.export');
  if (input.kind === 'royalty') requirePermission(ctx, 'royalty.view');
  if (input.kind === 'settlement') requirePermission(ctx, 'billing.view');
  requireFreshAuth(ctx, 'report.export');

  let tables: ReportTable[];
  let branchIds: string[];
  let period: { from: string; to: string };
  if (input.kind === 'royalty') {
    const report = royaltyReport(ctx, { fromMonth: input.fromMonth, toMonth: input.toMonth, branchId: input.branchId });
    tables = royaltyTables(report, input.format === 'xlsx', ctx.tenantId);
    branchIds = report.branches.map((b) => b.branchId);
    period = { from: input.fromMonth, to: input.toMonth };
  } else if (input.kind === 'settlement') {
    const report = settlementNetReport(ctx, { fromMonth: input.fromMonth, toMonth: input.toMonth, branchId: input.branchId });
    tables = [settlementTable(report)];
    branchIds = branchScope(ctx, input.branchId ?? null);
    period = { from: input.fromMonth, to: input.toMonth };
  } else {
    const range = input as Extract<FranchiseReportDownloadInput, { from: string }>;
    const built = legacyReportTable(ctx, range.kind, { from: range.from, to: range.to, branchId: range.branchId });
    tables = [built.table];
    branchIds = built.branchIds;
    period = { from: range.from, to: range.to };
  }

  let bytes: Uint8Array;
  try {
    if (input.format === 'csv') {
      bytes = new TextEncoder().encode(reportTableToCsv(tables[0]!, exportMaxRows));
    } else {
      bytes = reportWorkbook(ctx, tables);
    }
  } catch (error) {
    if (error instanceof ReportTableError && error.code === 'too_many_rows') throw invalid(error.message);
    throw error;
  }

  const rows = input.format === 'csv' ? tables[0]!.rows.length : tables.reduce((sum, table) => sum + table.rows.length, 0);
  audit(ctx, {
    action: 'report.export',
    entityType: 'report',
    entityId: input.kind,
    branchId: input.branchId ?? null,
    after: {
      kind: input.kind,
      format: input.format,
      from: period.from,
      to: period.to,
      branchIds,
      rows,
      includedFinancial: ctx.permissions.includes('report.financial'),
    },
  });

  return {
    filename: `shark-${input.kind}-${period.from}-to-${period.to}.${input.format}`,
    contentType: input.format === 'csv' ? 'text/csv; charset=utf-8' : XLSX_CONTENT_TYPE,
    rows,
    bytes,
  };
}
