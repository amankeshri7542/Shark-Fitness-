import { Hono } from 'hono';
import { z } from 'zod';
import { DietPlanBody, TrainerMeasurementBody, TrainerNoteBody } from '@shark/contracts/pt';
import { validate } from '../../middleware/validate.js';
import { ctxOf } from '../../middleware/index.js';
import {
  addNote,
  addTrainerMeasurement,
  clientDetail,
  dietPlanHistory,
  listNotes,
  saveDietPlan,
  trainerClients,
  trainerToday,
} from '../../services/trainer.js';

/**
 * The trainer's console (S07): mounted at `/v1/admin/trainer`, licensed as
 * `training` (`ADMIN_MOUNT_MODULES`); PT parts inside it are included only
 * while the gym holds `pt`. A thin adapter over `services/trainer.ts`.
 * Assigning a workout program reuses `POST /v1/admin/training/assign-program`.
 */
export const trainerRoutes = new Hono();

const TodayQuery = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict();

trainerRoutes.get('/today', validate('query', TodayQuery), (c) => c.json(trainerToday(ctxOf(c), c.req.valid('query').date)));

trainerRoutes.get('/clients', (c) => c.json(trainerClients(ctxOf(c))));

trainerRoutes.get('/clients/:memberId', (c) => c.json(clientDetail(ctxOf(c), c.req.param('memberId'))));

trainerRoutes.get('/clients/:memberId/diet-plans', (c) => c.json(dietPlanHistory(ctxOf(c), c.req.param('memberId'))));

trainerRoutes.post('/clients/:memberId/diet-plans', validate('json', DietPlanBody), (c) =>
  c.json({ dietPlan: saveDietPlan(ctxOf(c), c.req.param('memberId'), c.req.valid('json')) }, 201),
);

trainerRoutes.get('/clients/:memberId/notes', (c) => c.json(listNotes(ctxOf(c), c.req.param('memberId'))));

trainerRoutes.post('/clients/:memberId/notes', validate('json', TrainerNoteBody), (c) =>
  c.json({ note: addNote(ctxOf(c), c.req.param('memberId'), c.req.valid('json').body) }, 201),
);

trainerRoutes.post('/clients/:memberId/measurements', validate('json', TrainerMeasurementBody), (c) => {
  const result = addTrainerMeasurement(ctxOf(c), c.req.param('memberId'), c.req.valid('json'));
  return c.json(result, result.replaced ? 200 : 201);
});
