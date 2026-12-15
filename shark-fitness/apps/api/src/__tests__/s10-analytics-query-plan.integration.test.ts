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
const PERIOD = { from: '2026-01-01', to: '2026-03-31' };

const REPORTS: Array<[string, () => unknown]> = [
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

/** Full scans of growing tables in a statement's plan. Parameters are bound as null: the plan does not depend on them. */
function scansIn(statement: string): string[] {
  const parameters = (statement.match(/\?/g) ?? []).length;
  const plan = sqlite.prepare(`explain query plan ${statement}`).all(...Array.from({ length: parameters }, () => null)) as Array<{ detail: string }>;
  return plan
    .map((row) => row.detail)
    .filter((detail) => {
      const match = /^SCAN (\w+)/.exec(detail);
      return match !== null && GROWING.has(match[1]!) && !/USING (COVERING )?INDEX/.test(detail);
    });
}

afterEach(() => vi.restoreAllMocks());

describe('S10 analytics: index use', () => {
  it('notices a full scan when there is one', () => {
    expect(scansIn('select "id" from "invoices" where "currency" = ?')).toEqual(['SCAN invoices']);
    expect(scansIn('select "id" from "invoices" where "branch_id" = ? and "created_at" >= ?')).toEqual([]);
  });

  it.each(REPORTS)('%s reaches every growing table through an index', (_name, run) => {
    const statements = captured(run);
    expect(statements.length).toBeGreaterThan(0);
    const scans = statements.flatMap((statement) => scansIn(statement).map((scan) => `${scan}  ←  ${statement.slice(0, 160)}`));
    expect(scans).toEqual([]);
  });
});
