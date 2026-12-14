import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import type { LeadStage } from '@shark/contracts';
import { leadSlaBreached as domainLeadSlaBreached, slaHoursOf, type LeadSlaHours } from '@shark/domain';
import { db, schema } from '../db/client.js';
import { branchScope } from '../lib/context.js';
import { invalid, notFound } from '../lib/errors.js';

/**
 * The lead pipeline and its follow-up rule live in `@shark/domain` (crm.ts)
 * since S06, so the console's "Move to…" menu offers exactly the moves this
 * server accepts. Re-exported here for the routes and jobs that used them.
 *
 * `won` is unreachable from the transition table: a lead becomes `won` only
 * by converting it or linking it to a member, in the same transaction.
 */
export { LEAD_STAGE_TRANSITIONS, canTransitionLead } from '@shark/domain';

/** Same-tenant phone/email match, excluding the lead itself. First-touch
 *  attribution is preserved by the caller — this only *detects*, never merges. */
export function findDuplicateLead(
  tenantId: string,
  phoneNormalized: string | null,
  emailNormalized: string | null,
  excludeLeadId?: string,
): { id: string; name: string } | null {
  if (!phoneNormalized && !emailNormalized) return null;
  const matches = [
    phoneNormalized ? eq(schema.leads.phoneNormalized, phoneNormalized) : null,
    emailNormalized ? eq(schema.leads.emailNormalized, emailNormalized) : null,
  ].filter((x): x is NonNullable<typeof x> => x !== null);

  const row = db
    .select({ id: schema.leads.id, name: schema.leads.name })
    .from(schema.leads)
    .where(
      and(
        eq(schema.leads.tenantId, tenantId),
        or(...matches),
        excludeLeadId ? ne(schema.leads.id, excludeLeadId) : undefined,
      ),
    )
    .get();

  return row ?? null;
}

/**
 * Loads a lead scoped to both tenant and branch, and hides branch-scope
 * violations behind the same "not found" response as a genuinely missing
 * lead — a 403 would confirm the record exists in a branch the caller can't
 * see, which is itself a disclosure.
 */
export function loadLeadInScope(
  ctx: { tenantId: string; branchIds: string[] },
  leadId: string,
): typeof schema.leads.$inferSelect {
  const lead = db
    .select()
    .from(schema.leads)
    .where(and(eq(schema.leads.id, leadId), eq(schema.leads.tenantId, ctx.tenantId)))
    .get();
  if (!lead || !branchScope(ctx).includes(lead.branchId)) throw notFound('That lead');
  return lead;
}

/** PF-CRM ownership rules: an owner must be active staff in this tenant, and
 *  assigned to the branch the lead belongs to. */
export function assertValidOwner(tenantId: string, ownerId: string, branchId: string): void {
  const row = db
    .select({ accountState: schema.users.accountState, branchIds: schema.staff.branchIds })
    .from(schema.staff)
    .innerJoin(schema.users, eq(schema.users.id, schema.staff.userId))
    .where(and(eq(schema.staff.id, ownerId), eq(schema.staff.tenantId, tenantId)))
    .get();
  if (!row) throw invalid('That owner does not exist.');
  if (row.accountState !== 'active') throw invalid("That owner's account is not active.");
  if (!row.branchIds.includes(branchId)) throw invalid('That owner is not assigned to this branch.');
}

/** Same-tenant phone/email match against an existing, non-merged member —
 *  used to block a lead conversion from silently creating a duplicate person. */
export function findExistingMember(
  tenantId: string,
  phoneNormalized: string | null,
  emailNormalized: string | null,
): { id: string; name: string } | null {
  if (!phoneNormalized && !emailNormalized) return null;
  const matches = [
    phoneNormalized ? eq(schema.members.phoneNormalized, phoneNormalized) : null,
    emailNormalized ? eq(schema.members.emailNormalized, emailNormalized) : null,
  ].filter((x): x is NonNullable<typeof x> => x !== null);

  const row = db
    .select({
      id: schema.members.id,
      name: sql<string>`${schema.members.firstName} || ' ' || ${schema.members.lastName}`,
    })
    .from(schema.members)
    .where(and(eq(schema.members.tenantId, tenantId), or(...matches), isNull(schema.members.mergedIntoId)))
    .get();

  return row ?? null;
}

/**
 * The gym's follow-up hours per stage (`tenants.policy.crm.slaHoursByStage`,
 * S06). Null until the owner sets any: the shipped rule then applies (an
 * overdue next action, or three days untouched).
 */
export function crmSlaHours(tenantId: string): LeadSlaHours | null {
  const tenant = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get();
  const crm = (tenant?.policy as Record<string, unknown> | undefined)?.crm;
  return slaHoursOf(crm && typeof crm === 'object' ? (crm as Record<string, unknown>).slaHoursByStage : null);
}

/** PF-CRM-006: a lead is breaching SLA if its next action is overdue, or it
 *  has gone untouched past its stage's window (three days unless the gym set
 *  hours for that stage) and is not closed. */
export function leadSlaBreached(
  lead: { stage: LeadStage; nextActionAt: number | null; lastTouchedAt: number | null; createdAt: number },
  nowMs: number,
  slaHoursByStage: LeadSlaHours | null = null,
): boolean {
  return domainLeadSlaBreached(lead, nowMs, slaHoursByStage);
}
