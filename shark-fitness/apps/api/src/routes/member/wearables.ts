import { Hono } from 'hono';
import { WEARABLE_SOURCES } from '@shark/contracts/community';
import { ctxOf, rateLimit } from '../../middleware/index.js';
import { streamedBodyLimit } from '../../middleware/body-limit.js';
import { AppError, invalid } from '../../lib/errors.js';
import { MAX_WEARABLE_UPLOAD_BYTES, importWearableFile, wearablesView } from '../../services/wearables/index.js';

/**
 * Wearable exports (S08), under `/v1/member/progress/wearables` (training
 * licence, member only).
 *
 * GET  /         — consent state, limits, recent imports and the last 14 days
 * POST /imports  — multipart: `file` (the export) and `source`
 *                  (`health_connect` | `apple_health`)
 *
 * The upload path is exempt from the app-wide 1 MB body cap (app.ts
 * UPLOAD_PATHS) and carries its own streamed 20 MB cap here instead.
 */
export const memberWearableRoutes = new Hono();

const ENVELOPE_BYTES = 64 * 1024;
const TOO_LARGE = 'That file is over 20 MB. Export a shorter period and try again.';

memberWearableRoutes.use('/imports', streamedBodyLimit({ maxSize: MAX_WEARABLE_UPLOAD_BYTES + ENVELOPE_BYTES, message: TOO_LARGE }));

const importLimit = rateLimit(10, 60 * 60_000, { identity: 'actor', bucket: 'member-wearable-import' });

memberWearableRoutes.get('/', (c) => c.json(wearablesView(ctxOf(c))));

memberWearableRoutes.post('/imports', importLimit, async (c) => {
  const ctx = ctxOf(c);
  const declared = Number(c.req.header('content-length') ?? '0');
  if (declared > MAX_WEARABLE_UPLOAD_BYTES + ENVELOPE_BYTES) throw new AppError('PAYLOAD_TOO_LARGE', TOO_LARGE);
  const form = await c.req.parseBody().catch((err: unknown) => {
    if (err instanceof AppError) throw err;
    throw invalid('Send the export as multipart form data.');
  });
  const file = form.file;
  if (!(file instanceof File)) throw invalid('Attach the export as "file".');
  if (file.size > MAX_WEARABLE_UPLOAD_BYTES) throw new AppError('PAYLOAD_TOO_LARGE', TOO_LARGE);
  const source = WEARABLE_SOURCES.find((value) => value === form.source);
  if (!source) throw invalid('Say which app the export came from: health_connect or apple_health.');

  const result = await importWearableFile(ctx, { source, bytes: Buffer.from(await file.arrayBuffer()) });
  return c.json(result, result.repeated ? 200 : 201);
});
