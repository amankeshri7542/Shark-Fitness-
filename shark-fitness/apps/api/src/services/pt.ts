import { and, asc, desc, eq, gte, inArray, lt, ne, or } from 'drizzle-orm';
import type {
  PtAvailabilityExceptionBody,
  PtAvailabilityExceptionView,
  PtAvailabilityView,
  PtAvailabilityWindowBody,
  PtAvailabilityWindowView,
  PtBookingView,
  PtOpenSlots,
  PtPolicyBody,
  PtPolicyView,
} from '@shark/contracts';
import {
  PT_AVAILABILITY_MAX_DAYS,
  PT_POLICY_MAX_HOURS,
  can,
  minuteLabel,
  packCoversTrainer,
  ptBookable,
  ptCancelOutcome,
  ptPolicyOf,
  slotsForDay,
  validatePtPolicy,
  windowProblem,
  windowsOverlap,
  type AvailabilityException,
  type CreditLot,
  type PtPolicy,
} from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchTimeZone } from '../lib/branch-time.js';
import { branchScope, requirePermission, type RequestContext } from '../lib/context.js';
import { AppError, invalid, notFound } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { addDays, isoDate, localClockOnDay, localDayRange, now, startOfLocalDay } from '../lib/time.js';
import { balanceOfLots, creditBalance, restoreSpend, spendCredits } from './credit-ledger.js';
import { loadMemberInScope, memberBranchIds } from './members.js';

/**
 * Personal training (S07, PRD-v3 §8): trainer availability, PT sessions booked
 * ahead against it, cancellation, the session log, and the gym's PT policy.
 *
 * - **Availability** is a trainer's weekly windows per branch plus dated
 *   exceptions, set by the trainer for themselves or by a manager
 *   (`schedule.manage`). Reception (`pt.manage` without `schedule.manage`)
 *   books against it and cannot change it.
 * - **A booking** must land exactly on an open slot. One PT credit is
 *   *reserved* at booking (a ledger debit against a lot bound to that trainer
 *   or to no trainer, still valid on the session's date) and becomes *spent*
 *   when the trainer completes the session (attended or no-show). Cancelling
 *   gives it back to the lot it came from, unless the member cancels inside the
 *   gym's late-cancel window (default: none, so always back).
 * - **No double booking.** The service refuses a taken slot, and the database
 *   refuses it again inside the inserting transaction (migration 0034
 *   triggers), so two requests for one slot cannot both succeed.
 * - **Trainers** act on their own sessions and availability only. Another
 *   trainer's are "not found", never "forbidden".
 *
 * Refusals carry `error.details.code`.
 */

type AppointmentRow = typeof schema.appointments.$inferSelect;
type MemberRow = typeof schema.members.$inferSelect;
type StaffRow = typeof schema.staff.$inferSelect;

/** Booking states that hold the trainer's time. */
export const PT_HOLDING_STATES = ['booked', 'attended', 'no_show'] as const;

export function refuse(code: string, message: string, kind: 'CONFLICT' | 'VALIDATION_FAILED' | 'PRECONDITION_FAILED' | 'ENTITLEMENT_MISSING' = 'CONFLICT', details: Record<string, unknown> = {}): AppError {
  return new AppError(kind, message, { details: { code, ...details } });
}

/* ============================================================================
   Policy (`tenants.policy.pt`)
   ========================================================================= */

function tenantPolicy(tenantId: string): Record<string, unknown> {
  const tenant = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get();
  if (!tenant) throw notFound('That gym');
  return (tenant.policy ?? {}) as Record<string, unknown>;
}

export function ptPolicy(tenantId: string): PtPolicy {
  return ptPolicyOf(tenantPolicy(tenantId).pt);
}

export function ptPolicyView(ctx: RequestContext): PtPolicyView {
  requirePermission(ctx, 'pt.manage');
  return { ...ptPolicy(ctx.tenantId), maxHours: PT_POLICY_MAX_HOURS };
}

export function updatePtPolicy(ctx: RequestContext, body: PtPolicyBody): PtPolicyView {
  requirePermission(ctx, 'settings.manage');
  const checked = validatePtPolicy(body);
  if (!checked.ok) throw invalid(checked.message);
  const policy = tenantPolicy(ctx.tenantId);
  const before = ptPolicyOf(policy.pt);
  const atMs = now();
  transact(() => {
    db.update(schema.tenants)
      .set({ policy: { ...policy, pt: checked.policy } as never, updatedAt: atMs })
      .where(eq(schema.tenants.id, ctx.tenantId))
      .run();
    audit(ctx, {
      action: 'tenant.pt_policy_updated',
      entityType: 'tenant',
      entityId: ctx.tenantId,
      entityLabel: 'Personal training rules',
      before: { ...before },
      after: { ...checked.policy },
    });
  });
  return { ...checked.policy, maxHours: PT_POLICY_MAX_HOURS };
}

/* ============================================================================
   Trainers
   ========================================================================= */

export interface TrainerRecord {
  staff: StaffRow;
  name: string;
}

/** An active trainer of this gym, or "not found". */
export function loadTrainer(tenantId: string, trainerId: string): TrainerRecord {
  const row = db
    .select({ staff: schema.staff, name: schema.users.name, role: schema.users.role, accountState: schema.users.accountState })
    .from(schema.staff)
    .innerJoin(schema.users, eq(schema.users.id, schema.staff.userId))
    .where(and(eq(schema.staff.tenantId, tenantId), eq(schema.staff.id, trainerId)))
    .get();
  if (!row || row.role !== 'trainer' || row.staff.employmentStatus !== 'active' || row.accountState !== 'active') {
    throw notFound('That trainer');
  }
  return { staff: row.staff, name: row.name };
}

export function staffNames(tenantId: string): Map<string, string> {
  return new Map(
    db
      .select({ id: schema.staff.id, name: schema.users.name })
      .from(schema.staff)
      .innerJoin(schema.users, eq(schema.users.id, schema.staff.userId))
      .where(eq(schema.staff.tenantId, tenantId))
      .all()
      .map((row) => [row.id, row.name]),
  );
}

/**
 * The trainer a staff request acts for. A trainer acts only for themselves:
 * naming anyone else is "not found". Other staff name the trainer (a trainer
 * signed in as such may leave it out).
 */
export function trainerForStaff(ctx: RequestContext, requested: string | undefined | null): TrainerRecord {
  if (ctx.role === 'trainer') {
    if (!ctx.staffId) throw refuse('NOT_STAFF', 'Your account has no staff record.', 'PRECONDITION_FAILED');
    if (requested && requested !== ctx.staffId) throw notFound('That trainer');
    return loadTrainer(ctx.tenantId, ctx.staffId);
  }
  const trainerId = requested ?? ctx.staffId;
  if (!trainerId) throw invalid('Choose a trainer.');
  const trainer = loadTrainer(ctx.tenantId, trainerId);
  if (!trainer.staff.branchIds.some((branchId) => branchScope(ctx).includes(branchId))) throw notFound('That trainer');
  return trainer;
}

function requireTrainerAtBranch(trainer: TrainerRecord, branchId: string): void {
  if (!trainer.staff.branchIds.includes(branchId)) {
    throw refuse('PT_TRAINER_NOT_AT_BRANCH', `${trainer.name} does not work at that branch.`, 'VALIDATION_FAILED');
  }
}

function requireActiveBranch(tenantId: string, branchId: string): void {
  const branch = db
    .select({ state: schema.branches.state })
    .from(schema.branches)
    .where(and(eq(schema.branches.tenantId, tenantId), eq(schema.branches.id, branchId)))
    .get();
  if (!branch || branch.state === 'archived') throw notFound('That branch');
}

/** Staff may change a trainer's availability when it is their own, or when they manage the schedule. */
function requireAvailabilityEditor(ctx: RequestContext, trainer: TrainerRecord): void {
  requirePermission(ctx, 'pt.manage');
  if (ctx.staffId === trainer.staff.id) return;
  if (!can(ctx.role, 'schedule.manage')) {
    throw new AppError('FORBIDDEN', 'Only the trainer or a manager can change a trainer\'s availability.');
  }
}

/** Trainers who can be booked at a branch (active, working there). */
export function trainersAt(tenantId: string, branchId: string): Array<{ trainerId: string; name: string; hasAvailability: boolean }> {
  const rows = db
    .select({ staff: schema.staff, name: schema.users.name, role: schema.users.role, accountState: schema.users.accountState })
    .from(schema.staff)
    .innerJoin(schema.users, eq(schema.users.id, schema.staff.userId))
    .where(and(eq(schema.staff.tenantId, tenantId), eq(schema.staff.employmentStatus, 'active')))
    .all()
    .filter((row) => row.role === 'trainer' && row.accountState === 'active' && row.staff.branchIds.includes(branchId));
  const withWindows = new Set(
    db
      .select({ trainerId: schema.trainerAvailability.trainerId })
      .from(schema.trainerAvailability)
      .where(and(eq(schema.trainerAvailability.tenantId, tenantId), eq(schema.trainerAvailability.branchId, branchId), eq(schema.trainerAvailability.state, 'active')))
      .all()
      .map((row) => row.trainerId),
  );
  return rows
    .map((row) => ({ trainerId: row.staff.id, name: row.name, hasAvailability: withWindows.has(row.staff.id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/* ============================================================================
   Availability
   ========================================================================= */

function windowView(row: typeof schema.trainerAvailability.$inferSelect): PtAvailabilityWindowView {
  return { id: row.id, trainerId: row.trainerId, branchId: row.branchId, weekday: row.weekday, startMinute: row.startMinute, endMinute: row.endMinute, slotMinutes: row.slotMinutes };
}

function exceptionView(row: typeof schema.trainerAvailabilityExceptions.$inferSelect): PtAvailabilityExceptionView {
  return {
    id: row.id,
    trainerId: row.trainerId,
    branchId: row.branchId,
    onDate: row.onDate,
    kind: row.kind as 'off' | 'extra',
    startMinute: row.startMinute,
    endMinute: row.endMinute,
    slotMinutes: row.slotMinutes,
    reason: row.reason,
  };
}

function activeWindows(tenantId: string, trainerId: string) {
  return db
    .select()
    .from(schema.trainerAvailability)
    .where(and(eq(schema.trainerAvailability.tenantId, tenantId), eq(schema.trainerAvailability.trainerId, trainerId), eq(schema.trainerAvailability.state, 'active')))
    .orderBy(asc(schema.trainerAvailability.weekday), asc(schema.trainerAvailability.startMinute))
    .all();
}

export function availabilityView(ctx: RequestContext, trainerId: string | undefined, branchId: string): PtAvailabilityView {
  requirePermission(ctx, 'pt.manage');
  const trainer = trainerForStaff(ctx, trainerId);
  branchScope(ctx, branchId);
  const today = isoDate(now(), branchTimeZone(ctx.tenantId, branchId));
  const windows = activeWindows(ctx.tenantId, trainer.staff.id).filter((row) => row.branchId === branchId);
  const exceptions = db
    .select()
    .from(schema.trainerAvailabilityExceptions)
    .where(
      and(
        eq(schema.trainerAvailabilityExceptions.tenantId, ctx.tenantId),
        eq(schema.trainerAvailabilityExceptions.trainerId, trainer.staff.id),
        eq(schema.trainerAvailabilityExceptions.branchId, branchId),
        eq(schema.trainerAvailabilityExceptions.state, 'active'),
        gte(schema.trainerAvailabilityExceptions.onDate, today),
      ),
    )
    .orderBy(asc(schema.trainerAvailabilityExceptions.onDate))
    .all();
  return {
    trainerId: trainer.staff.id,
    trainerName: trainer.name,
    branchId,
    timeZone: branchTimeZone(ctx.tenantId, branchId),
    windows: windows.map(windowView),
    exceptions: exceptions.map(exceptionView),
    canEdit: can(ctx.role, 'pt.manage') && (ctx.staffId === trainer.staff.id || can(ctx.role, 'schedule.manage')),
  };
}

export function addAvailabilityWindow(ctx: RequestContext, body: PtAvailabilityWindowBody): PtAvailabilityWindowView {
  requirePermission(ctx, 'pt.manage');
  const trainer = trainerForStaff(ctx, body.trainerId);
  requireAvailabilityEditor(ctx, trainer);
  branchScope(ctx, body.branchId);
  requireActiveBranch(ctx.tenantId, body.branchId);
  requireTrainerAtBranch(trainer, body.branchId);
  const problem = windowProblem(body);
  if (problem) throw refuse('PT_WINDOW_INVALID', problem, 'VALIDATION_FAILED');
  return transact(() => {
    // A trainer cannot be in two places at once: windows on the same weekday
    // may not overlap at any branch.
    const clash = activeWindows(ctx.tenantId, trainer.staff.id).find((row) => row.weekday === body.weekday && windowsOverlap(row, body));
    if (clash) {
      throw refuse('PT_WINDOW_OVERLAP', `That overlaps ${minuteLabel(clash.startMinute)}–${minuteLabel(clash.endMinute)} on the same day.`, 'CONFLICT', { windowId: clash.id });
    }
    const atMs = now();
    const row = {
      id: id('pta'),
      tenantId: ctx.tenantId,
      branchId: body.branchId,
      trainerId: trainer.staff.id,
      weekday: body.weekday,
      startMinute: body.startMinute,
      endMinute: body.endMinute,
      slotMinutes: body.slotMinutes,
      state: 'active',
      createdById: ctx.userId,
      createdAt: atMs,
      updatedAt: atMs,
    };
    db.insert(schema.trainerAvailability).values(row).run();
    audit(ctx, {
      action: 'pt.availability_window_added',
      entityType: 'trainer_availability',
      entityId: row.id,
      entityLabel: trainer.name,
      branchId: body.branchId,
      after: { weekday: body.weekday, start: minuteLabel(body.startMinute), end: minuteLabel(body.endMinute), slotMinutes: body.slotMinutes },
    });
    return windowView(row);
  });
}

export function removeAvailabilityWindow(ctx: RequestContext, windowId: string): { id: string; removed: true } {
  requirePermission(ctx, 'pt.manage');
  const row = db
    .select()
    .from(schema.trainerAvailability)
    .where(and(eq(schema.trainerAvailability.tenantId, ctx.tenantId), eq(schema.trainerAvailability.id, windowId)))
    .get();
  if (!row || row.state !== 'active') throw notFound('That availability');
  if (ctx.role === 'trainer' && row.trainerId !== ctx.staffId) throw notFound('That availability');
  if (!branchScope(ctx).includes(row.branchId)) throw notFound('That availability');
  const trainer = loadTrainer(ctx.tenantId, row.trainerId);
  requireAvailabilityEditor(ctx, trainer);
  transact(() => {
    db.update(schema.trainerAvailability).set({ state: 'removed', updatedAt: now() }).where(eq(schema.trainerAvailability.id, row.id)).run();
    audit(ctx, {
      action: 'pt.availability_window_removed',
      entityType: 'trainer_availability',
      entityId: row.id,
      entityLabel: trainer.name,
      branchId: row.branchId,
      before: { weekday: row.weekday, start: minuteLabel(row.startMinute), end: minuteLabel(row.endMinute) },
    });
  });
  return { id: row.id, removed: true };
}

export function addAvailabilityException(ctx: RequestContext, body: PtAvailabilityExceptionBody): PtAvailabilityExceptionView {
  requirePermission(ctx, 'pt.manage');
  const trainer = trainerForStaff(ctx, body.trainerId);
  requireAvailabilityEditor(ctx, trainer);
  branchScope(ctx, body.branchId);
  requireActiveBranch(ctx.tenantId, body.branchId);
  requireTrainerAtBranch(trainer, body.branchId);
  const today = isoDate(now(), branchTimeZone(ctx.tenantId, body.branchId));
  if (body.onDate < today) throw refuse('PT_EXCEPTION_IN_PAST', 'Choose today or a later date.', 'VALIDATION_FAILED');
  if (body.kind === 'off') {
    const whole = body.startMinute === null && body.endMinute === null;
    const part = body.startMinute !== null && body.endMinute !== null && body.endMinute > body.startMinute;
    if (!whole && !part) throw refuse('PT_WINDOW_INVALID', 'Time off is a whole day (no times) or a start and an end.', 'VALIDATION_FAILED');
  } else {
    if (body.startMinute === null || body.endMinute === null || body.slotMinutes === null) {
      throw refuse('PT_WINDOW_INVALID', 'Extra availability needs a start, an end and a session length.', 'VALIDATION_FAILED');
    }
    const problem = windowProblem({ startMinute: body.startMinute, endMinute: body.endMinute, slotMinutes: body.slotMinutes });
    if (problem) throw refuse('PT_WINDOW_INVALID', problem, 'VALIDATION_FAILED');
  }
  const atMs = now();
  const row = {
    id: id('ptx'),
    tenantId: ctx.tenantId,
    branchId: body.branchId,
    trainerId: trainer.staff.id,
    onDate: body.onDate,
    kind: body.kind,
    startMinute: body.startMinute,
    endMinute: body.endMinute,
    slotMinutes: body.kind === 'extra' ? body.slotMinutes : null,
    reason: body.reason,
    state: 'active',
    createdById: ctx.userId,
    createdAt: atMs,
    updatedAt: atMs,
  };
  transact(() => {
    db.insert(schema.trainerAvailabilityExceptions).values(row).run();
    audit(ctx, {
      action: 'pt.availability_exception_added',
      entityType: 'trainer_availability_exception',
      entityId: row.id,
      entityLabel: trainer.name,
      branchId: body.branchId,
      after: { onDate: body.onDate, kind: body.kind, startMinute: body.startMinute, endMinute: body.endMinute },
    });
  });
  return exceptionView(row);
}

export function removeAvailabilityException(ctx: RequestContext, exceptionId: string): { id: string; removed: true } {
  requirePermission(ctx, 'pt.manage');
  const row = db
    .select()
    .from(schema.trainerAvailabilityExceptions)
    .where(and(eq(schema.trainerAvailabilityExceptions.tenantId, ctx.tenantId), eq(schema.trainerAvailabilityExceptions.id, exceptionId)))
    .get();
  if (!row || row.state !== 'active') throw notFound('That exception');
  if (ctx.role === 'trainer' && row.trainerId !== ctx.staffId) throw notFound('That exception');
  if (!branchScope(ctx).includes(row.branchId)) throw notFound('That exception');
  const trainer = loadTrainer(ctx.tenantId, row.trainerId);
  requireAvailabilityEditor(ctx, trainer);
  transact(() => {
    db.update(schema.trainerAvailabilityExceptions).set({ state: 'removed', updatedAt: now() }).where(eq(schema.trainerAvailabilityExceptions.id, row.id)).run();
    audit(ctx, {
      action: 'pt.availability_exception_removed',
      entityType: 'trainer_availability_exception',
      entityId: row.id,
      entityLabel: trainer.name,
      branchId: row.branchId,
      before: { onDate: row.onDate, kind: row.kind },
    });
  });
  return { id: row.id, removed: true };
}

/* ============================================================================
   Open slots
   ========================================================================= */

/** Monday = 0, from a calendar date (the weekday of a date does not depend on any zone). */
export function weekdayOf(isoDay: string): number {
  return (new Date(`${isoDay}T00:00:00Z`).getUTCDay() + 6) % 7;
}

/** A branch-local minute on a date as an instant (minute 1440 is the next midnight). */
function instantOf(isoDay: string, minute: number, timeZone: string): number {
  if (minute >= 24 * 60) return startOfLocalDay(addDays(isoDay, 1), timeZone);
  return localClockOnDay(isoDay, minuteLabel(minute), timeZone);
}

interface Busy {
  from: number;
  to: number;
}

/** Everything that already holds a trainer's time in [from, to): PT bookings
 *  (any branch), classes they teach, and recorded unavailability. */
function trainerBusy(tenantId: string, trainerId: string, from: number, to: number, ignoreAppointmentId?: string): Busy[] {
  const appointments = db
    .select({ id: schema.appointments.id, from: schema.appointments.startsAt, to: schema.appointments.endsAt })
    .from(schema.appointments)
    .where(
      and(
        eq(schema.appointments.tenantId, tenantId),
        eq(schema.appointments.trainerId, trainerId),
        eq(schema.appointments.source, 'booking'),
        inArray(schema.appointments.state, [...PT_HOLDING_STATES]),
        lt(schema.appointments.startsAt, to),
        gte(schema.appointments.endsAt, from),
      ),
    )
    .all()
    .filter((row) => row.id !== ignoreAppointmentId);
  const classes = db
    .select({ from: schema.classSessions.startsAt, to: schema.classSessions.endsAt })
    .from(schema.classSessions)
    .where(
      and(
        eq(schema.classSessions.tenantId, tenantId),
        eq(schema.classSessions.trainerId, trainerId),
        ne(schema.classSessions.state, 'cancelled'),
        lt(schema.classSessions.startsAt, to),
        gte(schema.classSessions.endsAt, from),
      ),
    )
    .all();
  const away = db
    .select({ from: schema.staffUnavailability.startsAt, to: schema.staffUnavailability.endsAt })
    .from(schema.staffUnavailability)
    .where(
      and(
        eq(schema.staffUnavailability.tenantId, tenantId),
        eq(schema.staffUnavailability.staffId, trainerId),
        eq(schema.staffUnavailability.state, 'active'),
        lt(schema.staffUnavailability.startsAt, to),
        gte(schema.staffUnavailability.endsAt, from),
      ),
    )
    .all();
  return [...appointments, ...classes, ...away];
}

export interface OpenSlot {
  startsAt: number;
  endsAt: number;
}

/** Free, bookable slots for one trainer at one branch from `fromDay` for `days` days. */
export function openSlotsFor(tenantId: string, trainer: TrainerRecord, branchId: string, fromDay: string, days: number, atMs = now()): Array<{ date: string; slots: OpenSlot[] }> {
  const timeZone = branchTimeZone(tenantId, branchId);
  const policy = ptPolicy(tenantId);
  const span = Math.min(Math.max(1, days), PT_AVAILABILITY_MAX_DAYS);
  const lastDay = addDays(fromDay, span - 1);
  const range = localDayRange(fromDay, lastDay, timeZone);
  const windows = activeWindows(tenantId, trainer.staff.id).filter((row) => row.branchId === branchId);
  const exceptions = db
    .select()
    .from(schema.trainerAvailabilityExceptions)
    .where(
      and(
        eq(schema.trainerAvailabilityExceptions.tenantId, tenantId),
        eq(schema.trainerAvailabilityExceptions.trainerId, trainer.staff.id),
        eq(schema.trainerAvailabilityExceptions.branchId, branchId),
        eq(schema.trainerAvailabilityExceptions.state, 'active'),
        gte(schema.trainerAvailabilityExceptions.onDate, fromDay),
      ),
    )
    .all()
    .filter((row) => row.onDate <= lastDay);
  const busy = trainerBusy(tenantId, trainer.staff.id, range.from, range.to);

  const out: Array<{ date: string; slots: OpenSlot[] }> = [];
  for (let offset = 0; offset < span; offset += 1) {
    const date = addDays(fromDay, offset);
    const weekday = weekdayOf(date);
    const dayExceptions: AvailabilityException[] = exceptions
      .filter((row) => row.onDate === date)
      .map((row) =>
        row.kind === 'extra'
          ? { kind: 'extra' as const, startMinute: row.startMinute ?? 0, endMinute: row.endMinute ?? 0, slotMinutes: row.slotMinutes ?? 0 }
          : { kind: 'off' as const, startMinute: row.startMinute, endMinute: row.endMinute },
      );
    const slots = slotsForDay(windows.filter((row) => row.weekday === weekday), dayExceptions)
      .map((slot) => ({ startsAt: instantOf(date, slot.startMinute, timeZone), endsAt: instantOf(date, slot.endMinute, timeZone) }))
      .filter((slot) => ptBookable(policy, slot.startsAt, atMs))
      .filter((slot) => !busy.some((b) => b.from < slot.endsAt && b.to > slot.startsAt));
    out.push({ date, slots });
  }
  return out;
}

export function openSlotsView(tenantId: string, trainer: TrainerRecord, branchId: string, fromDay: string | undefined, days: number | undefined): PtOpenSlots {
  const timeZone = branchTimeZone(tenantId, branchId);
  const today = isoDate(now(), timeZone);
  const start = fromDay && fromDay > today ? fromDay : today;
  return {
    trainerId: trainer.staff.id,
    trainerName: trainer.name,
    branchId,
    timeZone,
    days: openSlotsFor(tenantId, trainer, branchId, start, days ?? 7).map((day) => ({
      date: day.date,
      slots: day.slots.map((slot) => ({ startsAt: new Date(slot.startsAt).toISOString(), endsAt: new Date(slot.endsAt).toISOString() })),
    })),
  };
}

export function staffOpenSlots(ctx: RequestContext, query: { trainerId?: string; branchId: string; from?: string; days?: number }): PtOpenSlots {
  requirePermission(ctx, 'pt.manage');
  const trainer = trainerForStaff(ctx, query.trainerId);
  branchScope(ctx, query.branchId);
  requireTrainerAtBranch(trainer, query.branchId);
  return openSlotsView(ctx.tenantId, trainer, query.branchId, query.from, query.days);
}

/* ============================================================================
   Credits: which PT lots a session with this trainer may draw on
   ========================================================================= */

function packTrainers(memberId: string): Map<string, string | null> {
  return new Map(
    db
      .select({ id: schema.creditPacks.id, trainerId: schema.creditPacks.trainerId })
      .from(schema.creditPacks)
      .where(and(eq(schema.creditPacks.memberId, memberId), eq(schema.creditPacks.creditKind, 'pt')))
      .all()
      .map((row) => [row.id, row.trainerId]),
  );
}

/** Lots bound to this trainer or to none. A grant with no pack (a referral
 *  reward, an old seed row) is bound to nobody. */
export function lotFilterForTrainer(memberId: string, trainerId: string): (lot: CreditLot) => boolean {
  const bound = packTrainers(memberId);
  return (lot) => packCoversTrainer(lot.packId ? bound.get(lot.packId) ?? null : null, trainerId);
}

/** Why a member cannot pay for a session with this trainer on this date, or null. */
function creditProblem(member: MemberRow, trainer: TrainerRecord, sessionDay: string, today: string): AppError | null {
  const balance = creditBalance(member.id, 'pt', today);
  if (balance.usable <= 0) return refuse('PT_NO_CREDIT', 'There are no personal training credits to book with. A PT pack is needed first.', 'ENTITLEMENT_MISSING');
  const forTrainer = balanceOfLots(balance, lotFilterForTrainer(member.id, trainer.staff.id));
  if (forTrainer.usable <= 0) {
    return refuse('PT_CREDIT_BOUND_TO_OTHER_TRAINER', `The PT credits held are for another trainer, not ${trainer.name}.`, 'ENTITLEMENT_MISSING');
  }
  const validOnDay = balanceOfLots(forTrainer, (lot) => lot.expiresOn === null || lot.expiresOn >= sessionDay);
  if (validOnDay.usable <= 0) {
    return refuse('PT_CREDIT_EXPIRES_BEFORE_SESSION', 'The PT credits that could pay for this session expire before it. Choose an earlier date.', 'ENTITLEMENT_MISSING');
  }
  return null;
}

/* ============================================================================
   Bookings
   ========================================================================= */

export function bookingView(row: AppointmentRow, names: { member?: MemberRow | null; staff: Map<string, string> }): PtBookingView {
  const member = names.member ?? db.select().from(schema.members).where(eq(schema.members.id, row.memberId)).get() ?? null;
  return {
    id: row.id,
    source: row.source === 'booking' ? 'booking' : 'log',
    memberId: row.memberId,
    memberName: member ? `${member.firstName} ${member.lastName}` : '',
    memberNo: member?.memberNo ?? '',
    trainerId: row.trainerId,
    trainerName: names.staff.get(row.trainerId) ?? '',
    branchId: row.branchId,
    startsAt: new Date(row.startsAt).toISOString(),
    endsAt: new Date(row.endsAt).toISOString(),
    state: row.state,
    creditState: (row.creditState as PtBookingView['creditState']) ?? (row.source === 'log' && row.creditsUsed > 0 ? 'spent' : null),
    creditsUsed: row.creditsUsed,
    bookedBy: (row.bookedBy as PtBookingView['bookedBy']) ?? null,
    bookingNote: row.bookingNote,
    notes: row.notes,
    cancelledAt: row.cancelledAt === null ? null : new Date(row.cancelledAt).toISOString(),
    cancelReason: row.cancelReason,
    completedAt: row.completedAt === null ? null : new Date(row.completedAt).toISOString(),
  };
}

function isTriggerRefusal(error: unknown): boolean {
  return String(error).includes('PT_TRAINER_DOUBLE_BOOKED');
}

export interface BookInput {
  member: MemberRow;
  trainerId: string;
  branchId: string;
  startsAt: string;
  note: string | null;
  idempotencyKey: string;
  by: 'member' | 'staff';
}

/**
 * Books a PT session on an open slot and reserves one credit for it.
 * Idempotent on the key: a repeat with the same booking answers with it.
 */
export function bookPtSession(ctx: RequestContext, input: BookInput): { booking: PtBookingView; replayed: boolean } {
  const { member } = input;
  const startsAt = Date.parse(input.startsAt);
  if (!Number.isFinite(startsAt)) throw invalid('Choose a slot time.');

  const replay = (): { booking: PtBookingView; replayed: boolean } | null => {
    const prior = db
      .select()
      .from(schema.appointments)
      .where(and(eq(schema.appointments.tenantId, ctx.tenantId), eq(schema.appointments.idempotencyKey, input.idempotencyKey)))
      .get();
    if (!prior) return null;
    if (prior.memberId !== member.id || prior.trainerId !== input.trainerId || prior.startsAt !== startsAt) {
      throw new AppError('IDEMPOTENCY_MISMATCH', 'That request key was already used for a different booking.');
    }
    return { booking: bookingView(prior, { member, staff: staffNames(ctx.tenantId) }), replayed: true };
  };
  const early = replay();
  if (early) return early;

  const trainer = loadTrainer(ctx.tenantId, input.trainerId);
  requireActiveBranch(ctx.tenantId, input.branchId);
  requireTrainerAtBranch(trainer, input.branchId);
  if (!memberBranchIds(member).includes(input.branchId)) {
    throw refuse('PT_BRANCH_NOT_MEMBERS', 'PT can be booked at the member\'s own branches only.', 'VALIDATION_FAILED');
  }
  const timeZone = branchTimeZone(ctx.tenantId, input.branchId);
  const sessionDay = isoDate(startsAt, timeZone);
  const atMs = now();
  const today = isoDate(atMs, timeZone);

  return transact(() => {
    const raced = replay();
    if (raced) return raced;

    const day = openSlotsFor(ctx.tenantId, trainer, input.branchId, sessionDay, 1, atMs)[0];
    const slot = day?.slots.find((candidate) => candidate.startsAt === startsAt);
    if (!slot) throw refuse('PT_SLOT_UNAVAILABLE', 'That slot is not open any more. Choose another time.');

    const memberClash = db
      .select({ id: schema.appointments.id })
      .from(schema.appointments)
      .where(
        and(
          eq(schema.appointments.tenantId, ctx.tenantId),
          eq(schema.appointments.memberId, member.id),
          eq(schema.appointments.state, 'booked'),
          lt(schema.appointments.startsAt, slot.endsAt),
          gte(schema.appointments.endsAt, slot.startsAt + 1),
        ),
      )
      .get();
    if (memberClash) throw refuse('PT_MEMBER_DOUBLE_BOOKED', 'This member already has a PT session at that time.');

    const problem = creditProblem(member, trainer, sessionDay, today);
    if (problem) throw problem;

    const appointmentId = id('apt');
    try {
      db.insert(schema.appointments)
        .values({
          id: appointmentId,
          tenantId: ctx.tenantId,
          branchId: input.branchId,
          memberId: member.id,
          trainerId: trainer.staff.id,
          kind: 'pt',
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          state: 'booked',
          creditsUsed: 1,
          notes: null,
          createdAt: atMs,
          source: 'booking',
          bookedBy: input.by,
          bookedByUserId: ctx.userId,
          idempotencyKey: input.idempotencyKey,
          creditState: 'reserved',
          bookingNote: input.note,
          updatedAt: atMs,
        })
        .run();
    } catch (error) {
      if (isTriggerRefusal(error)) throw refuse('PT_TRAINER_DOUBLE_BOOKED', `${trainer.name} was booked for that time a moment ago. Choose another slot.`);
      throw error;
    }
    const filter = lotFilterForTrainer(member.id, trainer.staff.id);
    spendCredits(
      ctx.tenantId,
      member.id,
      'pt',
      1,
      { reason: 'Reserved for a personal training session', refType: 'appointment', refId: appointmentId },
      today,
      atMs,
      (lot) => filter(lot) && (lot.expiresOn === null || lot.expiresOn >= sessionDay),
    );
    audit(ctx, {
      action: 'pt_session.booked',
      entityType: 'appointment',
      entityId: appointmentId,
      entityLabel: `${member.firstName} ${member.lastName}`,
      branchId: input.branchId,
      after: { trainerId: trainer.staff.id, startsAt: new Date(slot.startsAt).toISOString(), by: input.by, creditState: 'reserved' },
    });
    const row = db.select().from(schema.appointments).where(eq(schema.appointments.id, appointmentId)).get()!;
    return { booking: bookingView(row, { member, staff: staffNames(ctx.tenantId) }), replayed: false };
  });
}

/** Staff booking for a member: the member must be in scope, and a trainer may book only for themselves. */
export function staffBookPt(ctx: RequestContext, body: { memberId: string; trainerId: string; branchId: string; startsAt: string; note: string | null }, idempotencyKey: string) {
  requirePermission(ctx, 'pt.manage');
  const trainer = trainerForStaff(ctx, body.trainerId);
  branchScope(ctx, body.branchId);
  const member = loadMemberInScope(ctx, body.memberId);
  return bookPtSession(ctx, { member, trainerId: trainer.staff.id, branchId: body.branchId, startsAt: body.startsAt, note: body.note, idempotencyKey, by: 'staff' });
}

export function loadAppointmentForStaff(ctx: RequestContext, appointmentId: string): AppointmentRow {
  requirePermission(ctx, 'pt.manage');
  const row = db
    .select()
    .from(schema.appointments)
    .where(and(eq(schema.appointments.tenantId, ctx.tenantId), eq(schema.appointments.id, appointmentId), eq(schema.appointments.kind, 'pt')))
    .get();
  if (!row) throw notFound('That PT session');
  if (ctx.role === 'trainer' && row.trainerId !== ctx.staffId) throw notFound('That PT session');
  if (!branchScope(ctx).includes(row.branchId)) throw notFound('That PT session');
  return row;
}

/**
 * Cancels a booked session. The credit goes back to the lot it came from,
 * keeping that lot's expiry, unless the member cancels inside the gym's
 * late-cancel window. A cancellation by staff (the gym's side) always gives
 * it back.
 */
export function cancelPtSession(ctx: RequestContext, row: AppointmentRow, input: { reason: string | null; by: 'member' | 'staff' }): PtBookingView {
  const atMs = now();
  return transact(() => {
    const fresh = db.select().from(schema.appointments).where(eq(schema.appointments.id, row.id)).get()!;
    if (fresh.source !== 'booking' || fresh.state !== 'booked') {
      throw refuse('PT_NOT_CANCELLABLE', 'Only a booked session that has not happened can be cancelled.');
    }
    const outcome = input.by === 'member' ? ptCancelOutcome(ptPolicy(ctx.tenantId), fresh.startsAt, atMs) : 'refund';
    const state = outcome === 'forfeit' ? 'late_cancelled' : 'cancelled';
    const creditState = outcome === 'forfeit' ? 'forfeited' : 'refunded';
    db.update(schema.appointments)
      .set({ state, creditState, cancelledAt: atMs, cancelledByUserId: ctx.userId, cancelReason: input.reason, updatedAt: atMs, creditsUsed: outcome === 'forfeit' ? fresh.creditsUsed : 0 })
      .where(and(eq(schema.appointments.id, fresh.id), eq(schema.appointments.state, 'booked')))
      .run();
    const restored =
      outcome === 'refund'
        ? restoreSpend(ctx.tenantId, fresh.memberId, { refType: 'appointment', refId: fresh.id }, 'PT session cancelled, credit returned', atMs)
        : 0;
    audit(ctx, {
      action: outcome === 'forfeit' ? 'pt_session.late_cancelled' : 'pt_session.cancelled',
      entityType: 'appointment',
      entityId: fresh.id,
      branchId: fresh.branchId,
      reason: input.reason,
      before: { state: fresh.state, creditState: fresh.creditState },
      after: { state, creditState, creditsReturned: restored, by: input.by },
    });
    return bookingView(db.select().from(schema.appointments).where(eq(schema.appointments.id, fresh.id)).get()!, { staff: staffNames(ctx.tenantId) });
  });
}

/** The trainer (or a manager) closes a session: attended or no-show, with the session log. The reserved credit is spent. */
export function completePtSession(ctx: RequestContext, appointmentId: string, input: { outcome: 'attended' | 'no_show'; notes: string | null }): PtBookingView {
  const row = loadAppointmentForStaff(ctx, appointmentId);
  const atMs = now();
  return transact(() => {
    const fresh = db.select().from(schema.appointments).where(eq(schema.appointments.id, row.id)).get()!;
    if (fresh.source !== 'booking' || fresh.state !== 'booked') {
      throw refuse('PT_NOT_COMPLETABLE', 'Only a booked session can be marked attended or a no-show, once.');
    }
    if (fresh.startsAt > atMs) throw refuse('PT_NOT_STARTED', 'A session can be closed once it has started.', 'PRECONDITION_FAILED');
    db.update(schema.appointments)
      .set({ state: input.outcome, creditState: 'spent', notes: input.notes, completedAt: atMs, completedByUserId: ctx.userId, updatedAt: atMs })
      .where(and(eq(schema.appointments.id, fresh.id), eq(schema.appointments.state, 'booked')))
      .run();
    audit(ctx, {
      action: 'pt_session.completed',
      entityType: 'appointment',
      entityId: fresh.id,
      branchId: fresh.branchId,
      before: { state: fresh.state, creditState: fresh.creditState },
      after: { state: input.outcome, creditState: 'spent', notesWritten: input.notes !== null && input.notes.length > 0 },
    });
    return bookingView(db.select().from(schema.appointments).where(eq(schema.appointments.id, fresh.id)).get()!, { staff: staffNames(ctx.tenantId) });
  });
}

export interface SessionListQuery {
  trainerId?: string;
  memberId?: string;
  from?: string;
  to?: string;
  state?: string;
  limit?: number;
}

/** The session log: PT sessions (booked ahead and recorded after the fact) in scope. */
export function listPtSessions(ctx: RequestContext, query: SessionListQuery): { items: PtBookingView[] } {
  requirePermission(ctx, 'pt.manage');
  const trainerId = ctx.role === 'trainer' ? ctx.staffId ?? '' : query.trainerId;
  if (ctx.role === 'trainer' && query.trainerId && query.trainerId !== ctx.staffId) throw notFound('That trainer');
  if (query.memberId) loadMemberInScope(ctx, query.memberId);
  const scope = branchScope(ctx);
  if (scope.length === 0) return { items: [] };
  const rows = db
    .select()
    .from(schema.appointments)
    .where(
      and(
        eq(schema.appointments.tenantId, ctx.tenantId),
        eq(schema.appointments.kind, 'pt'),
        inArray(schema.appointments.branchId, scope),
        trainerId ? eq(schema.appointments.trainerId, trainerId) : undefined,
        query.memberId ? eq(schema.appointments.memberId, query.memberId) : undefined,
        query.from ? gte(schema.appointments.startsAt, Date.parse(query.from)) : undefined,
        query.to ? lt(schema.appointments.startsAt, Date.parse(query.to)) : undefined,
        query.state ? eq(schema.appointments.state, query.state) : undefined,
      ),
    )
    .orderBy(desc(schema.appointments.startsAt))
    .limit(Math.min(query.limit ?? 100, 200))
    .all();
  const names = staffNames(ctx.tenantId);
  return { items: rows.map((row) => bookingView(row, { staff: names })) };
}

/* ============================================================================
   The member's side
   ========================================================================= */

export function memberSelf(ctx: RequestContext): MemberRow {
  const member = db
    .select()
    .from(schema.members)
    .where(and(eq(schema.members.tenantId, ctx.tenantId), eq(schema.members.id, ctx.memberId ?? '')))
    .get();
  if (!member) throw notFound('Your membership account');
  return member;
}

export function memberPtSessions(ctx: RequestContext): { items: PtBookingView[]; credits: { usable: number; byTrainer: Array<{ trainerId: string | null; usable: number }> } } {
  const member = memberSelf(ctx);
  const rows = db
    .select()
    .from(schema.appointments)
    .where(and(eq(schema.appointments.tenantId, ctx.tenantId), eq(schema.appointments.memberId, member.id), eq(schema.appointments.kind, 'pt')))
    .orderBy(desc(schema.appointments.startsAt))
    .limit(100)
    .all();
  const names = staffNames(ctx.tenantId);
  const today = isoDate(now(), branchTimeZone(ctx.tenantId, member.homeBranchId));
  const balance = creditBalance(member.id, 'pt', today);
  const bound = packTrainers(member.id);
  const byTrainer = new Map<string | null, number>();
  for (const lot of balance.lots) {
    if (lot.usable <= 0) continue;
    const trainerId = lot.packId ? bound.get(lot.packId) ?? null : null;
    byTrainer.set(trainerId, (byTrainer.get(trainerId) ?? 0) + lot.usable);
  }
  return {
    // The member sees the trainer's session log only as "notes"; private trainer notes are a different table and never here.
    items: rows.map((row) => bookingView(row, { member, staff: names })),
    credits: { usable: balance.usable, byTrainer: [...byTrainer.entries()].map(([trainerId, usable]) => ({ trainerId, usable })) },
  };
}

export function memberCancel(ctx: RequestContext, appointmentId: string, reason: string | null): PtBookingView {
  const member = memberSelf(ctx);
  const row = db
    .select()
    .from(schema.appointments)
    .where(and(eq(schema.appointments.tenantId, ctx.tenantId), eq(schema.appointments.id, appointmentId), eq(schema.appointments.memberId, member.id)))
    .get();
  if (!row) throw notFound('That PT session');
  return cancelPtSession(ctx, row, { reason, by: 'member' });
}

/** Trainers a member can book at one of their branches. */
export function memberTrainers(ctx: RequestContext, branchId: string | undefined) {
  const member = memberSelf(ctx);
  const branches = memberBranchIds(member);
  const chosen = branchId ?? member.homeBranchId;
  if (!branches.includes(chosen)) throw notFound('That branch');
  return { branchId: chosen, items: trainersAt(ctx.tenantId, chosen).filter((row) => row.hasAvailability).map(({ trainerId, name }) => ({ trainerId, name })) };
}

export function memberOpenSlots(ctx: RequestContext, query: { trainerId: string; branchId?: string; from?: string; days?: number }): PtOpenSlots {
  const member = memberSelf(ctx);
  const branchId = query.branchId ?? member.homeBranchId;
  if (!memberBranchIds(member).includes(branchId)) throw notFound('That branch');
  const trainer = loadTrainer(ctx.tenantId, query.trainerId);
  if (!trainer.staff.branchIds.includes(branchId)) throw notFound('That trainer');
  return openSlotsView(ctx.tenantId, trainer, branchId, query.from, query.days);
}

/** Members whose PT is with this trainer: a session in the last 180 days or ahead, or a pack bound to them. */
export function ptClientIds(tenantId: string, trainerId: string, atMs = now()): Set<string> {
  const since = atMs - 180 * 86_400_000;
  const fromSessions = db
    .select({ memberId: schema.appointments.memberId })
    .from(schema.appointments)
    .where(
      and(
        eq(schema.appointments.tenantId, tenantId),
        eq(schema.appointments.trainerId, trainerId),
        eq(schema.appointments.kind, 'pt'),
        gte(schema.appointments.startsAt, since),
        or(inArray(schema.appointments.state, [...PT_HOLDING_STATES]), eq(schema.appointments.state, 'confirmed')),
      ),
    )
    .all()
    .map((row) => row.memberId);
  const fromPacks = db
    .select({ memberId: schema.creditPacks.memberId })
    .from(schema.creditPacks)
    .where(and(eq(schema.creditPacks.tenantId, tenantId), eq(schema.creditPacks.trainerId, trainerId), eq(schema.creditPacks.state, 'active')))
    .all()
    .map((row) => row.memberId);
  return new Set([...fromSessions, ...fromPacks]);
}

/** Checks a PT pack product's trainer binding: only `pt_credits` may name one, and it must be an active trainer of this gym. */
export function checkPackTrainer(tenantId: string, kind: string | undefined, trainerId: string | null | undefined): void {
  if (trainerId === undefined || trainerId === null) return;
  if (kind !== 'pt_credits') throw refuse('PT_TRAINER_ONLY_FOR_PT_PACKS', 'Only a PT pack can be bound to a trainer.', 'VALIDATION_FAILED');
  loadTrainer(tenantId, trainerId);
}
