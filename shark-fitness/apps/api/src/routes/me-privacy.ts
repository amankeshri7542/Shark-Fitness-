import { Hono } from 'hono';
import { z } from 'zod';
import { CorrectionInput } from '@shark/contracts/community';
import { HealthNoteInput, MemberRequestInput, NoticeAcceptInput } from '@shark/contracts/privacy';
import { addOwnHealthNote, deleteOwnHealthNote, listOwnHealthNotes } from '../services/health-notes.js';
import { validate } from '../middleware/validate.js';
import { ctxOf, rateLimit } from '../middleware/index.js';
import { requireFreshAuth } from '../lib/step-up.js';
import { ownRequestView, privacyCentre, submitCorrection } from '../services/privacy-centre.js';
import { acceptNotice, issueDownloadLink, noticeStatus, redeemDownloadLink, submitMemberRequest } from '../services/privacy-rights.js';

/**
 * The signed-in person's privacy centre (S08, S11), under `/v1/me/privacy`.
 *
 * GET  /                              — own requests (with due dates), consent history, notice, guardian status
 * GET  /notice                        — the gym's privacy notice in force and what this person accepted
 * POST /notice/accept                 — accept the notice in force (by its version)
 * POST /requests                      — ask for an access summary, an export, raise a grievance or name a nominee
 * POST /corrections                   — ask for a detail to be corrected
 * POST /requests/:id/download-link    — a one-time link to the built package, after confirming it is you
 * GET  /downloads/:grantId?token=…    — download with that link, once, before it expires
 * GET/POST /health-notes, DELETE /health-notes/:id — the member's own medical notes (encrypted at rest)
 *
 * Erasure requests are still filed through `POST /v1/me/deletion-request`.
 * Core: no licence module guards a person's own data rights.
 */
export const mePrivacyRoutes = new Hono();

const writeLimit = rateLimit(10, 60 * 60_000, { identity: 'actor', bucket: 'me-privacy-corrections' });
const requestLimit = rateLimit(10, 60 * 60_000, { identity: 'actor', bucket: 'me-privacy-requests' });
const downloadLimit = rateLimit(20, 60 * 60_000, { identity: 'actor', bucket: 'me-privacy-download' });
const IdParam = z.object({ id: z.string().min(1).max(64) });
const GrantParam = z.object({ grantId: z.string().min(1).max(64) });
const TokenQuery = z.object({ token: z.string().min(16).max(128) });

/** A member proves it is them again (fresh sign-in or password) within this window before a package is released. */
const DOWNLOAD_FRESHNESS_SEC = 15 * 60;

mePrivacyRoutes.get('/', (c) => c.json(privacyCentre(ctxOf(c))));

mePrivacyRoutes.get('/notice', (c) => {
  const ctx = ctxOf(c);
  return c.json(noticeStatus(ctx.tenantId, ctx.userId));
});

mePrivacyRoutes.post('/notice/accept', writeLimit, validate('json', NoticeAcceptInput), (c) =>
  c.json(acceptNotice(ctxOf(c), c.req.valid('json').version, 'app')),
);

mePrivacyRoutes.post('/requests', requestLimit, validate('json', MemberRequestInput), (c) => {
  const ctx = ctxOf(c);
  const result = submitMemberRequest(ctx, c.req.valid('json'));
  return c.json({ request: ownRequestView(ctx, result.requestId), created: result.created }, result.created ? 201 : 200);
});

mePrivacyRoutes.post('/corrections', writeLimit, validate('json', CorrectionInput), (c) => {
  const result = submitCorrection(ctxOf(c), c.req.valid('json'));
  return c.json(result, result.created ? 201 : 200);
});

mePrivacyRoutes.post('/requests/:id/download-link', downloadLimit, validate('param', IdParam), (c) => {
  const ctx = ctxOf(c);
  // Proving it is you comes after the request is found to be yours, so a
  // stranger's id answers 404 whatever the state of their session.
  return c.json(issueDownloadLink(ctx, c.req.valid('param').id, () => requireFreshAuth(ctx, 'privacy.download', DOWNLOAD_FRESHNESS_SEC)), 201);
});

mePrivacyRoutes.get('/downloads/:grantId', downloadLimit, validate('param', GrantParam), validate('query', TokenQuery), (c) => {
  const file = redeemDownloadLink(ctxOf(c), c.req.valid('param').grantId, c.req.valid('query').token);
  return c.body(file.body, 200, {
    'content-type': 'application/json; charset=utf-8',
    'content-disposition': `attachment; filename="${file.fileName}"`,
    'cache-control': 'no-store',
    'x-content-checksum': file.checksum,
  });
});

mePrivacyRoutes.get('/health-notes', (c) => c.json(listOwnHealthNotes(ctxOf(c))));

mePrivacyRoutes.post('/health-notes', writeLimit, validate('json', HealthNoteInput), (c) => c.json(addOwnHealthNote(ctxOf(c), c.req.valid('json')), 201));

mePrivacyRoutes.delete('/health-notes/:id', validate('param', IdParam), (c) => c.json(deleteOwnHealthNote(ctxOf(c), c.req.valid('param').id)));
