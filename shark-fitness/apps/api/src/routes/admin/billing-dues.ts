import { Hono } from 'hono';
import { z } from 'zod';
import { DunningScheduleInput } from '@shark/contracts';
import { ctxOf } from '../../middleware/index.js';
import { validate } from '../../middleware/validate.js';
import { duesAgeing } from '../../services/dues-ageing.js';
import { dunningSchedule, updateDunningSchedule } from '../../services/dunning-schedule.js';

/**
 * Dues ageing and the gym's dunning schedule (S04). Mounted by `app.ts` at
 * `/v1/admin/billing`, so the billing module licence guards both
 * (ADMIN_MOUNT_MODULES). Permissions are checked in the services:
 * `billing.view` to read, `settings.manage` (the owner) to change the schedule.
 */
export const billingDuesRoutes = new Hono();

billingDuesRoutes.get('/ageing', validate('query', z.object({ branchId: z.string().min(1).optional() }).strict()), (c) =>
  c.json(duesAgeing(ctxOf(c), c.req.valid('query').branchId)),
);

billingDuesRoutes.get('/dunning-schedule', (c) => c.json(dunningSchedule(ctxOf(c))));

billingDuesRoutes.put('/dunning-schedule', validate('json', DunningScheduleInput), (c) =>
  c.json(updateDunningSchedule(ctxOf(c), c.req.valid('json'))),
);
