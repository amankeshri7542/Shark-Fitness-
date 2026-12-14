import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type {
  ChurnRiskView,
  LapsedRow,
  LapsedView,
  RenewalContactBody,
  RenewalContactView,
  RenewalRow,
  RenewalsView,
  WinBackResult,
} from '@shark/contracts';
import { LIVE_MEMBERSHIP_STATES, RENEWABLE_MEMBERSHIP_STATES } from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchScope, requirePermission, type RequestContext } from '../lib/context.js';
import { AppError, invalid } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { addDays, daysBetween, isoDate, now } from '../lib/time.js';
import { loadMemberInScope } from './members.js';
import { openLeadForMember } from './lead-pipeline.js';
import { riskFor } from './support.js';

/* ============================================================================
   The renewal desk (S06, PRD-v3 §7): memberships ending in the next 7, 15 or
   30 days with the member's churn risk and why, the contact log the desk
   keeps while it calls them, members whose membership lapsed in the last
   30, 60 or 90 days, and the win-back lead that puts a lapsed member back on
   the pipeline. Nothing here sends a message: the desk calls, and logs it.

   Dates are each branch's own: "ends within 7 days" counts from today where
   the member's home branch is. Family dependents are left out (the primary
   holder renews for them), and so is a member who already has a later
   membership lined up.
   ========================================================================= */

type MemberRow = typeof schema.members.$inferSelect;
type MembershipRow = typeof schema.memberships.$inferSelect;

interface BranchInfo {
  name: string;
  timezone: string;
  holidays: string[];
}

function branchesOf(tenantId: string): Map<string, BranchInfo> {
  return new Map(
    db
      .select({ id: schema.branches.id, name: schema.branches.name, timezone: schema.branches.timezone, holidays: schema.branches.holidays })
      .from(schema.branches)
      .where(eq(schema.branches.tenantId, tenantId))
      .all()
      .map((b) => [b.id, { name: b.name, timezone: b.timezone, holidays: b.holidays }]),
  );
}

function latestContacts(tenantId: string, memberIds: string[]): Map<string, RenewalContactView> {
  if (memberIds.length === 0) return new Map();
  const rows = db
    .select()
    .from(schema.renewalContacts)
    .where(and(eq(schema.renewalContacts.tenantId, tenantId), inArray(schema.renewalContacts.memberId, memberIds)))
    .orderBy(desc(schema.renewalContacts.createdAt))
    .all();
  const out = new Map<string, RenewalContactView>();
  for (const row of rows) if (!out.has(row.memberId)) out.set(row.memberId, contactView(row));
  return out;
}

function contactView(row: typeof schema.renewalContacts.$inferSelect): RenewalContactView {
  return {
    id: row.id,
    outcome: row.outcome as RenewalContactView['outcome'],
    note: row.note,
    followUpAt: row.followUpAt === null ? null : new Date(row.followUpAt).toISOString(),
    staffName: row.actorName,
    at: new Date(row.createdAt).toISOString(),
  };
}

function scopedMembers(ctx: RequestContext, scope: string[], memberIds: string[]): Map<string, MemberRow> {
  if (memberIds.length === 0) return new Map();
  return new Map(
    db
      .select()
      .from(schema.members)
      .where(
        and(
          eq(schema.members.tenantId, ctx.tenantId),
          inArray(schema.members.id, memberIds),
          inArray(schema.members.homeBranchId, scope),
          isNull(schema.members.deletedAt),
          isNull(schema.members.mergedIntoId),
        ),
      )
      .all()
      .map((m) => [m.id, m]),
  );
}

/** Each member's memberships, for "is something else lined up or live?". */
function membershipsByMember(tenantId: string, memberIds: string[]): Map<string, MembershipRow[]> {
  const out = new Map<string, MembershipRow[]>();
  if (memberIds.length === 0) return out;
  for (const row of db
    .select()
    .from(schema.memberships)
    .where(and(eq(schema.memberships.tenantId, tenantId), inArray(schema.memberships.memberId, memberIds)))
    .all()) {
    const list = out.get(row.memberId) ?? [];
    list.push(row);
    out.set(row.memberId, list);
  }
  return out;
}

const LIVE = new Set<string>(LIVE_MEMBERSHIP_STATES);

function riskView(r: ReturnType<typeof riskFor>): ChurnRiskView {
  return {
    score: r.score,
    band: r.band,
    reasons: r.reasons.map((x) => ({ code: x.code, label: x.label, points: x.points })),
    recommendedAction: r.recommendedAction,
    suppressed: r.suppressed,
  };
}

/**
 * Memberships ending within `within` days (from each branch's today). Dues
 * appear only for callers who can see balances (`billing.view`); the risk
 * score is the same live score the retention desk shows, with its reasons.
 */
export function renewalsDue(ctx: RequestContext, within: number, filters: { branchId?: string | null } = {}): RenewalsView {
  requirePermission(ctx, 'lead.view');
  const scope = branchScope(ctx, filters.branchId ?? null);
  const at = now();
  const branches = branchesOf(ctx.tenantId);
  // The widest window any branch could need, then narrowed per branch below.
  const utcToday = isoDate(at, 'UTC');
  const candidates = db
    .select()
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.tenantId, ctx.tenantId),
        inArray(schema.memberships.state, [...RENEWABLE_MEMBERSHIP_STATES]),
        isNull(schema.memberships.primaryMembershipId),
        sql`${schema.memberships.endsOn} >= ${addDays(utcToday, -1)} and ${schema.memberships.endsOn} <= ${addDays(utcToday, within + 1)}`,
      ),
    )
    .all();
  const members = scopedMembers(ctx, scope, [...new Set(candidates.map((m) => m.memberId))]);
  const all = membershipsByMember(ctx.tenantId, [...members.keys()]);
  const canSeeDues = ctx.permissions.includes('billing.view');
  const dues = new Map(
    canSeeDues && members.size
      ? db
          .select({ memberId: schema.invoices.memberId, due: sql<number>`sum(${schema.invoices.totalMinor} - ${schema.invoices.paidMinor})` })
          .from(schema.invoices)
          .where(
            and(
              eq(schema.invoices.tenantId, ctx.tenantId),
              inArray(schema.invoices.memberId, [...members.keys()]),
              sql`${schema.invoices.voided} = 0 and ${schema.invoices.totalMinor} > ${schema.invoices.paidMinor}`,
            ),
          )
          .groupBy(schema.invoices.memberId)
          .all()
          .map((d) => [d.memberId, d.due])
      : [],
  );
  const contacts = latestContacts(ctx.tenantId, [...members.keys()]);
  const holidays = new Map([...branches].map(([bid, b]) => [bid, new Set(b.holidays)]));
  const zones = new Map([...branches].map(([bid, b]) => [bid, b.timezone]));

  const items: RenewalRow[] = [];
  const seen = new Set<string>();
  for (const ms of candidates.sort((a, b) => (a.endsOn ?? '').localeCompare(b.endsOn ?? ''))) {
    const member = members.get(ms.memberId);
    if (!member || seen.has(member.id) || !ms.endsOn) continue;
    const branch = branches.get(member.homeBranchId);
    const today = isoDate(at, branch?.timezone ?? 'Asia/Kolkata');
    const daysLeft = daysBetween(today, ms.endsOn);
    if (daysLeft < 0 || daysLeft > within) continue;
    // Already renewed: another live membership runs past this one.
    const renewed = (all.get(member.id) ?? []).some(
      (other) => other.id !== ms.id && LIVE.has(other.state) && (other.endsOn ?? '') > ms.endsOn!,
    );
    if (renewed) continue;
    seen.add(member.id);
    items.push({
      memberId: member.id,
      memberNo: member.memberNo,
      name: `${member.firstName} ${member.lastName}`.trim(),
      phone: member.phone,
      branchId: member.homeBranchId,
      branchName: branch?.name ?? '',
      membershipId: ms.id,
      planName: ms.productName,
      state: ms.state,
      endsOn: ms.endsOn,
      daysLeft,
      autoRenew: ms.autoRenew,
      duesMinor: canSeeDues ? (dues.get(member.id) ?? 0) : null,
      lastVisitAt: member.lastVisitAt === null ? null : new Date(member.lastVisitAt).toISOString(),
      risk: riskView(riskFor(ctx, member, at, holidays, zones)),
      lastContact: contacts.get(member.id) ?? null,
    });
  }
  return { within, today: isoDate(at, zones.get(scope[0] ?? '') ?? 'Asia/Kolkata'), items };
}

/** When a finished membership stopped: its end date, or the day a cancellation took effect. */
function endedOn(ms: MembershipRow, timezone: string): string | null {
  if (ms.state === 'cancelled') return ms.cancelEffectiveOn ?? (ms.endsOn && ms.endsOn < isoDate(ms.updatedAt, timezone) ? ms.endsOn : isoDate(ms.updatedAt, timezone));
  return ms.endsOn;
}

/**
 * Members whose last membership ended within `days` days and who have
 * nothing live or lined up since. The open win-back lead, if one is being
 * worked, rides along so the desk does not open a second.
 */
export function lapsedMembers(ctx: RequestContext, days: number, filters: { branchId?: string | null } = {}): LapsedView {
  requirePermission(ctx, 'lead.view');
  const scope = branchScope(ctx, filters.branchId ?? null);
  const at = now();
  const branches = branchesOf(ctx.tenantId);
  const utcToday = isoDate(at, 'UTC');
  const ended = db
    .select()
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.tenantId, ctx.tenantId),
        inArray(schema.memberships.state, ['expired', 'cancelled']),
        isNull(schema.memberships.primaryMembershipId),
        sql`(coalesce(${schema.memberships.cancelEffectiveOn}, ${schema.memberships.endsOn}) >= ${addDays(utcToday, -(days + 1))} or ${schema.memberships.state} = 'cancelled')`,
      ),
    )
    .all();
  const members = scopedMembers(ctx, scope, [...new Set(ended.map((m) => m.memberId))]);
  const all = membershipsByMember(ctx.tenantId, [...members.keys()]);
  const contacts = latestContacts(ctx.tenantId, [...members.keys()]);

  const latest = new Map<string, { ms: MembershipRow; endedOn: string; daysSince: number }>();
  for (const ms of ended) {
    const member = members.get(ms.memberId);
    if (!member) continue;
    const tz = branches.get(member.homeBranchId)?.timezone ?? 'Asia/Kolkata';
    const end = endedOn(ms, tz);
    if (!end) continue;
    const since = daysBetween(end, isoDate(at, tz));
    if (since < 0 || since > days) continue;
    const prev = latest.get(member.id);
    if (!prev || end > prev.endedOn) latest.set(member.id, { ms, endedOn: end, daysSince: since });
  }

  const items: LapsedRow[] = [];
  for (const [memberId, entry] of latest) {
    if ((all.get(memberId) ?? []).some((other) => LIVE.has(other.state))) continue;
    const member = members.get(memberId)!;
    items.push({
      memberId,
      memberNo: member.memberNo,
      name: `${member.firstName} ${member.lastName}`.trim(),
      phone: member.phone,
      branchId: member.homeBranchId,
      branchName: branches.get(member.homeBranchId)?.name ?? '',
      membershipId: entry.ms.id,
      planName: entry.ms.productName,
      endedOn: entry.endedOn,
      daysSince: entry.daysSince,
      lastVisitAt: member.lastVisitAt === null ? null : new Date(member.lastVisitAt).toISOString(),
      winBackLeadId: openLeadForMember(ctx.tenantId, memberId)?.id ?? null,
      lastContact: contacts.get(memberId) ?? null,
    });
  }
  items.sort((a, b) => a.daysSince - b.daysSince || a.name.localeCompare(b.name));
  const firstZone = branches.get(scope[0] ?? '')?.timezone ?? 'Asia/Kolkata';
  return { days, today: isoDate(at, firstZone), items };
}

/** The most recent membership of the member, for the contact log's "about which plan". */
function latestMembership(tenantId: string, memberId: string): MembershipRow | undefined {
  return db
    .select()
    .from(schema.memberships)
    .where(and(eq(schema.memberships.tenantId, tenantId), eq(schema.memberships.memberId, memberId)))
    .orderBy(desc(schema.memberships.createdAt))
    .get();
}

/** Logs one renewal-desk call or message (`lead.manage`). Audited; sends nothing. */
export function logRenewalContact(ctx: RequestContext, memberId: string, body: RenewalContactBody): RenewalContactView {
  requirePermission(ctx, 'lead.manage');
  const member = loadMemberInScope(ctx, memberId);
  const membership = latestMembership(ctx.tenantId, memberId);
  const at = now();
  const followUpAt = body.followUpAt ? Date.parse(body.followUpAt) : null;
  if (followUpAt !== null && followUpAt < at - 60_000) {
    throw invalid('A follow-up has to be in the future.', [{ path: 'followUpAt', code: 'in_past', message: 'Pick a time after now.' }]);
  }
  const row = {
    id: id('rnc'),
    tenantId: ctx.tenantId,
    branchId: member.homeBranchId,
    memberId,
    membershipId: membership?.id ?? null,
    outcome: body.outcome,
    note: body.note?.trim() ? body.note.trim() : null,
    followUpAt,
    actorId: ctx.userId,
    actorName: ctx.name,
    createdAt: at,
  };
  transact(() => {
    db.insert(schema.renewalContacts).values(row).run();
    audit(ctx, {
      action: 'renewal.contact_logged',
      entityType: 'member',
      entityId: memberId,
      entityLabel: `${member.firstName} ${member.lastName}`.trim(),
      branchId: member.homeBranchId,
      after: { outcome: body.outcome, membershipId: row.membershipId, followUpAt: body.followUpAt ?? null },
    });
  });
  return contactView(row);
}

/** The member's renewal-desk trail, newest first. */
export function renewalContacts(ctx: RequestContext, memberId: string): RenewalContactView[] {
  requirePermission(ctx, 'lead.view');
  loadMemberInScope(ctx, memberId);
  return db
    .select()
    .from(schema.renewalContacts)
    .where(and(eq(schema.renewalContacts.tenantId, ctx.tenantId), eq(schema.renewalContacts.memberId, memberId)))
    .orderBy(desc(schema.renewalContacts.createdAt))
    .limit(100)
    .all()
    .map(contactView);
}

/**
 * Opens a win-back lead for a lapsed member, or returns the open one. The
 * lead points at the member (`leads.member_id`), so converting it closes it
 * as won against them rather than enrolling a second person. Refused with
 * 409 `MEMBER_STILL_ACTIVE` while the member has a live membership.
 */
export function openWinBack(ctx: RequestContext, memberId: string): WinBackResult {
  requirePermission(ctx, 'lead.manage');
  const member = loadMemberInScope(ctx, memberId);
  if (member.mergedIntoId) throw new AppError('CONFLICT', 'That member record was merged into another one.', { details: { code: 'MEMBER_MERGED' } });
  const existing = openLeadForMember(ctx.tenantId, memberId);
  if (existing) return { leadId: existing.id, created: false };
  const live = db
    .select({ id: schema.memberships.id })
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.tenantId, ctx.tenantId),
        eq(schema.memberships.memberId, memberId),
        inArray(schema.memberships.state, [...LIVE_MEMBERSHIP_STATES]),
      ),
    )
    .get();
  if (live) {
    throw new AppError('CONFLICT', 'This member still has a live membership. Use the renewal list instead.', {
      details: { code: 'MEMBER_STILL_ACTIVE' },
    });
  }
  const at = now();
  const leadId = id('lead');
  const name = `${member.firstName} ${member.lastName}`.trim();
  const ownerOk =
    ctx.staffId !== null &&
    db
      .select({ branchIds: schema.staff.branchIds })
      .from(schema.staff)
      .where(and(eq(schema.staff.id, ctx.staffId), eq(schema.staff.tenantId, ctx.tenantId)))
      .get()
      ?.branchIds.includes(member.homeBranchId);
  transact(() => {
    // Re-check inside the write: two presses give one lead.
    const again = openLeadForMember(ctx.tenantId, memberId);
    if (again) return;
    db.insert(schema.leads)
      .values({
        id: leadId,
        tenantId: ctx.tenantId,
        branchId: member.homeBranchId,
        name,
        phone: member.phone,
        email: member.email,
        phoneNormalized: member.phoneNormalized,
        emailNormalized: member.emailNormalized,
        source: 'win_back',
        campaign: null,
        stage: 'new',
        ownerId: ownerOk ? ctx.staffId : null,
        expectedValueMinor: 0,
        nextActionAt: null,
        nextActionLabel: 'Call about coming back',
        lastTouchedAt: at,
        lossReason: null,
        convertedMemberId: null,
        duplicateOfId: null,
        memberId,
        tags: ['win-back'],
        createdAt: at,
        updatedAt: at,
      })
      .run();
    db.insert(schema.leadActivities)
      .values({
        id: id('lac'),
        tenantId: ctx.tenantId,
        leadId,
        kind: 'note',
        body: `Win-back opened from the renewal desk for ${name} (${member.memberNo}).`,
        actorId: ctx.userId,
        actorName: ctx.name,
        fromStage: null,
        toStage: 'new',
        at,
      })
      .run();
    audit(ctx, {
      action: 'lead.win_back_opened',
      entityType: 'lead',
      entityId: leadId,
      entityLabel: name,
      branchId: member.homeBranchId,
      after: { memberId, source: 'win_back' },
    });
  });
  const opened = openLeadForMember(ctx.tenantId, memberId);
  return { leadId: opened?.id ?? leadId, created: opened?.id === leadId };
}

