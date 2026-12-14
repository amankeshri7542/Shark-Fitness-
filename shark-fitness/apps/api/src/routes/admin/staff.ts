import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { Role } from '@shark/contracts';
import { db, schema } from '../../db/client.js';
import { requirePermission } from '../../lib/context.js';
import { requireFreshAuth } from '../../lib/step-up.js';
import { ctxOf } from '../../middleware/index.js';
import {
  assignmentsForTrainer,
  createShift,
  createStaffMember,
  listShifts,
  listStaff,
  loadStaffInScope,
  updateEmployment,
  updateShiftState,
  visibleCertifications,
} from '../../services/staff.js';
import { DAY, now } from '../../lib/time.js';
import {
  coverageBoard,
  coverageImpact,
  listUnavailability,
  markUnavailable,
  withdrawUnavailability,
} from '../../services/staff-coverage.js';
import { runIdempotently } from '../../lib/idempotency.js';

/**
 * Staff directory, employment and availability (PF-STAFF). Route files are
 * thin adapters — every rule lives in `services/staff.ts`.
 */
export const staffRoutes = new Hono();

const ListQuery = z.object({
  q: z.string().optional(),
  role: Role.optional(),
  employmentStatus: z.enum(['active', 'on_leave', 'notice', 'former']).optional(),
  branchId: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

staffRoutes.get('/', validate('query', ListQuery), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'staff.view');
  const query = c.req.valid('query');
  return c.json(listStaff(ctx, query));
});

const CreateBody = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().email().nullable().default(null),
  phone: z.string().nullable().default(null),
  role: Role,
  branchIds: z.array(z.string().min(1)).min(1),
  specialties: z.array(z.string()).default([]),
});

staffRoutes.post('/', validate('json', CreateBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'staff.manage');
  // A new account is a role grant (PRD 01 §2.4 "role changes").
  requireFreshAuth(ctx, 'staff.create');
  const body = c.req.valid('json');
  const response = runIdempotently(ctx, '/admin/staff', c.req.header('idempotency-key'), body, () => {
    const staff = createStaffMember(ctx, body);
    return { staff: { id: staff.id } };
  });
  return c.json(response, 201);
});

staffRoutes.get('/:staffId', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'staff.view');
  const staffId = c.req.param('staffId');
  const staff = loadStaffInScope(ctx, staffId);
  const user = db
    .select({ name: schema.users.name, initials: schema.users.initials, email: schema.users.email, phone: schema.users.phone, role: schema.users.role, accountState: schema.users.accountState })
    .from(schema.users)
    .where(and(eq(schema.users.id, staff.userId), eq(schema.users.tenantId, ctx.tenantId)))
    .get();

  const canSeeCommission = ctx.permissions.includes('staff.commission');
  const workload = assignmentsForTrainer(ctx, staffId);

  const atMs = now();
  const shifts = listShifts(ctx, { staffId, from: atMs - 7 * DAY, to: atMs + 21 * DAY });

  return c.json({
    staff: {
      id: staff.id,
      name: user?.name ?? '',
      initials: user?.initials ?? '??',
      email: user?.email ?? null,
      phone: user?.phone ?? null,
      role: user?.role ?? '',
      accountState: user?.accountState ?? 'disabled',
      employmentStatus: staff.employmentStatus,
      branchIds: staff.branchIds,
      // S03: non-empty when this person's branches follow regions instead.
      regionIds: staff.regionIds,
      specialties: staff.specialties,
      certifications: visibleCertifications(staff.certifications),
      hourlyRateMinor: canSeeCommission ? staff.hourlyRateMinor : null,
      commissionRules: canSeeCommission ? staff.commissionRules : [],
      joinedOn: staff.joinedOn,
    },
    workload,
    shifts: shifts.map((s) => ({
      id: s.id,
      branchId: s.branchId,
      startsAt: new Date(s.startsAt).toISOString(),
      endsAt: new Date(s.endsAt).toISOString(),
      role: s.role,
      state: s.state,
      conflict: s.conflict,
      coveredByStaffId: s.coveredByStaffId,
      note: s.note,
    })),
  });
});

const PatchBody = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  email: z.string().email().nullable().optional(),
  phone: z.string().nullable().optional(),
  role: Role.optional(),
  accountState: z.enum(['active', 'disabled', 'invited']).optional(),
  employmentStatus: z.enum(['active', 'on_leave', 'notice', 'former']).optional(),
  branchIds: z.array(z.string().min(1)).min(1).optional(),
  specialties: z.array(z.string()).optional(),
  certifications: z.array(z.object({ name: z.string().trim().min(1), expiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() })).optional(),
  commissionRules: z.array(z.object({ kind: z.string().min(1), ratePct: z.number().min(0).max(100) })).optional(),
  hourlyRateMinor: z.number().int().min(0).nullable().optional(),
});

staffRoutes.patch('/:staffId', validate('json', PatchBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'staff.manage');
  const body = c.req.valid('json');
  // Commission and pay rate are gated by a second, dedicated permission —
  // ordinary staff-management access does not extend to changing what
  // someone is paid.
  if (body.commissionRules !== undefined || body.hourlyRateMinor !== undefined) {
    requirePermission(ctx, 'staff.commission');
  }
  // Role, branch access and whether the account may sign in at all are access
  // changes; a phone number or a specialty is not.
  if (body.role !== undefined || body.branchIds !== undefined || body.accountState !== undefined) {
    requireFreshAuth(ctx, 'staff.access_change');
  }
  const staff = updateEmployment(ctx, c.req.param('staffId'), body);
  return c.json({ staff: { id: staff.id, employmentStatus: staff.employmentStatus } });
});

const ShiftQuery = z.object({
  branchId: z.string().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

staffRoutes.get('/:staffId/shifts', validate('query', ShiftQuery), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'staff.view');
  const staffId = c.req.param('staffId');
  const query = c.req.valid('query');
  const atMs = now();
  const shifts = listShifts(ctx, {
    staffId,
    branchId: query.branchId,
    from: query.from ? Date.parse(query.from) : atMs - 7 * DAY,
    to: query.to ? Date.parse(query.to) : atMs + 21 * DAY,
  });
  return c.json({
    items: shifts.map((s) => ({
      id: s.id,
      branchId: s.branchId,
      staffId: s.staffId,
      startsAt: new Date(s.startsAt).toISOString(),
      endsAt: new Date(s.endsAt).toISOString(),
      role: s.role,
      state: s.state,
      conflict: s.conflict,
      coveredByStaffId: s.coveredByStaffId,
      note: s.note,
    })),
  });
});

const CreateShiftBody = z.object({
  branchId: z.string().min(1),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  role: z.string().min(1),
  note: z.string().max(280).nullable().default(null),
});

staffRoutes.post('/:staffId/shifts', validate('json', CreateShiftBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'staff.manage');
  const body = c.req.valid('json');
  const response = runIdempotently(ctx, `/admin/staff/${c.req.param('staffId')}/shifts`, c.req.header('idempotency-key'), body, () => {
    const shift = createShift(ctx, {
      staffId: c.req.param('staffId'),
      branchId: body.branchId,
      startsAt: Date.parse(body.startsAt),
      endsAt: Date.parse(body.endsAt),
      role: body.role,
      note: body.note,
    });
    return { shift: { id: shift.id } };
  });
  return c.json(response, 201);
});

const ShiftPatchBody = z.object({
  state: z.enum(['planned', 'confirmed', 'in_progress', 'completed', 'absent', 'covered']),
  coveredByStaffId: z.string().nullable().optional(),
  note: z.string().max(280).nullable().optional(),
});

staffRoutes.patch('/shifts/:shiftId', validate('json', ShiftPatchBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'staff.manage');
  const shift = updateShiftState(ctx, c.req.param('shiftId'), c.req.valid('json'));
  return c.json({ shift: { id: shift.id, state: shift.state } });
});

/* ============================================================================
   Coverage — trainer absence and cover (PF-STAFF).

   Recording an absence changes nothing about anybody's booking. It produces a
   list of what is affected and leaves each decision to a person, which is why
   the create response carries the impact with it.
   ========================================================================= */

const UnavailabilityBody = z.object({
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  reason: z.enum(['sick', 'leave', 'training', 'other']),
  note: z.string().max(280).nullable().default(null),
});

staffRoutes.post('/:staffId/unavailability', validate('json', UnavailabilityBody), (c) => {
  const ctx = ctxOf(c);
  const body = c.req.valid('json');
  const staffId = c.req.param('staffId');
  const response = runIdempotently(
    ctx,
    `/admin/staff/${staffId}/unavailability`,
    c.req.header('idempotency-key'),
    body,
    () =>
      markUnavailable(ctx, {
        staffId,
        startsAt: Date.parse(body.startsAt),
        endsAt: Date.parse(body.endsAt),
        reason: body.reason,
        note: body.note,
      }),
  );
  return c.json(response, 201);
});

staffRoutes.get('/:staffId/unavailability', (c) => c.json(listUnavailability(ctxOf(c), c.req.param('staffId'))));

staffRoutes.delete('/unavailability/:id', (c) =>
  c.json(withdrawUnavailability(ctxOf(c), c.req.param('id'))),
);

const ImpactQuery = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

/** What an absent trainer leaves uncovered. Defaults to the next four weeks,
 *  which is as far ahead as a rota is usually worked. */
staffRoutes.get('/:staffId/coverage', validate('query', ImpactQuery), (c) => {
  const ctx = ctxOf(c);
  const query = c.req.valid('query');
  const from = query.from ? Date.parse(query.from) : now();
  const to = query.to ? Date.parse(query.to) : from + 28 * DAY;
  return c.json(coverageImpact(ctx, c.req.param('staffId'), { from, to }));
});

staffRoutes.get('/coverage/board', validate('query', ImpactQuery), (c) => {
  const ctx = ctxOf(c);
  const query = c.req.valid('query');
  const from = query.from ? Date.parse(query.from) : now();
  const to = query.to ? Date.parse(query.to) : from + 28 * DAY;
  return c.json(coverageBoard(ctx, { from, to }));
});
