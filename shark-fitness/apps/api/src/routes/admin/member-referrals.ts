import { Hono } from 'hono';
import { ctxOf } from '../../middleware/index.js';
import { requireModule } from '../../services/licences.js';
import { ensureMemberReferralCode } from '../../services/referrals.js';

/**
 * A member's referral code (S06). The route sits under the core `/members`
 * mount, so it carries the `crm` licence guard itself. Idempotent: a member
 * who already has a code gets the same one back (`created: false`).
 */
export const memberReferralRoutes = new Hono();

memberReferralRoutes.post('/:memberId/referral-code', requireModule('crm'), (c) => {
  const result = ensureMemberReferralCode(ctxOf(c), c.req.param('memberId'));
  return c.json(result, result.created ? 201 : 200);
});
