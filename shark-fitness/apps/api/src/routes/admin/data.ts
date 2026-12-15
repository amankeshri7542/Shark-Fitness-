import { Hono } from 'hono';
import { ctxOf, rateLimit } from '../../middleware/index.js';
import { requireFreshAuth } from '../../lib/step-up.js';
import { requirePermission } from '../../lib/context.js';
import { invalid } from '../../lib/errors.js';
import { accountingSettings, exportAccounting, saveAccountingSettings } from '../../services/accounting-export.js';
import { exportData } from '../../services/data-exchange/export.js';
import { commitImport, deleteMapping, getImportRun, listImportRuns, listMappings, previewImport, saveMapping } from '../../services/data-exchange/import.js';
import { createConnection, dismissConflict, listConflicts, listConnections, listRuns, resolveConflict, runSync, updateConnection } from '../../services/sync/service.js';

/**
 * Data exchange (S09), mounted at `/v1/admin/data` and licensed with the
 * integrations module. Every route checks its own permission (data.import,
 * data.export, data.sync, accounting.export; ledger names need
 * settings.manage); writes that move data in bulk or out of the building
 * need a fresh sign-in as well. Bodies are parsed by the services' schemas,
 * which refuse unknown fields.
 *
 * The CSV arrives inside the JSON body, so the API-wide 1 MB body cap is the
 * outer bound; the import's own cap is 750 KB of CSV.
 */
export const dataRoutes = new Hono();

async function body(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw invalid('The request body is not valid JSON.');
  }
}

/* ——— Import ——————————————————————————————————————————————— */

dataRoutes.post('/imports/preview', rateLimit(20, 60_000, { identity: 'actor', bucket: 'data-import-preview' }), async (c) => c.json(previewImport(ctxOf(c), await body(c))));

dataRoutes.post('/imports/commit', rateLimit(10, 60_000, { identity: 'actor', bucket: 'data-import-commit' }), async (c) => {
  const ctx = ctxOf(c);
  const raw = await body(c);
  requirePermission(ctx, 'data.import');
  requireFreshAuth(ctx, 'data.import');
  return c.json(commitImport(ctx, raw, c.req.header('idempotency-key')));
});

dataRoutes.get('/imports', (c) => c.json({ items: listImportRuns(ctxOf(c)) }));
dataRoutes.get('/imports/:importId', (c) => c.json(getImportRun(ctxOf(c), c.req.param('importId'))));

dataRoutes.get('/mappings', (c) => c.json({ items: listMappings(ctxOf(c)) }));
dataRoutes.post('/mappings', async (c) => c.json(saveMapping(ctxOf(c), await body(c))));
dataRoutes.delete('/mappings/:mappingId', (c) => {
  deleteMapping(ctxOf(c), c.req.param('mappingId'));
  return c.json({ ok: true });
});

/* ——— Export ——————————————————————————————————————————————— */

dataRoutes.post('/exports', rateLimit(10, 60_000, { identity: 'actor', bucket: 'data-export' }), async (c) => {
  const ctx = ctxOf(c);
  const raw = await body(c);
  requirePermission(ctx, 'data.export');
  requireFreshAuth(ctx, 'data.export');
  c.header('Cache-Control', 'no-store');
  return c.json(exportData(ctx, raw));
});

/* ——— Sync ————————————————————————————————————————————————— */

dataRoutes.get('/sync/connections', (c) => c.json({ items: listConnections(ctxOf(c)) }));

dataRoutes.post('/sync/connections', async (c) => {
  const ctx = ctxOf(c);
  const raw = await body(c);
  requirePermission(ctx, 'data.sync');
  requireFreshAuth(ctx, 'sync.connect');
  return c.json(createConnection(ctx, raw), 201);
});

dataRoutes.patch('/sync/connections/:connectionId', async (c) => {
  const ctx = ctxOf(c);
  const raw = await body(c);
  requirePermission(ctx, 'data.sync');
  if (raw && typeof raw === 'object' && (raw as { scheduleEnabled?: unknown }).scheduleEnabled === true) requireFreshAuth(ctx, 'sync.schedule');
  return c.json(updateConnection(ctx, c.req.param('connectionId'), raw));
});

dataRoutes.get('/sync/connections/:connectionId/runs', (c) => c.json({ items: listRuns(ctxOf(c), c.req.param('connectionId')) }));

dataRoutes.post('/sync/connections/:connectionId/run', rateLimit(10, 60_000, { identity: 'actor', bucket: 'data-sync-run' }), async (c) => c.json(await runSync(ctxOf(c), c.req.param('connectionId'))));

dataRoutes.get('/sync/conflicts', (c) => {
  const state = c.req.query('state') ?? 'open';
  if (state !== 'open' && state !== 'resolved' && state !== 'dismissed') throw invalid('state is open, resolved or dismissed.');
  return c.json({ items: listConflicts(ctxOf(c), state) });
});

dataRoutes.post('/sync/conflicts/:conflictId/resolve', async (c) => c.json(await resolveConflict(ctxOf(c), c.req.param('conflictId'), await body(c))));

dataRoutes.post('/sync/conflicts/:conflictId/dismiss', (c) => c.json(dismissConflict(ctxOf(c), c.req.param('conflictId'))));

/* ——— Accounting ——————————————————————————————————————————— */

dataRoutes.get('/accounting/settings', (c) => c.json(accountingSettings(ctxOf(c))));
dataRoutes.put('/accounting/settings', async (c) => c.json(saveAccountingSettings(ctxOf(c), await body(c))));

dataRoutes.post('/accounting/export', rateLimit(10, 60_000, { identity: 'actor', bucket: 'accounting-export' }), async (c) => {
  const ctx = ctxOf(c);
  const raw = await body(c);
  requirePermission(ctx, 'accounting.export');
  requireFreshAuth(ctx, 'accounting.export');
  c.header('Cache-Control', 'no-store');
  return c.json(exportAccounting(ctx, raw));
});
