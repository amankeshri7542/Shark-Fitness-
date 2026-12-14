import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { LeadPoolView, LeadStage, MemberOrigin } from '@shark/contracts';
import { OPEN_LEAD_STAGES, isOpenLeadStage, leadSlaDueAt } from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchScope, requirePermission, type RequestContext } from '../lib/context.js';
import { AppError, notFound } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { now } from '../lib/time.js';
import { assertValidOwner, crmSlaHours, loadLeadInScope } from './leads.js';
import { loadMemberInScope } from './members.js';
import { markReferralConverted } from './referrals.js';

/* ============================================================================
   The lead pipeline's S06 moves: the follow-up pool (claim and assign),
   linking a lead to a member who already exists, and closing a win-back lead
   against the member it was opened for. Each is one transaction with its
   timeline entry and audit row.
   ========================================================================= */

function refuse(code: string, message: string, details: Record<string, unknown> = {}): AppError {
  return new AppError('CONFLICT', message, { details: { code, ...details } });
}

type LeadRow = typeof schema.leads.$inferSelect;
type MemberRow = typeof schema.members.$inferSelect;

function activity(ctx: RequestContext, leadId: string, body: string, stage?: { from: string; to: string }): void {
  db.insert(schema.leadActivities)
    .values({
      id: id('lac'),
      tenantId: ctx.tenantId,
      leadId,
      kind: stage ? 'stage_change' : 'note',
      body,
      actorId: ctx.userId,
      actorName: ctx.name,
      fromStage: stage?.from ?? null,
      toStage: stage?.to ?? null,
      at: now(),
    })
    .run();
}

function staffName(staffId: string): string {
  return (
    db
      .select({ name: schema.users.name })
      .from(schema.staff)
      .innerJoin(schema.users, eq(schema.users.id, schema.staff.userId))
      .where(eq(schema.staff.id, staffId))
      .get()?.name ?? ''
  );
}

/* — Follow-up pool ———————————————————————————————————————————————————— */

/**
 * Open leads nobody owns, in the caller's branches, soonest due first. Due
 * times follow the gym's hours per stage when set, otherwise the shipped
 * rule; `serverNow` lets the console count down without trusting its clock.
 */
export function leadPool(ctx: RequestContext, filters: { branchId?: string | null } = {}): LeadPoolView {
  requirePermission(ctx, 'lead.view');
  const scope = branchScope(ctx, filters.branchId ?? null);
  const at = now();
  const hours = crmSlaHours(ctx.tenantId);
  const rows = db
    .select()
    .from(schema.leads)
    .where(
      and(
        eq(schema.leads.tenantId, ctx.tenantId),
        inArray(schema.leads.branchId, scope),
        inArray(schema.leads.stage, [...OPEN_LEAD_STAGES]),
        isNull(schema.leads.ownerId),
      ),
    )
    .orderBy(asc(schema.leads.createdAt))
    .limit(500)
    .all();
  const branchNames = new Map(
    db
      .select({ id: schema.branches.id, name: schema.branches.name })
      .from(schema.branches)
      .where(eq(schema.branches.tenantId, ctx.tenantId))
      .all()
      .map((b) => [b.id, b.name]),
  );
  const items = rows
    .map((r) => {
      const due = leadSlaDueAt({ stage: r.stage, nextActionAt: r.nextActionAt, lastTouchedAt: r.lastTouchedAt, createdAt: r.createdAt }, hours);
      return {
        id: r.id,
        name: r.name,
        stage: r.stage as LeadStage,
        source: r.source,
        campaign: r.campaign,
        branchId: r.branchId,
        branchName: branchNames.get(r.branchId) ?? '',
        nextActionLabel: r.nextActionLabel,
        createdAt: new Date(r.createdAt).toISOString(),
        dueMs: due,
        dueAt: due === null ? null : new Date(due).toISOString(),
        overdue: due !== null && due < at,
      };
    })
    .sort((a, b) => (a.dueMs ?? Number.MAX_SAFE_INTEGER) - (b.dueMs ?? Number.MAX_SAFE_INTEGER))
    .map(({ dueMs: _dueMs, ...rest }) => rest);
  return {
    serverNow: new Date(at).toISOString(),
    items,
    total: items.length,
    canAssign: ctx.permissions.includes('lead.assign'),
  };
}

/**
 * The caller takes an unowned open lead. Race-safe: the write is conditional
 * on the lead still having no owner, so of two people pressing Claim at once
 * exactly one wins and the other gets 409 `LEAD_ALREADY_CLAIMED`.
 */
export function claimLead(ctx: RequestContext, leadId: string): { leadId: string; ownerId: string } {
  requirePermission(ctx, 'lead.manage');
  const lead = loadLeadInScope(ctx, leadId);
  if (!ctx.staffId) {
    throw new AppError('PRECONDITION_FAILED', 'Only a staff account can claim a lead.', { details: { code: 'NOT_STAFF' } });
  }
  if (!isOpenLeadStage(lead.stage)) throw refuse('LEAD_CLOSED', 'This lead is closed, so it cannot be claimed.');
  if (lead.ownerId) {
    throw refuse(
      lead.ownerId === ctx.staffId ? 'LEAD_ALREADY_YOURS' : 'LEAD_ALREADY_CLAIMED',
      lead.ownerId === ctx.staffId ? 'This lead is already yours.' : 'Someone else already has this lead.',
    );
  }
  assertValidOwner(ctx.tenantId, ctx.staffId, lead.branchId);
  const staffId = ctx.staffId;
  transact(() => {
    const at = now();
    const result = db
      .update(schema.leads)
      .set({ ownerId: staffId, updatedAt: at })
      .where(and(eq(schema.leads.id, leadId), eq(schema.leads.tenantId, ctx.tenantId), isNull(schema.leads.ownerId)))
      .run();
    if (result.changes !== 1) throw refuse('LEAD_ALREADY_CLAIMED', 'Someone else claimed this lead a moment ago.');
    activity(ctx, leadId, `${ctx.name} took this lead from the follow-up pool.`);
    audit(ctx, {
      action: 'lead.claimed',
      entityType: 'lead',
      entityId: leadId,
      entityLabel: lead.name,
      branchId: lead.branchId,
      before: { ownerId: null },
      after: { ownerId: staffId },
    });
  });
  return { leadId, ownerId: staffId };
}

/** A manager gives an open lead to a member of staff at its branch (`lead.assign`). */
export function assignLead(ctx: RequestContext, leadId: string, ownerId: string): { leadId: string; ownerId: string } {
  requirePermission(ctx, 'lead.assign');
  const lead = loadLeadInScope(ctx, leadId);
  if (!isOpenLeadStage(lead.stage)) throw refuse('LEAD_CLOSED', 'This lead is closed, so it cannot be assigned.');
  assertValidOwner(ctx.tenantId, ownerId, lead.branchId);
  if (lead.ownerId === ownerId) return { leadId, ownerId };
  transact(() => {
    db.update(schema.leads).set({ ownerId, updatedAt: now() }).where(eq(schema.leads.id, leadId)).run();
    activity(ctx, leadId, `${ctx.name} gave this lead to ${staffName(ownerId)}.`);
    audit(ctx, {
      action: 'lead.assigned',
      entityType: 'lead',
      entityId: leadId,
      entityLabel: lead.name,
      branchId: lead.branchId,
      before: { ownerId: lead.ownerId },
      after: { ownerId },
    });
  });
  return { leadId, ownerId };
}

/* — Closing a lead against a member who exists ———————————————————————— */

/** Stages a lead can be closed as won from (the same as converting). */
export const CONVERTIBLE_LEAD_STAGES = new Set<string>(OPEN_LEAD_STAGES);

/**
 * Marks the lead won against `member` without enrolling anyone. Sets the
 * member's "came from" lead only when it has none (first touch stays), and
 * moves a pending referral on this lead to converted. Call in a transaction.
 */
function closeAgainstMember(ctx: RequestContext, lead: LeadRow, member: MemberRow, how: 'linked' | 'win_back'): void {
  const at = now();
  db.update(schema.leads)
    .set({ stage: 'won', convertedMemberId: member.id, lastTouchedAt: at, updatedAt: at })
    .where(eq(schema.leads.id, lead.id))
    .run();
  const setsOrigin = how === 'linked' && member.sourceLeadId === null;
  if (setsOrigin) {
    db.update(schema.members).set({ sourceLeadId: lead.id, updatedAt: at }).where(eq(schema.members.id, member.id)).run();
  }
  activity(
    ctx,
    lead.id,
    how === 'linked'
      ? `Linked to existing member ${member.memberNo} (${member.firstName} ${member.lastName}). No new member was created.`
      : `Win-back: ${member.firstName} ${member.lastName} (${member.memberNo}) is coming back. No new member was created; renew their plan from the profile.`,
    { from: lead.stage, to: 'won' },
  );
  audit(ctx, {
    action: how === 'linked' ? 'lead.linked_to_member' : 'lead.won_back',
    entityType: 'lead',
    entityId: lead.id,
    entityLabel: lead.name,
    branchId: lead.branchId,
    before: { stage: lead.stage, convertedMemberId: null },
    after: { stage: 'won', convertedMemberId: member.id, memberNo: member.memberNo, memberOriginSet: setsOrigin },
  });
  markReferralConverted(ctx, lead.id, member.id, at);
}

/**
 * Links an open lead to a member who already exists (enrolled at the desk,
 * or the duplicate the convert step found). Refusals, all 409 with a code:
 * `LEAD_ALREADY_LINKED` (the lead already points at a member),
 * `LEAD_NOT_OPEN` (lost, disqualified or won), `MEMBER_ALREADY_LINKED` (the
 * member already came from another lead; first touch is kept, so a second
 * lead cannot claim them), and `MEMBER_MERGED`. A member in another gym or a
 * branch the caller cannot see is "not found".
 */
export function linkLeadToMember(ctx: RequestContext, leadId: string, memberId: string): { leadId: string; memberId: string } {
  requirePermission(ctx, 'lead.manage');
  const lead = loadLeadInScope(ctx, leadId);
  const member = loadMemberInScope(ctx, memberId);
  if (member.deletedAt) throw notFound('That member');
  if (lead.convertedMemberId) {
    throw refuse('LEAD_ALREADY_LINKED', 'This lead is already linked to a member.', { memberId: lead.convertedMemberId });
  }
  if (!CONVERTIBLE_LEAD_STAGES.has(lead.stage)) {
    throw refuse('LEAD_NOT_OPEN', `This lead is ${lead.stage.replace(/_/g, ' ')}. Reopen it before linking it to a member.`);
  }
  if (member.mergedIntoId) throw refuse('MEMBER_MERGED', 'That member record was merged into another one. Link the lead to that one.');
  if (member.sourceLeadId && member.sourceLeadId !== lead.id) {
    throw refuse('MEMBER_ALREADY_LINKED', 'That member already came from another lead. A member keeps the lead they first came from.', {
      leadId: member.sourceLeadId,
    });
  }
  if (lead.memberId && lead.memberId !== member.id) {
    throw refuse('LEAD_FOR_OTHER_MEMBER', 'This win-back lead was opened for a different member.');
  }
  transact(() => {
    // Conditional on the lead still being unlinked: two links at once give one.
    const fresh = db
      .select({ convertedMemberId: schema.leads.convertedMemberId })
      .from(schema.leads)
      .where(eq(schema.leads.id, leadId))
      .get();
    if (fresh?.convertedMemberId) throw refuse('LEAD_ALREADY_LINKED', 'This lead is already linked to a member.');
    closeAgainstMember(ctx, lead, member, lead.memberId ? 'win_back' : 'linked');
  });
  return { leadId, memberId };
}

/**
 * Converting a win-back lead: the person is already a member, so the lead is
 * marked won against them and nobody is enrolled. Returns null for any other
 * lead, which converts as before.
 */
export function convertWinBackLead(ctx: RequestContext, lead: LeadRow): { memberId: string; memberNo: string } | null {
  if (!lead.memberId) return null;
  const member = db
    .select()
    .from(schema.members)
    .where(and(eq(schema.members.id, lead.memberId), eq(schema.members.tenantId, ctx.tenantId)))
    .get();
  if (!member || member.deletedAt) throw notFound('That member');
  transact(() => closeAgainstMember(ctx, lead, member, 'win_back'));
  return { memberId: member.id, memberNo: member.memberNo };
}

/** The first time a lead becomes a member through convert: record where they came from. */
export function recordMemberOrigin(memberId: string, leadId: string): void {
  db.update(schema.members)
    .set({ sourceLeadId: leadId })
    .where(and(eq(schema.members.id, memberId), isNull(schema.members.sourceLeadId)))
    .run();
}

/* — "Came from" on the member's profile ———————————————————————————————— */

/** The lead a member came from, or null. Only for callers who can see leads. */
export function memberOrigin(ctx: RequestContext, member: { id: string; sourceLeadId: string | null }): MemberOrigin | null {
  if (!ctx.permissions.includes('lead.view') || !member.sourceLeadId) return null;
  const lead = db
    .select()
    .from(schema.leads)
    .where(and(eq(schema.leads.id, member.sourceLeadId), eq(schema.leads.tenantId, ctx.tenantId)))
    .get();
  if (!lead) return null;
  const wonAt = db
    .select({ at: schema.leadActivities.at })
    .from(schema.leadActivities)
    .where(and(eq(schema.leadActivities.leadId, lead.id), eq(schema.leadActivities.toStage, 'won')))
    .get()?.at;
  const utm = lead.utm as Record<string, unknown> | null;
  const field = (k: string): string | null => (utm && typeof utm[k] === 'string' ? (utm[k] as string) : null);
  return {
    leadId: lead.id,
    source: lead.source,
    campaign: lead.campaign,
    utm: utm ? { source: field('source'), medium: field('medium'), campaign: field('campaign'), term: field('term'), content: field('content') } : null,
    referralCode: lead.referralCode,
    capturedAt: new Date(lead.createdAt).toISOString(),
    wonAt: wonAt ? new Date(wonAt).toISOString() : null,
  };
}

/** Is there an open lead for this member already (win-back or otherwise linked by member id)? */
export function openLeadForMember(tenantId: string, memberId: string): LeadRow | undefined {
  return db
    .select()
    .from(schema.leads)
    .where(
      and(
        eq(schema.leads.tenantId, tenantId),
        eq(schema.leads.memberId, memberId),
        inArray(schema.leads.stage, [...OPEN_LEAD_STAGES]),
      ),
    )
    .get();
}
