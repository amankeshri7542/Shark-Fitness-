import { and, eq, inArray, isNotNull, notInArray, or } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { AppError } from '../lib/errors.js';

/**
 * The links of family plans (S04 round 2), read without any other service so
 * the pause, transfer, plan-change and autopay paths can ask "is this a
 * dependent?" and "does this payer have dependents?" without import cycles.
 * The family itself (add, remove, keep dates in step) is services/family-plans.ts.
 */

type MembershipRow = typeof schema.memberships.$inferSelect;

/** A linked membership that is over: it no longer follows its primary. */
export const ENDED_STATES = ['cancelled', 'expired'];

/** True when this membership is a dependent's, linked to someone else's. */
export function isLinkedMembership(membership: Pick<MembershipRow, 'primaryMembershipId'>): boolean {
  return membership.primaryMembershipId !== null;
}

/** The live linked memberships of a primary: the dependents it covers now. */
export function liveDependentsOf(tenantId: string, primaryMembershipId: string): MembershipRow[] {
  return db
    .select()
    .from(schema.memberships)
    .where(and(
      eq(schema.memberships.tenantId, tenantId),
      eq(schema.memberships.primaryMembershipId, primaryMembershipId),
      notInArray(schema.memberships.state, ENDED_STATES),
    ))
    .orderBy(schema.memberships.createdAt, schema.memberships.id)
    .all();
}

/** The members whose memberships a member's linked memberships follow (their payers). */
export function payersOf(memberId: string): string[] {
  const linked = db
    .select({ primaryMembershipId: schema.memberships.primaryMembershipId })
    .from(schema.memberships)
    .where(and(
      eq(schema.memberships.memberId, memberId),
      isNotNull(schema.memberships.primaryMembershipId),
      notInArray(schema.memberships.state, ENDED_STATES),
    ))
    .all()
    .map((row) => row.primaryMembershipId!)
    .filter((value, index, all) => all.indexOf(value) === index);
  if (linked.length === 0) return [];
  return db
    .select({ memberId: schema.memberships.memberId })
    .from(schema.memberships)
    .where(inArray(schema.memberships.id, linked))
    .all()
    .map((row) => row.memberId);
}

/** Live linked memberships that involve a member, as dependent or as payer; all of them without one. */
export function liveLinkedMemberships(memberId?: string): MembershipRow[] {
  const live = and(isNotNull(schema.memberships.primaryMembershipId), notInArray(schema.memberships.state, ENDED_STATES));
  if (!memberId) return db.select().from(schema.memberships).where(live).all();
  const ownIds = db.select({ id: schema.memberships.id }).from(schema.memberships)
    .where(eq(schema.memberships.memberId, memberId)).all().map((row) => row.id);
  return db
    .select()
    .from(schema.memberships)
    .where(and(
      live,
      ownIds.length > 0
        ? or(eq(schema.memberships.memberId, memberId), inArray(schema.memberships.primaryMembershipId, ownIds))
        : eq(schema.memberships.memberId, memberId),
    ))
    .all();
}

function familyRefusal(message: string, code: string): AppError {
  return new AppError('PRECONDITION_FAILED', message, { details: { code } });
}

/** A dependent's membership follows the payer's: they cannot pause, move or change it themselves. */
export function assertNotDependent(membership: Pick<MembershipRow, 'primaryMembershipId'>, action: string): void {
  if (isLinkedMembership(membership)) {
    throw familyRefusal(
      `This membership is part of a family plan and follows the payer's dates, so it cannot ${action} on its own. The payer's membership can.`,
      'FAMILY_DEPENDENT',
    );
  }
}

/** A payer's plan cannot change hands or terms while family members are linked to it. */
export function assertNoDependents(membership: Pick<MembershipRow, 'id' | 'tenantId'>, action: string): void {
  if (liveDependentsOf(membership.tenantId, membership.id).length > 0) {
    throw familyRefusal(
      `Family members are linked to this membership. Remove them before you ${action}.`,
      'FAMILY_HAS_DEPENDENTS',
    );
  }
}
