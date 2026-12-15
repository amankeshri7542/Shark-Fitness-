import { and, eq, inArray, sql } from 'drizzle-orm';
import type { AgeingBucketKey, AgeingCell, DuesAgeingReport } from '@shark/contracts';
import { AGEING_BUCKETS, ageingBucket } from '@shark/domain';
import { db, schema } from '../db/client.js';
import { branchScope, requirePermission, type RequestContext } from '../lib/context.js';
import { isoDate, now } from '../lib/time.js';

/**
 * Dues ageing (S04, PRD-v3 §5 "dues"): every unpaid invoice, by how many days
 * it is past its due date, per branch and in total.
 *
 * "Today" is each branch's own local date (its timezone), so an invoice due
 * yesterday in Bengaluru is one day overdue there even while the server's UTC
 * clock still reads yesterday. Unpaid is what the rest of Billing calls
 * outstanding: not voided, total above paid; the amount is the balance left.
 *
 * Scoped like every billing read: `billing.view`, and only the branches in the
 * caller's scope, so a branch manager sees their branches and nothing else.
 */

const emptyCell = (): AgeingCell => ({ count: 0, amountMinor: 0 });
const emptyBuckets = (): Record<AgeingBucketKey, AgeingCell> =>
  Object.fromEntries(AGEING_BUCKETS.map((bucket) => [bucket.key, emptyCell()])) as Record<AgeingBucketKey, AgeingCell>;

export interface BranchAgeing {
  branchId: string;
  branchName: string;
  asOf: string;
  archived: boolean;
  buckets: Record<AgeingBucketKey, AgeingCell>;
  total: AgeingCell;
}

/**
 * The ageing of every unpaid invoice at these branches, per branch and in
 * total, each judged against its own branch's local date. No permission check:
 * callers decide who may see it (Billing → `billing.view`, Reports →
 * `report.financial`, S10).
 */
export function ageingByBranch(tenantId: string, scope: string[], atMs = now()): { byBranch: Map<string, BranchAgeing>; grand: { buckets: Record<AgeingBucketKey, AgeingCell>; total: AgeingCell } } {
  const branches = scope.length
    ? db
        .select({ id: schema.branches.id, name: schema.branches.name, timezone: schema.branches.timezone, state: schema.branches.state })
        .from(schema.branches)
        .where(and(eq(schema.branches.tenantId, tenantId), inArray(schema.branches.id, scope)))
        .all()
    : [];

  const unpaid = scope.length
    ? db
        .select({
          branchId: schema.invoices.branchId,
          dueOn: schema.invoices.dueOn,
          balanceMinor: sql<number>`${schema.invoices.totalMinor} - ${schema.invoices.paidMinor}`,
        })
        .from(schema.invoices)
        .where(
          and(
            eq(schema.invoices.tenantId, tenantId),
            inArray(schema.invoices.branchId, scope),
            sql`${schema.invoices.voided} = 0 and ${schema.invoices.totalMinor} > ${schema.invoices.paidMinor}`,
          ),
        )
        .all()
    : [];

  const byBranch = new Map<string, BranchAgeing>(
    branches.map((branch) => [
      branch.id,
      {
        branchId: branch.id,
        branchName: branch.name,
        asOf: isoDate(atMs, branch.timezone),
        archived: branch.state === 'archived',
        buckets: emptyBuckets(),
        total: emptyCell(),
      },
    ]),
  );
  const grand = { buckets: emptyBuckets(), total: emptyCell() };

  for (const invoice of unpaid) {
    const row = byBranch.get(invoice.branchId);
    if (!row) continue;
    const key = ageingBucket(invoice.dueOn, row.asOf);
    const amount = Number(invoice.balanceMinor);
    for (const cell of [row.buckets[key], row.total, grand.buckets[key], grand.total]) {
      cell.count += 1;
      cell.amountMinor += amount;
    }
  }
  return { byBranch, grand };
}

export function duesAgeing(ctx: RequestContext, requestedBranchId?: string | null): DuesAgeingReport {
  requirePermission(ctx, 'billing.view');
  const scope = branchScope(ctx, requestedBranchId);
  const tenant = db.select({ currency: schema.tenants.currency }).from(schema.tenants).where(eq(schema.tenants.id, ctx.tenantId)).get();
  const { byBranch, grand } = ageingByBranch(ctx.tenantId, scope);

  return {
    currency: tenant?.currency ?? 'INR',
    buckets: AGEING_BUCKETS.map((bucket) => ({ key: bucket.key, fromDays: bucket.fromDays, toDays: bucket.toDays })),
    // An archived branch is listed only while it still has money owed to it.
    branches: [...byBranch.values()]
      .filter((row) => !row.archived || row.total.count > 0)
      .sort((a, b) => a.branchName.localeCompare(b.branchName))
      .map(({ archived: _archived, ...row }) => row),
    total: grand,
  };
}
