import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { channels, type BranchState } from '@shark/contracts';
import { branchTrades, decideAccess, type AccessOutcome } from '@shark/domain';
import { db, schema } from '../db/client.js';
import { openWindow, policyValue } from '../lib/policy.js';
import type { RequestContext } from '../lib/context.js';
import { audit } from '../lib/audit.js';
import { emit } from '../lib/events.js';
import { id } from '../lib/ids.js';
import { HOUR, localMinutes, now } from '../lib/time.js';
import { emitIntegrationEvent } from './integration-events.js';
import { networkFacts, networkVisitsSummary, type NetworkFacts } from './access-network.js';
import { reconcileMembershipDates } from './membership-dates.js';
import { recordSettlementEntry } from './settlement.js';

/* ============================================================================
   The member access decision for entry paths that are not a signed pass
   (S05): a device punch, a guest's host, and the allowed list a device sync
   pushes. It gathers the same facts the door scan gathers (services/access.ts
   `decideScan`) and hands them to the same domain rule, `decideAccess`, with
   the S04 network rules and weekly caps. Only what has no meaning without a
   pass (a burnt rotation window) is left out.

   The door scan and the desk's manual check-in still gather their own facts
   (KNOWN-ISSUES K-50): both files were being changed in parallel for the
   offline queue this round, and folding them onto this module is a refactor
   for a quiet week, not a hurried one.
   ========================================================================= */

type Member = typeof schema.members.$inferSelect;
type Branch = typeof schema.branches.$inferSelect;
type Membership = typeof schema.memberships.$inferSelect;

/**
 * - `entry`: a member arriving now (a device punch). Every rule applies.
 * - `host`: a member bringing a guest. Every rule but anti-passback and the
 *   room's capacity, which the guest's own checks cover.
 * - `eligibility`: whether a member belongs on a device's allowed list at all.
 *   What changes by the minute (hours, plan time window, capacity,
 *   anti-passback, weekly and network visit counts, a branch closed for the
 *   day) is left to the punch, which is judged in `entry` mode.
 */
export type JudgeMode = 'entry' | 'host' | 'eligibility';

export interface MemberJudgement {
  outcome: AccessOutcome;
  membership: Membership | null;
  network: NetworkFacts;
  /** Granted visits open at the branch now. */
  inside: number;
  /** The member's own open visit, at any branch. */
  openSession: typeof schema.checkIns.$inferSelect | null;
}

function openNow(atMs: number) {
  return and(isNull(schema.checkIns.exitedAt), gt(schema.checkIns.enteredAt, atMs - 6 * HOUR));
}

export function currentMembership(tenantId: string, memberId: string): Membership | null {
  return (
    db
      .select()
      .from(schema.memberships)
      .where(
        and(
          eq(schema.memberships.tenantId, tenantId),
          eq(schema.memberships.memberId, memberId),
          sql`${schema.memberships.state} != 'cancelled'`,
        ),
      )
      .orderBy(desc(schema.memberships.createdAt))
      .get() ?? null
  );
}

/** Granted visits open at a branch now (members and guests alike). */
export function insideNow(tenantId: string, branchId: string, atMs = now()): number {
  return (
    db
      .select({ n: sql<number>`count(*)` })
      .from(schema.checkIns)
      .where(
        and(
          eq(schema.checkIns.tenantId, tenantId),
          eq(schema.checkIns.branchId, branchId),
          eq(schema.checkIns.decision, 'granted'),
          openNow(atMs),
        ),
      )
      .get()?.n ?? 0
  );
}

export function judgeMember(input: { tenantId: string; member: Member; branch: Branch; atMs: number; mode: JudgeMode }): MemberJudgement {
  const { tenantId, member, branch, atMs, mode } = input;
  const extraBranches = db
    .select({ branchId: schema.memberBranches.branchId })
    .from(schema.memberBranches)
    .where(eq(schema.memberBranches.memberId, member.id))
    .all()
    .map((row) => row.branchId);
  const permittedBranchIds = [...new Set([member.homeBranchId, ...extraBranches])];

  reconcileMembershipDates(member.id);
  const membership = currentMembership(tenantId, member.id);

  const outstanding =
    db
      .select({ total: sql<number>`coalesce(sum(${schema.invoices.totalMinor} - ${schema.invoices.paidMinor}), 0)` })
      .from(schema.invoices)
      .where(
        and(
          eq(schema.invoices.tenantId, tenantId),
          eq(schema.invoices.memberId, member.id),
          sql`${schema.invoices.voided} = 0 and ${schema.invoices.totalMinor} > ${schema.invoices.paidMinor}`,
        ),
      )
      .get()?.total ?? 0;

  const openSession =
    db
      .select()
      .from(schema.checkIns)
      .where(
        and(
          eq(schema.checkIns.tenantId, tenantId),
          eq(schema.checkIns.memberId, member.id),
          eq(schema.checkIns.decision, 'granted'),
          openNow(now()),
        ),
      )
      .get() ?? null;

  const inside = insideNow(tenantId, branch.id);

  const lastCheckIn = db
    .select({ enteredAt: schema.checkIns.enteredAt })
    .from(schema.checkIns)
    .where(and(eq(schema.checkIns.tenantId, tenantId), eq(schema.checkIns.memberId, member.id), eq(schema.checkIns.decision, 'granted')))
    .orderBy(desc(schema.checkIns.enteredAt))
    .get();

  const network = networkFacts(tenantId, member, extraBranches, membership?.productSnapshot.access, atMs);
  const hours = openWindow(branch, atMs);
  const graceAllowsEntry = Boolean(policyValue(tenantId, branch.id, 'graceAllowsEntry', false));
  const antiPassbackSeconds = Number(policyValue(tenantId, branch.id, 'antiPassbackSeconds', 90));
  const access = membership?.productSnapshot.access;

  const timeless = mode === 'eligibility';
  const outcome = decideAccess({
    membershipState: (membership?.state ?? 'expired') as 'active',
    permittedBranchIds,
    branchId: branch.id,
    branchTrading: timeless ? true : branchTrades(branch.state as BranchState),
    // Eligibility asks "is this member on the list", not "may they enter this
    // minute": a whole-day window that every plan window fits inside.
    nowMinutes: timeless ? (access?.windowStartMin ?? 0) : localMinutes(atMs, branch.timezone),
    opensMinutes: timeless ? 0 : hours.openMinutes,
    closesMinutes: timeless ? 1440 : hours.closeMinutes,
    windowStartMin: timeless ? null : (access?.windowStartMin ?? null),
    windowEndMin: timeless ? null : (access?.windowEndMin ?? null),
    outstandingMinor: outstanding,
    graceAllowsEntry,
    occupancy: mode === 'entry' ? inside : 0,
    capacity: mode === 'entry' ? branch.capacity : 1,
    tokenValid: true,
    tokenReplayed: false,
    secondsSinceLastCheckIn: mode === 'entry' && lastCheckIn ? Math.round((atMs - lastCheckIn.enteredAt) / 1000) : null,
    antiPassbackSeconds,
    alreadyInside: Boolean(openSession),
    network: {
      member: network.member,
      rules: network.rules,
      visitsElsewhereUsed: timeless ? 0 : network.visitsElsewhereUsed,
    },
    ...(timeless ? {} : { weeklyVisits: network.weeklyVisits }),
  });

  return { outcome, membership, network, inside, openSession };
}

/**
 * Records a member's entry or refusal the way the door scan does: one
 * `check_ins` row (granted or the refusal code), the visit number and last
 * visit, the S04 settlement entry for a visit elsewhere, the audit row and
 * the realtime and integration events. Call inside the caller's transaction.
 */
export function recordMemberEntry(input: {
  ctx: RequestContext;
  member: Member;
  branch: Branch;
  judgement: MemberJudgement;
  atMs: number;
  method: 'device';
  /** Extra audit fields (which device, which punch). */
  auditAfter: Record<string, unknown>;
}): { checkInId: string; visitNumber: number | null } {
  const { ctx, member, branch, judgement, atMs, method } = input;
  const { outcome } = judgement;
  const tenantId = ctx.tenantId;
  const checkInId = id('chk');
  let visitNumber: number | null = null;

  if (outcome.granted) {
    const visits = db
      .select({ n: sql<number>`count(*)` })
      .from(schema.checkIns)
      .where(and(eq(schema.checkIns.tenantId, tenantId), eq(schema.checkIns.memberId, member.id), eq(schema.checkIns.decision, 'granted')))
      .get();
    visitNumber = (visits?.n ?? 0) + 1;
    db.update(schema.members)
      .set({ lastVisitAt: atMs })
      .where(and(eq(schema.members.id, member.id), sql`coalesce(${schema.members.lastVisitAt}, 0) < ${atMs}`))
      .run();
  }

  db.insert(schema.checkIns)
    .values({
      id: checkInId,
      tenantId,
      branchId: branch.id,
      memberId: member.id,
      method,
      decision: outcome.decision,
      enteredAt: atMs,
      exitedAt: null,
      autoClosed: false,
      overrideById: null,
      overrideByName: null,
      overrideReason: null,
      visitNumber,
    })
    .run();

  if (outcome.granted) {
    recordSettlementEntry({
      tenantId,
      checkInId,
      memberId: member.id,
      homeBranchId: member.homeBranchId,
      branchId: branch.id,
      basis: outcome.basis ?? null,
      enteredAt: atMs,
    });
  }

  audit(ctx, {
    action: outcome.granted ? 'attendance.checked_in' : 'attendance.denied',
    entityType: 'member',
    entityId: member.id,
    entityLabel: member.memberNo,
    reason: outcome.granted ? null : outcome.decision,
    branchId: branch.id,
    after: {
      decision: outcome.decision,
      basis: outcome.granted ? (outcome.basis ?? null) : null,
      networkVisits: networkVisitsSummary(judgement.network, outcome),
      method,
      ...input.auditAfter,
    },
  });

  emit({
    tenantId,
    branchId: branch.id,
    channel: channels.branch(branch.id),
    topic: outcome.granted ? 'attendance.checked_in' : 'attendance.denied',
    payload: { memberId: member.id, memberNo: member.memberNo, decision: outcome.decision, checkInId, source: method },
  });
  if (outcome.granted) {
    emitIntegrationEvent({ tenantId, branchId: branch.id, type: 'attendance.checked_in', data: { checkInId, memberId: member.id, branchId: branch.id, method } });
    emit({
      tenantId,
      branchId: branch.id,
      channel: channels.member(member.id),
      topic: 'attendance.checked_in',
      payload: { checkInId, branchName: branch.name },
    });
  }

  return { checkInId, visitNumber };
}
