import type { ReportDownloadInput } from '@shark/contracts/franchise';
import type { AnalyticsChildRef, AnalyticsExport, AnalyticsExportKind, AnalyticsMeta, LeadFunnelRow } from '@shark/contracts/analytics';
import { AGEING_BUCKETS, reportRows, reportTableToCsv, ReportTableError, type ReportCell, type ReportColumn, type ReportTable } from '@shark/domain';
import { XLSX_CONTENT_TYPE } from '@shark/domain/xlsx';
import { audit } from '../lib/audit.js';
import { invalid } from '../lib/errors.js';
import { requirePermission, type RequestContext } from '../lib/context.js';
import { requireFreshAuth } from '../lib/step-up.js';
import {
  cohortAnalytics,
  duesAnalytics,
  leadsAnalytics,
  membersAnalytics,
  overviewAnalytics,
  peakHoursAnalytics,
  revenueAnalytics,
  staffAnalytics,
  storeAnalytics,
  utilisationAnalytics,
  type AnalyticsInput,
} from './analytics.js';
import { reportExportMaxRows, reportWorkbook, type ReportDownload } from './royalty.js';

/* ============================================================================
   Analytics exports (S10). Every analytics report is turned into a
   `ReportTable` (packages/domain/src/report-table.ts) and only then written
   out; CSV is `reportTableToCsv`. The XLSX writer (`@shark/domain/xlsx`)
   takes the same table and uses each column's `type`: `analyticsDownload`
   answers `POST /v1/admin/reports/download` with `kind: 'analytics'`.

   The first row of a table is the scope's total, the rows after it are the
   level below (regions, or branches), so a spreadsheet sum of the child rows
   equals the first row unless the scope is `partial` for the caller. Money
   the caller may not see is an empty cell, never 0.
   ========================================================================= */

const col = (key: string, label: string, type: ReportColumn['type'] = 'integer'): ReportColumn => ({ key, label, type });
/** A table whose rows are listed as cells in column order, as every analytics report lists them. */
const tableOf = (table: Omit<ReportTable, 'rows'> & { rows: ReportCell[][] }): ReportTable => ({ ...table, rows: reportRows(table.columns, table.rows) });
const scopeColumns: ReportColumn[] = [col('level', 'Level', 'text'), col('scope', 'Scope', 'text')];
const scopeCells = (meta: AnalyticsMeta): ReportCell[] => [meta.scope.level, meta.scope.name + (meta.scope.partial ? ' (your branches only)' : '')];
const childCells = (child: AnalyticsChildRef): ReportCell[] => [child.level, child.name + (child.partial ? ' (your branches only)' : '')];

function notesOf(meta: AnalyticsMeta, more: string[] = []): string[] {
  return [
    `Period ${meta.period.from} to ${meta.period.to}, each branch on its own local days (${meta.timeZones.join(', ') || 'no branches'}).`,
    ...(meta.scope.partial ? ['This scope holds branches you cannot see; its totals cover your branches only.'] : []),
    ...(meta.otherCurrencyInvoices ? [`${meta.otherCurrencyInvoices} invoices in another currency are left out.`] : []),
    ...(meta.restricted.length ? ['Money figures are withheld for your role and are left empty.'] : []),
    ...more,
  ];
}

/** Build the table for one export kind. Exported so tests and the XLSX writer can use it without the CSV step. */
export function analyticsTable(ctx: RequestContext, kind: AnalyticsExportKind, input: AnalyticsInput): { table: ReportTable; meta: AnalyticsMeta } {
  switch (kind) {
    case 'overview': {
      const r = overviewAnalytics(ctx, input);
      const columns = [
        ...scopeColumns,
        col('billed_minor', 'Billed', 'money'), col('collected_minor', 'Collected (net of refunds)', 'money'), col('tax_minor', 'GST billed', 'money'),
        col('new_members', 'New members'), col('renewals', 'Renewals'), col('won_back', 'Won back'), col('churned', 'Churned'),
        col('visits', 'Visits'), col('leads', 'Leads'), col('leads_won', 'Leads won'),
        col('overdue_90_minor', 'Overdue 90+ days today', 'money'), col('store_net_minor', 'Store net sales', 'money'),
      ];
      const cells = (f: typeof r.figures): ReportCell[] => [f.billedMinor, f.collectedMinor, f.taxMinor, f.newMembers, f.renewals, f.wonBack, f.churned, f.visits, f.leads, f.leadsWon, f.overdue90Minor, f.storeNetMinor];
      return {
        meta: r.meta,
        table: tableOf({ title: 'Analytics overview', columns, currency: r.meta.currency, notes: notesOf(r.meta), rows: [[...scopeCells(r.meta), ...cells(r.figures)], ...r.children.map((c) => [...childCells(c), ...cells(c.figures)])] }),
      };
    }
    case 'revenue': {
      const r = revenueAnalytics(ctx, input);
      const columns = [
        ...scopeColumns,
        col('invoices', 'Invoices'), col('taxable_minor', 'Taxable value', 'money'), col('cgst_minor', 'CGST', 'money'), col('sgst_minor', 'SGST', 'money'), col('igst_minor', 'IGST', 'money'),
        col('tax_minor', 'GST total', 'money'), col('billed_minor', 'Billed incl. GST', 'money'), col('discount_minor', 'Discounts', 'money'),
        col('payments', 'Payments'), col('collected_gross_minor', 'Collected', 'money'), col('refunded_minor', 'Refunded', 'money'), col('collected_net_minor', 'Collected net', 'money'),
      ];
      const cells = (b: typeof r.billed, c: typeof r.collected): ReportCell[] => [b.invoices, b.taxableMinor, b.cgstMinor, b.sgstMinor, b.igstMinor, b.taxMinor, b.totalMinor, b.discountMinor, c.payments, c.grossMinor, c.refundedMinor, c.netMinor];
      return {
        meta: r.meta,
        table: tableOf({
          title: 'Revenue: billed and collected, with GST',
          columns,
          currency: r.meta.currency,
          notes: notesOf(r.meta, ['Billed: invoices raised in the period, not voided. Collected: payments that succeeded in the period, less refunds made in it.']),
          rows: [[...scopeCells(r.meta), ...cells(r.billed, r.collected)], ...r.byChild.map((c) => [...childCells(c), ...cells(c.billed, c.collected)])],
        }),
      };
    }
    case 'members': {
      const r = membersAnalytics(ctx, input);
      const columns = [...scopeColumns, col('new_members', 'New'), col('renewals', 'Renewed'), col('won_back', 'Won back'), col('churned', 'Churned'), col('active_at_start', 'Active at start'), col('active_at_end', 'Active at end'), col('churn_rate_bp', 'Churn rate', 'basis_points')];
      const cells = (f: typeof r.totals): ReportCell[] => [f.newMembers, f.renewals, f.wonBack, f.churned, f.activeAtStart, f.activeAtEnd, f.churnRateBp];
      return {
        meta: r.meta,
        table: tableOf({
          title: 'Members: new, renewed, won back, churned',
          columns,
          currency: null,
          notes: notesOf(r.meta, ['Churned: the term ended in the period and no other term covered a day after it by the end of the period.']),
          rows: [[...scopeCells(r.meta), ...cells(r.totals)], ...r.byChild.map((c) => [...childCells(c), ...cells(c)])],
        }),
      };
    }
    case 'cohorts': {
      const r = cohortAnalytics(ctx, input);
      return {
        meta: r.meta,
        table: tableOf({
          title: 'Retention by join month',
          columns: [col('cohort', 'Join month', 'month'), col('joined', 'Joined'), col('month_offset', 'Months since joining'), col('month', 'Month', 'month'), col('measured_on', 'Measured on', 'date'), col('retained', 'Still a member'), col('retained_bp', 'Retained', 'basis_points')],
          currency: null,
          notes: notesOf(r.meta, ['Retained: held a term that covered the month\'s last day (or today, for the current month).']),
          rows: r.cohorts.flatMap((c) => c.points.map((p) => [c.cohort, c.joined, p.offset, p.month, p.measuredOn, p.retained, p.retainedBp])),
        }),
      };
    }
    case 'peak_hours': {
      const r = peakHoursAnalytics(ctx, input);
      const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
      return {
        meta: r.meta,
        table: tableOf({
          title: 'Visits by weekday and hour',
          columns: [col('weekday', 'Weekday', 'text'), ...Array.from({ length: 24 }, (_, h) => col(`h${String(h).padStart(2, '0')}`, `${String(h).padStart(2, '0')}:00`)), col('total', 'Total')],
          currency: null,
          notes: notesOf(r.meta, ['Hours are each branch\'s local time. Granted check-ins, guests included.']),
          rows: r.heatmap.map((row, d) => [days[d]!, ...row, row.reduce((a, b) => a + b, 0)]),
        }),
      };
    }
    case 'class_utilisation': {
      const r = utilisationAnalytics(ctx, input);
      const columns = [col('dimension', 'Dimension', 'text'), col('name', 'Name', 'text'), col('sessions', 'Sessions'), col('capacity', 'Capacity'), col('booked', 'Booked'), col('attended', 'Attended'), col('no_shows', 'No-shows'), col('utilisation_bp', 'Utilisation', 'basis_points'), col('attendance_bp', 'Attendance', 'basis_points')];
      const cells = (c: typeof r.classes): ReportCell[] => [c.sessions, c.capacity, c.booked, c.attended, c.noShows, c.utilisationBp, c.attendanceBp];
      return {
        meta: r.meta,
        table: tableOf({
          title: 'Class utilisation',
          columns,
          currency: null,
          notes: notesOf(r.meta, ['Booked seats (confirmed, attended, no-show) over capacity of sessions not cancelled.']),
          rows: [
            ['total', r.meta.scope.name, ...cells(r.classes)],
            ...r.byChild.map((c) => [c.level, c.name, ...cells(c.classes)]),
            ...r.byClassType.map((c) => ['class_type', c.name, ...cells(c)]),
          ],
        }),
      };
    }
    case 'pt_utilisation': {
      const r = utilisationAnalytics(ctx, input);
      const columns = [col('dimension', 'Dimension', 'text'), col('name', 'Name', 'text'), col('offered_slots', 'Slots offered'), col('booked', 'Booked'), col('attended', 'Attended'), col('no_shows', 'No-shows'), col('utilisation_bp', 'Utilisation', 'basis_points')];
      const cells = (p: typeof r.pt): ReportCell[] => [p.offeredSlots, p.booked, p.attended, p.noShows, p.utilisationBp];
      return {
        meta: r.meta,
        table: tableOf({
          title: 'Personal training utilisation',
          columns,
          currency: null,
          notes: notesOf(r.meta, ['PT bookings over the slots trainers\' availability offered. Can pass 100 % when bookings were made outside availability.']),
          rows: [['total', r.meta.scope.name, ...cells(r.pt)], ...r.byChild.map((c) => [c.level, c.name, ...cells(c.pt)]), ...r.byTrainer.map((t) => ['trainer', t.name, ...cells(t)])],
        }),
      };
    }
    case 'leads': {
      const r = leadsAnalytics(ctx, input);
      const columns = [col('dimension', 'Dimension', 'text'), col('name', 'Name', 'text'), col('leads', 'Leads'), ...r.stages.map((s) => col(`reached_${s}`, `Reached ${s}`)), col('won', 'Won'), col('lost', 'Lost'), col('conversion_bp', 'Conversion', 'basis_points')];
      const cells = (f: LeadFunnelRow): ReportCell[] => [f.leads, ...f.reached, f.won, f.lost, f.conversionBp];
      return {
        meta: r.meta,
        table: tableOf({
          title: 'Lead funnel',
          columns,
          currency: null,
          notes: notesOf(r.meta, ['Leads created in the period, followed to where they are now.']),
          rows: [['total', r.meta.scope.name, ...cells(r.totals)], ...r.byChild.map((c) => [c.level, c.name, ...cells(c)]), ...r.bySource.map((s) => ['source', s.source, ...cells(s)])],
        }),
      };
    }
    case 'staff': {
      const r = staffAnalytics(ctx, input);
      return {
        meta: r.meta,
        table: tableOf({
          title: 'Staff performance',
          columns: [
            col('name', 'Name', 'text'), col('role', 'Role', 'text'), col('sales', 'Plans sold'), col('renewals', 'Renewals'), col('payments_recorded', 'Payments recorded'), col('collected_minor', 'Collected', 'money'),
            col('store_sales', 'Store sales'), col('store_sales_minor', 'Store sales value', 'money'), col('leads_won', 'Leads won'), col('classes_led', 'Classes led'), col('pt_sessions_attended', 'PT sessions'), col('check_in_overrides', 'Check-in overrides'),
          ],
          currency: r.meta.currency,
          notes: notesOf(r.meta, r.notRecorded),
          rows: r.rows.map((s) => [s.name, s.role, s.sales, s.renewals, s.paymentsRecorded, s.collectedMinor, s.storeSales, s.storeSalesMinor, s.leadsWon, s.classesLed, s.ptSessionsAttended, s.checkInOverrides]),
        }),
      };
    }
    case 'dues': {
      const r = duesAnalytics(ctx, input);
      const keys = AGEING_BUCKETS.map((b) => b.key as keyof typeof r.total.buckets);
      const columns = [...scopeColumns, ...keys.flatMap((k) => [col(`${k}_count`, `${k} invoices`), col(`${k}_minor`, `${k} amount`, 'money')]), col('total_count', 'Invoices'), col('total_minor', 'Total unpaid', 'money')];
      const cells = (d: typeof r.total): ReportCell[] => [...keys.flatMap((k) => [d.buckets[k].count, d.buckets[k].amountMinor]), d.total.count, d.total.amountMinor];
      return {
        meta: r.meta,
        table: tableOf({
          title: 'Dues ageing',
          columns,
          currency: r.meta.currency,
          notes: notesOf(r.meta, ['Unpaid invoice balances by days past due, as of today at each branch. Not bound to the period.']),
          rows: [[...scopeCells(r.meta), ...cells(r.total)], ...r.byChild.map((c) => [...childCells(c), ...cells(c)])],
        }),
      };
    }
    case 'store': {
      const r = storeAnalytics(ctx, input);
      const columns = [col('dimension', 'Dimension', 'text'), col('name', 'Name', 'text'), col('orders', 'Orders'), col('units', 'Units'), col('returns', 'Returns'), col('gross_minor', 'Gross', 'money'), col('returned_minor', 'Returned', 'money'), col('net_minor', 'Net', 'money'), col('tax_minor', 'GST', 'money'), col('cost_minor', 'Cost', 'money'), col('margin_bp', 'Margin', 'basis_points')];
      const cells = (s: typeof r.totals): ReportCell[] => [s.orders, s.units, s.returns, s.grossMinor, s.returnedMinor, s.netMinor, s.taxMinor, s.costMinor, s.marginBp];
      return {
        meta: r.meta,
        table: tableOf({
          title: 'Store sales',
          columns,
          currency: r.meta.currency,
          notes: notesOf(r.meta, ['Net of returns made in the period. Margin is on sales excluding GST.']),
          rows: [['total', r.meta.scope.name, ...cells(r.totals)], ...r.byChild.map((c) => [c.level, c.name, ...cells(c)]), ...r.byProduct.map((p) => ['product', p.name, ...cells(p)])],
        }),
      };
    }
  }
}

/** The CSV, or a 422 that says to narrow the question when the table is over the export row cap (never a cut file). */
function csvOf(table: ReportTable, maxRows = reportExportMaxRows()): string {
  try {
    return reportTableToCsv(table, maxRows);
  } catch (error) {
    if (error instanceof ReportTableError && error.code === 'too_many_rows') throw invalid(error.message);
    throw error;
  }
}

/** Revenue and dues are only money; everything else may go out with money withheld. */
const FINANCIAL_EXPORTS = new Set<AnalyticsExportKind>(['revenue', 'dues']);

/** The checks every analytics export passes, in either format, then its table. */
function exportedTable(ctx: RequestContext, kind: AnalyticsExportKind, input: AnalyticsInput): { table: ReportTable; meta: AnalyticsMeta } {
  requirePermission(ctx, 'report.view');
  requirePermission(ctx, 'report.export');
  if (FINANCIAL_EXPORTS.has(kind)) requirePermission(ctx, 'report.financial');
  requireFreshAuth(ctx, 'report.export');
  return analyticsTable(ctx, kind, input);
}

function auditExport(ctx: RequestContext, kind: AnalyticsExportKind, input: AnalyticsInput, meta: AnalyticsMeta, rows: number, format?: 'csv' | 'xlsx'): void {
  audit(ctx, {
    action: 'report.export',
    entityType: 'report',
    entityId: `analytics_${kind}`,
    branchId: meta.scope.branchId,
    after: {
      kind: `analytics_${kind}`,
      ...(format ? { format } : {}),
      from: input.from,
      to: input.to,
      regionId: input.regionId ?? null,
      branchIds: meta.scope.branchIds,
      rows,
    },
  });
}

const fileStem = (kind: AnalyticsExportKind, input: AnalyticsInput) => `shark-analytics-${kind.replace(/_/g, '-')}-${input.from}-to-${input.to}`;

export function exportAnalytics(ctx: RequestContext, input: AnalyticsInput & { kind: AnalyticsExportKind }): AnalyticsExport {
  const { table, meta } = exportedTable(ctx, input.kind, input);
  const csv = csvOf(table);
  auditExport(ctx, input.kind, input, meta, table.rows.length);
  return { filename: `${fileStem(input.kind, input)}.csv`, contentType: 'text/csv', rows: table.rows.length, csv };
}

/**
 * An analytics report as a file, through `POST /v1/admin/reports/download`
 * (`kind: 'analytics'`): the same permissions, fresh sign-in and audit row as
 * `exportAnalytics` (with the format), and the same table. The CSV is the
 * same bytes as the export's `csv`; the XLSX is the table as a sheet, money in
 * major units, with an "About" sheet holding the notes.
 */
export function analyticsDownload(ctx: RequestContext, input: Extract<ReportDownloadInput, { kind: 'analytics' }>): ReportDownload {
  const scope: AnalyticsInput = {
    from: input.from,
    to: input.to,
    ...(input.regionId !== undefined ? { regionId: input.regionId } : {}),
    ...(input.branchId !== undefined ? { branchId: input.branchId } : {}),
  };
  const { table, meta } = exportedTable(ctx, input.report, scope);
  let bytes: Uint8Array;
  try {
    bytes = input.format === 'csv' ? new TextEncoder().encode(reportTableToCsv(table, reportExportMaxRows())) : reportWorkbook(ctx, [table]);
  } catch (error) {
    if (error instanceof ReportTableError && error.code === 'too_many_rows') throw invalid(error.message);
    throw error;
  }
  auditExport(ctx, input.report, scope, meta, table.rows.length, input.format);
  return {
    filename: `${fileStem(input.report, scope)}.${input.format}`,
    contentType: input.format === 'csv' ? 'text/csv; charset=utf-8' : XLSX_CONTENT_TYPE,
    rows: table.rows.length,
    bytes,
  };
}
