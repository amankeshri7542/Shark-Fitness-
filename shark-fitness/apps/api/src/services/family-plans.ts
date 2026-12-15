import { and, eq, inArray, notInArray } from 'drizzle-orm';
import { channels, type FamilyView, type Product } from '@shark/contracts';
import {
  checkAddDependent,
  familyDay,
  familyRulesOf,
  familySeats,
  linkedTermDrift,
  linkedTermFor,
  removalTermFor,
  NO_FAMILY,
} from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchTimeZone } from '../lib/branch-time.js';
import type { RequestContext } from '../lib/context.js';
import { notFound } from '../lib/errors.js';
import { emit } from '../lib/events.js';
import { id } from '../lib/ids.js';
import { now } from '../lib/time.js';
import { ENDED_STATES, isLinkedMembership, liveDependentsOf, liveLinkedMemberships } from './family-links.js';
import { actorOf, currentMembership, refusal } from './membership-pauses.js';

/**
 * Family and couple plans (S04 round 2, PRD-v3 §5 "family/couple plans:
 * shared billing, separate passes"). The rules are in @shark/domain
 * `family.ts`; this is the database side.
 *
 * - The payer's membership is the **primary**. Staff (`membership.manage`)
 *   link an existing member of the same gym to it; the member gets a **linked
 *   membership** (`memberships.primary_membership_id`) with its own pass and
 *   the primary's dates, at no charge.
 * - A linked membership's state and dates are **copied from the primary**,
 *   never derived on their own: `syncFamilyMemberships` runs from date
 *   reconciliation, which every door scan, desk check-in and member read
 *   already runs. A pause, extension, grace, expiry or cancellation of the
 *   primary therefore reaches every dependent, and door access follows.
 * - A dependent cannot pause, transfer or change plan (`FAMILY_DEPENDENT`);
 *   a payer with dependents cannot give the membership away or change plan
 *   (`FAMILY_HAS_DEPENDENTS`) until they are removed.
 * - Removing a dependent ends their linked membership that day, no refund.
 * - A renewal is a new term: dependents are not carried onto it and are linked
 *   again if the new term's plan allows (PHASE-NOTES "not done").
 */

type MemberRow = typeof schema.members.$inferSelect;
type MembershipRow = typeof schema.memberships.$inferSelect;

function personOf(member: Pick<MemberRow, 'id' | 'memberNo' | 'firstName' | 'lastName'>) {
  return { memberId: member.id, memberNo: member.memberNo, name: `${member.firstName} ${member.lastName}`.trim() };
}

function memberById(tenantId: string, memberId: string): MemberRow | undefined {
  return db.select().from(schema.members)
    .where(and(eq(schema.members.tenantId, tenantId), eq(schema.members.id, memberId))).get();
}

function membershipById(tenantId: string, membershipId: string): MembershipRow | undefined {
  return db.select().from(schema.memberships)
    .where(and(eq(schema.memberships.tenantId, tenantId), eq(schema.memberships.id, membershipId))).get();
}

function payerToday(payer: MemberRow): string {
  return familyDay(now(), branchTimeZone(payer.tenantId, payer.homeBranchId));
}

function event(ctx: RequestContext, membership: MembershipRow, from: string, to: string, reason: string, source: string): void {
  db.insert(schema.membershipEvents)
    .values({
      id: id('mev'), tenantId: membership.tenantId, membershipId: membership.id, fromState: from, toState: to,
      reason, ...actorOf(ctx), source, effectiveAt: now(),
    })
    .run();
}

/** The family a member belongs to, from either side. */
export function familyView(member: MemberRow): FamilyView {
  const own = currentMembership(member.tenantId, member.id);
  if (!own) {
    return { role: 'none', membershipId: null, primary: null, rules: NO_FAMILY, seatsUsed: 0, seatsLeft: 0, state: null, startedOn: null, endsOn: null, dependents: [] };
  }
  const primary = isLinkedMembership(own) ? membershipById(member.tenantId, own.primaryMembershipId!) ?? own : own;
  const payer = primary.memberId === member.id ? member : memberById(member.tenantId, primary.memberId) ?? member;
  const rules = familyRulesOf(primary.productSnapshot);
  const linked = liveDependentsOf(member.tenantId, primary.id);
  const people = linked.length
    ? db.select().from(schema.members).where(and(
      eq(schema.members.tenantId, member.tenantId),
      inArray(schema.members.id, linked.map((row) => row.memberId)),
    )).all()
    : [];
  const byId = new Map(people.map((person) => [person.id, person]));
  const role = isLinkedMembership(own) ? 'dependent' : rules.allowed || linked.length > 0 ? 'primary' : 'none';
  return {
    role,
    membershipId: primary.id,
    primary: personOf(payer),
    rules,
    ...familySeats(rules, linked.length),
    state: primary.state,
    startedOn: primary.startedOn,
    endsOn: primary.endsOn,
    dependents: linked.flatMap((row) => {
      const person = byId.get(row.memberId);
      return person ? [{ ...personOf(person), membershipId: row.id, linkedOn: row.startedOn, state: row.state }] : [];
    }),
  };
}

export function addDependent(
  ctx: RequestContext,
  input: { payer: MemberRow; dependent: MemberRow; reason: string },
): { family: FamilyView; linkedMembershipId: string; message: string } {
  const { payer, dependent } = input;
  const linkedMembershipId = id('msh');
  const today = payerToday(payer);

  const primary = transact(() => {
    // Read and write in one transaction: two staff adding the last seat at
    // once cannot both get it (SQLite has one writer).
    const current = currentMembership(ctx.tenantId, payer.id);
    if (!current) throw notFound('A current membership');
    const dependents = liveDependentsOf(ctx.tenantId, current.id);
    const candidateCurrent = db.select({ id: schema.memberships.id }).from(schema.memberships).where(and(
      eq(schema.memberships.tenantId, ctx.tenantId),
      eq(schema.memberships.memberId, dependent.id),
      notInArray(schema.memberships.state, ENDED_STATES),
    )).get();
    const check = checkAddDependent({
      rules: familyRulesOf(current.productSnapshot),
      dependents: dependents.length,
      primaryState: current.state,
      primaryIsLinked: isLinkedMembership(current),
      primaryEndsOn: current.endsOn,
      today,
      sameMember: dependent.id === payer.id,
      candidateHasCurrentMembership: Boolean(candidateCurrent),
    });
    if (!check.ok) throw refusal(check.message, check.code);

    const term = linkedTermFor(current, today);
    const row: MembershipRow = {
      id: linkedMembershipId,
      tenantId: ctx.tenantId,
      memberId: dependent.id,
      productId: current.productId,
      productName: current.productName,
      productSnapshot: current.productSnapshot as Product,
      ...term,
      autoRenew: false,
      // Shared billing: the payer paid for the plan; a dependent's term costs nothing.
      priceMinor: 0,
      currency: current.currency,
      freezeDaysUsed: 0,
      previousMembershipId: null,
      primaryMembershipId: current.id,
      externalSource: null,
      externalId: null,
      version: 1,
      createdAt: now(),
      updatedAt: now(),
    };
    db.insert(schema.memberships).values(row).run();
    db.update(schema.members)
      .set({ lifecycle: term.state === 'frozen' ? 'frozen' : 'active', updatedAt: now() })
      .where(eq(schema.members.id, dependent.id))
      .run();
    const payerName = `${payer.firstName} ${payer.lastName}`.trim();
    const dependentName = `${dependent.firstName} ${dependent.lastName}`.trim();
    event(ctx, row, 'draft', row.state, `Linked to ${payerName}'s family plan: ${input.reason}`, 'staff');
    event(ctx, current, current.state, current.state, `Family member added: ${dependentName}`, 'staff');
    audit(ctx, {
      action: 'membership.family_member_added',
      entityType: 'member',
      entityId: payer.id,
      entityLabel: current.productName,
      reason: input.reason,
      after: {
        primaryMembershipId: current.id,
        dependentMemberId: dependent.id,
        linkedMembershipId: row.id,
        startedOn: row.startedOn,
        endsOn: row.endsOn,
        seatsUsed: dependents.length + 2,
      },
    });
    return current;
  });

  emit({
    tenantId: ctx.tenantId,
    channel: channels.member(dependent.id),
    topic: 'membership.state_changed',
    payload: { membershipId: linkedMembershipId, from: 'draft', to: primary.state },
  });
  return {
    family: familyView(payer),
    linkedMembershipId,
    message: `${dependent.firstName} is on ${payer.firstName}'s plan${primary.endsOn ? ` until ${primary.endsOn}` : ''}.`,
  };
}

export function removeDependent(
  ctx: RequestContext,
  input: { payer: MemberRow; dependentMemberId: string; reason: string },
): { family: FamilyView; message: string } {
  const { payer } = input;
  const today = payerToday(payer);
  const payerMemberships = db.select({ id: schema.memberships.id }).from(schema.memberships)
    .where(and(eq(schema.memberships.tenantId, ctx.tenantId), eq(schema.memberships.memberId, payer.id))).all().map((row) => row.id);
  const linked = payerMemberships.length
    ? db.select().from(schema.memberships).where(and(
      eq(schema.memberships.tenantId, ctx.tenantId),
      eq(schema.memberships.memberId, input.dependentMemberId),
      inArray(schema.memberships.primaryMembershipId, payerMemberships),
      notInArray(schema.memberships.state, ENDED_STATES),
    )).get()
    : undefined;
  if (!linked) throw notFound('That family member');
  const primary = membershipById(ctx.tenantId, linked.primaryMembershipId!)!;
  const dependent = memberById(ctx.tenantId, linked.memberId)!;
  const ending = removalTermFor(linked, today);

  transact(() => {
    db.update(schema.memberships)
      .set({ ...ending, freezeStartedOn: null, freezeEndsOn: null, graceEndsOn: null, updatedAt: now(), version: linked.version + 1 })
      .where(and(eq(schema.memberships.id, linked.id), eq(schema.memberships.version, linked.version)))
      .run();
    const stillCovered = db.select({ id: schema.memberships.id }).from(schema.memberships).where(and(
      eq(schema.memberships.tenantId, ctx.tenantId),
      eq(schema.memberships.memberId, dependent.id),
      notInArray(schema.memberships.state, ENDED_STATES),
    )).get();
    if (!stillCovered) {
      db.update(schema.members).set({ lifecycle: 'former', updatedAt: now() }).where(eq(schema.members.id, dependent.id)).run();
    }
    const name = `${dependent.firstName} ${dependent.lastName}`.trim();
    event(ctx, linked, linked.state, 'cancelled', `Removed from the family plan; no refund: ${input.reason}`, 'staff');
    event(ctx, primary, primary.state, primary.state, `Family member removed: ${name}`, 'staff');
    audit(ctx, {
      action: 'membership.family_member_removed',
      entityType: 'member',
      entityId: payer.id,
      entityLabel: primary.productName,
      reason: input.reason,
      before: { linkedMembershipId: linked.id, dependentMemberId: dependent.id, state: linked.state, endsOn: linked.endsOn },
      after: { state: 'cancelled', endsOn: ending.endsOn, refundMinor: 0 },
    });
  });
  emit({
    tenantId: ctx.tenantId,
    channel: channels.member(dependent.id),
    topic: 'membership.state_changed',
    payload: { membershipId: linked.id, from: linked.state, to: 'cancelled' },
  });
  return { family: familyView(payer), message: `${dependent.firstName} is no longer on this plan. Their access ended today.` };
}

/**
 * Brings every live linked membership in step with its primary: state, end
 * date, pause dates, grace and cancellation. Records a membership event when
 * the state moves. Called by date reconciliation for a member (as payer or
 * dependent) or for everyone.
 */
export function syncFamilyMemberships(memberId?: string): number {
  let changed = 0;
  for (const linked of liveLinkedMemberships(memberId)) {
    const primary = db.select().from(schema.memberships).where(eq(schema.memberships.id, linked.primaryMembershipId!)).get();
    if (!primary) continue;
    const drift = linkedTermDrift(linked, primary);
    if (!drift) continue;
    transact(() => {
      db.update(schema.memberships)
        .set({ ...drift, updatedAt: now(), version: linked.version + 1 })
        .where(and(eq(schema.memberships.id, linked.id), eq(schema.memberships.version, linked.version)))
        .run();
      if (drift.state !== undefined) {
        db.insert(schema.membershipEvents).values({
          id: id('mev'), tenantId: linked.tenantId, membershipId: linked.id, fromState: linked.state, toState: drift.state,
          reason: "Follows the payer's family plan", actorId: null, actorName: 'System', source: 'system', effectiveAt: now(),
        }).run();
        const lifecycle = drift.state === 'frozen' ? 'frozen' : ENDED_STATES.includes(drift.state) ? 'former' : 'active';
        db.update(schema.members).set({ lifecycle, updatedAt: now() }).where(eq(schema.members.id, linked.memberId)).run();
      }
    });
    if (drift.state !== undefined) {
      emit({
        tenantId: linked.tenantId,
        channel: channels.member(linked.memberId),
        topic: 'membership.state_changed',
        payload: { membershipId: linked.id, from: linked.state, to: drift.state },
      });
    }
    changed += 1;
  }
  return changed;
}
