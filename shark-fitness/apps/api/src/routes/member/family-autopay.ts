import { Hono, type Context } from 'hono';
import { and, eq } from 'drizzle-orm';
import { CancelMandateInput, CreateMandateInput } from '@shark/contracts';
import { db, schema } from '../../db/client.js';
import { ctxOf } from '../../middleware/index.js';
import { validate } from '../../middleware/validate.js';
import { invalid, notFound } from '../../lib/errors.js';
import type { RequestContext } from '../../lib/context.js';
import { reconcileMembershipDates } from '../../services/membership-dates.js';
import { familyView } from '../../services/family-plans.js';
import { autopayView, cancelMandate, confirmMandate, createMandate } from '../../services/autopay.js';

/**
 * The member's own family plan (read only: staff add and remove people) and
 * their test-mode UPI autopay mandate (S04 round 2). Mounted by `app.ts` at
 * `/v1/member/billing`, so the billing licence guards it. No member id in any
 * path: everything is the signed-in member's own.
 */
export const memberFamilyAutopayRoutes = new Hono();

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

memberFamilyAutopayRoutes.get('/membership/family', (c) => c.json(familyView(self(ctxOf(c)))));

memberFamilyAutopayRoutes.get('/autopay', (c) => {
  const ctx = ctxOf(c);
  return c.json(autopayView(ctx.tenantId, self(ctx).id));
});

/** The member's consent: `{ consent: true }`. A pending or active mandate already there is returned as it is. */
memberFamilyAutopayRoutes.post('/autopay', validate('json', CreateMandateInput), async (c) => {
  const ctx = ctxOf(c);
  const member = self(ctx);
  const result = await createMandate(ctx, member, idempotencyKey(c));
  return c.json(result.view, result.created ? 201 : 200);
});

/** Test mode: stands in for the member approving the mandate in their UPI app. */
memberFamilyAutopayRoutes.post('/autopay/confirm', async (c) => {
  const ctx = ctxOf(c);
  return c.json(await confirmMandate(ctx, self(ctx)));
});

memberFamilyAutopayRoutes.post('/autopay/cancel', validate('json', CancelMandateInput), async (c) => {
  const ctx = ctxOf(c);
  const body = c.req.valid('json');
  return c.json(await cancelMandate(ctx, self(ctx), { reason: body.reason ?? null, by: 'member' }));
});
