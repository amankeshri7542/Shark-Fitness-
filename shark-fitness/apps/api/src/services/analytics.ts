import { and, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import type {
  AnalyticsChildRef,
  AnalyticsCohorts,
  AnalyticsCrumb,
  AnalyticsDues,
  AnalyticsDuesCell,
  AnalyticsAgeingKey,
  AnalyticsLeads,
  AnalyticsMemberList,
  AnalyticsMembers,
  AnalyticsMeta,
  AnalyticsOverview,
  AnalyticsPeakHours,
  AnalyticsRevenue,
  AnalyticsScope,
  AnalyticsScopes,
  AnalyticsStaff,
  AnalyticsStaffRow,
  AnalyticsStore,
  AnalyticsUtilisation,
  BilledBlock,
  ClassUtilisation,
  CollectedBlock,
  KeyFigures,
  MemberFlow,
  MemberListKind,
  PtUtilisation,
  StoreBlock,
} from '@shark/contracts/analytics';
import {
  AGEING_BUCKETS,
  LEAD_FUNNEL_STAGES,
  UNSOLD_MEMBERSHIP_STATES,
  busiestSlot,
  can,
  churnedAfter,
  cohortCurve,
  daysInPeriod,
  emptyHeatmap,
  joinKindOf,
  marginBp,
  monthOfDay,
  monthSpan,
  monthsInRange,
  rateBp,
  slotsForDay,
  weekdayOfDay,
  type AvailabilityException,
  type CoverageTerm,
  type JoinKind,
} from '@shark/domain';
import { db, schema } from '../db/client.js';
import type { RequestContext } from '../lib/context.js';
import { branchScope, requirePermission } from '../lib/context.js';
import { forbidden, invalid, notFound } from '../lib/errors.js';
import { DAY, addDays, isoDate, localDayRange, localMinutes, now } from '../lib/time.js';
import { ageingByBranch } from './dues-ageing.js';
import { leadCohortAt } from './sales-reports.js';
import { validateRange } from './reports.js';

/* ============================================================================
   Owner analytics (S10): one roll-up, from the whole gym to a region to a
   branch to the list behind a number.

   **Scope.** A read names the gym (nothing), a region (`regionId`, or `none`
   for branches in no region) or a branch. Whatever it names, the figures cover
   only branches the caller may see (`ctx.branchIds`, or the branch picked in
   the console's switcher). A gym or region that holds other branches is
   marked `partial`, and its total is the total of the caller's branches in it:
   a branch manager reading "Bengaluru" sees their own branch's figures under
   that name, never a sum that includes a branch they cannot open, and never
   the other branches' names or count. A region with none of the caller's
   branches is refused (403), and another gym's region is not found (404).

   **Days are each branch's own.** A period is two calendar dates. A branch in
   Dubai and a branch in Bengaluru in one roll-up each contribute their own
   local days, so the queries run once per time zone. Hours and weekdays (the
   peak-hours heatmap) are also each branch's local time. Rows are first
   grouped by quarter hour in SQL (every real UTC offset is a whole number of
   quarter hours) and the quarter hours are placed on local days in code, so
   the database never has to know a time zone.

   **Money** is integer minor units in the gym's currency. Invoices in another
   currency are left out and counted (`otherCurrencyInvoices`). Without
   `report.financial` every money figure is null and listed in
   `meta.restricted`; the revenue and dues reports refuse outright, because
   they are nothing but money.

   **Definitions** (no invented thresholds, PRD-v3 §13):
   - Billed: invoices raised in the period, not voided. Taxable = total − tax.
     CGST and SGST are each line's tax split as the tax invoice prints it
     (`splitGst`: the odd paisa goes to SGST); IGST when the frozen tax
     document says the supply was inter-state.
   - Collected: payments that succeeded in the period, less refunds made in
     the period. A payment's branch is its own, else its invoice's.
   - New / renewed / won back: terms sold in the period (created, not draft or
     awaiting payment), by the member's home branch (`joinKindOf`).
   - Churned: a member whose term ended in the period (moved to expired or
     cancelled) and who had no other term covering any day after it by the
     period's last day (`churnedAfter`). One member counts once.
   - Visits: granted check-ins, guests included; unique members excludes guests.
   - Class utilisation: seats booked (confirmed, attended, no-show) over
     capacity, sessions not cancelled. PT utilisation: PT bookings (booked,
     attended, no-show) over the bookable slots trainers' availability offered.
   - Lead funnel: the leads created in the period, followed to where they are
     now (the S06 sales report rule).
   ========================================================================= */

const BUCKET_MS = 15 * 60_000;
/** Rows a member list returns at most; the total is always given. */
export const MEMBER_LIST_LIMIT = 500;

type Ctx = RequestContext;

interface BranchRow {
  id: string;
  name: string;
  regionId: string | null;
  timeZone: string;
}

interface Group {
  ref: AnalyticsChildRef;
  branchIds: string[];
}

interface Window {
  timeZone: string;
  branchIds: string[];
  from: number;
  to: number;
}

interface Resolved {
  ctx: Ctx;
  from: string;
  to: string;
  branches: BranchRow[];
  branchIds: string[];
  windows: Window[];
  groups: Group[];
  scope: AnalyticsScope;
  currency: string;
  canMoney: boolean;
  /** Today in the scope's first zone; the last day membership coverage is read on. */
  today: string;
  asOf: string;
}

export interface AnalyticsInput {
  from: string;
  to: string;
  regionId?: string | null;
  branchId?: string | null;
}

/* ——— Local time ——————————————————————————————————————————————— */

const offsets = new Map<string, number>();
/** Per zone and UTC day: the offset when it is the same all day, null when the day holds a change. */
const dayOffsets = new Map<string, number | null>();

/** The zone's UTC offset (ms) at an instant, from the shared zoned formatters. */
function exactOffset(ms: number, timeZone: string): number {
  return Date.parse(`${isoDate(ms, timeZone)}T00:00:00Z`) + localMinutes(ms, timeZone) * 60_000 - ms;
}

/**
 * The zone's UTC offset (ms) at a quarter hour, cached.
 *
 * A year of visits is tens of thousands of quarter hours per branch, and two
 * zoned formats for each cost seconds at 50 000 members (PERFORMANCE-BASELINE,
 * S10). An offset changes at most once in a day (a daylight-saving change), so
 * a UTC day whose first and last quarter hours share an offset has it
 * throughout; only a day that holds a change is resolved quarter hour by
 * quarter hour.
 */
function offsetAt(bucket: number, timeZone: string): number {
  const ms = bucket * BUCKET_MS;
  const dayStart = ms - (((ms % DAY) + DAY) % DAY);
  const dayKey = `${timeZone}|${dayStart}`;
  let steady = dayOffsets.get(dayKey);
  if (steady === undefined) {
    const first = exactOffset(dayStart, timeZone);
    steady = first === exactOffset(dayStart + DAY - BUCKET_MS, timeZone) ? first : null;
    if (dayOffsets.size > 50_000) dayOffsets.clear();
    dayOffsets.set(dayKey, steady);
  }
  if (steady !== null) return steady;
  const key = `${timeZone}|${bucket}`;
  const cached = offsets.get(key);
  if (cached !== undefined) return cached;
  const offset = exactOffset(ms, timeZone);
  if (offsets.size > 250_000) offsets.clear();
  offsets.set(key, offset);
  return offset;
}

/** Where a quarter hour falls on a branch's own calendar and clock. */
export function localSlot(bucket: number, timeZone: string): { date: string; hour: number; weekday: number } {
  const local = new Date(bucket * BUCKET_MS + offsetAt(bucket, timeZone));
  const date = local.toISOString().slice(0, 10);
  return { date, hour: local.getUTCHours(), weekday: weekdayOfDay(date) };
}

const bucketOf = (column: unknown) => sql<number>`(${column} / ${BUCKET_MS})`;

/* ——— Scope ———————————————————————————————————————————————————— */

function assertRealDates(from: string, to: string): void {
  for (const day of [from, to]) {
    const parsed = new Date(`${day}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) {
      throw invalid(`${day} is not a calendar date.`);
    }
  }
}

function tenantBranches(tenantId: string): BranchRow[] {
  return db
    .select({ id: schema.branches.id, name: schema.branches.name, regionId: schema.branches.regionId, timeZone: schema.branches.timezone })
    .from(schema.branches)
    .where(eq(schema.branches.tenantId, tenantId))
    .orderBy(schema.branches.name)
    .all();
}

function liveRegions(tenantId: string): Array<{ id: string; name: string }> {
  return db
    .select({ id: schema.regions.id, name: schema.regions.name })
    .from(schema.regions)
    .where(and(eq(schema.regions.tenantId, tenantId), isNull(schema.regions.deletedAt)))
    .orderBy(schema.regions.name)
    .all();
}

const NO_REGION = 'none';
const NO_REGION_NAME = 'No region';

/** Which branches the read covers and how they group one level down. */
export function resolveScope(ctx: Ctx, input: AnalyticsInput): Resolved {
  requirePermission(ctx, 'report.view');
  assertRealDates(input.from, input.to);
  validateRange({ from: input.from, to: input.to });

  const all = tenantBranches(ctx.tenantId);
  const regions = liveRegions(ctx.tenantId);
  const regionName = new Map(regions.map((r) => [r.id, r.name]));
  // A branch whose region was deleted reads as having none.
  const regionOf = (b: BranchRow): string | null => (b.regionId && regionName.has(b.regionId) ? b.regionId : null);

  const reachable = new Set(branchScope(ctx, null));
  const gymName = db.select({ name: schema.tenants.displayName, currency: schema.tenants.currency }).from(schema.tenants).where(eq(schema.tenants.id, ctx.tenantId)).get();
  const crumbs: AnalyticsCrumb[] = [{ level: 'tenant', regionId: null, branchId: null, name: gymName?.name ?? 'All branches' }];

  let level: AnalyticsScope['level'] = 'tenant';
  let inScope: BranchRow[];
  let partial: boolean;
  let regionId: string | null = null;
  let branchId: string | null = null;
  let name = crumbs[0]!.name;

  if (input.regionId) {
    regionId = input.regionId;
    if (regionId !== NO_REGION && !regionName.has(regionId)) throw notFound('That region');
    const members = all.filter((b) => (regionOf(b) ?? NO_REGION) === regionId);
    inScope = members.filter((b) => reachable.has(b.id));
    // An empty region reads as empty; one whose branches are all someone else's is refused.
    if (members.length > 0 && inScope.length === 0) throw forbidden('None of the branches in that region are yours to see.');
    partial = inScope.length < members.length;
    level = 'region';
    name = regionId === NO_REGION ? NO_REGION_NAME : regionName.get(regionId)!;
    crumbs.push({ level: 'region', regionId, branchId: null, name });
  } else {
    inScope = all.filter((b) => reachable.has(b.id));
    partial = inScope.length < all.length;
  }

  if (input.branchId) {
    const branch = all.find((b) => b.id === input.branchId);
    if (!branch) throw notFound('That branch');
    // Refuses a branch outside the caller's reach, whatever its region.
    branchScope(ctx, branch.id);
    if (regionId && (regionOf(branch) ?? NO_REGION) !== regionId) throw invalid('That branch is not in that region.');
    if (!regionId && regionOf(branch)) {
      const rid = regionOf(branch)!;
      crumbs.push({ level: 'region', regionId: rid, branchId: null, name: regionName.get(rid)! });
    }
    level = 'branch';
    branchId = branch.id;
    name = branch.name;
    inScope = [branch];
    partial = false;
    crumbs.push({ level: 'branch', regionId: regionOf(branch), branchId: branch.id, name: branch.name });
  }

  const groups: Group[] = [];
  if (level === 'tenant') {
    const anyRegion = inScope.some((b) => regionOf(b));
    if (anyRegion) {
      const byRegion = new Map<string, BranchRow[]>();
      for (const b of inScope) {
        const key = regionOf(b) ?? NO_REGION;
        byRegion.set(key, [...(byRegion.get(key) ?? []), b]);
      }
      const ordered = [...regions.map((r) => r.id), NO_REGION].filter((id) => byRegion.has(id));
      for (const rid of ordered) {
        const mine = byRegion.get(rid)!;
        const everyone = all.filter((b) => (regionOf(b) ?? NO_REGION) === rid);
        groups.push({
          ref: { level: 'region', regionId: rid, branchId: null, name: rid === NO_REGION ? NO_REGION_NAME : regionName.get(rid)!, partial: mine.length < everyone.length },
          branchIds: mine.map((b) => b.id),
        });
      }
    } else {
      for (const b of inScope) groups.push({ ref: { level: 'branch', regionId: null, branchId: b.id, name: b.name, partial: false }, branchIds: [b.id] });
    }
  } else if (level === 'region') {
    for (const b of inScope) groups.push({ ref: { level: 'branch', regionId, branchId: b.id, name: b.name, partial: false }, branchIds: [b.id] });
  }

  const byZone = new Map<string, string[]>();
  for (const b of inScope) byZone.set(b.timeZone, [...(byZone.get(b.timeZone) ?? []), b.id]);
  const windows: Window[] = [...byZone.entries()].map(([timeZone, ids]) => ({ timeZone, branchIds: ids, ...localDayRange(input.from, input.to, timeZone) }));
  const firstZone = inScope[0]?.timeZone ?? 'Asia/Kolkata';
  const today = isoDate(now(), firstZone);

  return {
    ctx,
    from: input.from,
    to: input.to,
    branches: inScope,
    branchIds: inScope.map((b) => b.id),
    windows,
    groups,
    scope: { level, regionId, branchId, name, breadcrumb: crumbs, branchIds: inScope.map((b) => b.id), partial },
    currency: gymName?.currency ?? 'INR',
    canMoney: can(ctx.role, 'report.financial'),
    today,
    asOf: input.to < today ? input.to : today,
  };
}

function metaOf(r: Resolved, restricted: string[], otherCurrencyInvoices = 0): AnalyticsMeta {
  return {
    period: { from: r.from, to: r.to, days: daysInPeriod(r.from, r.to) },
    scope: r.scope,
    timeZones: [...new Set(r.branches.map((b) => b.timeZone))],
    currency: r.currency,
    otherCurrencyInvoices,
    computedAt: new Date(now()).toISOString(),
    restricted: r.canMoney ? [] : restricted,
    canSeeFinancial: r.canMoney,
    canExport: can(r.ctx.role, 'report.export'),
  };
}

/** Sum a per-branch figure over a group, for every group and the whole scope. */
function rollUp<T>(r: Resolved, perBranch: Map<string, T>, empty: () => T, add: (into: T, from: T) => void): { total: T; byGroup: Array<{ group: Group; value: T }> } {
  const sum = (ids: string[]): T => {
    const out = empty();
    for (const id of ids) {
      const value = perBranch.get(id);
      if (value) add(out, value);
    }
    return out;
  };
  return { total: sum(r.branchIds), byGroup: r.groups.map((group) => ({ group, value: sum(group.branchIds) })) };
}

function addNumbers<T extends object>(into: T, from: T): void {
  for (const key of Object.keys(from) as Array<keyof T>) {
    const value = from[key];
    if (typeof value === 'number') (into as Record<keyof T, unknown>)[key] = ((into[key] as number | null) ?? 0) + value;
  }
}

/* ——— Revenue: billed, tax, collected ——————————————————————————— */

const emptyBilled = (): BilledBlock => ({ invoices: 0, taxableMinor: 0, cgstMinor: 0, sgstMinor: 0, igstMinor: 0, taxMinor: 0, totalMinor: 0, discountMinor: 0 });
const emptyCollected = (): CollectedBlock => ({ payments: 0, grossMinor: 0, refundedMinor: 0, netMinor: 0 });

interface MoneyByBranch {
  billed: Map<string, BilledBlock>;
  collected: Map<string, CollectedBlock>;
  /** month → billed total, tax, collected net, over the scope. */
  months: Map<string, { billedMinor: number; taxMinor: number; collectedMinor: number }>;
  methods: Map<string, { payments: number; amountMinor: number }>;
  otherCurrencyInvoices: number;
  unpaidOfBilledMinor: number;
}

function moneyByBranch(r: Resolved): MoneyByBranch {
  const out: MoneyByBranch = { billed: new Map(), collected: new Map(), months: new Map(), methods: new Map(), otherCurrencyInvoices: 0, unpaidOfBilledMinor: 0 };
  const zoneOf = new Map(r.branches.map((b) => [b.id, b.timeZone]));
  const month = (key: string) => {
    let m = out.months.get(key);
    if (!m) out.months.set(key, (m = { billedMinor: 0, taxMinor: 0, collectedMinor: 0 }));
    return m;
  };
  const billedOf = (branchId: string) => {
    let b = out.billed.get(branchId);
    if (!b) out.billed.set(branchId, (b = emptyBilled()));
    return b;
  };
  const collectedOf = (branchId: string) => {
    let c = out.collected.get(branchId);
    if (!c) out.collected.set(branchId, (c = emptyCollected()));
    return c;
  };

  for (const w of r.windows) {
    const invoiceWhere = and(
      eq(schema.invoices.tenantId, r.ctx.tenantId),
      inArray(schema.invoices.branchId, w.branchIds),
      eq(schema.invoices.voided, false),
      gte(schema.invoices.createdAt, w.from),
      lt(schema.invoices.createdAt, w.to),
    );
    out.otherCurrencyInvoices +=
      db.select({ n: sql<number>`count(*)` }).from(schema.invoices).where(and(invoiceWhere, ne(schema.invoices.currency, r.currency))).get()?.n ?? 0;

    const invoiceRows = db
      .select({
        branchId: schema.invoices.branchId,
        bucket: bucketOf(schema.invoices.createdAt),
        invoices: sql<number>`count(*)`,
        totalMinor: sql<number>`sum(${schema.invoices.totalMinor})`,
        discountMinor: sql<number>`sum(${schema.invoices.discountMinor})`,
        unpaidMinor: sql<number>`sum(max(${schema.invoices.totalMinor} - ${schema.invoices.paidMinor}, 0))`,
      })
      .from(schema.invoices)
      .where(and(invoiceWhere, eq(schema.invoices.currency, r.currency)))
      .groupBy(schema.invoices.branchId, bucketOf(schema.invoices.createdAt))
      .all();
    for (const row of invoiceRows) {
      const b = billedOf(row.branchId);
      b.invoices += row.invoices;
      b.totalMinor += row.totalMinor ?? 0;
      b.discountMinor += row.discountMinor ?? 0;
      out.unpaidOfBilledMinor += row.unpaidMinor ?? 0;
      month(monthOfDay(localSlot(row.bucket, zoneOf.get(row.branchId)!).date)).billedMinor += row.totalMinor ?? 0;
    }

    // Tax from the lines, split the way the tax invoice prints it.
    const interState = sql<number>`coalesce(json_extract(${schema.invoiceTaxDocuments.document}, '$.interState'), 0)`;
    const lineRows = db
      .select({
        branchId: schema.invoices.branchId,
        bucket: bucketOf(schema.invoices.createdAt),
        inter: interState,
        taxMinor: sql<number>`sum(${schema.invoiceLines.taxMinor})`,
        cgstMinor: sql<number>`sum(${schema.invoiceLines.taxMinor} / 2)`,
      })
      .from(schema.invoiceLines)
      .innerJoin(schema.invoices, eq(schema.invoices.id, schema.invoiceLines.invoiceId))
      .leftJoin(schema.invoiceTaxDocuments, eq(schema.invoiceTaxDocuments.invoiceId, schema.invoices.id))
      .where(
        and(
          eq(schema.invoices.currency, r.currency),
          // Reach the lines through the period's invoices. Without table statistics
          // SQLite takes the tenant's equality on the lines as selective and reads
          // every line the gym ever billed; naming the invoice ids lets it use
          // (tenant_id, invoice_id) instead (PERFORMANCE-BASELINE, S10). The period
          // and branch filter sits in the subquery only: repeated on the outer
          // invoices, a single-branch read drove from them and walked the whole id
          // list once per invoice.
          inArray(schema.invoiceLines.invoiceId, db.select({ id: schema.invoices.id }).from(schema.invoices).where(invoiceWhere)),
        ),
      )
      .groupBy(schema.invoices.branchId, bucketOf(schema.invoices.createdAt), interState)
      .all();
    for (const row of lineRows) {
      const b = billedOf(row.branchId);
      const tax = row.taxMinor ?? 0;
      b.taxMinor += tax;
      if (row.inter) {
        b.igstMinor += tax;
      } else {
        b.cgstMinor += row.cgstMinor ?? 0;
        b.sgstMinor += tax - (row.cgstMinor ?? 0);
      }
      month(monthOfDay(localSlot(row.bucket, zoneOf.get(row.branchId)!).date)).taxMinor += tax;
    }

    // Payments: the payment's own branch, else its invoice's.
    const paymentBranch = sql<string>`coalesce(${schema.payments.branchId}, ${schema.invoices.branchId})`;
    const paymentRows = db
      .select({
        branchId: paymentBranch,
        bucket: bucketOf(schema.payments.createdAt),
        method: schema.payments.method,
        payments: sql<number>`count(*)`,
        amountMinor: sql<number>`sum(${schema.payments.amountMinor})`,
      })
      .from(schema.payments)
      .leftJoin(schema.invoices, eq(schema.invoices.id, schema.payments.invoiceId))
      .where(
        and(
          eq(schema.payments.tenantId, r.ctx.tenantId),
          eq(schema.payments.state, 'succeeded'),
          eq(schema.payments.currency, r.currency),
          gte(schema.payments.createdAt, w.from),
          lt(schema.payments.createdAt, w.to),
          inArray(paymentBranch, w.branchIds),
        ),
      )
      .groupBy(paymentBranch, bucketOf(schema.payments.createdAt), schema.payments.method)
      .all();
    for (const row of paymentRows) {
      const c = collectedOf(row.branchId);
      c.payments += row.payments;
      c.grossMinor += row.amountMinor ?? 0;
      c.netMinor += row.amountMinor ?? 0;
      month(monthOfDay(localSlot(row.bucket, zoneOf.get(row.branchId)!).date)).collectedMinor += row.amountMinor ?? 0;
      const m = out.methods.get(row.method) ?? { payments: 0, amountMinor: 0 };
      m.payments += row.payments;
      m.amountMinor += row.amountMinor ?? 0;
      out.methods.set(row.method, m);
    }

    const refundRows = db
      .select({
        branchId: paymentBranch,
        bucket: bucketOf(schema.refunds.createdAt),
        amountMinor: sql<number>`sum(${schema.refunds.amountMinor})`,
      })
      .from(schema.refunds)
      .innerJoin(schema.payments, eq(schema.payments.id, schema.refunds.paymentId))
      .leftJoin(schema.invoices, eq(schema.invoices.id, schema.payments.invoiceId))
      .where(
        and(
          eq(schema.refunds.tenantId, r.ctx.tenantId),
          eq(schema.refunds.state, 'succeeded'),
          eq(schema.payments.currency, r.currency),
          gte(schema.refunds.createdAt, w.from),
          lt(schema.refunds.createdAt, w.to),
          inArray(paymentBranch, w.branchIds),
        ),
      )
      .groupBy(paymentBranch, bucketOf(schema.refunds.createdAt))
      .all();
    for (const row of refundRows) {
      const c = collectedOf(row.branchId);
      c.refundedMinor += row.amountMinor ?? 0;
      c.netMinor -= row.amountMinor ?? 0;
      month(monthOfDay(localSlot(row.bucket, zoneOf.get(row.branchId)!).date)).collectedMinor -= row.amountMinor ?? 0;
    }
  }
  for (const b of out.billed.values()) b.taxableMinor = b.totalMinor - b.taxMinor;
  return out;
}

export function revenueAnalytics(ctx: Ctx, input: AnalyticsInput): AnalyticsRevenue {
  requirePermission(ctx, 'report.view');
  requirePermission(ctx, 'report.financial');
  const r = resolveScope(ctx, input);
  const money = moneyByBranch(r);
  const billed = rollUp(r, money.billed, emptyBilled, addNumbers);
  const collected = rollUp(r, money.collected, emptyCollected, addNumbers);

  const creditNotes = r.branchIds.length
    ? db
        .select({
          count: sql<number>`count(*)`,
          taxableMinor: sql<number>`coalesce(sum(${schema.creditNotes.taxableMinor}), 0)`,
          taxMinor: sql<number>`coalesce(sum(${schema.creditNotes.taxMinor}), 0)`,
          totalMinor: sql<number>`coalesce(sum(${schema.creditNotes.totalMinor}), 0)`,
        })
        .from(schema.creditNotes)
        .where(
          and(
            eq(schema.creditNotes.tenantId, ctx.tenantId),
            inArray(schema.creditNotes.branchId, r.branchIds),
            eq(schema.creditNotes.currency, r.currency),
            gte(schema.creditNotes.issuedOn, r.from),
            lte(schema.creditNotes.issuedOn, r.to),
          ),
        )
        .get()
    : undefined;

  return {
    meta: metaOf(r, [], money.otherCurrencyInvoices),
    billed: billed.total,
    collected: collected.total,
    creditNotes: { count: creditNotes?.count ?? 0, taxableMinor: creditNotes?.taxableMinor ?? 0, taxMinor: creditNotes?.taxMinor ?? 0, totalMinor: creditNotes?.totalMinor ?? 0 },
    unpaidOfBilledMinor: money.unpaidOfBilledMinor,
    byMonth: monthsInRange(monthOfDay(r.from), monthOfDay(r.to)).map((m) => ({ month: m, ...(money.months.get(m) ?? { billedMinor: 0, taxMinor: 0, collectedMinor: 0 }) })),
    byMethod: [...money.methods.entries()].map(([method, v]) => ({ method, ...v })).sort((a, b) => b.amountMinor - a.amountMinor || a.method.localeCompare(b.method)),
    byChild: billed.byGroup.map(({ group, value }, i) => ({ ...group.ref, billed: value, collected: collected.byGroup[i]!.value })),
  };
}

/* ——— Members: new, renewed, won back, churned ——————————————————— */

interface SaleRow {
  membershipId: string;
  memberId: string;
  branchId: string;
  previousMembershipId: string | null;
  createdAt: number;
  productName: string;
  kind: JoinKind;
  date: string;
}

interface ChurnRow {
  memberId: string;
  membershipId: string;
  branchId: string;
  productName: string;
  date: string;
}

function chunked<T>(items: T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Terms sold in the period, each classified. */
function salesIn(r: Resolved): SaleRow[] {
  const zoneOf = new Map(r.branches.map((b) => [b.id, b.timeZone]));
  const rows: Array<Omit<SaleRow, 'kind' | 'date'>> = [];
  for (const w of r.windows) {
    rows.push(
      ...db
        .select({
          membershipId: schema.memberships.id,
          memberId: schema.memberships.memberId,
          branchId: schema.members.homeBranchId,
          previousMembershipId: schema.memberships.previousMembershipId,
          createdAt: schema.memberships.createdAt,
          productName: schema.memberships.productName,
        })
        .from(schema.memberships)
        .innerJoin(schema.members, eq(schema.members.id, schema.memberships.memberId))
        .where(
          and(
            eq(schema.memberships.tenantId, r.ctx.tenantId),
            inArray(schema.members.homeBranchId, w.branchIds),
            notInArray(schema.memberships.state, [...UNSOLD_MEMBERSHIP_STATES]),
            gte(schema.memberships.createdAt, w.from),
            lt(schema.memberships.createdAt, w.to),
          ),
        )
        .all(),
    );
  }
  // The earliest sold term of each member, to tell a first term from a return.
  const firstSold = new Map<string, number>();
  for (const ids of chunked([...new Set(rows.filter((row) => !row.previousMembershipId).map((row) => row.memberId))])) {
    for (const row of db
      .select({ memberId: schema.memberships.memberId, first: sql<number>`min(${schema.memberships.createdAt})` })
      .from(schema.memberships)
      .where(
        and(
          eq(schema.memberships.tenantId, r.ctx.tenantId),
          inArray(schema.memberships.memberId, ids),
          notInArray(schema.memberships.state, [...UNSOLD_MEMBERSHIP_STATES]),
        ),
      )
      .groupBy(schema.memberships.memberId)
      .all()) {
      firstSold.set(row.memberId, row.first);
    }
  }
  return rows.map((row) => ({
    ...row,
    kind: joinKindOf(row, (firstSold.get(row.memberId) ?? row.createdAt) < row.createdAt),
    date: isoDate(row.createdAt, zoneOf.get(row.branchId)!),
  }));
}

const termFields = {
  memberId: schema.memberships.memberId,
  id: schema.memberships.id,
  state: schema.memberships.state,
  startedOn: schema.memberships.startedOn,
  endsOn: schema.memberships.endsOn,
  cancelEffectiveOn: schema.memberships.cancelEffectiveOn,
};

function termsOf(tenantId: string, memberIds: string[]): Map<string, Array<CoverageTerm & { id: string }>> {
  const out = new Map<string, Array<CoverageTerm & { id: string }>>();
  for (const ids of chunked(memberIds)) {
    for (const row of db
      .select(termFields)
      .from(schema.memberships)
      .where(and(eq(schema.memberships.tenantId, tenantId), inArray(schema.memberships.memberId, ids)))
      .all()) {
      const list = out.get(row.memberId) ?? [];
      list.push(row);
      out.set(row.memberId, list);
    }
  }
  return out;
}

/** Members who churned in the period, one row each (their latest ending). */
function churnIn(r: Resolved): ChurnRow[] {
  const zoneOf = new Map(r.branches.map((b) => [b.id, b.timeZone]));
  const ends: Array<{ memberId: string; membershipId: string; branchId: string; productName: string; at: number; endsOn: string | null; cancelEffectiveOn: string | null }> = [];
  for (const w of r.windows) {
    ends.push(
      ...db
        .select({
          memberId: schema.memberships.memberId,
          membershipId: schema.memberships.id,
          branchId: schema.members.homeBranchId,
          productName: schema.memberships.productName,
          at: schema.membershipEvents.effectiveAt,
          endsOn: schema.memberships.endsOn,
          cancelEffectiveOn: schema.memberships.cancelEffectiveOn,
        })
        .from(schema.membershipEvents)
        .innerJoin(schema.memberships, eq(schema.memberships.id, schema.membershipEvents.membershipId))
        .innerJoin(schema.members, eq(schema.members.id, schema.memberships.memberId))
        .where(
          and(
            eq(schema.membershipEvents.tenantId, r.ctx.tenantId),
            inArray(schema.membershipEvents.toState, ['expired', 'cancelled']),
            gte(schema.membershipEvents.effectiveAt, w.from),
            lt(schema.membershipEvents.effectiveAt, w.to),
            inArray(schema.members.homeBranchId, w.branchIds),
          ),
        )
        .all(),
    );
  }
  const latest = new Map<string, (typeof ends)[number]>();
  for (const end of ends) {
    const seen = latest.get(end.memberId);
    if (!seen || end.at > seen.at) latest.set(end.memberId, end);
  }
  const terms = termsOf(r.ctx.tenantId, [...latest.keys()]);
  const out: ChurnRow[] = [];
  for (const end of latest.values()) {
    const eventDay = isoDate(end.at, zoneOf.get(end.branchId)!);
    // The term's last covered day: its end, or the day before a cancellation took effect.
    const candidates = [end.endsOn, end.cancelEffectiveOn ? addDays(end.cancelEffectiveOn, -1) : null, eventDay].filter((d): d is string => d !== null);
    const endedOn = candidates.sort()[0]!;
    const others = (terms.get(end.memberId) ?? []).filter((t) => t.id !== end.membershipId);
    if (churnedAfter(endedOn, r.asOf, others)) {
      out.push({ memberId: end.memberId, membershipId: end.membershipId, branchId: end.branchId, productName: end.productName, date: eventDay });
    }
  }
  return out;
}

/** Members (by home branch) holding a term that covers a day. */
function activeOn(r: Resolved, day: string): Map<string, number> {
  const out = new Map<string, number>();
  if (r.branchIds.length === 0) return out;
  for (const row of db
    .select({ branchId: schema.members.homeBranchId, n: sql<number>`count(distinct ${schema.memberships.memberId})` })
    .from(schema.memberships)
    .innerJoin(schema.members, eq(schema.members.id, schema.memberships.memberId))
    .where(
      and(
        eq(schema.memberships.tenantId, r.ctx.tenantId),
        inArray(schema.members.homeBranchId, r.branchIds),
        notInArray(schema.memberships.state, [...UNSOLD_MEMBERSHIP_STATES]),
        lte(schema.memberships.startedOn, day),
        or(isNull(schema.memberships.endsOn), gte(schema.memberships.endsOn, day)),
        or(isNull(schema.memberships.cancelEffectiveOn), sql`${schema.memberships.cancelEffectiveOn} > ${day}`),
      ),
    )
    .groupBy(schema.members.homeBranchId)
    .all()) {
    out.set(row.branchId, row.n);
  }
  return out;
}

const emptyFlow = (): MemberFlow => ({ newMembers: 0, renewals: 0, wonBack: 0, churned: 0, activeAtStart: 0, activeAtEnd: 0, churnRateBp: null });

function flowByBranch(r: Resolved, sales: SaleRow[], churn: ChurnRow[], withActive: boolean): Map<string, MemberFlow> {
  const out = new Map<string, MemberFlow>();
  const of = (id: string) => {
    let f = out.get(id);
    if (!f) out.set(id, (f = emptyFlow()));
    return f;
  };
  for (const s of sales) {
    const f = of(s.branchId);
    if (s.kind === 'new') f.newMembers += 1;
    else if (s.kind === 'renewed') f.renewals += 1;
    else f.wonBack += 1;
  }
  for (const c of churn) of(c.branchId).churned += 1;
  if (withActive) {
    for (const [id, n] of activeOn(r, addDays(r.from, -1))) of(id).activeAtStart = n;
    for (const [id, n] of activeOn(r, r.asOf)) of(id).activeAtEnd = n;
  }
  return out;
}

const withChurnRate = (f: MemberFlow): MemberFlow => ({ ...f, churnRateBp: rateBp(f.churned, f.activeAtStart) });

export function membersAnalytics(ctx: Ctx, input: AnalyticsInput): AnalyticsMembers {
  const r = resolveScope(ctx, input);
  const sales = salesIn(r);
  const churn = churnIn(r);
  const flows = rollUp(r, flowByBranch(r, sales, churn, true), emptyFlow, addNumbers);
  const months = monthsInRange(monthOfDay(r.from), monthOfDay(r.to)).map((month) => ({
    month,
    newMembers: sales.filter((s) => s.kind === 'new' && monthOfDay(s.date) === month).length,
    renewals: sales.filter((s) => s.kind === 'renewed' && monthOfDay(s.date) === month).length,
    wonBack: sales.filter((s) => s.kind === 'won_back' && monthOfDay(s.date) === month).length,
    churned: churn.filter((c) => monthOfDay(c.date) === month).length,
  }));
  return {
    meta: metaOf(r, []),
    totals: withChurnRate(flows.total),
    byMonth: months,
    byChild: flows.byGroup.map(({ group, value }) => ({ ...group.ref, ...withChurnRate(value) })),
  };
}

/** The members behind one of the flow figures: the drill-down's last level. */
export function memberListAnalytics(ctx: Ctx, input: AnalyticsInput & { kind: MemberListKind }): AnalyticsMemberList {
  requirePermission(ctx, 'member.view');
  const r = resolveScope(ctx, input);
  const names = new Map(r.branches.map((b) => [b.id, b.name]));
  const rows: Array<{ memberId: string; membershipId: string; branchId: string; productName: string; on: string }> =
    input.kind === 'churned'
      ? churnIn(r).map((c) => ({ memberId: c.memberId, membershipId: c.membershipId, branchId: c.branchId, productName: c.productName, on: c.date }))
      : salesIn(r)
          .filter((s) => s.kind === input.kind)
          .map((s) => ({ memberId: s.memberId, membershipId: s.membershipId, branchId: s.branchId, productName: s.productName, on: s.date }));
  rows.sort((a, b) => b.on.localeCompare(a.on) || a.memberId.localeCompare(b.memberId));
  const page = rows.slice(0, MEMBER_LIST_LIMIT);
  const people = new Map<string, { memberNo: string; firstName: string; lastName: string }>();
  for (const ids of chunked([...new Set(page.map((row) => row.memberId))])) {
    for (const m of db
      .select({ id: schema.members.id, memberNo: schema.members.memberNo, firstName: schema.members.firstName, lastName: schema.members.lastName })
      .from(schema.members)
      .where(and(eq(schema.members.tenantId, ctx.tenantId), inArray(schema.members.id, ids)))
      .all()) {
      people.set(m.id, m);
    }
  }
  return {
    meta: metaOf(r, []),
    kind: input.kind,
    total: rows.length,
    limit: MEMBER_LIST_LIMIT,
    items: page.map((row) => {
      const person = people.get(row.memberId);
      return {
        memberId: row.memberId,
        memberNo: person?.memberNo ?? '',
        name: person ? `${person.firstName} ${person.lastName}`.trim() : '',
        branchId: row.branchId,
        branchName: names.get(row.branchId) ?? row.branchId,
        membershipId: row.membershipId,
        productName: row.productName,
        on: row.on,
      };
    }),
  };
}

/* ——— Cohorts ——————————————————————————————————————————————————— */

export function cohortAnalytics(ctx: Ctx, input: AnalyticsInput): AnalyticsCohorts {
  const r = resolveScope(ctx, input);
  const firstMonth = monthOfDay(r.from);
  const lastMonth = monthOfDay(r.to < r.today ? r.to : r.today);
  const months = monthSpan(firstMonth, lastMonth) >= 0 ? monthsInRange(firstMonth, lastMonth) : [];
  const members = r.branchIds.length && months.length
    ? db
        .select({ id: schema.members.id, joinedOn: schema.members.joinedOn })
        .from(schema.members)
        .where(
          and(
            eq(schema.members.tenantId, ctx.tenantId),
            inArray(schema.members.homeBranchId, r.branchIds),
            isNull(schema.members.deletedAt),
            isNull(schema.members.mergedIntoId),
            gte(schema.members.joinedOn, `${months[0]}-01`),
            lte(schema.members.joinedOn, `${months[months.length - 1]}-31`),
          ),
        )
        .all()
    : [];
  const terms = termsOf(ctx.tenantId, members.map((m) => m.id));
  return {
    meta: metaOf(r, []),
    cohorts: months.map((cohort) => {
      const inCohort = members.filter((m) => monthOfDay(m.joinedOn) === cohort).map((m) => terms.get(m.id) ?? []);
      return cohortCurve(cohort, inCohort, r.today);
    }),
  };
}

/* ——— Attendance and peak hours ——————————————————————————————————— */

function visitsByBranch(r: Resolved, heatmap: number[][] | null): Map<string, number> {
  const zoneOf = new Map(r.branches.map((b) => [b.id, b.timeZone]));
  const out = new Map<string, number>();
  for (const w of r.windows) {
    const where = and(
      eq(schema.checkIns.tenantId, r.ctx.tenantId),
      inArray(schema.checkIns.branchId, w.branchIds),
      eq(schema.checkIns.decision, 'granted'),
      gte(schema.checkIns.enteredAt, w.from),
      lt(schema.checkIns.enteredAt, w.to),
    );
    // The window already holds each branch's own days; quarter hours are only needed to place visits on the heatmap.
    const rows = heatmap
      ? db
          .select({ branchId: schema.checkIns.branchId, bucket: bucketOf(schema.checkIns.enteredAt), visits: sql<number>`count(*)` })
          .from(schema.checkIns)
          .where(where)
          .groupBy(schema.checkIns.branchId, bucketOf(schema.checkIns.enteredAt))
          .all()
      : db
          .select({ branchId: schema.checkIns.branchId, bucket: sql<number>`0`, visits: sql<number>`count(*)` })
          .from(schema.checkIns)
          .where(where)
          .groupBy(schema.checkIns.branchId)
          .all();
    for (const row of rows) {
      out.set(row.branchId, (out.get(row.branchId) ?? 0) + row.visits);
      if (heatmap) {
        const slot = localSlot(row.bucket, zoneOf.get(row.branchId)!);
        heatmap[slot.weekday]![slot.hour]! += row.visits;
      }
    }
  }
  return out;
}

function uniqueMembers(r: Resolved, branchIds: string[]): number {
  // One member visiting branches in two zones is still one member: collect ids across windows.
  const ids = new Set<string>();
  const windows = r.windows.map((w) => ({ ...w, branchIds: w.branchIds.filter((id) => branchIds.includes(id)) })).filter((w) => w.branchIds.length > 0);
  if (windows.length === 1) {
    const w = windows[0]!;
    return (
      db
        .select({ n: sql<number>`count(distinct ${schema.checkIns.memberId})` })
        .from(schema.checkIns)
        .where(
          and(
            eq(schema.checkIns.tenantId, r.ctx.tenantId),
            inArray(schema.checkIns.branchId, w.branchIds),
            eq(schema.checkIns.decision, 'granted'),
            isNotNull(schema.checkIns.memberId),
            gte(schema.checkIns.enteredAt, w.from),
            lt(schema.checkIns.enteredAt, w.to),
          ),
        )
        .get()?.n ?? 0
    );
  }
  for (const w of windows) {
    for (const row of db
      .selectDistinct({ memberId: schema.checkIns.memberId })
      .from(schema.checkIns)
      .where(
        and(
          eq(schema.checkIns.tenantId, r.ctx.tenantId),
          inArray(schema.checkIns.branchId, w.branchIds),
          eq(schema.checkIns.decision, 'granted'),
          isNotNull(schema.checkIns.memberId),
          gte(schema.checkIns.enteredAt, w.from),
          lt(schema.checkIns.enteredAt, w.to),
        ),
      )
      .all()) {
      if (row.memberId) ids.add(row.memberId);
    }
  }
  return ids.size;
}

export function peakHoursAnalytics(ctx: Ctx, input: AnalyticsInput): AnalyticsPeakHours {
  const r = resolveScope(ctx, input);
  const heatmap = emptyHeatmap();
  const visits = visitsByBranch(r, heatmap);
  const sum = (ids: string[]) => ids.reduce((n, id) => n + (visits.get(id) ?? 0), 0);
  const total = uniqueMembers(r, r.branchIds);
  // A group holding every branch in scope (a gym with one region) is the total: not counted twice.
  const unique = (ids: string[]) => (ids.length === r.branchIds.length && r.branchIds.every((id) => ids.includes(id)) ? total : uniqueMembers(r, ids));
  return {
    meta: metaOf(r, []),
    visits: sum(r.branchIds),
    uniqueMembers: total,
    heatmap,
    busiest: busiestSlot(heatmap),
    byChild: r.groups.map((g) => ({ ...g.ref, visits: sum(g.branchIds), uniqueMembers: unique(g.branchIds) })),
  };
}

/* ——— Utilisation: classes and PT —————————————————————————————————— */

const emptyClasses = (): ClassUtilisation => ({ sessions: 0, capacity: 0, booked: 0, attended: 0, noShows: 0, utilisationBp: null, attendanceBp: null });
const emptyPt = (): PtUtilisation => ({ offeredSlots: 0, booked: 0, attended: 0, noShows: 0, utilisationBp: null });
const finishClasses = (c: ClassUtilisation): ClassUtilisation => ({ ...c, utilisationBp: rateBp(c.booked, c.capacity), attendanceBp: rateBp(c.attended, c.booked) });
const finishPt = (p: PtUtilisation): PtUtilisation => ({ ...p, utilisationBp: rateBp(p.booked, p.offeredSlots) });

const BOOKED_SEAT_STATES = ['confirmed', 'attended', 'no_show'];
const BOOKED_PT_STATES = ['booked', 'attended', 'no_show'];

function classesByBranch(r: Resolved): { byBranch: Map<string, ClassUtilisation>; byType: Map<string, ClassUtilisation> } {
  const byBranch = new Map<string, ClassUtilisation>();
  const byType = new Map<string, ClassUtilisation>();
  const cell = (map: Map<string, ClassUtilisation>, key: string) => {
    let c = map.get(key);
    if (!c) map.set(key, (c = emptyClasses()));
    return c;
  };
  for (const w of r.windows) {
    const sessionWhere = and(
      eq(schema.classSessions.tenantId, r.ctx.tenantId),
      inArray(schema.classSessions.branchId, w.branchIds),
      ne(schema.classSessions.state, 'cancelled'),
      gte(schema.classSessions.startsAt, w.from),
      lt(schema.classSessions.startsAt, w.to),
    );
    for (const row of db
      .select({ branchId: schema.classSessions.branchId, classTypeId: schema.classSessions.classTypeId, sessions: sql<number>`count(*)`, capacity: sql<number>`sum(${schema.classSessions.capacity})` })
      .from(schema.classSessions)
      .where(sessionWhere)
      .groupBy(schema.classSessions.branchId, schema.classSessions.classTypeId)
      .all()) {
      for (const c of [cell(byBranch, row.branchId), cell(byType, row.classTypeId)]) {
        c.sessions += row.sessions;
        c.capacity += row.capacity ?? 0;
      }
    }
    for (const row of db
      .select({
        branchId: schema.classSessions.branchId,
        classTypeId: schema.classSessions.classTypeId,
        booked: sql<number>`count(*)`,
        attended: sql<number>`sum(case when ${schema.bookings.state} = 'attended' then 1 else 0 end)`,
        noShows: sql<number>`sum(case when ${schema.bookings.state} = 'no_show' then 1 else 0 end)`,
      })
      .from(schema.bookings)
      .innerJoin(schema.classSessions, eq(schema.classSessions.id, schema.bookings.sessionId))
      .where(
        and(
          inArray(schema.bookings.state, BOOKED_SEAT_STATES),
          // Reach the bookings through the period's sessions (filtered in the subquery only); see the invoice lines in moneyByBranch.
          inArray(schema.bookings.sessionId, db.select({ id: schema.classSessions.id }).from(schema.classSessions).where(sessionWhere)),
        ),
      )
      .groupBy(schema.classSessions.branchId, schema.classSessions.classTypeId)
      .all()) {
      for (const c of [cell(byBranch, row.branchId), cell(byType, row.classTypeId)]) {
        c.booked += row.booked;
        c.attended += row.attended ?? 0;
        c.noShows += row.noShows ?? 0;
      }
    }
  }
  return { byBranch, byType };
}

/**
 * PT slots offered and taken, per branch and per trainer. A window or an
 * exception counts on a day when it existed then: created before the day
 * ended and, if removed since, removed after the day began.
 */
function ptByBranch(r: Resolved): { byBranch: Map<string, PtUtilisation>; byTrainer: Map<string, PtUtilisation> } {
  const byBranch = new Map<string, PtUtilisation>();
  const byTrainer = new Map<string, PtUtilisation>();
  const cell = (map: Map<string, PtUtilisation>, key: string) => {
    let c = map.get(key);
    if (!c) map.set(key, (c = emptyPt()));
    return c;
  };
  if (r.branchIds.length === 0) return { byBranch, byTrainer };
  const zoneOf = new Map(r.branches.map((b) => [b.id, b.timeZone]));
  const windows = db
    .select()
    .from(schema.trainerAvailability)
    .where(and(eq(schema.trainerAvailability.tenantId, r.ctx.tenantId), inArray(schema.trainerAvailability.branchId, r.branchIds)))
    .all();
  const exceptions = db
    .select()
    .from(schema.trainerAvailabilityExceptions)
    .where(
      and(
        eq(schema.trainerAvailabilityExceptions.tenantId, r.ctx.tenantId),
        inArray(schema.trainerAvailabilityExceptions.branchId, r.branchIds),
        gte(schema.trainerAvailabilityExceptions.onDate, r.from),
        lte(schema.trainerAvailabilityExceptions.onDate, r.to),
      ),
    )
    .all();
  const existedOn = (row: { state: string; createdAt: number; updatedAt: number }, day: { from: number; to: number }) =>
    row.createdAt < day.to && (row.state === 'active' || row.updatedAt >= day.from);

  const pairs = new Set(windows.map((w) => `${w.trainerId}|${w.branchId}`));
  for (const e of exceptions) if (e.kind === 'extra') pairs.add(`${e.trainerId}|${e.branchId}`);
  for (const pair of pairs) {
    const [trainerId, branchId] = pair.split('|') as [string, string];
    const tz = zoneOf.get(branchId)!;
    for (let day = r.from; day <= r.to; day = addDays(day, 1)) {
      const span = localDayRange(day, day, tz);
      const weekday = weekdayOfDay(day);
      const dayWindows = windows.filter((w) => w.trainerId === trainerId && w.branchId === branchId && w.weekday === weekday && existedOn(w, span));
      const dayExceptions: AvailabilityException[] = exceptions
        .filter((e) => e.trainerId === trainerId && e.branchId === branchId && e.onDate === day && existedOn(e, span))
        .map((e) =>
          e.kind === 'extra'
            ? { kind: 'extra' as const, startMinute: e.startMinute ?? 0, endMinute: e.endMinute ?? 0, slotMinutes: e.slotMinutes ?? 0 }
            : { kind: 'off' as const, startMinute: e.startMinute, endMinute: e.endMinute },
        );
      const offered = slotsForDay(dayWindows, dayExceptions).length;
      if (offered === 0) continue;
      cell(byBranch, branchId).offeredSlots += offered;
      cell(byTrainer, trainerId).offeredSlots += offered;
    }
  }

  for (const w of r.windows) {
    for (const row of db
      .select({
        branchId: schema.appointments.branchId,
        trainerId: schema.appointments.trainerId,
        booked: sql<number>`count(*)`,
        attended: sql<number>`sum(case when ${schema.appointments.state} = 'attended' then 1 else 0 end)`,
        noShows: sql<number>`sum(case when ${schema.appointments.state} = 'no_show' then 1 else 0 end)`,
      })
      .from(schema.appointments)
      .where(
        and(
          eq(schema.appointments.tenantId, r.ctx.tenantId),
          inArray(schema.appointments.branchId, w.branchIds),
          eq(schema.appointments.source, 'booking'),
          inArray(schema.appointments.state, BOOKED_PT_STATES),
          gte(schema.appointments.startsAt, w.from),
          lt(schema.appointments.startsAt, w.to),
        ),
      )
      .groupBy(schema.appointments.branchId, schema.appointments.trainerId)
      .all()) {
      for (const c of [cell(byBranch, row.branchId), cell(byTrainer, row.trainerId)]) {
        c.booked += row.booked;
        c.attended += row.attended ?? 0;
        c.noShows += row.noShows ?? 0;
      }
    }
  }
  return { byBranch, byTrainer };
}

function staffNamesOf(tenantId: string): Map<string, { name: string; role: string; userId: string; branchIds: string[] }> {
  return new Map(
    db
      .select({ id: schema.staff.id, userId: schema.staff.userId, branchIds: schema.staff.branchIds, name: schema.users.name, role: schema.users.role })
      .from(schema.staff)
      .innerJoin(schema.users, eq(schema.users.id, schema.staff.userId))
      .where(eq(schema.staff.tenantId, tenantId))
      .all()
      .map((row) => [row.id, { name: row.name, role: row.role, userId: row.userId, branchIds: row.branchIds }]),
  );
}

export function utilisationAnalytics(ctx: Ctx, input: AnalyticsInput): AnalyticsUtilisation {
  const r = resolveScope(ctx, input);
  const classes = classesByBranch(r);
  const pt = ptByBranch(r);
  const classRoll = rollUp(r, classes.byBranch, emptyClasses, addNumbers);
  const ptRoll = rollUp(r, pt.byBranch, emptyPt, addNumbers);
  const typeNames = new Map(
    db.select({ id: schema.classTypes.id, name: schema.classTypes.name }).from(schema.classTypes).where(eq(schema.classTypes.tenantId, ctx.tenantId)).all().map((t) => [t.id, t.name]),
  );
  const people = staffNamesOf(ctx.tenantId);
  return {
    meta: metaOf(r, []),
    classes: finishClasses(classRoll.total),
    byClassType: [...classes.byType.entries()]
      .map(([classTypeId, c]) => ({ classTypeId, name: typeNames.get(classTypeId) ?? classTypeId, ...finishClasses(c) }))
      .sort((a, b) => b.booked - a.booked || a.name.localeCompare(b.name)),
    pt: finishPt(ptRoll.total),
    byTrainer: [...pt.byTrainer.entries()]
      .map(([trainerId, p]) => ({ trainerId, name: people.get(trainerId)?.name ?? trainerId, ...finishPt(p) }))
      .sort((a, b) => b.booked - a.booked || a.name.localeCompare(b.name)),
    byChild: classRoll.byGroup.map(({ group, value }, i) => ({ ...group.ref, classes: finishClasses(value), pt: finishPt(ptRoll.byGroup[i]!.value) })),
  };
}

/* ——— Leads ———————————————————————————————————————————————————— */

interface FunnelAccumulator {
  leads: number;
  reached: number[];
  won: number;
  lost: number;
}

const emptyFunnel = (): FunnelAccumulator => ({ leads: 0, reached: LEAD_FUNNEL_STAGES.map(() => 0), won: 0, lost: 0 });
const LOST_STAGES = new Set(['lost', 'disqualified']);

function leadsByBranch(r: Resolved): { byBranch: Map<string, FunnelAccumulator>; bySource: Map<string, FunnelAccumulator> } {
  const byBranch = new Map<string, FunnelAccumulator>();
  const bySource = new Map<string, FunnelAccumulator>();
  for (const w of r.windows) {
    for (const lead of leadCohortAt(r.ctx.tenantId, w.branchIds, w)) {
      for (const [map, key] of [[byBranch, lead.branchId], [bySource, lead.source]] as const) {
        let f = map.get(key);
        if (!f) map.set(key, (f = emptyFunnel()));
        f.leads += 1;
        for (let i = 0; i <= lead.furthest && i < f.reached.length; i += 1) f.reached[i]! += 1;
        if (lead.stage === 'won') f.won += 1;
        if (LOST_STAGES.has(lead.stage)) f.lost += 1;
      }
    }
  }
  return { byBranch, bySource };
}

const addFunnel = (into: FunnelAccumulator, from: FunnelAccumulator): void => {
  into.leads += from.leads;
  into.won += from.won;
  into.lost += from.lost;
  from.reached.forEach((n, i) => (into.reached[i]! += n));
};
const funnelRow = (f: FunnelAccumulator) => ({ ...f, conversionBp: rateBp(f.won, f.leads) });

export function leadsAnalytics(ctx: Ctx, input: AnalyticsInput): AnalyticsLeads {
  const r = resolveScope(ctx, input);
  const { byBranch, bySource } = leadsByBranch(r);
  const roll = rollUp(r, byBranch, emptyFunnel, addFunnel);
  const total = roll.total;
  return {
    meta: metaOf(r, []),
    stages: [...LEAD_FUNNEL_STAGES],
    totals: { ...funnelRow(total), stepConversionBp: total.reached.map((n, i) => (i === 0 ? null : rateBp(n, total.reached[i - 1]!))) },
    bySource: [...bySource.entries()].map(([source, f]) => ({ source, ...funnelRow(f) })).sort((a, b) => b.leads - a.leads || a.source.localeCompare(b.source)),
    byChild: roll.byGroup.map(({ group, value }) => ({ ...group.ref, ...funnelRow(value) })),
  };
}

/* ——— Staff performance ——————————————————————————————————————————— */

export const STAFF_NOT_RECORDED = [
  'Check-ins at the desk or scanner are not recorded per person; only overrides are.',
  'A plan bought in the member app or renewed by autopay is not credited to anyone.',
  'Commission is in Staff → Commission.',
];

type StaffSort = 'name' | 'sales' | 'renewals' | 'collected' | 'store' | 'leads_won' | 'classes' | 'pt' | 'overrides';

export function staffAnalytics(ctx: Ctx, input: AnalyticsInput & { sort?: StaffSort }): AnalyticsStaff {
  requirePermission(ctx, 'staff.view');
  const r = resolveScope(ctx, input);
  const people = staffNamesOf(ctx.tenantId);
  const byUser = new Map([...people.entries()].map(([staffId, p]) => [p.userId, staffId]));
  const rows = new Map<string, AnalyticsStaffRow>();
  const rowOf = (staffId: string | null | undefined): AnalyticsStaffRow | null => {
    if (!staffId || !people.has(staffId)) return null;
    let row = rows.get(staffId);
    if (!row) {
      const p = people.get(staffId)!;
      rows.set(staffId, (row = { staffId, name: p.name, role: p.role, sales: 0, renewals: 0, paymentsRecorded: 0, collectedMinor: 0, storeSales: 0, storeSalesMinor: 0, leadsWon: 0, classesLed: 0, ptSessionsAttended: 0, checkInOverrides: 0 }));
    }
    return row;
  };
  const viaUser = (userId: string | null) => rowOf(userId ? byUser.get(userId) : null);
  // Everyone whose branches meet the scope is listed, at zero if they did nothing.
  for (const [staffId, p] of people) if (p.branchIds.some((b) => r.branchIds.includes(b))) rowOf(staffId);

  for (const w of r.windows) {
    for (const row of db
      .select({ actorId: schema.membershipEvents.actorId, renewal: sql<number>`${schema.memberships.previousMembershipId} is not null`, n: sql<number>`count(*)` })
      .from(schema.membershipEvents)
      .innerJoin(schema.memberships, eq(schema.memberships.id, schema.membershipEvents.membershipId))
      .innerJoin(schema.members, eq(schema.members.id, schema.memberships.memberId))
      .where(
        and(
          eq(schema.membershipEvents.tenantId, ctx.tenantId),
          eq(schema.membershipEvents.toState, 'active'),
          inArray(schema.membershipEvents.fromState, [...UNSOLD_MEMBERSHIP_STATES]),
          isNotNull(schema.membershipEvents.actorId),
          inArray(schema.members.homeBranchId, w.branchIds),
          gte(schema.membershipEvents.effectiveAt, w.from),
          lt(schema.membershipEvents.effectiveAt, w.to),
        ),
      )
      .groupBy(schema.membershipEvents.actorId, sql`${schema.memberships.previousMembershipId} is not null`)
      .all()) {
      const target = viaUser(row.actorId);
      if (!target) continue;
      if (row.renewal) target.renewals += row.n;
      else target.sales += row.n;
    }

    const paymentBranch = sql<string>`coalesce(${schema.payments.branchId}, ${schema.invoices.branchId})`;
    for (const row of db
      .select({ userId: schema.payments.recordedById, n: sql<number>`count(*)`, amountMinor: sql<number>`sum(${schema.payments.amountMinor})` })
      .from(schema.payments)
      .leftJoin(schema.invoices, eq(schema.invoices.id, schema.payments.invoiceId))
      .where(
        and(
          eq(schema.payments.tenantId, ctx.tenantId),
          eq(schema.payments.state, 'succeeded'),
          eq(schema.payments.currency, r.currency),
          isNotNull(schema.payments.recordedById),
          gte(schema.payments.createdAt, w.from),
          lt(schema.payments.createdAt, w.to),
          inArray(paymentBranch, w.branchIds),
        ),
      )
      .groupBy(schema.payments.recordedById)
      .all()) {
      const target = viaUser(row.userId);
      if (!target) continue;
      target.paymentsRecorded += row.n;
      target.collectedMinor = (target.collectedMinor ?? 0) + (row.amountMinor ?? 0);
    }

    for (const row of db
      .select({ staffId: schema.posOrders.staffId, n: sql<number>`count(*)`, totalMinor: sql<number>`sum(${schema.posOrders.totalMinor})` })
      .from(schema.posOrders)
      .where(
        and(
          eq(schema.posOrders.tenantId, ctx.tenantId),
          inArray(schema.posOrders.branchId, w.branchIds),
          eq(schema.posOrders.kind, 'sale'),
          ne(schema.posOrders.state, 'voided'),
          gte(schema.posOrders.createdAt, w.from),
          lt(schema.posOrders.createdAt, w.to),
        ),
      )
      .groupBy(schema.posOrders.staffId)
      .all()) {
      const target = rowOf(row.staffId);
      if (!target) continue;
      target.storeSales += row.n;
      target.storeSalesMinor = (target.storeSalesMinor ?? 0) + (row.totalMinor ?? 0);
    }

    for (const row of db
      .select({ actorId: schema.leadActivities.actorId, n: sql<number>`count(distinct ${schema.leadActivities.leadId})` })
      .from(schema.leadActivities)
      .innerJoin(schema.leads, eq(schema.leads.id, schema.leadActivities.leadId))
      .where(
        and(
          eq(schema.leadActivities.tenantId, ctx.tenantId),
          eq(schema.leadActivities.toStage, 'won'),
          inArray(schema.leads.branchId, w.branchIds),
          gte(schema.leadActivities.at, w.from),
          lt(schema.leadActivities.at, w.to),
        ),
      )
      .groupBy(schema.leadActivities.actorId)
      .all()) {
      const target = viaUser(row.actorId);
      if (target) target.leadsWon += row.n;
    }

    for (const row of db
      .select({ trainerId: schema.classSessions.trainerId, n: sql<number>`count(*)` })
      .from(schema.classSessions)
      .where(
        and(
          eq(schema.classSessions.tenantId, ctx.tenantId),
          inArray(schema.classSessions.branchId, w.branchIds),
          ne(schema.classSessions.state, 'cancelled'),
          gte(schema.classSessions.startsAt, w.from),
          lt(schema.classSessions.startsAt, w.to),
          lte(schema.classSessions.endsAt, now()),
        ),
      )
      .groupBy(schema.classSessions.trainerId)
      .all()) {
      const target = rowOf(row.trainerId);
      if (target) target.classesLed += row.n;
    }

    for (const row of db
      .select({ trainerId: schema.appointments.trainerId, n: sql<number>`count(*)` })
      .from(schema.appointments)
      .where(
        and(
          eq(schema.appointments.tenantId, ctx.tenantId),
          inArray(schema.appointments.branchId, w.branchIds),
          eq(schema.appointments.state, 'attended'),
          gte(schema.appointments.startsAt, w.from),
          lt(schema.appointments.startsAt, w.to),
        ),
      )
      .groupBy(schema.appointments.trainerId)
      .all()) {
      const target = rowOf(row.trainerId);
      if (target) target.ptSessionsAttended += row.n;
    }

    for (const row of db
      .select({ by: schema.checkIns.overrideById, n: sql<number>`count(*)` })
      .from(schema.checkIns)
      .where(
        and(
          eq(schema.checkIns.tenantId, ctx.tenantId),
          inArray(schema.checkIns.branchId, w.branchIds),
          isNotNull(schema.checkIns.overrideById),
          gte(schema.checkIns.enteredAt, w.from),
          lt(schema.checkIns.enteredAt, w.to),
        ),
      )
      .groupBy(schema.checkIns.overrideById)
      .all()) {
      // Overrides record the staff id, or the user id for someone without a staff row.
      const target = rowOf(row.by) ?? viaUser(row.by);
      if (target) target.checkInOverrides += row.n;
    }
  }

  const list = [...rows.values()].map((row) => (r.canMoney ? row : { ...row, collectedMinor: null, storeSalesMinor: null }));
  const key: Record<Exclude<StaffSort, 'name'>, (row: AnalyticsStaffRow) => number> = {
    sales: (row) => row.sales,
    renewals: (row) => row.renewals,
    collected: (row) => row.collectedMinor ?? row.paymentsRecorded,
    store: (row) => row.storeSalesMinor ?? row.storeSales,
    leads_won: (row) => row.leadsWon,
    classes: (row) => row.classesLed,
    pt: (row) => row.ptSessionsAttended,
    overrides: (row) => row.checkInOverrides,
  };
  const sort = input.sort ?? 'sales';
  list.sort((a, b) => (sort === 'name' ? 0 : key[sort](b) - key[sort](a)) || a.name.localeCompare(b.name) || a.staffId.localeCompare(b.staffId));
  return { meta: metaOf(r, ['rows.collectedMinor', 'rows.storeSalesMinor']), rows: list, notRecorded: STAFF_NOT_RECORDED };
}

/* ——— Dues ageing ————————————————————————————————————————————————— */

type DuesBlock = { buckets: Record<AnalyticsAgeingKey, AnalyticsDuesCell>; total: AnalyticsDuesCell };
const emptyDues = (): DuesBlock => ({
  buckets: Object.fromEntries(AGEING_BUCKETS.map((b) => [b.key, { count: 0, amountMinor: 0 }])) as Record<AnalyticsAgeingKey, AnalyticsDuesCell>,
  total: { count: 0, amountMinor: 0 },
});
const addDues = (into: DuesBlock, from: DuesBlock): void => {
  for (const key of Object.keys(from.buckets) as AnalyticsAgeingKey[]) {
    into.buckets[key].count += from.buckets[key].count;
    into.buckets[key].amountMinor += from.buckets[key].amountMinor;
  }
  into.total.count += from.total.count;
  into.total.amountMinor += from.total.amountMinor;
};

function duesByBranch(r: Resolved): Map<string, DuesBlock> {
  const { byBranch } = ageingByBranch(r.ctx.tenantId, r.branchIds);
  return new Map([...byBranch.entries()].map(([id, row]) => [id, { buckets: row.buckets as DuesBlock['buckets'], total: row.total }]));
}

/** Unpaid invoices by how far past due they are today, each branch on its own date. Not bound to the period. */
export function duesAnalytics(ctx: Ctx, input: AnalyticsInput): AnalyticsDues {
  requirePermission(ctx, 'report.view');
  requirePermission(ctx, 'report.financial');
  const r = resolveScope(ctx, input);
  const roll = rollUp(r, duesByBranch(r), emptyDues, addDues);
  return {
    meta: metaOf(r, []),
    buckets: AGEING_BUCKETS.map((b) => ({ key: b.key as AnalyticsAgeingKey, fromDays: b.fromDays, toDays: b.toDays })),
    total: roll.total,
    byChild: roll.byGroup.map(({ group, value }) => ({ ...group.ref, ...value })),
  };
}

/* ——— Store sales ————————————————————————————————————————————————— */

interface StoreAcc {
  orders: number;
  units: number;
  returns: number;
  grossMinor: number;
  returnedMinor: number;
  taxMinor: number;
  costMinor: number;
}
const emptyStore = (): StoreAcc => ({ orders: 0, units: 0, returns: 0, grossMinor: 0, returnedMinor: 0, taxMinor: 0, costMinor: 0 });

function storeBlock(acc: StoreAcc, canMoney: boolean): StoreBlock {
  const net = acc.grossMinor - acc.returnedMinor;
  return {
    orders: acc.orders,
    units: acc.units,
    returns: acc.returns,
    grossMinor: canMoney ? acc.grossMinor : null,
    returnedMinor: canMoney ? acc.returnedMinor : null,
    netMinor: canMoney ? net : null,
    taxMinor: canMoney ? acc.taxMinor : null,
    costMinor: canMoney ? acc.costMinor : null,
    marginBp: canMoney ? marginBp(net - acc.taxMinor, acc.costMinor) : null,
  };
}

/**
 * Store sales per branch and per product. A return is its own order with
 * negative amounts (services/store.ts), so it is netted: gross is what sold,
 * returned is what came back, tax and cost are net of returns.
 */
function storeByBranch(r: Resolved): { byBranch: Map<string, StoreAcc>; byProduct: Map<string, StoreAcc & { name: string }> } {
  const byBranch = new Map<string, StoreAcc>();
  const byProduct = new Map<string, StoreAcc & { name: string }>();
  for (const w of r.windows) {
    const orderWhere = and(
      eq(schema.posOrders.tenantId, r.ctx.tenantId),
      inArray(schema.posOrders.branchId, w.branchIds),
      ne(schema.posOrders.state, 'voided'),
      gte(schema.posOrders.createdAt, w.from),
      lt(schema.posOrders.createdAt, w.to),
    );
    for (const row of db
      .select({ branchId: schema.posOrders.branchId, kind: schema.posOrders.kind, n: sql<number>`count(*)`, totalMinor: sql<number>`sum(${schema.posOrders.totalMinor})`, taxMinor: sql<number>`sum(${schema.posOrders.taxMinor})` })
      .from(schema.posOrders)
      .where(orderWhere)
      .groupBy(schema.posOrders.branchId, schema.posOrders.kind)
      .all()) {
      let acc = byBranch.get(row.branchId);
      if (!acc) byBranch.set(row.branchId, (acc = emptyStore()));
      if (row.kind === 'return') {
        acc.returns += row.n;
        acc.returnedMinor += -(row.totalMinor ?? 0);
      } else {
        acc.orders += row.n;
        acc.grossMinor += row.totalMinor ?? 0;
      }
      acc.taxMinor += row.taxMinor ?? 0;
    }
    for (const row of db
      .select({
        branchId: schema.posOrders.branchId,
        kind: schema.posOrders.kind,
        productId: schema.posOrderLines.productId,
        name: schema.posOrderLines.name,
        units: sql<number>`sum(${schema.posOrderLines.quantity})`,
        totalMinor: sql<number>`sum(${schema.posOrderLines.totalMinor})`,
        taxMinor: sql<number>`sum(${schema.posOrderLines.taxMinor})`,
        costMinor: sql<number>`sum(${schema.posOrderLines.unitCostMinor} * ${schema.posOrderLines.quantity})`,
      })
      .from(schema.posOrderLines)
      .innerJoin(schema.posOrders, eq(schema.posOrders.id, schema.posOrderLines.orderId))
      // Reach the lines through the period's orders (filtered in the subquery only); see the invoice lines in moneyByBranch.
      .where(and(inArray(schema.posOrderLines.orderId, db.select({ id: schema.posOrders.id }).from(schema.posOrders).where(orderWhere))))
      .groupBy(schema.posOrders.branchId, schema.posOrders.kind, schema.posOrderLines.productId)
      .all()) {
      const isReturn = row.kind === 'return';
      // Return lines may carry positive quantities on a negative order; units and cost go back either way.
      const units = Math.abs(row.units ?? 0);
      const cost = Math.abs(row.costMinor ?? 0);
      const acc = byBranch.get(row.branchId)!;
      acc.units += isReturn ? -units : units;
      acc.costMinor += isReturn ? -cost : cost;
      let product = byProduct.get(row.productId);
      if (!product) byProduct.set(row.productId, (product = { ...emptyStore(), name: row.name }));
      product.units += isReturn ? -units : units;
      product.costMinor += isReturn ? -cost : cost;
      product.taxMinor += isReturn ? -Math.abs(row.taxMinor ?? 0) : (row.taxMinor ?? 0);
      if (isReturn) {
        product.returnedMinor += Math.abs(row.totalMinor ?? 0);
      } else {
        product.grossMinor += row.totalMinor ?? 0;
      }
    }
  }
  return { byBranch, byProduct };
}

export function storeAnalytics(ctx: Ctx, input: AnalyticsInput): AnalyticsStore {
  const r = resolveScope(ctx, input);
  const store = storeByBranch(r);
  const roll = rollUp(r, store.byBranch, emptyStore, addNumbers);
  const money = ['totals.money', 'byProduct.money', 'byChild.money'];
  return {
    meta: metaOf(r, money),
    totals: storeBlock(roll.total, r.canMoney),
    byProduct: [...store.byProduct.entries()]
      .map(([productId, p]) => ({ productId, name: p.name, ...storeBlock(p, r.canMoney) }))
      .sort((a, b) => b.units - a.units || a.name.localeCompare(b.name)),
    byChild: roll.byGroup.map(({ group, value }) => ({ ...group.ref, ...storeBlock(value, r.canMoney) })),
  };
}

/* ——— Overview: the roll-up dashboard ——————————————————————————————— */

const emptyFigures = (): KeyFigures => ({
  billedMinor: 0, collectedMinor: 0, taxMinor: 0, newMembers: 0, renewals: 0, wonBack: 0, churned: 0, visits: 0, leads: 0, leadsWon: 0, overdue90Minor: 0, storeNetMinor: 0,
});

export function overviewAnalytics(ctx: Ctx, input: AnalyticsInput): AnalyticsOverview {
  const r = resolveScope(ctx, input);
  const per = new Map<string, KeyFigures>();
  const of = (id: string) => {
    let f = per.get(id);
    if (!f) per.set(id, (f = emptyFigures()));
    return f;
  };
  let otherCurrencyInvoices = 0;
  if (r.canMoney) {
    const money = moneyByBranch(r);
    otherCurrencyInvoices = money.otherCurrencyInvoices;
    for (const [id, b] of money.billed) {
      of(id).billedMinor! += b.totalMinor;
      of(id).taxMinor! += b.taxMinor;
    }
    for (const [id, c] of money.collected) of(id).collectedMinor! += c.netMinor;
    for (const [id, d] of duesByBranch(r)) of(id).overdue90Minor! += d.buckets.d90_plus.amountMinor;
    for (const [id, s] of storeByBranch(r).byBranch) of(id).storeNetMinor! += s.grossMinor - s.returnedMinor;
  }
  for (const [id, f] of flowByBranch(r, salesIn(r), churnIn(r), false)) {
    of(id).newMembers += f.newMembers;
    of(id).renewals += f.renewals;
    of(id).wonBack += f.wonBack;
    of(id).churned += f.churned;
  }
  for (const [id, n] of visitsByBranch(r, null)) of(id).visits += n;
  for (const [id, f] of leadsByBranch(r).byBranch) {
    of(id).leads += f.leads;
  }
  for (const w of r.windows) {
    for (const row of db
      .select({ branchId: schema.leads.branchId, n: sql<number>`count(distinct ${schema.leads.id})` })
      .from(schema.leadActivities)
      .innerJoin(schema.leads, eq(schema.leads.id, schema.leadActivities.leadId))
      .where(
        and(
          eq(schema.leadActivities.tenantId, ctx.tenantId),
          eq(schema.leadActivities.toStage, 'won'),
          inArray(schema.leads.branchId, w.branchIds),
          gte(schema.leadActivities.at, w.from),
          lt(schema.leadActivities.at, w.to),
        ),
      )
      .groupBy(schema.leads.branchId)
      .all()) {
      of(row.branchId).leadsWon += row.n;
    }
  }
  const roll = rollUp(r, per, emptyFigures, addNumbers);
  const hide = (f: KeyFigures): KeyFigures =>
    r.canMoney ? f : { ...f, billedMinor: null, collectedMinor: null, taxMinor: null, overdue90Minor: null, storeNetMinor: null };
  return {
    meta: metaOf(r, ['figures.billedMinor', 'figures.collectedMinor', 'figures.taxMinor', 'figures.overdue90Minor', 'figures.storeNetMinor'], otherCurrencyInvoices),
    figures: hide(roll.total),
    children: roll.byGroup.map(({ group, value }) => ({ ...group.ref, figures: hide(value) })),
  };
}

/* ——— Scopes for the console's pickers ————————————————————————————— */

export function analyticsScopes(ctx: Ctx): AnalyticsScopes {
  requirePermission(ctx, 'report.view');
  const reachable = new Set(branchScope(ctx, null));
  const all = tenantBranches(ctx.tenantId);
  const regions = liveRegions(ctx.tenantId);
  const live = new Set(regions.map((r) => r.id));
  const mine = all.filter((b) => reachable.has(b.id));
  return {
    regions: regions
      .map((region) => {
        const everyone = all.filter((b) => b.regionId === region.id);
        const visible = mine.filter((b) => b.regionId === region.id);
        return { id: region.id, name: region.name, branchIds: visible.map((b) => b.id), partial: visible.length < everyone.length };
      })
      .filter((region) => region.branchIds.length > 0),
    branches: mine.map((b) => ({ id: b.id, name: b.name, regionId: b.regionId && live.has(b.regionId) ? b.regionId : null, timeZone: b.timeZone })),
  };
}

/** The local day a period should end on for "today" at a branch, for callers that need it. */
export const todayAt = (timeZone: string): string => isoDate(now(), timeZone);
export const ANALYTICS_DAY_MS = DAY;
