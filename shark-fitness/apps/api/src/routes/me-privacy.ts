import { Hono } from 'hono';
import { z } from 'zod';
import { CorrectionInput } from '@shark/contracts/community';
import { validate } from '../middleware/validate.js';
import { ctxOf, rateLimit } from '../middleware/index.js';
import { ownExportPackage, privacyCentre, submitCorrection } from '../services/privacy-centre.js';

/**
 * The signed-in person's privacy centre (S08), under `/v1/me/privacy`.
 *
 * GET  /                         — own requests, consent history, privacy contact
 * POST /corrections              — ask for a detail to be corrected
 * GET  /requests/:id/export      — download own export package (JSON)
 *
 * Export and erasure requests are still filed through `POST /v1/me/data-export`
 * and `POST /v1/me/deletion-request`, which already existed. Core: no licence
 * module guards a person's own data rights.
 */
export const mePrivacyRoutes = new Hono();

const writeLimit = rateLimit(10, 60 * 60_000, { identity: 'actor', bucket: 'me-privacy-corrections' });
const downloadLimit = rateLimit(20, 60 * 60_000, { identity: 'actor', bucket: 'me-privacy-download' });
const IdParam = z.object({ id: z.string().min(1).max(64) });

mePrivacyRoutes.get('/', (c) => c.json(privacyCentre(ctxOf(c))));

mePrivacyRoutes.post('/corrections', writeLimit, validate('json', CorrectionInput), (c) => {
  const result = submitCorrection(ctxOf(c), c.req.valid('json'));
  return c.json(result, result.created ? 201 : 200);
});

mePrivacyRoutes.get('/requests/:id/export', downloadLimit, validate('param', IdParam), (c) => {
  const file = ownExportPackage(ctxOf(c), c.req.valid('param').id);
  return c.body(file.body, 200, {
    'content-type': 'application/json; charset=utf-8',
    'content-disposition': `attachment; filename="${file.fileName}"`,
    'cache-control': 'no-store',
    'x-content-checksum': file.checksum,
  });
});
