import { Hono } from 'hono';
import { ctxOf } from '../../middleware/index.js';
import { memberSelf } from '../../services/pt.js';
import { activeDietPlan } from '../../services/trainer.js';

/**
 * The diet plan the member's coach set (S07), read only. Mounted at
 * `/v1/member/training/diet-plan`, so the training licence guards it. The
 * member's own targets (`/v1/member/habits`) stay theirs and are separate.
 */
export const memberDietPlanRoutes = new Hono();

memberDietPlanRoutes.get('/', (c) => {
  const ctx = ctxOf(c);
  const member = memberSelf(ctx);
  return c.json({ dietPlan: activeDietPlan(ctx.tenantId, member.id) });
});
