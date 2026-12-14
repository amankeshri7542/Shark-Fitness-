import { and, desc, eq, gt, gte, inArray, isNull, lt, lte, or } from 'drizzle-orm';
import type {
  ClockBoard,
  ClockBoardRow,
  ClockEntryView,
  CorrectClockBody,
  FrontDeskSettings,
  FrontDeskSettingsView,
  MyClockView,
  ShiftSummary,
} from '@shark/contracts';
import { clockBoardStatus, clockedInLate, frontDeskSettingsOf, minutesBetween, staffClockPolicyOf } from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchScope, requireBranch, type RequestContext } from '../lib/context.js';
import { AppError, conflict, invalid, notFound } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { DAY, iso, isoDate, now, startOfLocalDay } from '../lib/time.js';
import { branchTimeZone } from '../lib/branch-time.js';

/* ============================================================================
   Staff clock-in/out (S05, PRD-v3 §4 "staff attendance"). A record of time
   at a branch, tied to the rostered shift when there is one. Nothing is paid
   from it: payroll is not in scope, and when someone counts as late is the
   owner's setting (`tenants.policy.staffClock.lateAfterMinutes`, off).

   Shift tie: clocking in at a branch picks the person's own shift there that
   has not ended yet and is either under way now (a night shift that began
   before midnight counts) or starts on today's branch-local date, planned or
   confirmed, and marks it in progress; clocking out marks that shift
   completed. No early or late window is invented to match a shift.
   ========================================================================= */

type Entry = typeof schema.staffClockEntries.$inferSelect;
type Shift = typeof schema.shifts.$inferSelect;

function tenantPolicy(tenantId: string): Record<string, unknown> {
  return (db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get()?.policy ?? {}) as Record<string, unknown>;
}

function shiftSummary(shift: Shift | null | undefined): ShiftSummary | null {
  if (!shift) return null;
  return { id: shift.id, branchId: shift.branchId, startsAt: iso(shift.startsAt), endsAt: iso(shift.endsAt), role: shift.role, state: shift.state };
}

function names(tenantId: string) {
  const staffNames = new Map(
    db
      .select({ id: schema.staff.id, name: schema.users.name })
      .from(schema.staff)
      .innerJoin(schema.users, eq(schema.users.id, schema.staff.userId))
      .where(eq(schema.staff.tenantId, tenantId))
      .all()
      .map((row) => [row.id, row.name]),
  );
  const branchNames = new Map(
    db
      .select({ id: schema.branches.id, name: schema.branches.name })
      .from(schema.branches)
      .where(eq(schema.branches.tenantId, tenantId))
      .all()
      .map((row) => [row.id, row.name]),
  );
  return { staffNames, branchNames };
}

function entryViews(tenantId: string, entries: Entry[], atMs = now()): ClockEntryView[] {
  if (entries.length === 0) return [];
  const { staffNames, branchNames } = names(tenantId);
  const { lateAfterMinutes } = staffClockPolicyOf(tenantPolicy(tenantId));
  const shiftIds = entries.map((entry) => entry.shiftId).filter((value): value is string => Boolean(value));
  const shifts = new Map(
    shiftIds.length === 0
      ? []
      : db
          .select()
          .from(schema.shifts)
          .where(and(eq(schema.shifts.tenantId, tenantId), inArray(schema.shifts.id, shiftIds)))
          .all()
          .map((shift) => [shift.id, shift]),
  );
  return entries.map((entry) => ({
    id: entry.id,
    staffId: entry.staffId,
    staffName: staffNames.get(entry.staffId) ?? '',
    branchId: entry.branchId,
    branchName: branchNames.get(entry.branchId) ?? '',
    clockInAt: iso(entry.clockInAt),
    clockOutAt: entry.clockOutAt ? iso(entry.clockOutAt) : null,
    source: entry.source as ClockEntryView['source'],
    shiftId: entry.shiftId,
    note: entry.note,
    minutes: minutesBetween(entry.clockInAt, entry.clockOutAt ?? atMs),
    corrected: entry.correctedAt !== null,
    late: clockedInLate(entry.clockInAt, entry.shiftId ? (shifts.get(entry.shiftId) ?? null) : null, lateAfterMinutes),
  }));
}

function openEntry(tenantId: string, staffId: string): Entry | undefined {
  return db
    .select()
    .from(schema.staffClockEntries)
    .where(and(eq(schema.staffClockEntries.tenantId, tenantId), eq(schema.staffClockEntries.staffId, staffId), isNull(schema.staffClockEntries.clockOutAt)))
    .get();
}

function requireStaff(ctx: RequestContext): string {
  if (!ctx.staffId) {
    throw new AppError('PRECONDITION_FAILED', 'Only a member of staff can clock in.', { details: { code: 'CLOCK_NOT_STAFF' } });
  }
  return ctx.staffId;
}

/** The person's shift at a branch that matches now (see the header). */
function matchingShift(tenantId: string, staffId: string, branchId: string, atMs: number): Shift | undefined {
  const zone = branchTimeZone(tenantId, branchId);
  const dayStart = startOfLocalDay(isoDate(atMs, zone), zone);
  return db
    .select()
    .from(schema.shifts)
    .where(
      and(
        eq(schema.shifts.tenantId, tenantId),
        eq(schema.shifts.staffId, staffId),
        eq(schema.shifts.branchId, branchId),
        inArray(schema.shifts.state, ['planned', 'confirmed']),
        // Under way now, or starting later today.
        or(gte(schema.shifts.startsAt, dayStart), lte(schema.shifts.startsAt, atMs)),
        lt(schema.shifts.startsAt, dayStart + DAY),
        gt(schema.shifts.endsAt, atMs),
      ),
    )
    .orderBy(schema.shifts.startsAt)
    .get();
}

/** The person's shift to show on "My shift": open now or next today, any branch. */
function currentOrNextShift(tenantId: string, staffId: string, atMs: number): Shift | undefined {
  return db
    .select()
    .from(schema.shifts)
    .where(
      and(
        eq(schema.shifts.tenantId, tenantId),
        eq(schema.shifts.staffId, staffId),
        inArray(schema.shifts.state, ['planned', 'confirmed', 'in_progress']),
        gt(schema.shifts.endsAt, atMs),
        lt(schema.shifts.startsAt, atMs + DAY),
      ),
    )
    .orderBy(schema.shifts.startsAt)
    .get();
}

export function myClock(ctx: RequestContext): MyClockView {
  if (!ctx.staffId) return { isStaff: false, open: null, today: [], shift: null, branchIds: ctx.branchIds };
  const atMs = now();
  const recent = db
    .select()
    .from(schema.staffClockEntries)
    .where(
      and(
        eq(schema.staffClockEntries.tenantId, ctx.tenantId),
        eq(schema.staffClockEntries.staffId, ctx.staffId),
        or(isNull(schema.staffClockEntries.clockOutAt), gt(schema.staffClockEntries.clockInAt, atMs - DAY)),
      ),
    )
    .orderBy(desc(schema.staffClockEntries.clockInAt))
    .limit(10)
    .all();
  const views = entryViews(ctx.tenantId, recent, atMs);
  return {
    isStaff: true,
    open: views.find((view) => view.clockOutAt === null) ?? null,
    today: views,
    shift: shiftSummary(currentOrNextShift(ctx.tenantId, ctx.staffId, atMs)),
    branchIds: ctx.branchIds,
  };
}

export function clockIn(ctx: RequestContext, branchId: string): MyClockView {
  const staffId = requireStaff(ctx);
  requireBranch(ctx, branchId);
  const branch = db
    .select({ id: schema.branches.id })
    .from(schema.branches)
    .where(and(eq(schema.branches.id, branchId), eq(schema.branches.tenantId, ctx.tenantId)))
    .get();
  if (!branch) throw notFound('That branch');

  const policy = staffClockPolicyOf(tenantPolicy(ctx.tenantId));
  if (policy.geofence.enabled) {
    // Branches carry no location yet, so a geofence cannot be checked. The
    // settings refuse to turn it on; a policy written some other way fails closed.
    throw new AppError('PRECONDITION_FAILED', 'Clock-in by location is not available yet.', { details: { code: 'CLOCK_GEOFENCE_UNAVAILABLE' } });
  }

  transact(() => {
    const open = openEntry(ctx.tenantId, staffId);
    if (open) {
      if (open.branchId === branchId) return; // Already clocked in here: nothing new.
      throw conflict('You are clocked in at another branch. Clock out there first.', { code: 'CLOCK_OPEN_ELSEWHERE', branchId: open.branchId });
    }
    const atMs = now();
    const shift = matchingShift(ctx.tenantId, staffId, branchId, atMs);
    const entryId = id('clk');
    db.insert(schema.staffClockEntries)
      .values({
        id: entryId,
        tenantId: ctx.tenantId,
        staffId,
        branchId,
        shiftId: shift?.id ?? null,
        clockInAt: atMs,
        clockOutAt: null,
        source: 'self',
        note: null,
        correctedAt: null,
        correctedById: null,
        createdAt: atMs,
        updatedAt: atMs,
      })
      .run();
    if (shift) {
      db.update(schema.shifts)
        .set({ state: 'in_progress' })
        .where(and(eq(schema.shifts.id, shift.id), eq(schema.shifts.tenantId, ctx.tenantId)))
        .run();
      audit(ctx, { action: 'shift.updated', entityType: 'shift', entityId: shift.id, branchId, reason: 'clock_in', before: { state: shift.state }, after: { state: 'in_progress' } });
    }
    audit(ctx, {
      action: 'staff.clocked_in',
      entityType: 'staff',
      entityId: staffId,
      entityLabel: ctx.name,
      branchId,
      after: { entryId, shiftId: shift?.id ?? null },
    });
  });
  return myClock(ctx);
}

export function clockOut(ctx: RequestContext): MyClockView {
  const staffId = requireStaff(ctx);
  transact(() => {
    const open = openEntry(ctx.tenantId, staffId);
    if (!open) return; // Already clocked out: nothing to do.
    const atMs = now();
    closeEntry(ctx, open, atMs);
    audit(ctx, {
      action: 'staff.clocked_out',
      entityType: 'staff',
      entityId: staffId,
      entityLabel: ctx.name,
      branchId: open.branchId,
      after: { entryId: open.id, minutes: minutesBetween(open.clockInAt, atMs) },
    });
  });
  return myClock(ctx);
}

function closeEntry(ctx: RequestContext, entry: Entry, atMs: number): void {
  db.update(schema.staffClockEntries)
    .set({ clockOutAt: atMs, updatedAt: now() })
    .where(and(eq(schema.staffClockEntries.id, entry.id), eq(schema.staffClockEntries.tenantId, ctx.tenantId)))
    .run();
  if (!entry.shiftId) return;
  const shift = db
    .select()
    .from(schema.shifts)
    .where(and(eq(schema.shifts.id, entry.shiftId), eq(schema.shifts.tenantId, ctx.tenantId)))
    .get();
  if (shift?.state === 'in_progress') {
    db.update(schema.shifts)
      .set({ state: 'completed' })
      .where(and(eq(schema.shifts.id, shift.id), eq(schema.shifts.tenantId, ctx.tenantId)))
      .run();
    audit(ctx, { action: 'shift.updated', entityType: 'shift', entityId: shift.id, branchId: shift.branchId, reason: 'clock_out', before: { state: shift.state }, after: { state: 'completed' } });
  }
}

/* — Manager view ————————————————————————————————————————————————————————— */

/**
 * Who is rostered now and whether they clocked in, who is clocked in without
 * a shift, and who is still clocked in after their shift ended; with the
 * last two days of entries for corrections.
 */
export function clockBoard(ctx: RequestContext, query: { branchId?: string }): ClockBoard {
  const scope = branchScope(ctx, query.branchId);
  const atMs = now();
  if (scope.length === 0) return { at: iso(atMs), rows: [], recent: [] };

  const open = db
    .select()
    .from(schema.staffClockEntries)
    .where(and(eq(schema.staffClockEntries.tenantId, ctx.tenantId), inArray(schema.staffClockEntries.branchId, scope), isNull(schema.staffClockEntries.clockOutAt)))
    .all();
  const rostered = db
    .select()
    .from(schema.shifts)
    .where(
      and(
        eq(schema.shifts.tenantId, ctx.tenantId),
        inArray(schema.shifts.branchId, scope),
        inArray(schema.shifts.state, ['planned', 'confirmed', 'in_progress']),
        lt(schema.shifts.startsAt, atMs),
        gt(schema.shifts.endsAt, atMs - DAY),
      ),
    )
    .orderBy(schema.shifts.startsAt)
    .all();
  const openViews = new Map(entryViews(ctx.tenantId, open, atMs).map((view) => [view.staffId, view]));
  const openByStaff = new Map(open.map((entry) => [entry.staffId, entry]));

  const staffIds = [...new Set([...open.map((e) => e.staffId), ...rostered.map((s) => s.staffId)])];
  const people = new Map(
    staffIds.length === 0
      ? []
      : db
          .select({ id: schema.staff.id, name: schema.users.name, role: schema.users.role })
          .from(schema.staff)
          .innerJoin(schema.users, eq(schema.users.id, schema.staff.userId))
          .where(and(eq(schema.staff.tenantId, ctx.tenantId), inArray(schema.staff.id, staffIds)))
          .all()
          .map((row) => [row.id, row]),
  );

  const rows: ClockBoardRow[] = [];
  for (const staffId of staffIds) {
    const entry = openByStaff.get(staffId) ?? null;
    // The shift that explains this person now: the one their open entry is
    // tied to, otherwise one running now, otherwise one that ended while they
    // were still clocked in.
    const shifts = rostered.filter((shift) => shift.staffId === staffId);
    const shift =
      (entry?.shiftId ? shifts.find((s) => s.id === entry.shiftId) : undefined) ??
      shifts.find((s) => s.startsAt <= atMs && atMs < s.endsAt) ??
      (entry ? shifts.find((s) => s.endsAt <= atMs && s.endsAt > entry.clockInAt) : undefined) ??
      null;
    const status = clockBoardStatus({ atMs, shift, openSince: entry?.clockInAt ?? null });
    if (!status) continue;
    const person = people.get(staffId);
    rows.push({
      staffId,
      staffName: person?.name ?? '',
      role: person?.role ?? '',
      shift: shiftSummary(shift),
      entry: openViews.get(staffId) ?? null,
      status,
    });
  }
  const order = { not_clocked_in: 0, shift_over_still_in: 1, clocked_in_no_shift: 2, clocked_in: 3 } as const;
  rows.sort((a, b) => order[a.status] - order[b.status] || a.staffName.localeCompare(b.staffName));

  const recent = db
    .select()
    .from(schema.staffClockEntries)
    .where(and(eq(schema.staffClockEntries.tenantId, ctx.tenantId), inArray(schema.staffClockEntries.branchId, scope), gt(schema.staffClockEntries.clockInAt, atMs - 2 * DAY)))
    .orderBy(desc(schema.staffClockEntries.clockInAt))
    .limit(100)
    .all();

  return { at: iso(atMs), rows, recent: entryViews(ctx.tenantId, recent, atMs) };
}

export function correctClockEntry(ctx: RequestContext, entryId: string, body: CorrectClockBody): ClockEntryView {
  const entry = db
    .select()
    .from(schema.staffClockEntries)
    .where(and(eq(schema.staffClockEntries.id, entryId), eq(schema.staffClockEntries.tenantId, ctx.tenantId)))
    .get();
  if (!entry || !branchScope(ctx).includes(entry.branchId)) throw notFound('That clock entry');
  if (body.clockInAt === undefined && body.clockOutAt === undefined) {
    throw invalid('Give a new clock-in or clock-out time.');
  }
  const atMs = now();
  const clockInAt = body.clockInAt !== undefined ? Date.parse(body.clockInAt) : entry.clockInAt;
  const clockOutAt = body.clockOutAt !== undefined ? Date.parse(body.clockOutAt) : entry.clockOutAt;
  if (clockInAt > atMs || (clockOutAt !== null && clockOutAt > atMs)) {
    throw invalid('A corrected time cannot be in the future.');
  }
  if (clockOutAt !== null && clockOutAt <= clockInAt) {
    throw invalid('Clock-out must be after clock-in.', [{ path: 'clockOutAt', code: 'custom', message: 'Clock-out must be after clock-in.' }]);
  }

  transact(() => {
    db.update(schema.staffClockEntries)
      .set({ clockInAt, clockOutAt, correctedAt: atMs, correctedById: ctx.staffId ?? null, updatedAt: atMs })
      .where(and(eq(schema.staffClockEntries.id, entry.id), eq(schema.staffClockEntries.tenantId, ctx.tenantId)))
      .run();
    if (entry.clockOutAt === null && clockOutAt !== null && entry.shiftId) {
      // Closing an open entry finishes its shift like a clock-out would.
      const shift = db
        .select()
        .from(schema.shifts)
        .where(and(eq(schema.shifts.id, entry.shiftId), eq(schema.shifts.tenantId, ctx.tenantId)))
        .get();
      if (shift?.state === 'in_progress') {
        db.update(schema.shifts).set({ state: 'completed' }).where(and(eq(schema.shifts.id, shift.id), eq(schema.shifts.tenantId, ctx.tenantId))).run();
        audit(ctx, { action: 'shift.updated', entityType: 'shift', entityId: shift.id, branchId: shift.branchId, reason: 'clock_correction', before: { state: shift.state }, after: { state: 'completed' } });
      }
    }
    audit(ctx, {
      action: 'staff.clock_corrected',
      entityType: 'staff',
      entityId: entry.staffId,
      branchId: entry.branchId,
      reason: body.reason,
      before: { clockInAt: iso(entry.clockInAt), clockOutAt: entry.clockOutAt ? iso(entry.clockOutAt) : null },
      after: { clockInAt: iso(clockInAt), clockOutAt: clockOutAt !== null ? iso(clockOutAt) : null, entryId: entry.id },
    });
  });
  const updated = db.select().from(schema.staffClockEntries).where(eq(schema.staffClockEntries.id, entry.id)).get()!;
  return entryViews(ctx.tenantId, [updated])[0]!;
}

/* — Front desk settings ———————————————————————————————————————————————————— */

export function frontDeskSettings(ctx: RequestContext): FrontDeskSettingsView {
  const policy = tenantPolicy(ctx.tenantId);
  return {
    ...frontDeskSettingsOf(policy),
    source: { guests: policy.guests ? 'tenant' : 'default', staffClock: policy.staffClock ? 'tenant' : 'default' },
  };
}

export function updateFrontDeskSettings(ctx: RequestContext, input: FrontDeskSettings): FrontDeskSettingsView {
  if (input.staffClock.geofence.enabled) {
    throw new AppError('PRECONDITION_FAILED', 'Clock-in by location needs each branch’s location, which the product does not hold yet.', {
      details: { code: 'CLOCK_GEOFENCE_UNAVAILABLE' },
    });
  }
  const policy = tenantPolicy(ctx.tenantId);
  const before = frontDeskSettingsOf(policy);
  transact(() => {
    db.update(schema.tenants)
      .set({ policy: { ...policy, guests: input.guests, staffClock: input.staffClock } as never, updatedAt: now() })
      .where(eq(schema.tenants.id, ctx.tenantId))
      .run();
    audit(ctx, {
      action: 'tenant.front_desk_settings_updated',
      entityType: 'tenant',
      entityId: ctx.tenantId,
      entityLabel: 'Front desk',
      before: { ...before.guests, ...before.staffClock },
      after: { ...input.guests, ...input.staffClock },
    });
  });
  return frontDeskSettings(ctx);
}
