import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  PtAvailabilityExceptionBody,
  PtAvailabilityWindowBody,
  PtCancelBody,
  PtCompleteBody,
  PtPolicyBody,
  PtStaffBookingBody,
} from '@shark/contracts/pt';
import { validate } from '../../middleware/validate.js';
import { ctxOf } from '../../middleware/index.js';
import { branchScope, requirePermission } from '../../lib/context.js';
import { invalid } from '../../lib/errors.js';
import { recordPtSession } from '../../services/credit-packs.js';
import { loadClient } from '../../services/trainer.js';
import {
  addAvailabilityException,
  addAvailabilityWindow,
  availabilityView,
  cancelPtSession,
  completePtSession,
  listPtSessions,
  loadAppointmentForStaff,
  ptPolicyView,
  removeAvailabilityException,
  removeAvailabilityWindow,
  staffBookPt,
  staffOpenSlots,
  trainersAt,
  updatePtPolicy,
} from '../../services/pt.js';

/**
 * Personal training for staff (S07): mounted at `/v1/admin/pt` and licensed
 * as `pt` (`ADMIN_MOUNT_MODULES`). A thin adapter over `services/pt.ts`.
 * Trainers act on their own availability and sessions only.
 */
export const ptRoutes = new Hono();

const IsoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function idempotencyKey(c: Context): string {
  const key = c.req.header('idempotency-key')?.trim();
  if (!key || key.length > 200) throw invalid('An Idempotency-Key header (up to 200 characters) is required.');
  return key;
}

ptRoutes.get('/policy', (c) => c.json(ptPolicyView(ctxOf(c))));

ptRoutes.put('/policy', validate('json', PtPolicyBody), (c) => c.json(updatePtPolicy(ctxOf(c), c.req.valid('json'))));

const BranchQuery = z.object({ branchId: z.string().min(1) }).strict();

ptRoutes.get('/trainers', validate('query', BranchQuery), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'pt.manage');
  const { branchId } = c.req.valid('query');
  branchScope(ctx, branchId);
  const items = trainersAt(ctx.tenantId, branchId).filter((row) => ctx.role !== 'trainer' || row.trainerId === ctx.staffId);
  return c.json({ branchId, items });
});

const AvailabilityQuery = z.object({ trainerId: z.string().min(1).optional(), branchId: z.string().min(1) }).strict();

ptRoutes.get('/availability', validate('query', AvailabilityQuery), (c) => {
  const query = c.req.valid('query');
  return c.json(availabilityView(ctxOf(c), query.trainerId, query.branchId));
});

ptRoutes.post('/availability/windows', validate('json', PtAvailabilityWindowBody), (c) => c.json({ window: addAvailabilityWindow(ctxOf(c), c.req.valid('json')) }, 201));

ptRoutes.delete('/availability/windows/:windowId', (c) => c.json(removeAvailabilityWindow(ctxOf(c), c.req.param('windowId'))));

ptRoutes.post('/availability/exceptions', validate('json', PtAvailabilityExceptionBody), (c) =>
  c.json({ exception: addAvailabilityException(ctxOf(c), c.req.valid('json')) }, 201),
);

ptRoutes.delete('/availability/exceptions/:exceptionId', (c) => c.json(removeAvailabilityException(ctxOf(c), c.req.param('exceptionId'))));

const SlotsQuery = z
  .object({ trainerId: z.string().min(1).optional(), branchId: z.string().min(1), from: IsoDay.optional(), days: z.coerce.number().int().min(1).max(28).optional() })
  .strict();

ptRoutes.get('/slots', validate('query', SlotsQuery), (c) => c.json(staffOpenSlots(ctxOf(c), c.req.valid('query'))));

const SessionsQuery = z
  .object({
    trainerId: z.string().min(1).optional(),
    memberId: z.string().min(1).optional(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
    state: z.enum(['booked', 'attended', 'no_show', 'cancelled', 'late_cancelled', 'confirmed']).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  })
  .strict();

ptRoutes.get('/bookings', validate('query', SessionsQuery), (c) => c.json(listPtSessions(ctxOf(c), c.req.valid('query'))));

ptRoutes.post('/bookings', validate('json', PtStaffBookingBody), (c) => {
  const result = staffBookPt(ctxOf(c), c.req.valid('json'), idempotencyKey(c));
  return c.json(result, result.replayed ? 200 : 201);
});

ptRoutes.post('/bookings/:appointmentId/cancel', validate('json', PtCancelBody), (c) => {
  const ctx = ctxOf(c);
  const row = loadAppointmentForStaff(ctx, c.req.param('appointmentId'));
  return c.json({ booking: cancelPtSession(ctx, row, { reason: c.req.valid('json').reason, by: 'staff' }) });
});

ptRoutes.post('/bookings/:appointmentId/complete', validate('json', PtCompleteBody), (c) => {
  const body = c.req.valid('json');
  return c.json({ booking: completePtSession(ctxOf(c), c.req.param('appointmentId'), body) });
});

/**
 * A session recorded after the fact (one PT credit spent now), the same
 * operation as `POST /v1/admin/billing/members/:memberId/pt-sessions`, which
 * stays for older clients. Here it needs `pt.manage` and the PT licence.
 */
const LogBody = z
  .object({ note: z.string().trim().max(2000).nullable().default(null), trainerId: z.string().min(1).nullable().default(null) })
  .strict();

ptRoutes.post('/members/:memberId/sessions', validate('json', LogBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'pt.manage');
  const body = c.req.valid('json');
  // A trainer logs their own sessions only.
  const trainerId = ctx.role === 'trainer' ? ctx.staffId : body.trainerId;
  if (ctx.role === 'trainer' && body.trainerId && body.trainerId !== ctx.staffId) throw invalid('You can record only your own sessions.');
  const key = idempotencyKey(c);
  if (!/^[A-Za-z0-9:_-]{8,120}$/.test(key)) throw invalid('That request key is not valid.');
  const memberId = c.req.param('memberId');
  if (ctx.role === 'trainer') loadClient(ctx, memberId);
  const result = recordPtSession(ctx, memberId, { idempotencyKey: key.replace(/[^A-Za-z0-9_-]/g, '_'), note: body.note, trainerId }, 'pt.manage');
  return c.json(result, result.replayed ? 200 : 201);
});
