import { Hono, type Context } from 'hono';
import {
  AddDependentInput,
  AutopaySettings,
  CancelMandateInput,
  RemoveDependentInput,
  SettlementReportQuery,
  SettlementSettings,
} from '@shark/contracts';
import { ctxOf } from '../../middleware/index.js';
import { validate } from '../../middleware/validate.js';
import { requireAssignedMember, requirePermission, type RequestContext } from '../../lib/context.js';
import { invalid } from '../../lib/errors.js';
import { runIdempotently } from '../../lib/idempotency.js';
import { loadMemberInScope } from '../../services/members.js';
import { reconcileMembershipDates } from '../../services/membership-dates.js';
import { addDependent, familyView, removeDependent } from '../../services/family-plans.js';
import { settlementReport, settlementSettings, updateSettlementSettings } from '../../services/settlement.js';
import { autopaySettings, autopayView, cancelMandate, updateAutopaySettings } from '../../services/autopay.js';

/**
 * Memberships and billing v2, round 2 (S04), staff side: family plans, the
 * cross-branch settlement ledger and test-mode UPI autopay. Mounted by
 * `app.ts` at `/v1/admin/billing`, so the billing module licence guards every
 * route (ADMIN_MOUNT_MODULES). Refusals answer 412 with the code in
 * `error.details.code`.
 */
export const familySettlementAutopayRoutes = new Hono();

function idempotencyKey(c: Context): string {
  const key = c.req.header('idempotency-key')?.trim();
  if (!key || key.length > 200) throw invalid('An Idempotency-Key header (up to 200 characters) is required.');
  return key;
}

function memberFor(ctx: RequestContext, memberId: string) {
  const member = loadMemberInScope(ctx, memberId);
  requireAssignedMember(ctx, member.trainerId);
  reconcileMembershipDates(member.id);
  return loadMemberInScope(ctx, memberId);
}

/* ——— Family plans ————————————————————————————————————————————— */

familySettlementAutopayRoutes.get('/members/:memberId/family', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'member.view');
  return c.json(familyView(memberFor(ctx, c.req.param('memberId'))));
});

familySettlementAutopayRoutes.post('/members/:memberId/family/dependents', validate('json', AddDependentInput), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'membership.manage');
  const payer = memberFor(ctx, c.req.param('memberId'));
  const body = c.req.valid('json');
  const dependent = memberFor(ctx, body.memberId);
  const key = idempotencyKey(c);
  const result = runIdempotently(ctx, 'membership.family.add', key, { payerId: payer.id, ...body }, () =>
    addDependent(ctx, { payer, dependent, reason: body.reason }),
  );
  return c.json(result, 201);
});

familySettlementAutopayRoutes.post(
  '/members/:memberId/family/dependents/:dependentMemberId/remove',
  validate('json', RemoveDependentInput),
  (c) => {
    const ctx = ctxOf(c);
    requirePermission(ctx, 'membership.manage');
    const payer = memberFor(ctx, c.req.param('memberId'));
    const body = c.req.valid('json');
    return c.json(removeDependent(ctx, { payer, dependentMemberId: c.req.param('dependentMemberId'), reason: body.reason }));
  },
);

/* ——— Cross-branch settlement —————————————————————————————————— */

familySettlementAutopayRoutes.get('/settlement-settings', (c) => c.json(settlementSettings(ctxOf(c))));

familySettlementAutopayRoutes.put('/settlement-settings', validate('json', SettlementSettings), (c) =>
  c.json(updateSettlementSettings(ctxOf(c), c.req.valid('json'))),
);

familySettlementAutopayRoutes.get('/settlements', validate('query', SettlementReportQuery), (c) =>
  c.json(settlementReport(ctxOf(c), c.req.valid('query'))),
);

/* ——— UPI autopay (test mode) ————————————————————————————————— */

familySettlementAutopayRoutes.get('/autopay-settings', (c) => c.json(autopaySettings(ctxOf(c))));

familySettlementAutopayRoutes.put('/autopay-settings', validate('json', AutopaySettings), (c) =>
  c.json(updateAutopaySettings(ctxOf(c), c.req.valid('json'))),
);

familySettlementAutopayRoutes.get('/members/:memberId/autopay', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'billing.view');
  const member = memberFor(ctx, c.req.param('memberId'));
  return c.json(autopayView(ctx.tenantId, member.id));
});

familySettlementAutopayRoutes.post('/members/:memberId/autopay/cancel', validate('json', CancelMandateInput), async (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'billing.record_payment');
  const member = memberFor(ctx, c.req.param('memberId'));
  const body = c.req.valid('json');
  return c.json(await cancelMandate(ctx, member, { reason: body.reason ?? null, by: 'staff' }));
});
