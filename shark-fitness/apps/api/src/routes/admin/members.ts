import { reconcileMembershipDates } from '../../services/membership-dates.js';
import { assertNotDependent } from '../../services/family-links.js';
import { reservedPauseDays } from '../../services/membership-pauses.js';
import { Hono } from 'hono';
import { and, desc, eq, exists, gte, inArray, isNull, like, lt, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { channels } from '@shark/contracts';
import { applyFreeze, canTransition, formatMoney, levelFor } from '@shark/domain';
import { db, schema, transact } from '../../db/client.js';
import { ctxOf, rateLimit } from '../../middleware/index.js';
import { branchScope, requireAssignedMember, requirePermission } from '../../lib/context.js';
import { requireFreshAuth } from '../../lib/step-up.js';
import { audit } from '../../lib/audit.js';
import { emit } from '../../lib/events.js';
import { conflict, notFound, precondition } from '../../lib/errors.js';
import { id } from '../../lib/ids.js';
import { DAY, addDays, isoDate, now, relativeTime } from '../../lib/time.js';
import { memberTrainingSummary } from '../../services/training-admin.js';
import {
  assignableTrainers,
  bulkAssignTrainer,
  bulkMessage,
  bulkTag,
  exportMembersCsv,
} from '../../services/member-bulk.js';
import { loadMemberInScope } from '../../services/members.js';
import { branchTimeZone, branchTimeZones } from '../../lib/branch-time.js';
import { readCreditAccount } from '../../services/credit-account.js';
import { emitIntegrationEvent } from '../../services/integration-events.js';
import { isLicensed } from '../../services/licences.js';
import { memberOrigin } from '../../services/lead-pipeline.js';

export const membersRoutes = new Hono();

const ListQuery = z.object({
  q: z.string().optional(),
  lifecycle: z.enum(['all', 'engaged', 'active', 'trial', 'frozen', 'grace', 'expired', 'former']).optional(),
  risk: z.enum(['high', 'watch', 'any']).optional(),
  joined: z.enum(['this_month']).optional(),
  expiring: z.coerce.number().int().min(1).max(365).optional(),
  trainerId: z.string().optional(),
  tag: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/** Directory (UX-A04). Task-focused columns, not every field in the table. */
membersRoutes.get(
  '/',
  rateLimit(1_200, 60_000, { identity: 'tenant', bucket: 'member-directory-tenant' }),
  rateLimit(180, 60_000, { identity: 'actor', bucket: 'member-directory-actor' }),
  validate('query', ListQuery),
  (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'member.view');
  const q = c.req.valid('query');

  const scope = branchScope(ctx);
  const filters = [
    eq(schema.members.tenantId, ctx.tenantId),
    inArray(schema.members.homeBranchId, scope),
    isNull(schema.members.deletedAt),
    isNull(schema.members.mergedIntoId),
  ];

  // Trainers see their own roster and nobody else's (PF-STAFF-005).
  if (ctx.role === 'trainer' && ctx.staffId) {
    filters.push(eq(schema.members.trainerId, ctx.staffId));
  }
  if (q.trainerId) filters.push(eq(schema.members.trainerId, q.trainerId));
  if (q.tag) filters.push(sql`exists (select 1 from json_each(${schema.members.tags}) where value = ${q.tag})`);
  if (q.lifecycle === 'engaged') filters.push(inArray(schema.members.lifecycle, ['active', 'trial', 'corporate']));
  else if (q.lifecycle && q.lifecycle !== 'all') filters.push(eq(schema.members.lifecycle, q.lifecycle));
  if (q.risk === 'high') filters.push(sql`${schema.members.riskScore} >= 55`);
  if (q.risk === 'watch') filters.push(sql`${schema.members.riskScore} >= 28`);

  const timeZone = branchTimeZone(ctx.tenantId, ctx.activeBranchId);
  const today = isoDate(now(), timeZone);
  // Each row's last visit is dated in its member's home branch zone (looked up once per branch).
  const homeZone = branchTimeZones(ctx.tenantId);
  if (q.joined === 'this_month') {
    const monthStart = `${today.slice(0, 7)}-01`;
    const nextMonth = new Date(`${monthStart}T00:00:00Z`);
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    filters.push(gte(schema.members.joinedOn, monthStart), lt(schema.members.joinedOn, nextMonth.toISOString().slice(0, 10)));
  }
  if (q.expiring) {
    const through = addDays(today, q.expiring);
    // A query-builder sub-query, so the tenant scope compiles into it too
    // (a table written inside raw SQL is refused in a tenant scope, ADR 0006).
    filters.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(schema.memberships)
          .where(
            and(
              eq(schema.memberships.memberId, schema.members.id),
              eq(schema.memberships.tenantId, ctx.tenantId),
              eq(schema.memberships.state, 'active'),
              eq(schema.memberships.autoRenew, false),
              gte(schema.memberships.endsOn, today),
              lte(schema.memberships.endsOn, through),
            ),
          ),
      ),
    );
  }

  if (q.q) {
    const term = `%${q.q.trim().replace(/\s+/g, ' ').toLowerCase()}%`;
    // Staff type a phone the way it is printed ("98123 45678") as often as
    // they type it bare, so compare digits against the normalized number.
    const digits = q.q.replace(/\D/g, '');
    filters.push(
      or(
        like(sql`lower(trim(${schema.members.firstName} || ' ' || ${schema.members.lastName}))`, term),
        like(sql`lower(${schema.members.firstName})`, term),
        like(sql`lower(${schema.members.lastName})`, term),
        like(sql`lower(${schema.members.email})`, term),
        like(sql`lower(${schema.members.memberNo})`, term),
        like(schema.members.phone, term),
        ...(digits.length >= 4 ? [like(sql`coalesce(${schema.members.phoneNormalized}, '')`, `%${digits}%`)] : []),
      )!,
    );
  }

  const where = and(...filters);

  const total = db.select({ n: sql<number>`count(*)` }).from(schema.members).where(where).get();

  const rows = db
    .select({
      id: schema.members.id,
      memberNo: schema.members.memberNo,
      firstName: schema.members.firstName,
      lastName: schema.members.lastName,
      initials: schema.members.initials,
      email: schema.members.email,
      phone: schema.members.phone,
      lifecycle: schema.members.lifecycle,
      homeBranchId: schema.members.homeBranchId,
      joinedOn: schema.members.joinedOn,
      lastVisitAt: schema.members.lastVisitAt,
      riskScore: schema.members.riskScore,
      riskReasons: schema.members.riskReasons,
      trainerId: schema.members.trainerId,
      tags: schema.members.tags,
    })
    .from(schema.members)
    .where(where)
    .orderBy(desc(schema.members.lastVisitAt), schema.members.id)
    .limit(q.limit)
    .offset(q.offset)
    .all();

  const branchNames = new Map(
    db.select({ id: schema.branches.id, name: schema.branches.name }).from(schema.branches).all().map((b) => [b.id, b.name]),
  );

  const trainerNames = new Map(
    db
      .select({ id: schema.staff.id, name: schema.users.name })
      .from(schema.staff)
      .innerJoin(schema.users, eq(schema.users.id, schema.staff.userId))
      .all()
      .map((s) => [s.id, s.name]),
  );

  const memberIds = rows.map((r) => r.id);

  const memberships = memberIds.length
    ? db
        .select({
          memberId: schema.memberships.memberId,
          state: schema.memberships.state,
          productName: schema.memberships.productName,
          endsOn: schema.memberships.endsOn,
          autoRenew: schema.memberships.autoRenew,
        })
        .from(schema.memberships)
        .where(and(inArray(schema.memberships.memberId, memberIds), sql`${schema.memberships.state} != 'cancelled'`))
        .all()
    : [];

  const balances = memberIds.length
    ? db
        .select({
          memberId: schema.invoices.memberId,
          due: sql<number>`sum(${schema.invoices.totalMinor} - ${schema.invoices.paidMinor})`,
        })
        .from(schema.invoices)
        .where(
          and(
            inArray(schema.invoices.memberId, memberIds),
            sql`${schema.invoices.voided} = 0 and ${schema.invoices.totalMinor} > ${schema.invoices.paidMinor}`,
          ),
        )
        .groupBy(schema.invoices.memberId)
        .all()
    : [];

  const canSeeBalances = ctx.permissions.includes('billing.view');

  return c.json({
    total: total?.n ?? 0,
    offset: q.offset,
    limit: q.limit,
    scopeNote:
      ctx.role === 'trainer'
        ? 'Showing the members assigned to you.'
        : scope.length === 1
          ? `Showing ${branchNames.get(scope[0]!) ?? 'this branch'}.`
          : `Showing all ${scope.length} branches you can see.`,
    columns: {
      balanceVisible: canSeeBalances,
    },
    items: rows.map((m) => {
      const membership = memberships.find((x) => x.memberId === m.id);
      const due = balances.find((b) => b.memberId === m.id)?.due ?? 0;
      const daysSinceVisit = m.lastVisitAt ? Math.floor((now() - m.lastVisitAt) / DAY) : null;
      return {
        id: m.id,
        memberNo: m.memberNo,
        name: `${m.firstName} ${m.lastName}`,
        initials: m.initials,
        email: m.email,
        phone: m.phone,
        lifecycle: m.lifecycle,
        branchName: branchNames.get(m.homeBranchId) ?? '',
        trainerName: m.trainerId ? (trainerNames.get(m.trainerId) ?? null) : null,
        joinedOn: m.joinedOn,
        // The member's home branch zone, as the profile dates it: one visit, one date on both screens.
        lastVisitLabel: m.lastVisitAt ? relativeTime(m.lastVisitAt, now(), homeZone(m.homeBranchId)) : 'Never',
        daysSinceVisit,
        membershipState: membership?.state ?? null,
        productName: membership?.productName ?? null,
        endsOn: membership?.endsOn ?? null,
        autoRenew: membership?.autoRenew ?? null,
        balanceMinor: canSeeBalances ? due : null,
        balanceLabel: canSeeBalances && due > 0 ? formatMoney(due, 'INR') : null,
        riskScore: m.riskScore,
        riskBand: m.riskScore === null ? null : m.riskScore >= 55 ? 'high' : m.riskScore >= 28 ? 'watch' : 'low',
        riskReasons: (m.riskReasons ?? []).map((r) => r.label),
        tags: m.tags,
      };
    }),
  });
  },
);

/* — Bulk actions (Design PRD §5.5) ———————————————————————————————
   Registered before `/:memberId` so "trainers" and "bulk" are never read as
   a member id. */

const MemberIds = z.array(z.string().min(1)).min(1).max(500);

membersRoutes.get('/trainers', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'member.edit');
  return c.json(assignableTrainers(ctx));
});

const BulkTagBody = z.object({
  memberIds: MemberIds,
  tag: z.string().min(1).max(64),
  mode: z.enum(['add', 'remove']).default('add'),
});

membersRoutes.post('/bulk/tag', validate('json', BulkTagBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'member.edit');
  return c.json(bulkTag(ctx, c.req.valid('json')));
});

const BulkTrainerBody = z.object({
  memberIds: MemberIds,
  trainerId: z.string().min(1).nullable(),
});

membersRoutes.post('/bulk/trainer', validate('json', BulkTrainerBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'member.edit');
  return c.json(bulkAssignTrainer(ctx, c.req.valid('json')));
});

const BulkMessageBody = z.object({
  memberIds: MemberIds,
  body: z.string().min(1).max(1000),
});

membersRoutes.post('/bulk/message', validate('json', BulkMessageBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'member.edit');
  return c.json(bulkMessage(ctx, c.req.valid('json')));
});

/** POST rather than GET: a few hundred ids do not fit in a URL, and an export
 *  of personal data should not sit in proxy logs or browser history. */
membersRoutes.post('/bulk/export', validate('json', z.object({ memberIds: MemberIds })), (c) => {
  const ctx = ctxOf(c);
  // The desk exports the people it manages (member.edit); finance exports
  // for reporting (report.export). Trainers have neither.
  if (!ctx.permissions.includes('member.edit')) requirePermission(ctx, 'report.export');
  requireFreshAuth(ctx, 'member.export');
  const { filename, csv } = exportMembersCsv(ctx, c.req.valid('json').memberIds);
  return c.body(csv, 200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="${filename}"`,
    'cache-control': 'no-store',
  });
});

/**
 * Member 360 (UX-A05).
 *
 * `loadMemberInScope`, not a tenant-wide lookup by id. The directory above is
 * branch-scoped and this was not, so a manager at one branch who knew a member
 * id at another could read the whole record — file, balance, notes — straight
 * past the scoping that hid them from the list. The helper answers 404 for a
 * member outside scope, because a 403 confirms the record exists somewhere the
 * caller may not look, and it honours `member_branches`, so a member of one
 * branch who trains at another stays reachable from both.
 */
membersRoutes.get('/:memberId', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'member.view');
  const memberId = c.req.param('memberId');

  let member = loadMemberInScope(ctx, memberId);
  requireAssignedMember(ctx, member.trainerId);
  if (reconcileMembershipDates(memberId)) member = loadMemberInScope(ctx, memberId);
  // Past a week the relative labels below are dates, in the member's branch zone.
  const tz = branchTimeZone(ctx.tenantId, member.homeBranchId);
  const at = now();

  const canSeeBalances = ctx.permissions.includes('billing.view');
  const canSeeStaffNotes = ctx.permissions.includes('member.notes.private');
  const crmLicensed = isLicensed(ctx.tenantId, 'crm');

  const membership = db
    .select()
    .from(schema.memberships)
    .where(and(eq(schema.memberships.memberId, memberId), sql`${schema.memberships.state} != 'cancelled'`))
    .orderBy(desc(schema.memberships.createdAt))
    .get();

  const history = db
    .select()
    .from(schema.membershipEvents)
    .where(eq(schema.membershipEvents.membershipId, membership?.id ?? ''))
    .orderBy(desc(schema.membershipEvents.effectiveAt))
    .limit(20)
    .all();

  const invoices = canSeeBalances
    ? db
        .select()
        .from(schema.invoices)
        .where(eq(schema.invoices.memberId, memberId))
        .orderBy(desc(schema.invoices.issuedOn))
        .limit(12)
        .all()
    : [];

  const visits = db
    .select()
    .from(schema.checkIns)
    .where(eq(schema.checkIns.memberId, memberId))
    .orderBy(desc(schema.checkIns.enteredAt))
    .limit(15)
    .all();

  const workouts = db
    .select({
      id: schema.workouts.id,
      title: schema.workouts.title,
      startedAt: schema.workouts.startedAt,
      volumeKg: schema.workouts.volumeKg,
      totalSets: schema.workouts.totalSets,
      durationSec: schema.workouts.durationSec,
    })
    .from(schema.workouts)
    .where(and(eq(schema.workouts.memberId, memberId), eq(schema.workouts.state, 'completed')))
    .orderBy(desc(schema.workouts.startedAt))
    .limit(10)
    .all();

  const bookings = db
    .select({
      id: schema.bookings.id,
      state: schema.bookings.state,
      startsAt: schema.classSessions.startsAt,
      name: schema.classTypes.name,
    })
    .from(schema.bookings)
    .innerJoin(schema.classSessions, eq(schema.classSessions.id, schema.bookings.sessionId))
    .innerJoin(schema.classTypes, eq(schema.classTypes.id, schema.classSessions.classTypeId))
    .where(eq(schema.bookings.memberId, memberId))
    .orderBy(desc(schema.classSessions.startsAt))
    .limit(10)
    .all();

  const credits = readCreditAccount(member).balances.map((entry) => ({ kind: entry.kind, balance: entry.signedBalance }));

  const xp = db
    .select({ total: sql<number>`coalesce(sum(${schema.xpLedger.delta}), 0)` })
    .from(schema.xpLedger)
    .where(eq(schema.xpLedger.memberId, memberId))
    .get();

  const auditTrail = ctx.permissions.includes('audit.view')
    ? db
        .select()
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.entityType, 'member'), eq(schema.auditLog.entityId, memberId)))
        .orderBy(desc(schema.auditLog.at))
        .limit(15)
        .all()
    : [];

  const branch = db.select().from(schema.branches).where(eq(schema.branches.id, member.homeBranchId)).get();
  const trainer = member.trainerId
    ? db
        .select({ name: schema.users.name })
        .from(schema.staff)
        .innerJoin(schema.users, eq(schema.users.id, schema.staff.userId))
        .where(eq(schema.staff.id, member.trainerId))
        .get()
    : null;

  const outstanding = db.select({ total: sql<number>`coalesce(sum(${schema.invoices.totalMinor} - ${schema.invoices.paidMinor}), 0)` })
    .from(schema.invoices).where(and(eq(schema.invoices.memberId, memberId),
      sql`${schema.invoices.voided} = 0 and ${schema.invoices.totalMinor} > ${schema.invoices.paidMinor}`,
    )).get()?.total ?? 0;

  return c.json({
    member: {
      id: member.id,
      memberNo: member.memberNo,
      name: `${member.firstName} ${member.lastName}`,
      firstName: member.firstName,
      lastName: member.lastName,
      initials: member.initials,
      email: member.email,
      phone: member.phone,
      dob: member.dob,
      addressLine: member.addressLine,
      emergencyContact: member.emergencyContact,
      lifecycle: member.lifecycle,
      joinedOn: member.joinedOn,
      lastVisitLabel: member.lastVisitAt ? relativeTime(member.lastVisitAt, at, tz) : 'Never',
      homeBranchId: member.homeBranchId,
      branchName: branch?.name ?? '',
      trainerId: member.trainerId,
      trainerName: trainer?.name ?? null,
      tags: member.tags,
      memberNotes: member.memberNotes,
      // Private staff notes are omitted entirely rather than nulled, so a
      // client cannot infer that there is something it may not read.
      ...(canSeeStaffNotes ? { staffNotes: member.staffNotes } : {}),
      riskScore: member.riskScore,
      riskBand: member.riskScore === null ? null : member.riskScore >= 55 ? 'high' : member.riskScore >= 28 ? 'watch' : 'low',
      riskReasons: member.riskReasons ?? [],
      version: member.version,
      importedContactOnly: Boolean(db.select({ id: schema.auditLog.id }).from(schema.auditLog).where(and(eq(schema.auditLog.tenantId, ctx.tenantId), eq(schema.auditLog.entityId, member.id), eq(schema.auditLog.action, 'member.imported'))).get()),
      // S06: where the member came from and their referral code, when the gym
      // holds CRM; both keys are absent otherwise, so the console shows no
      // CRM panel. Origin needs lead.view; the code is shown to anyone who
      // may open the profile, because the member shares it themselves.
      ...(crmLicensed ? { origin: memberOrigin(ctx, member), referralCode: member.referralCode } : {}),
    },
    training: memberTrainingSummary(ctx, memberId),
    level: levelFor(xp?.total ?? 0),
    membership: membership
      ? {
          id: membership.id,
          productName: membership.productName,
          state: membership.state,
          startedOn: membership.startedOn,
          endsOn: membership.endsOn,
          autoRenew: membership.autoRenew,
          freezeDaysUsed: membership.freezeDaysUsed,
          freezeRules: membership.productSnapshot.freeze,
          cancellation: membership.productSnapshot.cancellation,
          priceLabel: formatMoney(membership.priceMinor, membership.currency),
          version: membership.version,
        }
      : null,
    membershipHistory: history.map((h) => ({
      id: h.id,
      from: h.fromState,
      to: h.toState,
      reason: h.reason,
      actorName: h.actorName,
      source: h.source,
      at: new Date(h.effectiveAt).toISOString(),
      relativeTime: relativeTime(h.effectiveAt, at, tz),
    })),
    billing: canSeeBalances
      ? {
          outstandingMinor: outstanding,
          outstandingLabel: formatMoney(outstanding, 'INR'),
          invoices: invoices.map((i) => ({
            id: i.id,
            number: i.number,
            state: i.state,
            issuedOn: i.issuedOn,
            dueOn: i.dueOn,
            totalLabel: formatMoney(i.totalMinor, i.currency),
            dueMinor: i.voided ? 0 : Math.max(0, i.totalMinor - i.paidMinor),
            dueLabel: formatMoney(i.voided ? 0 : Math.max(0, i.totalMinor - i.paidMinor), i.currency),
          })),
        }
      : null,
    credits: credits.map((x) => ({ kind: x.kind, balance: x.balance })),
    visits: visits.map((v) => ({
      id: v.id,
      at: new Date(v.enteredAt).toISOString(),
      relativeTime: relativeTime(v.enteredAt, at, tz),
      granted: v.decision === 'granted',
      decision: v.decision,
      minutes: v.exitedAt ? Math.round((v.exitedAt - v.enteredAt) / 60_000) : null,
      overrideByName: v.overrideByName,
      overrideReason: v.overrideReason,
    })),
    workouts: workouts.map((w) => ({
      id: w.id,
      title: w.title,
      at: new Date(w.startedAt).toISOString(),
      relativeTime: relativeTime(w.startedAt, at, tz),
      volumeKg: Math.round(w.volumeKg),
      sets: w.totalSets,
      minutes: Math.round(w.durationSec / 60),
    })),
    bookings: bookings.map((b) => ({
      id: b.id,
      name: b.name,
      state: b.state,
      at: new Date(b.startsAt).toISOString(),
      relativeTime: relativeTime(b.startsAt, at, tz),
    })),
    audit: auditTrail.map((a) => ({
      id: a.id,
      action: a.action,
      actorName: a.actorName,
      reason: a.reason,
      changes: a.changes,
      relativeTime: relativeTime(a.at, at, tz),
    })),
  });
});

/* — Actions ————————————————————————————————————————————————— */

const FreezeBody = z.object({
  days: z.number().int().min(1).max(180),
  reason: z.string().min(4),
});

membersRoutes.post('/:memberId/freeze', validate('json', FreezeBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'membership.manage');
  const memberId = c.req.param('memberId');
  const { days, reason } = c.req.valid('json');

  // The member first, and in scope. The membership lookup below matches on
  // member id alone — without this it did not check the tenant either.
  const member = loadMemberInScope(ctx, memberId);
  requireAssignedMember(ctx, member.trainerId);
  reconcileMembershipDates(memberId);

  const membership = db
    .select()
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.tenantId, ctx.tenantId),
        eq(schema.memberships.memberId, memberId),
        eq(schema.memberships.state, 'active'),
      ),
    )
    .get();
  if (!membership) throw notFound('An active membership');
  // A family dependent's membership follows the payer's dates (S04 round 2).
  assertNotDependent(membership, 'be frozen');

  const rules = membership.productSnapshot.freeze;
  const outcome = applyFreeze({
    endsOn: membership.endsOn,
    freezeDays: days,
    // Days a scheduled pause holds are spoken for (S04 pause wallet).
    daysUsed: membership.freezeDaysUsed + reservedPauseDays(ctx.tenantId, membership.id),
    maxDaysPerTerm: rules.maxDaysPerTerm,
    minDaysPerFreeze: rules.minDaysPerFreeze,
    extendsExpiry: rules.extendsExpiry,
    allowed: rules.allowed,
  });

  if (!outcome.ok) throw precondition(outcome.message);

  const transition = canTransition({ from: 'active', to: 'frozen', reason, actorRole: 'staff' });
  if (!transition.ok) throw conflict(transition.message);

  transact(() => {
    db.update(schema.memberships)
      .set({
        state: 'frozen',
        endsOn: outcome.newEndsOn,
        freezeDaysUsed: outcome.daysUsed,
        // The member's own gym decides which day the freeze began.
        freezeStartedOn: isoDate(now(), branchTimeZone(ctx.tenantId, member.homeBranchId)),
        freezeEndsOn: addDays(isoDate(now(), branchTimeZone(ctx.tenantId, member.homeBranchId)), days),
        updatedAt: now(),
        version: membership.version + 1,
      })
      .where(eq(schema.memberships.id, membership.id))
      .run();

    db.insert(schema.membershipEvents)
      .values({
        id: id('mev'),
        tenantId: ctx.tenantId,
        membershipId: membership.id,
        fromState: 'active',
        toState: 'frozen',
        reason,
        actorId: ctx.userId,
        actorName: ctx.name,
        source: 'staff',
        effectiveAt: now(),
      })
      .run();

    db.update(schema.members).set({ lifecycle: 'frozen', updatedAt: now() }).where(eq(schema.members.id, memberId)).run();

    audit(ctx, {
      action: 'membership.frozen',
      entityType: 'member',
      entityId: memberId,
      entityLabel: membership.productName,
      reason,
      before: { state: 'active', endsOn: membership.endsOn, freezeDaysUsed: membership.freezeDaysUsed },
      after: { state: 'frozen', endsOn: outcome.newEndsOn, freezeDaysUsed: outcome.daysUsed },
    });
  });

  emit({
    tenantId: ctx.tenantId,
    channel: channels.member(memberId),
    topic: 'membership.state_changed',
    payload: { membershipId: membership.id, from: 'active', to: 'frozen' },
  });

  return c.json({
    ok: true,
    newEndsOn: outcome.newEndsOn,
    freezeDaysUsed: outcome.daysUsed,
    message: rules.extendsExpiry
      ? `Frozen for ${days} days. The end date moved to ${outcome.newEndsOn}.`
      : `Frozen for ${days} days. This plan does not extend the end date.`,
  });
});

membersRoutes.post('/:memberId/unfreeze', validate('json', z.object({ reason: z.string().min(4) })), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'membership.manage');
  const memberId = c.req.param('memberId');
  const { reason } = c.req.valid('json');

  requireAssignedMember(ctx, loadMemberInScope(ctx, memberId).trainerId);
  reconcileMembershipDates(memberId);

  const membership = db
    .select()
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.tenantId, ctx.tenantId),
        eq(schema.memberships.memberId, memberId),
        eq(schema.memberships.state, 'frozen'),
      ),
    )
    .get();
  if (!membership) throw notFound('A frozen membership');
  // A family dependent's membership follows the payer's dates (S04 round 2).
  assertNotDependent(membership, 'be unfrozen');

  transact(() => {
    db.update(schema.memberships)
      .set({ state: 'active', freezeStartedOn: null, freezeEndsOn: null, updatedAt: now(), version: membership.version + 1 })
      .where(eq(schema.memberships.id, membership.id))
      .run();
    db.insert(schema.membershipEvents)
      .values({
        id: id('mev'),
        tenantId: ctx.tenantId,
        membershipId: membership.id,
        fromState: 'frozen',
        toState: 'active',
        reason,
        actorId: ctx.userId,
        actorName: ctx.name,
        source: 'staff',
        effectiveAt: now(),
      })
      .run();
    db.update(schema.members).set({ lifecycle: 'active', updatedAt: now() }).where(eq(schema.members.id, memberId)).run();
    audit(ctx, {
      action: 'membership.unfrozen',
      entityType: 'member',
      entityId: memberId,
      entityLabel: membership.productName,
      reason,
      before: { state: 'frozen' },
      after: { state: 'active' },
    });
    // Ending a freeze cannot extend a term whose purchased expiry has passed.
    reconcileMembershipDates(memberId);
  });

  const state = db.select({ state: schema.memberships.state }).from(schema.memberships)
    .where(eq(schema.memberships.id, membership.id)).get()!.state;
  return c.json({ ok: true, state, message: state === 'active'
    ? 'Membership is active again.'
    : `Freeze ended. Membership is ${state}; its original term rules still apply.` });
});

const CancelBody = z.object({
  reason: z.string().min(4),
  immediate: z.boolean().default(false),
});

membersRoutes.post('/:memberId/cancel', validate('json', CancelBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'membership.manage');
  const memberId = c.req.param('memberId');
  const { reason, immediate } = c.req.valid('json');

  const cancellingMember = loadMemberInScope(ctx, memberId);
  requireAssignedMember(ctx, cancellingMember.trainerId);
  reconcileMembershipDates(memberId);

  const membership = db
    .select()
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.tenantId, ctx.tenantId),
        eq(schema.memberships.memberId, memberId),
        sql`${schema.memberships.state} not in ('cancelled','expired')`,
      ),
    )
    .get();
  if (!membership) throw notFound('An active membership');

  if (!immediate && membership.state === 'grace') {
    throw precondition('Scheduled cancellation is unavailable during grace. Settle outstanding invoices and resolve renewal with reception, or cancel immediately.');
  }

  if (!immediate && membership.state === 'frozen') {
    throw precondition('Unfreeze this membership before scheduling cancellation, or cancel it immediately.');
  }

  const policy = membership.productSnapshot.cancellation;
  // A notice period is counted in the member's own calendar. Counting it in
  // India's moves the end of the notice by a day for every gym that is not
  // there, which is the difference between a refundable cancellation and one
  // that is a day late.
  const cancelTz = branchTimeZone(ctx.tenantId, cancellingMember.homeBranchId);
  const effectiveOn = immediate
    ? isoDate(now(), cancelTz)
    : addDays(isoDate(now(), cancelTz), policy.noticeDays);

  const target = immediate || policy.noticeDays === 0 ? 'cancelled' : 'cancel_scheduled';
  const transition = canTransition({
    from: membership.state as 'active',
    to: target,
    reason,
    actorRole: 'staff',
  });
  if (!transition.ok) throw conflict(transition.message);

  transact(() => {
    db.update(schema.memberships)
      .set({
        state: target,
        cancelEffectiveOn: effectiveOn,
        autoRenew: false,
        updatedAt: now(),
        version: membership.version + 1,
      })
      .where(eq(schema.memberships.id, membership.id))
      .run();

    if (target === 'cancelled') {
      db.update(schema.members).set({ lifecycle: 'former', updatedAt: now() })
        .where(eq(schema.members.id, memberId)).run();
    }

    db.insert(schema.membershipEvents)
      .values({
        id: id('mev'),
        tenantId: ctx.tenantId,
        membershipId: membership.id,
        fromState: membership.state,
        toState: target,
        reason,
        actorId: ctx.userId,
        actorName: ctx.name,
        source: 'staff',
        effectiveAt: now(),
      })
      .run();

    audit(ctx, {
      action: immediate ? 'membership.cancelled' : 'membership.cancel_scheduled',
      entityType: 'member',
      entityId: memberId,
      entityLabel: membership.productName,
      reason,
      before: { state: membership.state, autoRenew: membership.autoRenew },
      after: { state: target, cancelEffectiveOn: effectiveOn },
    });
    emitIntegrationEvent({
      tenantId: ctx.tenantId,
      type: 'membership.cancelled',
      data: { membershipId: membership.id, memberId, immediate, state: target, effectiveOn },
    });
  });

  emit({
    tenantId: ctx.tenantId,
    channel: channels.member(memberId),
    topic: 'membership.state_changed',
    payload: { membershipId: membership.id, from: membership.state, to: target },
  });

  return c.json({
    ok: true,
    effectiveOn,
    message: target === 'cancelled'
      ? 'Cancelled with immediate effect. Access ends now.'
      : `Cancellation scheduled for ${effectiveOn}, after the ${policy.noticeDays}-day notice period. Access continues until then.`,
  });
});

const NoteBody = z.object({
  memberNotes: z.string().max(4000).optional(),
  staffNotes: z.string().max(4000).optional(),
  version: z.number().int(),
});

membersRoutes.patch('/:memberId/notes', validate('json', NoteBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'member.edit');
  const memberId = c.req.param('memberId');
  const body = c.req.valid('json');

  const member = loadMemberInScope(ctx, memberId);
  requireAssignedMember(ctx, member.trainerId);
  reconcileMembershipDates(memberId);

  // Optimistic concurrency: someone else's edit must not vanish silently.
  if (member.version !== body.version) {
    throw conflict('Someone else changed this member while you were editing. Reload to see their version.');
  }

  if (body.staffNotes !== undefined) requirePermission(ctx, 'member.notes.private');

  db.update(schema.members)
    .set({
      ...(body.memberNotes !== undefined ? { memberNotes: body.memberNotes } : {}),
      ...(body.staffNotes !== undefined ? { staffNotes: body.staffNotes } : {}),
      version: member.version + 1,
      updatedAt: now(),
    })
    .where(eq(schema.members.id, memberId))
    .run();

  audit(ctx, {
    action: 'member.notes_updated',
    entityType: 'member',
    entityId: memberId,
    entityLabel: member.memberNo,
    before: { memberNotes: member.memberNotes, staffNotes: member.staffNotes },
    after: { memberNotes: body.memberNotes ?? member.memberNotes, staffNotes: body.staffNotes ?? member.staffNotes },
  });

  return c.json({ ok: true, version: member.version + 1 });
});
