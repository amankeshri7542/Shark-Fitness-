import { and, eq, gte, lt } from 'drizzle-orm';
import type { AccessRules } from '@shark/contracts';
import {
  countsAsVisitElsewhere,
  localPeriod,
  networkRulesOf,
  type NetworkMember,
  type NetworkRules,
} from '@shark/domain';
import { db, schema } from '../db/client.js';
import { branchTimeZone } from '../lib/branch-time.js';

/**
 * The facts the door decision needs about a plan's network rules (S04), read
 * once for the door reader (services/access.ts) and the desk
 * (services/attendance.ts) alike, so the two can never count differently.
 *
 * A *visit* is a check-in row with decision `granted`, overrides included: an
 * entry reception let in for a reason is still an entry. A refusal writes a
 * row with its denial code and is never a visit, so a member refused for
 * having used their visits does not use another one by being refused.
 *
 * Periods are read in the member's **home branch** zone. The allowance is the
 * member's, so a member of an IST branch visiting a branch in another zone
 * sees one calendar month, not one that shifts with the door they stand at.
 */
export interface NetworkFacts {
  member: NetworkMember;
  rules: NetworkRules;
  visitsElsewhereUsed: number;
  weeklyVisits: { limit: number | null; used: number };
}

export function networkFacts(
  tenantId: string,
  member: { id: string; homeBranchId: string },
  grantedBranchIds: string[],
  access: AccessRules | null | undefined,
  atMs: number,
  /** S05 offline sync: count only visits before this instant (the capture), not the whole period. */
  opts: { until?: number } = {},
): NetworkFacts {
  const rules = networkRulesOf(access);
  const networkMember: NetworkMember = { homeBranchId: member.homeBranchId, grantedBranchIds };
  const zone = branchTimeZone(tenantId, member.homeBranchId);

  const visitsBetween = (fromMs: number, toMs: number) =>
    db
      .select({ branchId: schema.checkIns.branchId })
      .from(schema.checkIns)
      .where(
        and(
          eq(schema.checkIns.tenantId, tenantId),
          eq(schema.checkIns.memberId, member.id),
          eq(schema.checkIns.decision, 'granted'),
          gte(schema.checkIns.enteredAt, fromMs),
          lt(schema.checkIns.enteredAt, opts.until === undefined ? toMs : Math.min(toMs, opts.until)),
        ),
      )
      .all();

  let visitsElsewhereUsed = 0;
  if (rules.visitsElsewhere) {
    const period = localPeriod(atMs, zone, rules.visitsElsewhere.period);
    visitsElsewhereUsed = visitsBetween(period.fromMs, period.toMs).filter((visit) =>
      countsAsVisitElsewhere(networkMember, rules, visit.branchId),
    ).length;
  }

  const limit = access?.visitsPerWeek ?? null;
  let usedThisWeek = 0;
  if (limit !== null) {
    const week = localPeriod(atMs, zone, 'week');
    usedThisWeek = visitsBetween(week.fromMs, week.toMs).length;
  }

  return { member: networkMember, rules, visitsElsewhereUsed, weeklyVisits: { limit, used: usedThisWeek } };
}

/** What a scan or desk result says about the visits elsewhere, when relevant. */
export function networkVisitsSummary(
  facts: NetworkFacts,
  outcome: { granted: boolean; decision: string; basis?: string },
): { used: number; allowed: number; period: 'week' | 'month' } | null {
  const allowance = facts.rules.visitsElsewhere;
  if (!allowance) return null;
  if (outcome.granted && outcome.basis === 'network_visit') {
    return { used: facts.visitsElsewhereUsed + 1, allowed: allowance.visits, period: allowance.period };
  }
  if (!outcome.granted && outcome.decision === 'denied_network_visits_used') {
    return { used: facts.visitsElsewhereUsed, allowed: allowance.visits, period: allowance.period };
  }
  return null;
}
