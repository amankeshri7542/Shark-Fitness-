import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { PtCancelBody, PtMemberBookingBody } from '@shark/contracts/pt';
import { validate } from '../../middleware/validate.js';
import { ctxOf } from '../../middleware/index.js';
import { invalid } from '../../lib/errors.js';
import { bookPtSession, memberCancel, memberOpenSlots, memberPtSessions, memberSelf, memberTrainers } from '../../services/pt.js';

/**
 * Personal training for the signed-in member (S07): mounted at
 * `/v1/member/pt`, licensed as `pt` (`MEMBER_MOUNT_MODULES`). No member id in
 * any path: everything is the member's own. The session log a trainer writes
 * on completion is shown as `notes`; a trainer's private notes are never here.
 */
export const memberPtRoutes = new Hono();

function idempotencyKey(c: Context): string {
  const key = c.req.header('idempotency-key')?.trim();
  if (!key || key.length > 200) throw invalid('An Idempotency-Key header (up to 200 characters) is required.');
  return key;
}

const TrainersQuery = z.object({ branchId: z.string().min(1).optional() }).strict();

memberPtRoutes.get('/trainers', validate('query', TrainersQuery), (c) => c.json(memberTrainers(ctxOf(c), c.req.valid('query').branchId)));

const AvailabilityQuery = z
  .object({
    trainerId: z.string().min(1),
    branchId: z.string().min(1).optional(),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    days: z.coerce.number().int().min(1).max(28).optional(),
  })
  .strict();

memberPtRoutes.get('/availability', validate('query', AvailabilityQuery), (c) => c.json(memberOpenSlots(ctxOf(c), c.req.valid('query'))));

memberPtRoutes.get('/bookings', (c) => c.json(memberPtSessions(ctxOf(c))));

memberPtRoutes.post('/bookings', validate('json', PtMemberBookingBody), (c) => {
  const ctx = ctxOf(c);
  const body = c.req.valid('json');
  const result = bookPtSession(ctx, { member: memberSelf(ctx), trainerId: body.trainerId, branchId: body.branchId, startsAt: body.startsAt, note: body.note, idempotencyKey: idempotencyKey(c), by: 'member' });
  return c.json(result, result.replayed ? 200 : 201);
});

memberPtRoutes.post('/bookings/:appointmentId/cancel', validate('json', PtCancelBody), (c) =>
  c.json({ booking: memberCancel(ctxOf(c), c.req.param('appointmentId'), c.req.valid('json').reason) }),
);
