import { afterEach, describe, expect, it, vi } from 'vitest';
import { sqlite } from '../db/client.js';
import { withTenant } from '../db/tenant-scope.js';
import type { RequestContext } from '../lib/context.js';
import {
  cohortAnalytics,
  duesAnalytics,
  leadsAnalytics,
  memberListAnalytics,
  membersAnalytics,
  overviewAnalytics,
  peakHoursAnalytics,
  revenueAnalytics,
  staffAnalytics,
  storeAnalytics,
  utilisationAnalytics,
} from '../services/analytics.js';

/* ============================================================================
   S10 analytics: every query a report runs reaches its big tables through an
   index. This is the cheap, automated half of the performance work (the
   timings at 50 000 members are in docs/PERFORMANCE-BASELINE.md and are not
   asserted, because a wall clock in CI is noise).

   Each report is run once as the owner while every statement it prepares is
   captured; each statement is then explained, and a full scan of a table
   that grows with the gym fails the test. Without ANALYZE, SQLite chooses a
   plan from the schema alone, so the plan here is the plan at any size.

   A full scan in disguise fails it too: `SEARCH t USING INDEX i (tenant_id=?)`
   reads every row the gym has ever had, through an index. The tenant scope
   adds `tenant_id = ?` to every statement, and without statistics SQLite
   takes that one equality as selective, so an index that does not lead with
   tenant_id loses to any that does. The 50 000-member timing found reads
   that took 20 seconds this way while this test passed (S10 PHASE-NOTES).

   Every report is explained at two scopes, the whole gym and one branch,
   because `branch_id in (?)` with one value is an equality to SQLite and can
   change the plan. At one branch, a join that repeated the period filter on
   both sides of `x in (select id ...)` drove from the outer table and walked
   the subquery's id list once per outer row: a branch's year took minutes at
   50 000 members. An id-list subquery placed inside a range loop over a
   growing table fails the test too.
   ========================================================================= */

/** Tables that grow with members, visits and money. A SCAN of one is a regression. */
const GROWING = new Set([
  'members', 'memberships', 'membership_events', 'invoices', 'invoice_lines', 'payments', 'refunds', 'credit_notes',
  'check_ins', 'leads', 'lead_activities', 'class_sessions', 'bookings', 'appointments', 'pos_orders', 'pos_order_lines',
]);

const CTX = {
  requestId: 'req_plan', sessionId: 'ses_plan', authMethod: 'cookie', tenantId: 'ten_shark', userId: 'usr_plan', memberId: null, staffId: null,
  role: 'owner', name: 'Plan', branchIds: ['br_kor', 'br_ind', 'br_hsr'], activeBranchId: null, permissions: [], impersonatorId: null,
} as unknown as RequestContext;
const GYM = { from: '2026-01-01', to: '2026-03-31' };
const ONE_BRANCH = { ...GYM, branchId: 'br_hsr' };

const REPORTS: Array<[string, () => unknown]> = [GYM, ONE_BRANCH].flatMap((PERIOD) => {
  const scope = 'branchId' in PERIOD ? 'one branch' : 'whole gym';
  const reports: Array<[string, () => unknown]> = [
    ['overview', () => overviewAnalytics(CTX, PERIOD)],
    ['revenue', () => revenueAnalytics(CTX, PERIOD)],
    ['members', () => membersAnalytics(CTX, PERIOD)],
    ['members list', () => memberListAnalytics(CTX, { ...PERIOD, kind: 'churned' })],
    ['cohorts', () => cohortAnalytics(CTX, PERIOD)],
    ['peak hours', () => peakHoursAnalytics(CTX, PERIOD)],
    ['utilisation', () => utilisationAnalytics(CTX, PERIOD)],
    ['leads', () => leadsAnalytics(CTX, PERIOD)],
    ['staff', () => staffAnalytics(CTX, PERIOD)],
    ['dues', () => duesAnalytics(CTX, PERIOD)],
    ['store', () => storeAnalytics(CTX, PERIOD)],
  ];
  return reports.map(([name, run]): [string, () => unknown] => [`${name} (${scope})`, run]);
});

function captured(run: () => unknown): string[] {
  const statements = new Set<string>();
  const original = sqlite.prepare.bind(sqlite);
  const spy = vi.spyOn(sqlite, 'prepare').mockImplementation(((source: string) => {
    statements.add(source);
    return original(source);
  }) as typeof sqlite.prepare);
  try {
    withTenant('ten_shark', run);
  } finally {
    spy.mockRestore();
  }
  return [...statements].filter((statement) => /^\s*select/i.test(statement));
}

/**
 * Reads that must visit every row of the gym, each with why, matched on the
 * statement. Coverage on a day ("active members on the first and last day")
 * has no selective column: a term covers the day when it started before it
 * and ends after it, so it reads every term once, from a covering index
 * (memberships_tenant_member_idx), never from the table.
 */
const WHOLE_GYM_READS: Array<[RegExp, string]> = [
  [/count\(distinct "memberships"\."member_id"\)[\s\S]*"started_on" <= /, 'COVERING INDEX memberships_tenant_member_idx'],
];

/** Full scans of growing tables in a statement's plan. Parameters are bound as null: the plan does not depend on them. */
function scansIn(statement: string): string[] {
  const parameters = (statement.match(/\?/g) ?? []).length;
  const plan = sqlite.prepare(`explain query plan ${statement}`).all(...Array.from({ length: parameters }, () => null)) as Array<{ parent: number; detail: string }>;
  const allowed = WHOLE_GYM_READS.find(([shape]) => shape.test(statement))?.[1];
  // An id list feeds the loop it drives (the outer loop, keyed `x=?` by the list). When the outer loop is
  // instead a range over a growing table (a period), the list is listed after it and is walked once per row.
  const firstLoop = plan.findIndex((row) => row.parent === 0 && GROWING.has(/^(?:SCAN|SEARCH) (\w+)/.exec(row.detail)?.[1] ?? ''));
  const rangeOuter = firstLoop !== -1 && /[<>]\?\)$/.test(plan[firstLoop]!.detail);
  const nestedLists = plan
    .filter((row, index) => row.parent === 0 && /^(?:REUSE )?LIST SUBQUERY/.test(row.detail) && rangeOuter && index > firstLoop)
    .map((row) => `${row.detail} inside ${plan[firstLoop]!.detail}`);
  return nestedLists.concat(plan
    .map((row) => row.detail)
    .filter((detail) => {
      const scan = /^SCAN (\w+)/.exec(detail);
      if (scan !== null) return GROWING.has(scan[1]!) && !/USING (COVERING )?INDEX/.test(detail);
      const tenantOnly = /^SEARCH (\w+) USING (?:COVERING )?INDEX \w+ \(tenant_id=\?\)$/.exec(detail);
      return tenantOnly !== null && GROWING.has(tenantOnly[1]!) && !(allowed && detail.includes(allowed));
    }));
}

afterEach(() => vi.restoreAllMocks());

describe('S10 analytics: index use', () => {
  it('notices a full scan when there is one', () => {
    expect(scansIn('select "id" from "invoices" where "currency" = ?')).toEqual(['SCAN invoices']);
    expect(scansIn('select "id" from "check_ins" where "branch_id" = ? and "entered_at" >= ?')).toEqual([]);
    const tenantOnly = scansIn('select "id" from "invoices" where "tenant_id" = ? and "currency" = ?');
    expect(tenantOnly).toHaveLength(1);
    expect(tenantOnly[0]).toMatch(/^SEARCH invoices USING (COVERING )?INDEX \w+ \(tenant_id=\?\)$/);
    expect(scansIn('select "id" from "invoices" where "tenant_id" = ? and "branch_id" = ? and "created_at" >= ?')).toEqual([]);
    // The one-branch shape that walked the id list once per invoice, and the shape that replaced it.
    const period = '"tenant_id" = ? and "branch_id" in (?) and "created_at" >= ? and "created_at" < ?';
    const nested = scansIn(
      `select "invoice_lines"."id" from "invoice_lines" inner join "invoices" on "invoices"."id" = "invoice_lines"."invoice_id" where "invoice_lines"."tenant_id" = ? and ${period.replaceAll('"tenant_id"', '"invoices"."tenant_id"').replaceAll('"branch_id"', '"invoices"."branch_id"').replaceAll('"created_at"', '"invoices"."created_at"')} and "invoice_lines"."invoice_id" in (select "id" from "invoices" where ${period})`,
    );
    expect(nested).toHaveLength(1);
    expect(nested[0]).toMatch(/^LIST SUBQUERY \d+ inside SEARCH invoices /);
    expect(scansIn(
      `select "invoice_lines"."id" from "invoice_lines" inner join "invoices" on "invoices"."id" = "invoice_lines"."invoice_id" where "invoice_lines"."tenant_id" = ? and "invoices"."tenant_id" = ? and "invoice_lines"."invoice_id" in (select "id" from "invoices" where ${period})`,
    )).toEqual([]);
  });

  it.each(REPORTS)('%s reaches every growing table through an index', (_name, run) => {
    const statements = captured(run);
    expect(statements.length).toBeGreaterThan(0);
    const scans = statements.flatMap((statement) => scansIn(statement).map((scan) => `${scan}  ←  ${statement.slice(0, 160)}`));
    expect(scans).toEqual([]);
  });
});
