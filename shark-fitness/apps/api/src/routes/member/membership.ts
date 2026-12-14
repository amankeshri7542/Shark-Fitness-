import { Hono, type Context } from 'hono';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { BranchTransferInput, ResumePauseInput, SchedulePauseInput } from '@shark/contracts';
import { db, schema } from '../../db/client.js';
import { ctxOf } from '../../middleware/index.js';
import { validate } from '../../middleware/validate.js';
import { invalid, notFound } from '../../lib/errors.js';
import { runIdempotently } from '../../lib/idempotency.js';
import type { RequestContext } from '../../lib/context.js';
import { reconcileMembershipDates } from '../../services/membership-dates.js';
import { cancelScheduledPause, readPauseWallet, resumePause, schedulePause } from '../../services/membership-pauses.js';
import { applyBranchTransfer, branchTransferOptions, branchTransferQuote } from '../../services/membership-changes.js';
import { listCreditNotes } from '../../services/credit-notes.js';

/**
 * The member's own membership changes (S04): pause days and moving branch,
 * within the rules of the plan they bought. Mounted by `app.ts` at
 * `/v1/member/billing/membership`, so the billing licence guards it with the
 * rest of member billing. Every action is the signed-in member's own: there is
 * no member id in any path. Refusals answer 412 with a plain sentence and the
 * domain's code in `error.details.code`.
 */
export const memberMembershipRoutes = new Hono();

function self(ctx: RequestContext) {
  const lookup = () => db.select().from(schema.members)
    .where(and(eq(schema.members.tenantId, ctx.tenantId), eq(schema.members.id, ctx.memberId ?? ''))).get();
  if (!lookup()) throw notFound('Your membership account');
  reconcileMembershipDates(ctx.memberId!);
  return lookup()!;
}

function idempotencyKey(c: Context): string {
  const key = c.req.header('idempotency-key')?.trim();
  if (!key || key.length > 200) throw invalid('An Idempotency-Key header (up to 200 characters) is required.');
  return key;
}

memberMembershipRoutes.get('/pause', (c) => c.json(readPauseWallet(self(ctxOf(c)))));

memberMembershipRoutes.post('/pause', validate('json', SchedulePauseInput), (c) => {
  const ctx = ctxOf(c);
  const member = self(ctx);
  const body = c.req.valid('json');
  const key = idempotencyKey(c);
  const result = runIdempotently(ctx, 'member.membership.pause.schedule', `member:${ctx.memberId}:${key}`, body, () =>
    schedulePause(ctx, { member, startOn: body.startOn, days: body.days, reason: body.reason ?? null, source: 'member', overrideReason: null }));
  return c.json(result, 201);
});

memberMembershipRoutes.delete('/pause', (c) => {
  const ctx = ctxOf(c);
  return c.json(cancelScheduledPause(ctx, { member: self(ctx), reason: null, source: 'member' }));
});

memberMembershipRoutes.post('/pause/resume', validate('json', ResumePauseInput), (c) => {
  const ctx = ctxOf(c);
  const member = self(ctx);
  const body = c.req.valid('json');
  const key = idempotencyKey(c);
  return c.json(runIdempotently(ctx, 'member.membership.pause.resume', `member:${ctx.memberId}:${key}`, body, () =>
    resumePause(ctx, { member, reason: body.reason ?? null, source: 'member' })));
});

memberMembershipRoutes.get('/transfer-options', (c) => c.json(branchTransferOptions(self(ctxOf(c)))));

memberMembershipRoutes.get(
  '/transfer-quote',
  validate('query', z.object({ targetBranchId: z.string().min(1), targetProductId: z.string().min(1).optional() })),
  (c) => {
    const ctx = ctxOf(c);
    return c.json(branchTransferQuote(ctx, self(ctx), c.req.valid('query')));
  },
);

memberMembershipRoutes.post('/transfer', validate('json', BranchTransferInput), (c) => {
  const ctx = ctxOf(c);
  const member = self(ctx);
  const body = c.req.valid('json');
  const key = idempotencyKey(c);
  return c.json(runIdempotently(ctx, 'member.membership.transfer', `member:${ctx.memberId}:${key}`, body, () =>
    applyBranchTransfer(ctx, { member, ...body, reason: body.reason ?? 'Requested in the member app', source: 'member' })));
});

memberMembershipRoutes.get('/credit-notes', (c) => {
  const ctx = ctxOf(c);
  return c.json({ items: listCreditNotes(ctx.tenantId, self(ctx).id) });
});
