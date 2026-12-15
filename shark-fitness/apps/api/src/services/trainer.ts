import { auditHealthRead, mayReadHealth } from './health-notes.js';
import { and, asc, desc, eq, gte, inArray, isNull, lt, ne } from 'drizzle-orm';
import type {
  DietPlanBody,
  DietPlanView,
  MeasurementView,
  TrainerClientDetail,
  TrainerClientRow,
  TrainerClientsView,
  TrainerMeasurementBody,
  TrainerNoteView,
  TrainerTodayView,
} from '@shark/contracts';
import { can } from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchTimeZone } from '../lib/branch-time.js';
import { branchScope, requirePermission, type RequestContext } from '../lib/context.js';
import { invalid, notFound } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { isoDate, localDayRange, now } from '../lib/time.js';
import { isLicensed } from './licences.js';
import { loadMemberInScope } from './members.js';
import { bookingView, ptClientIds, refuse, staffNames } from './pt.js';

/**
 * The trainer's console (S07, PRD-v3 §8): today's classes and PT sessions,
 * "my clients", and per client the coach diet plan, private notes and
 * trainer-entered measurements.
 *
 * A trainer's client is a member assigned to them (`members.trainer_id`, the
 * training assignment) or one whose PT is with them (`ptClientIds`). Anyone
 * else is "not found" to a trainer. Managers reach every member in their
 * branches through the same calls.
 *
 * Private notes (`training.notes.private`) are read by their author and by
 * managers who hold the permission; a trainer never reads another trainer's.
 * They are never served on a member route. Writes and reads are audited.
 */

type MemberRow = typeof schema.members.$inferSelect;

function requireStaff(ctx: RequestContext): string {
  if (!ctx.staffId) throw refuse('NOT_STAFF', 'Your account has no staff record.', 'PRECONDITION_FAILED');
  return ctx.staffId;
}

function memberName(member: MemberRow): string {
  return `${member.firstName} ${member.lastName}`;
}

/** How this member is the caller's client, if they are. */
function clientVia(ctx: RequestContext, member: MemberRow, ptClients?: Set<string>): Array<'assigned' | 'pt'> {
  const via: Array<'assigned' | 'pt'> = [];
  if (!ctx.staffId) return via;
  if (member.trainerId === ctx.staffId) via.push('assigned');
  const pt = ptClients ?? (isLicensed(ctx.tenantId, 'pt') ? ptClientIds(ctx.tenantId, ctx.staffId) : new Set<string>());
  if (pt.has(member.id)) via.push('pt');
  return via;
}

/**
 * The member, if the caller may coach them: in branch scope, and for a
 * trainer one of their own clients. Anyone else is "not found".
 */
export function loadClient(ctx: RequestContext, memberId: string): { member: MemberRow; via: Array<'assigned' | 'pt'> } {
  requirePermission(ctx, 'training.view');
  const member = loadMemberInScope(ctx, memberId);
  const via = clientVia(ctx, member);
  if (ctx.role === 'trainer' && via.length === 0) throw notFound('That member');
  return { member, via };
}

/* ============================================================================
   Today
   ========================================================================= */

export function trainerToday(ctx: RequestContext, date: string | undefined): TrainerTodayView {
  requirePermission(ctx, 'staff.commission.own');
  const staffId = requireStaff(ctx);
  const staff = db.select().from(schema.staff).where(and(eq(schema.staff.tenantId, ctx.tenantId), eq(schema.staff.id, staffId))).get();
  if (!staff) throw notFound('Your staff record');
  const branchId = ctx.activeBranchId ?? staff.branchIds.find((b) => branchScope(ctx).includes(b)) ?? null;
  const timeZone = branchTimeZone(ctx.tenantId, branchId);
  const day = date ?? isoDate(now(), timeZone);
  const range = localDayRange(day, day, timeZone);
  const classesLicensed = isLicensed(ctx.tenantId, 'classes');
  const ptLicensed = isLicensed(ctx.tenantId, 'pt');
  const scope = branchScope(ctx);

  const classes = classesLicensed && scope.length > 0
    ? db
        .select({ session: schema.classSessions, name: schema.classTypes.name })
        .from(schema.classSessions)
        .innerJoin(schema.classTypes, eq(schema.classTypes.id, schema.classSessions.classTypeId))
        .where(
          and(
            eq(schema.classSessions.tenantId, ctx.tenantId),
            eq(schema.classSessions.trainerId, staffId),
            inArray(schema.classSessions.branchId, scope),
            gte(schema.classSessions.startsAt, range.from),
            lt(schema.classSessions.startsAt, range.to),
          ),
        )
        .orderBy(asc(schema.classSessions.startsAt))
        .all()
        .map(({ session, name }) => ({
          id: session.id,
          name,
          branchId: session.branchId,
          startsAt: new Date(session.startsAt).toISOString(),
          endsAt: new Date(session.endsAt).toISOString(),
          booked: session.booked,
          capacity: session.capacity,
          state: session.state,
          substitute: session.substituteFor !== null,
        }))
    : [];

  let ptSessions: TrainerTodayView['ptSessions'] = null;
  if (ptLicensed) {
    const names = staffNames(ctx.tenantId);
    ptSessions = scope.length === 0 ? [] : db
      .select()
      .from(schema.appointments)
      .where(
        and(
          eq(schema.appointments.tenantId, ctx.tenantId),
          eq(schema.appointments.trainerId, staffId),
          eq(schema.appointments.kind, 'pt'),
          inArray(schema.appointments.branchId, scope),
          gte(schema.appointments.startsAt, range.from),
          lt(schema.appointments.startsAt, range.to),
        ),
      )
      .orderBy(asc(schema.appointments.startsAt))
      .all()
      .map((row) => bookingView(row, { staff: names }));
  }
  return { date: day, timeZone, branchId, classes, ptSessions, classesLicensed, ptLicensed };
}

/* ============================================================================
   My clients
   ========================================================================= */

export function trainerClients(ctx: RequestContext): TrainerClientsView {
  requirePermission(ctx, 'training.view');
  const staffId = requireStaff(ctx);
  const ptLicensed = isLicensed(ctx.tenantId, 'pt');
  const pt = ptLicensed ? ptClientIds(ctx.tenantId, staffId) : new Set<string>();
  const scope = branchScope(ctx);
  if (scope.length === 0) return { items: [], ptLicensed };
  const assigned = db
    .select()
    .from(schema.members)
    .where(and(eq(schema.members.tenantId, ctx.tenantId), eq(schema.members.trainerId, staffId), isNull(schema.members.deletedAt), isNull(schema.members.mergedIntoId)))
    .all();
  const ptOnlyIds = [...pt].filter((memberId) => !assigned.some((m) => m.id === memberId));
  const ptOnly = ptOnlyIds.length
    ? db
        .select()
        .from(schema.members)
        .where(and(eq(schema.members.tenantId, ctx.tenantId), inArray(schema.members.id, ptOnlyIds), isNull(schema.members.deletedAt), isNull(schema.members.mergedIntoId)))
        .all()
    : [];
  const members = [...assigned, ...ptOnly].filter((member) => scope.includes(member.homeBranchId));
  const ids = members.map((m) => m.id);
  const programs = ids.length
    ? db
        .select({ memberId: schema.assignments.memberId, name: schema.programs.name })
        .from(schema.assignments)
        .innerJoin(schema.programs, eq(schema.programs.id, schema.assignments.programId))
        .where(and(eq(schema.assignments.tenantId, ctx.tenantId), inArray(schema.assignments.memberId, ids), eq(schema.assignments.state, 'active')))
        .all()
    : [];
  const atMs = now();
  const upcoming = ptLicensed && ids.length
    ? db
        .select({ memberId: schema.appointments.memberId, startsAt: schema.appointments.startsAt })
        .from(schema.appointments)
        .where(
          and(
            eq(schema.appointments.tenantId, ctx.tenantId),
            eq(schema.appointments.trainerId, staffId),
            eq(schema.appointments.state, 'booked'),
            inArray(schema.appointments.memberId, ids),
            gte(schema.appointments.startsAt, atMs),
          ),
        )
        .orderBy(asc(schema.appointments.startsAt))
        .all()
    : [];
  const items: TrainerClientRow[] = members
    .map((member) => {
      const next = upcoming.find((row) => row.memberId === member.id);
      return {
        memberId: member.id,
        memberNo: member.memberNo,
        name: memberName(member),
        homeBranchId: member.homeBranchId,
        via: clientVia(ctx, member, pt),
        activeProgram: programs.find((row) => row.memberId === member.id)?.name ?? null,
        nextPtAt: next ? new Date(next.startsAt).toISOString() : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { items, ptLicensed };
}

/* ============================================================================
   Diet plans
   ========================================================================= */

function dietView(row: typeof schema.dietPlans.$inferSelect, names: Map<string, string>): DietPlanView {
  return {
    id: row.id,
    memberId: row.memberId,
    trainerId: row.trainerId,
    trainerName: names.get(row.trainerId) ?? '',
    version: row.version,
    kcal: row.kcal,
    proteinG: row.proteinG,
    carbsG: row.carbsG,
    fatG: row.fatG,
    waterMl: row.waterMl,
    meals: row.meals,
    notes: row.notes,
    state: row.state,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export function activeDietPlan(tenantId: string, memberId: string): DietPlanView | null {
  const row = db
    .select()
    .from(schema.dietPlans)
    .where(and(eq(schema.dietPlans.tenantId, tenantId), eq(schema.dietPlans.memberId, memberId), eq(schema.dietPlans.state, 'active')))
    .orderBy(desc(schema.dietPlans.version))
    .get();
  return row ? dietView(row, staffNames(tenantId)) : null;
}

export function dietPlanHistory(ctx: RequestContext, memberId: string): { items: DietPlanView[] } {
  const { member } = loadClient(ctx, memberId);
  const names = staffNames(ctx.tenantId);
  return {
    items: db
      .select()
      .from(schema.dietPlans)
      .where(and(eq(schema.dietPlans.tenantId, ctx.tenantId), eq(schema.dietPlans.memberId, member.id)))
      .orderBy(desc(schema.dietPlans.version))
      .all()
      .map((row) => dietView(row, names)),
  };
}

/** Saves a new version of a client's diet plan; the previous one is superseded, never edited. */
export function saveDietPlan(ctx: RequestContext, memberId: string, body: DietPlanBody): DietPlanView {
  requirePermission(ctx, 'training.assign');
  const staffId = requireStaff(ctx);
  const { member } = loadClient(ctx, memberId);
  const hasTarget = [body.kcal, body.proteinG, body.carbsG, body.fatG, body.waterMl].some((value) => value !== null) || body.meals.length > 0 || body.notes.length > 0;
  if (!hasTarget) throw invalid('A diet plan needs at least one target, a meal note or a note.');
  const atMs = now();
  return transact(() => {
    const current = db
      .select()
      .from(schema.dietPlans)
      .where(and(eq(schema.dietPlans.tenantId, ctx.tenantId), eq(schema.dietPlans.memberId, member.id)))
      .orderBy(desc(schema.dietPlans.version))
      .get();
    db.update(schema.dietPlans)
      .set({ state: 'superseded', endedAt: atMs })
      .where(and(eq(schema.dietPlans.tenantId, ctx.tenantId), eq(schema.dietPlans.memberId, member.id), eq(schema.dietPlans.state, 'active')))
      .run();
    const row = {
      id: id('dpl'),
      tenantId: ctx.tenantId,
      memberId: member.id,
      trainerId: staffId,
      version: (current?.version ?? 0) + 1,
      kcal: body.kcal,
      proteinG: body.proteinG,
      carbsG: body.carbsG,
      fatG: body.fatG,
      waterMl: body.waterMl,
      meals: body.meals,
      notes: body.notes,
      state: 'active',
      createdById: ctx.userId,
      createdAt: atMs,
      endedAt: null,
    };
    db.insert(schema.dietPlans).values(row).run();
    audit(ctx, {
      action: 'diet_plan.saved',
      entityType: 'diet_plan',
      entityId: row.id,
      entityLabel: member.memberNo,
      branchId: member.homeBranchId,
      before: current ? { version: current.version } : null,
      after: { version: row.version, kcal: row.kcal, proteinG: row.proteinG, carbsG: row.carbsG, fatG: row.fatG, waterMl: row.waterMl, meals: row.meals.length },
    });
    return dietView(row, staffNames(ctx.tenantId));
  });
}

/* ============================================================================
   Private notes
   ========================================================================= */

/** Whether the caller reads every note on the member, or only their own. */
function readsAllNotes(ctx: RequestContext): boolean {
  return ctx.role !== 'trainer' && can(ctx.role, 'training.notes.private');
}

export function listNotes(ctx: RequestContext, memberId: string): { items: TrainerNoteView[]; scope: 'own' | 'all' } {
  requirePermission(ctx, 'training.notes.private');
  const { member } = loadClient(ctx, memberId);
  const all = readsAllNotes(ctx);
  const staffId = ctx.staffId ?? '';
  const rows = db
    .select()
    .from(schema.trainerNotes)
    .where(
      and(
        eq(schema.trainerNotes.tenantId, ctx.tenantId),
        eq(schema.trainerNotes.memberId, member.id),
        all ? undefined : eq(schema.trainerNotes.authorStaffId, staffId),
      ),
    )
    .orderBy(desc(schema.trainerNotes.createdAt))
    .all();
  const names = staffNames(ctx.tenantId);
  audit(ctx, {
    action: 'trainer_notes.viewed',
    entityType: 'member',
    entityId: member.id,
    entityLabel: member.memberNo,
    branchId: member.homeBranchId,
    after: { count: rows.length, scope: all ? 'all' : 'own' },
  });
  return {
    scope: all ? 'all' : 'own',
    items: rows.map((row) => ({
      id: row.id,
      memberId: row.memberId,
      authorStaffId: row.authorStaffId,
      authorName: names.get(row.authorStaffId) ?? '',
      body: row.body,
      createdAt: new Date(row.createdAt).toISOString(),
    })),
  };
}

export function addNote(ctx: RequestContext, memberId: string, body: string): TrainerNoteView {
  requirePermission(ctx, 'training.notes.private');
  const staffId = requireStaff(ctx);
  const { member } = loadClient(ctx, memberId);
  const atMs = now();
  const row = { id: id('tnt'), tenantId: ctx.tenantId, branchId: member.homeBranchId, memberId: member.id, authorStaffId: staffId, body, createdAt: atMs };
  transact(() => {
    db.insert(schema.trainerNotes).values(row).run();
    // The note's text stays out of the audit log: the log is read more widely than the note.
    audit(ctx, { action: 'trainer_note.created', entityType: 'trainer_note', entityId: row.id, entityLabel: member.memberNo, branchId: member.homeBranchId, after: { length: body.length } });
  });
  return { id: row.id, memberId: row.memberId, authorStaffId: staffId, authorName: staffNames(ctx.tenantId).get(staffId) ?? '', body, createdAt: new Date(atMs).toISOString() };
}

/* ============================================================================
   Measurements
   ========================================================================= */

export function measurementRows(tenantId: string, memberId: string): MeasurementView[] {
  const names = staffNames(tenantId);
  return db
    .select()
    .from(schema.measurements)
    .where(and(eq(schema.measurements.tenantId, tenantId), eq(schema.measurements.memberId, memberId)))
    .orderBy(desc(schema.measurements.takenOn), asc(schema.measurements.source))
    .limit(60)
    .all()
    .map((row) => ({
      id: row.id,
      takenOn: row.takenOn,
      weightKg: row.weightKg,
      bodyFatPct: row.bodyFatPct,
      chestCm: row.chestCm,
      waistCm: row.waistCm,
      hipsCm: row.hipsCm,
      armCm: row.armCm,
      thighCm: row.thighCm,
      source: row.source,
      enteredBy: row.source === 'trainer' ? ('trainer' as const) : ('member' as const),
      recordedByName: row.recordedByStaffId ? names.get(row.recordedByStaffId) ?? null : null,
    }));
}

/** A trainer's reading for a client. One per client per day from trainers; a
 *  second on the same day corrects it. It sits beside the member's own. */
export function addTrainerMeasurement(ctx: RequestContext, memberId: string, body: TrainerMeasurementBody): { measurement: MeasurementView; replaced: boolean } {
  requirePermission(ctx, 'training.assign');
  const staffId = requireStaff(ctx);
  const { member } = loadClient(ctx, memberId);
  const today = isoDate(now(), branchTimeZone(ctx.tenantId, member.homeBranchId));
  if (body.takenOn > today) throw invalid('A measurement cannot be dated in the future.');
  const values = {
    weightKg: body.weightKg,
    bodyFatPct: body.bodyFatPct,
    chestCm: body.chestCm,
    waistCm: body.waistCm,
    hipsCm: body.hipsCm,
    armCm: body.armCm,
    thighCm: body.thighCm,
  };
  if (Object.values(values).every((value) => value === null)) throw invalid('Enter a weight or one of the tape measurements.');
  const atMs = now();
  return transact(() => {
    const existing = db
      .select()
      .from(schema.measurements)
      .where(and(eq(schema.measurements.tenantId, ctx.tenantId), eq(schema.measurements.memberId, member.id), eq(schema.measurements.takenOn, body.takenOn), eq(schema.measurements.source, 'trainer')))
      .get();
    const rowId = existing?.id ?? id('msr');
    if (existing) {
      db.update(schema.measurements).set({ ...values, recordedByStaffId: staffId }).where(eq(schema.measurements.id, existing.id)).run();
    } else {
      db.insert(schema.measurements)
        .values({ id: rowId, tenantId: ctx.tenantId, memberId: member.id, takenOn: body.takenOn, ...values, leanMassKg: null, source: 'trainer', outlier: false, createdAt: atMs, recordedByStaffId: staffId })
        .run();
    }
    audit(ctx, {
      action: existing ? 'measurement.corrected_by_trainer' : 'measurement.recorded_by_trainer',
      entityType: 'measurement',
      entityId: rowId,
      entityLabel: member.memberNo,
      branchId: member.homeBranchId,
      after: { takenOn: body.takenOn },
    });
    const measurement = measurementRows(ctx.tenantId, member.id).find((row) => row.id === rowId)!;
    return { measurement, replaced: Boolean(existing) };
  });
}

/* ============================================================================
   Client detail
   ========================================================================= */

export function clientDetail(ctx: RequestContext, memberId: string): TrainerClientDetail {
  const { member, via } = loadClient(ctx, memberId);
  const health = mayReadHealth(ctx, member);
  if (health) auditHealthRead(ctx, member, 'measurements');
  const ptLicensed = isLicensed(ctx.tenantId, 'pt');
  const assignments = db
    .select({ id: schema.assignments.id, programName: schema.programs.name, programVersion: schema.assignments.programVersion, state: schema.assignments.state, startsOn: schema.assignments.startsOn })
    .from(schema.assignments)
    .innerJoin(schema.programs, eq(schema.programs.id, schema.assignments.programId))
    .where(and(eq(schema.assignments.tenantId, ctx.tenantId), eq(schema.assignments.memberId, member.id), ne(schema.assignments.state, 'replaced')))
    .orderBy(desc(schema.assignments.createdAt))
    .limit(5)
    .all();
  const names = staffNames(ctx.tenantId);
  const ptSessions = ptLicensed
    ? db
        .select()
        .from(schema.appointments)
        .where(
          and(
            eq(schema.appointments.tenantId, ctx.tenantId),
            eq(schema.appointments.memberId, member.id),
            eq(schema.appointments.kind, 'pt'),
            ctx.role === 'trainer' ? eq(schema.appointments.trainerId, ctx.staffId ?? '') : undefined,
          ),
        )
        .orderBy(desc(schema.appointments.startsAt))
        .limit(20)
        .all()
        .map((row) => bookingView(row, { member, staff: names }))
    : null;
  return {
    member: { id: member.id, memberNo: member.memberNo, name: memberName(member), homeBranchId: member.homeBranchId, trainerId: member.trainerId },
    via,
    // Assigning a program reuses the training assignment, which needs the
    // trainer to be the member's assigned trainer (a manager may always).
    canAssignProgram: can(ctx.role, 'training.assign') && (ctx.role !== 'trainer' || member.trainerId === ctx.staffId),
    canReadNotes: can(ctx.role, 'training.notes.private'),
    assignments,
    dietPlan: activeDietPlan(ctx.tenantId, member.id),
    // S11: health data. The owner and the member's own trainer only, and the read is logged.
    measurements: health ? measurementRows(ctx.tenantId, member.id) : null,
    ptSessions,
    ptLicensed,
  };
}
