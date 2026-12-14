import { Hono } from 'hono';
import { z } from 'zod';
import { LapsedDays, RenewalContactBody, RenewalWithin } from '@shark/contracts';
import { ctxOf } from '../../middleware/index.js';
import { validate } from '../../middleware/validate.js';
import { lapsedMembers, logRenewalContact, openWinBack, renewalContacts, renewalsDue } from '../../services/renewals.js';

/**
 * The renewal desk (S06). Mounted at `/v1/admin/renewals`, which the licence
 * guard maps to the `crm` module. Reading needs `lead.view`; logging a call
 * and opening a win-back lead need `lead.manage`. Nothing here sends a message.
 */
export const renewalsRoutes = new Hono();

const DueQuery = z.object({ within: RenewalWithin.default('7'), branchId: z.string().optional() });
const LapsedQuery = z.object({ days: LapsedDays.default('30'), branchId: z.string().optional() });

renewalsRoutes.get('/', validate('query', DueQuery), (c) => {
  const q = c.req.valid('query');
  return c.json(renewalsDue(ctxOf(c), Number(q.within), { branchId: q.branchId ?? null }));
});

// Before `/:memberId/...` so "lapsed" is never read as a member id.
renewalsRoutes.get('/lapsed', validate('query', LapsedQuery), (c) => {
  const q = c.req.valid('query');
  return c.json(lapsedMembers(ctxOf(c), Number(q.days), { branchId: q.branchId ?? null }));
});

renewalsRoutes.get('/:memberId/contacts', (c) => c.json({ items: renewalContacts(ctxOf(c), c.req.param('memberId')) }));

renewalsRoutes.post('/:memberId/contacts', validate('json', RenewalContactBody), (c) =>
  c.json(logRenewalContact(ctxOf(c), c.req.param('memberId'), c.req.valid('json')), 201),
);

renewalsRoutes.post('/:memberId/win-back', (c) => {
  const result = openWinBack(ctxOf(c), c.req.param('memberId'));
  return c.json(result, result.created ? 201 : 200);
});
