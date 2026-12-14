import { and, eq, gte, inArray, lte, or } from 'drizzle-orm';
import type { SettlementReport, SettlementReportQuery, SettlementSettings, SettlementSettingsView } from '@shark/contracts';
import { monthsBetween, settlementEntryFor, settlementMonth, settlementSettingsOf, summariseSettlements } from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchTimeZone } from '../lib/branch-time.js';
import { branchScope, requirePermission, type RequestContext } from '../lib/context.js';
import { invalid, notFound } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { isoDate, now } from '../lib/time.js';

/**
 * Cross-branch settlement ledger (S04 round 2).
 *
 * A visit at a branch other than the member's home branch, admitted under the
 * plan's rules, writes one entry: the home branch owes the visited branch.
 * The rate is the owner's (PRD-v3 §13) and lives in `tenants.policy.settlement`;
 * until the owner saves one the mode is `off` and nothing is written.
 *
 * Entries are append-only. The table carries `settlement_entry_no_update` and
 * `settlement_entry_no_delete` triggers (migration 0029), so a correction is a
 * later entry, never an edit. No money moves: this is a report for the owner.
 */

const POLICY_KEY = 'settlement';
/** The longest range one report reads. */
export const SETTLEMENT_REPORT_MAX_MONTHS = 24;

function tenantRow(tenantId: string): { policy: Record<string, unknown>; currency: string } {
  const tenant = db
    .select({ policy: schema.tenants.policy, currency: schema.tenants.currency })
    .from(schema.tenants)
    .where(eq(schema.tenants.id, tenantId))
    .get();
  if (!tenant) throw notFound('That gym');
  return { policy: (tenant.policy ?? {}) as Record<string, unknown>, currency: tenant.currency };
}

export function settlementSettingsFor(tenantId: string): SettlementSettings {
  return settlementSettingsOf(tenantRow(tenantId).policy);
}

export function settlementSettings(ctx: RequestContext): SettlementSettingsView {
  requirePermission(ctx, 'billing.view');
  const { policy, currency } = tenantRow(ctx.tenantId);
  return { ...settlementSettingsOf(policy), source: policy[POLICY_KEY] ? 'tenant' : 'default', currency };
}

export function updateSettlementSettings(ctx: RequestContext, input: SettlementSettings): SettlementSettingsView {
  requirePermission(ctx, 'settings.manage');
  const { policy } = tenantRow(ctx.tenantId);
  const before = settlementSettingsOf(policy);
  const next: SettlementSettings = { mode: input.mode, perVisitMinor: input.perVisitMinor };
  transact(() => {
    db.update(schema.tenants)
      .set({ policy: { ...policy, [POLICY_KEY]: next } as never, updatedAt: now() })
      .where(eq(schema.tenants.id, ctx.tenantId))
      .run();
    audit(ctx, {
      action: 'tenant.settlement_settings_updated',
      entityType: 'tenant',
      entityId: ctx.tenantId,
      entityLabel: 'Cross-branch settlement',
      before,
      after: { ...next, appliesTo: 'visits from now on' },
    });
  });
  return settlementSettings(ctx);
}

/**
 * Write the ledger entry for one admitted visit, if it settles. Call inside
 * the check-in's own transaction so the visit and its entry commit together.
 * Safe to call twice for one check-in (unique on tenant + check-in).
 */
export function recordSettlementEntry(input: {
  tenantId: string;
  checkInId: string;
  memberId: string;
  homeBranchId: string;
  branchId: string;
  basis: string | null | undefined;
  enteredAt: number;
}): void {
  const settings = settlementSettingsFor(input.tenantId);
  const entry = settlementEntryFor(settings, input);
  if (!entry) return;
  const zone = branchTimeZone(input.tenantId, input.branchId);
  const currency = tenantRow(input.tenantId).currency;
  db.insert(schema.settlementEntries)
    .values({
      id: id('stl'),
      tenantId: input.tenantId,
      checkInId: input.checkInId,
      memberId: input.memberId,
      owingBranchId: entry.owingBranchId,
      owedBranchId: entry.owedBranchId,
      basis: String(input.basis),
      amountMinor: entry.amountMinor,
      currency,
      month: settlementMonth(input.enteredAt, zone),
      visitOn: isoDate(input.enteredAt, zone),
      enteredAt: input.enteredAt,
      createdAt: now(),
    })
    .onConflictDoNothing()
    .run();
}

/**
 * Totals per branch pair per month. An owner or accountant (every branch in
 * scope) sees every pair; a branch manager sees the pairs that involve one of
 * their branches, from either side.
 */
export function settlementReport(ctx: RequestContext, query: SettlementReportQuery): SettlementReport {
  requirePermission(ctx, 'billing.view');
  requirePermission(ctx, 'report.view');
  const months = monthsBetween(query.fromMonth, query.toMonth);
  if (months.length === 0) throw invalid('fromMonth must not be after toMonth.');
  if (months.length > SETTLEMENT_REPORT_MAX_MONTHS) {
    throw invalid(`A settlement report covers at most ${SETTLEMENT_REPORT_MAX_MONTHS} months.`);
  }
  const scope = branchScope(ctx, query.branchId ?? null);
  const { policy, currency } = tenantRow(ctx.tenantId);

  const entries = db
    .select({
      month: schema.settlementEntries.month,
      owingBranchId: schema.settlementEntries.owingBranchId,
      owedBranchId: schema.settlementEntries.owedBranchId,
      amountMinor: schema.settlementEntries.amountMinor,
    })
    .from(schema.settlementEntries)
    .where(
      and(
        eq(schema.settlementEntries.tenantId, ctx.tenantId),
        gte(schema.settlementEntries.month, query.fromMonth),
        lte(schema.settlementEntries.month, query.toMonth),
        or(inArray(schema.settlementEntries.owingBranchId, scope), inArray(schema.settlementEntries.owedBranchId, scope)),
      ),
    )
    .all();

  const summary = summariseSettlements(entries);
  const names = new Map(
    db
      .select({ id: schema.branches.id, name: schema.branches.name })
      .from(schema.branches)
      .where(eq(schema.branches.tenantId, ctx.tenantId))
      .all()
      .map((row) => [row.id, row.name]),
  );
  const named = <T extends { owingBranchId: string; owedBranchId: string }>(row: T) => ({
    ...row,
    owingBranchName: names.get(row.owingBranchId) ?? row.owingBranchId,
    owedBranchName: names.get(row.owedBranchId) ?? row.owedBranchId,
  });
  const byNames = (a: { owingBranchName: string; owedBranchName: string }, b: { owingBranchName: string; owedBranchName: string }) =>
    a.owingBranchName.localeCompare(b.owingBranchName) || a.owedBranchName.localeCompare(b.owedBranchName);

  return {
    currency,
    fromMonth: query.fromMonth,
    toMonth: query.toMonth,
    settings: settlementSettingsOf(policy),
    rows: summary.byMonth.map(named).sort((a, b) => a.month.localeCompare(b.month) || byNames(a, b)),
    pairs: summary.byPair.map(named).sort(byNames),
    total: summary.total,
  };
}
