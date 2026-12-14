import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  PersonTransferInput,
  PlanChangeInput,
  ResumePauseInput,
  StaffBranchTransferInput,
  StaffSchedulePauseInput,
} from '@shark/contracts';
import { ctxOf } from '../../middleware/index.js';
import { validate } from '../../middleware/validate.js';
import { requireAssignedMember, requirePermission, type RequestContext } from '../../lib/context.js';
import { invalid, notFound } from '../../lib/errors.js';
import { runIdempotently } from '../../lib/idempotency.js';
import { loadMemberInScope } from '../../services/members.js';
import { reconcileMembershipDates } from '../../services/membership-dates.js';
import { cancelScheduledPause, readPauseWallet, resumePause, schedulePause } from '../../services/membership-pauses.js';
import {
  applyBranchTransfer,
  applyPersonTransfer,
  applyPlanChange,
  branchTransferOptions,
  branchTransferQuote,
  listMembershipChanges,
  planChangeQuote,
} from '../../services/membership-changes.js';
import { listCreditNotes } from '../../services/credit-notes.js';

/**
 * Memberships and billing v2 (S04), staff side: the pause-days wallet, branch
 * and person transfers, plan changes and the credit notes they raise.
 * Mounted by `app.ts` at `/v1/admin/billing`, so the billing module licence
 * guards every route (ADMIN_MOUNT_MODULES). Refusals answer 412 with the
 * domain's code in `error.details.code`.
 */
export const membershipChangeRoutes = new Hono();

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

/* ——— Pause-days wallet ——————————————————————————————————————— */

membershipChangeRoutes.get('/members/:memberId/pause', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'member.view');
  return c.json(readPauseWallet(memberFor(ctx, c.req.param('memberId'))));
});

membershipChangeRoutes.post('/members/:memberId/pause', validate('json', StaffSchedulePauseInput), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'membership.manage');
  const member = memberFor(ctx, c.req.param('memberId'));
  const body = c.req.valid('json');
  // Lifting the plan's limits is its own permission, held by the owner.
  if (body.override) requirePermission(ctx, 'membership.override');
  const key = idempotencyKey(c);
  const result = runIdempotently(ctx, 'membership.pause.schedule', key, { memberId: member.id, ...body }, () =>
    schedulePause(ctx, {
      member,
      startOn: body.startOn,
      days: body.days,
      reason: body.reason,
      source: 'staff',
      overrideReason: body.override?.reason ?? null,
    }),
  );
  return c.json(result, 201);
});

membershipChangeRoutes.delete('/members/:memberId/pause', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'membership.manage');
  const member = memberFor(ctx, c.req.param('memberId'));
  return c.json(cancelScheduledPause(ctx, { member, reason: 'Cancelled by staff', source: 'staff' }));
});

membershipChangeRoutes.post('/members/:memberId/pause/resume', validate('json', ResumePauseInput), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'membership.manage');
  const member = memberFor(ctx, c.req.param('memberId'));
  const body = c.req.valid('json');
  const key = idempotencyKey(c);
  return c.json(runIdempotently(ctx, 'membership.pause.resume', key, { memberId: member.id, ...body }, () =>
    resumePause(ctx, { member, reason: body.reason ?? null, source: 'staff' })));
});

/* ——— Branch transfer ——————————————————————————————————————— */

const TransferQuoteQuery = z.object({ targetBranchId: z.string().min(1), targetProductId: z.string().min(1).optional() });

/** A branch the caller does not work at is not one they can send a member to. */
function requireBranchInReach(ctx: RequestContext, branchId: string): void {
  if (!ctx.branchIds.includes(branchId)) throw notFound('That branch');
}

membershipChangeRoutes.get('/members/:memberId/transfer-options', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'membership.manage');
  const options = branchTransferOptions(memberFor(ctx, c.req.param('memberId')));
  return c.json({ ...options, branches: options.branches.filter((branch) => ctx.branchIds.includes(branch.id)) });
});

membershipChangeRoutes.get('/members/:memberId/transfer-quote', validate('query', TransferQuoteQuery), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'membership.manage');
  const member = memberFor(ctx, c.req.param('memberId'));
  const query = c.req.valid('query');
  requireBranchInReach(ctx, query.targetBranchId);
  return c.json(branchTransferQuote(ctx, member, query));
});

membershipChangeRoutes.post('/members/:memberId/transfer', validate('json', StaffBranchTransferInput), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'membership.manage');
  const member = memberFor(ctx, c.req.param('memberId'));
  const body = c.req.valid('json');
  requireBranchInReach(ctx, body.targetBranchId);
  const key = idempotencyKey(c);
  const result = runIdempotently(ctx, 'membership.transfer.branch', key, { memberId: member.id, ...body }, () => {
    // A credit note is money owed back: the people who issue refunds issue it.
    if (branchTransferQuote(ctx, member, body).creditMinor > 0) requirePermission(ctx, 'billing.refund');
    return applyBranchTransfer(ctx, { member, ...body, source: 'staff' });
  });
  return c.json(result);
});

membershipChangeRoutes.post('/members/:memberId/transfer-person', validate('json', PersonTransferInput), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'membership.manage');
  const giver = memberFor(ctx, c.req.param('memberId'));
  const body = c.req.valid('json');
  const recipient = memberFor(ctx, body.toMemberId);
  const key = idempotencyKey(c);
  return c.json(runIdempotently(ctx, 'membership.transfer.person', key, { memberId: giver.id, ...body }, () =>
    applyPersonTransfer(ctx, { giver, recipient, reason: body.reason })));
});

/* ——— Plan change ————————————————————————————————————————— */

membershipChangeRoutes.get('/members/:memberId/plan-change-quote', validate('query', z.object({ productId: z.string().min(1) })), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'membership.manage');
  const member = memberFor(ctx, c.req.param('memberId'));
  return c.json(planChangeQuote(ctx, member, c.req.valid('query').productId));
});

membershipChangeRoutes.post('/members/:memberId/plan-change', validate('json', PlanChangeInput), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'membership.manage');
  const member = memberFor(ctx, c.req.param('memberId'));
  const body = c.req.valid('json');
  const key = idempotencyKey(c);
  const result = runIdempotently(ctx, 'membership.plan_change', key, { memberId: member.id, ...body }, () => {
    if (planChangeQuote(ctx, member, body.productId).creditMinor > 0) requirePermission(ctx, 'billing.refund');
    return applyPlanChange(ctx, { member, ...body });
  });
  return c.json(result);
});

/* ——— Records ———————————————————————————————————————————— */

membershipChangeRoutes.get('/members/:memberId/membership-changes', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'membership.manage');
  const member = memberFor(ctx, c.req.param('memberId'));
  return c.json({ items: listMembershipChanges(ctx.tenantId, member.id) });
});

membershipChangeRoutes.get('/members/:memberId/credit-notes', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'billing.view');
  const member = memberFor(ctx, c.req.param('memberId'));
  return c.json({ items: listCreditNotes(ctx.tenantId, member.id) });
});
