import { Hono } from 'hono';
import { z } from 'zod';
import { ReferralPolicyBody, ReferralState, RejectReferralBody } from '@shark/contracts';
import { ctxOf } from '../../middleware/index.js';
import { validate } from '../../middleware/validate.js';
import { referralPolicyView, updateReferralPolicy } from '../../services/crm-settings.js';
import { approveReferral, listReferrals, rejectReferral } from '../../services/referrals.js';

/**
 * Referrals (S06). Mounted at `/v1/admin/referrals`, licensed under `crm`.
 * The list and the rule read with `lead.view`; approving or rejecting a
 * reward needs `referral.approve`; changing the rule needs `settings.manage`.
 * A reward is credits on the member's ledger, never money.
 */
export const referralsRoutes = new Hono();

const ListQuery = z.object({ state: ReferralState.optional(), branchId: z.string().optional() });

referralsRoutes.get('/', validate('query', ListQuery), (c) => {
  const q = c.req.valid('query');
  return c.json(listReferrals(ctxOf(c), { state: q.state ?? null, branchId: q.branchId ?? null }));
});

// Before `/:referralId/...` so "settings" is never read as a referral id.
referralsRoutes.get('/settings', (c) => c.json(referralPolicyView(ctxOf(c))));

referralsRoutes.put('/settings', validate('json', ReferralPolicyBody), (c) => c.json(updateReferralPolicy(ctxOf(c), c.req.valid('json'))));

referralsRoutes.post('/:referralId/approve', (c) => c.json(approveReferral(ctxOf(c), c.req.param('referralId'))));

referralsRoutes.post('/:referralId/reject', validate('json', RejectReferralBody), (c) =>
  c.json({ referral: rejectReferral(ctxOf(c), c.req.param('referralId'), c.req.valid('json').reason) }),
);
