import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { db, schema } from '../../db/client.js';
import { requirePermission } from '../../lib/context.js';
import { requireFreshAuth } from '../../lib/step-up.js';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { ctxOf } from '../../middleware/index.js';
import { runIdempotently } from '../../lib/idempotency.js';
import { CorrectionDecisionInput } from '@shark/contracts/community';
import {
  GuardianConsentInput,
  GuardianWithdrawInput,
  HealthNoteInput,
  IdentityCheckInput,
  IncidentInput,
  IncidentUpdateInput,
  MinorFlagInput,
  NoticeDraftInput,
  PrivacySettingsInput,
  RequestResponseInput,
} from '@shark/contracts/privacy';
import {
  buildAccessSummary,
  createNoticeDraft,
  getPrivacySettings,
  guardianStatus,
  listNotices,
  publishNotice,
  recordGuardianConsent,
  respondToRequest,
  setMinorFlag,
  updateNoticeDraft,
  updatePrivacySettings,
  verifyRequestIdentity,
  withdrawGuardianConsent,
} from '../../services/privacy-rights.js';
import { listRetentionRuns, previewRetention } from '../../services/privacy-retention.js';
import { getIncident, listIncidents, recordIncident, updateIncident } from '../../services/privacy-incidents.js';
import { addStaffHealthNote, staffHealthNotes } from '../../services/health-notes.js';
import {
  applyErasure,
  decideCorrection,
  generateExportPackage,
  listLegalHolds,
  listPrivacyRequests,
  placeLegalHold,
  privacyRequestDetail,
  readExportPackage,
  releaseLegalHold,
  reviewPrivacyRequest,
  submitPrivacyRequest,
} from '../../services/privacy.js';

/**
 * Data-subject requests and legal holds (PF-COMP).
 *
 * Mounted at `/v1/admin/privacy`. Every verb here is gated on
 * `settings.manage` inside the service — erasure and legal holds are not
 * things a branch manager does on a busy afternoon.
 */
export const privacyRoutes = new Hono();

privacyRoutes.get(
  '/requests',
  validate(
    'query',
    z.object({
      state: z.enum(['submitted', 'in_review', 'on_hold', 'completed', 'refused']).optional(),
      // S11: by kind, and only the late ones.
      kind: z.enum(['access', 'export', 'correction', 'deletion', 'grievance', 'nomination']).optional(),
      overdue: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
    }),
  ),
  (c) => c.json(listPrivacyRequests(ctxOf(c), c.req.valid('query'))),
);

privacyRoutes.get('/requests/:id', (c) => c.json(privacyRequestDetail(ctxOf(c), c.req.param('id'))));

const SubmitBody = z.object({
  subjectUserId: z.string().min(1),
  kind: z.enum(['export', 'deletion']),
  reason: z.string().max(500).nullable().default(null),
});

/** Raising a request on a member's behalf — they phoned, or wrote in. */
privacyRoutes.post('/requests', validate('json', SubmitBody), (c) => {
  const ctx = ctxOf(c);
  // The service is shared with members' own requests, which need no staff
  // permission, so the staff gate lives here (P08: any role could raise a
  // deletion request for anyone in the gym).
  requirePermission(ctx, 'settings.manage');
  const body = c.req.valid('json');
  const response = runIdempotently(ctx, '/admin/privacy/requests', c.req.header('idempotency-key'), body, () =>
    submitPrivacyRequest(ctx, body),
  );
  return c.json(response, 201);
});

const ReviewBody = z.object({
  decision: z.enum(['accept', 'refuse']),
  note: z.string().trim().min(4).max(500),
});

privacyRoutes.post('/requests/:id/review', validate('json', ReviewBody), (c) => {
  const ctx = ctxOf(c);
  const body = c.req.valid('json');
  // Accepting a deletion request is the approval to erase someone (PRD 01 §2.4).
  if (body.decision === 'accept') {
    requirePermission(ctx, 'settings.manage');
    const request = db
      .select({ kind: schema.privacyRequests.kind })
      .from(schema.privacyRequests)
      .where(and(eq(schema.privacyRequests.id, c.req.param('id')), eq(schema.privacyRequests.tenantId, ctx.tenantId)))
      .get();
    if (request?.kind === 'deletion') requireFreshAuth(ctx, 'privacy.deletion_approve');
  }
  return c.json(reviewPrivacyRequest(ctx, c.req.param('id'), body));
});

/** Builds the package into `privacy_artifacts`. Sends nothing anywhere, and
 *  says so in the response. */
privacyRoutes.post('/requests/:id/export', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'settings.manage');
  requireFreshAuth(ctx, 'privacy.export');
  const requestId = c.req.param('id');
  const response = runIdempotently(
    ctx,
    `/admin/privacy/requests/${requestId}/export`,
    c.req.header('idempotency-key'),
    {},
    () => generateExportPackage(ctx, requestId),
  );
  return c.json(response, 201);
});

privacyRoutes.get('/requests/:id/export', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'settings.manage');
  requireFreshAuth(ctx, 'privacy.export');
  return c.json(readExportPackage(ctx, c.req.param('id')));
});

/** S08: closes a member's correction request — the fix is made in their
 *  record by a person; this records that it was made, or why not. */
privacyRoutes.post('/requests/:id/correction', validate('json', CorrectionDecisionInput), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'settings.manage');
  return c.json(decideCorrection(ctx, c.req.param('id'), c.req.valid('json')));
});

/** Executes the anonymisation plan. Refused while a legal hold or the tenant's
 *  own retention window is in the way, with the reason. */
privacyRoutes.post('/requests/:id/erase', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'settings.manage');
  requireFreshAuth(ctx, 'privacy.erase');
  const requestId = c.req.param('id');
  const response = runIdempotently(
    ctx,
    `/admin/privacy/requests/${requestId}/erase`,
    c.req.header('idempotency-key'),
    {},
    () => applyErasure(ctx, requestId),
  );
  return c.json(response);
});

privacyRoutes.get('/holds', (c) => c.json(listLegalHolds(ctxOf(c))));

const HoldBody = z.object({
  subjectUserId: z.string().min(1),
  reason: z.string().trim().min(4).max(500),
  reference: z.string().max(120).nullable().default(null),
});

privacyRoutes.post('/holds', validate('json', HoldBody), (c) => {
  const ctx = ctxOf(c);
  const body = c.req.valid('json');
  const response = runIdempotently(ctx, '/admin/privacy/holds', c.req.header('idempotency-key'), body, () =>
    placeLegalHold(ctx, body),
  );
  return c.json(response, 201);
});

privacyRoutes.post(
  '/holds/:id/release',
  validate('json', z.object({ reason: z.string().trim().min(4).max(500) })),
  (c) => c.json(releaseLegalHold(ctxOf(c), c.req.param('id'), c.req.valid('json').reason)),
);

/* ============================================================================
   S11: identity checks, answers, access summaries
   ========================================================================= */

/** How staff checked who asked, for a request raised on someone's behalf. Nothing is released before it. */
privacyRoutes.post('/requests/:id/verify-identity', validate('json', IdentityCheckInput), (c) =>
  c.json(verifyRequestIdentity(ctxOf(c), c.req.param('id'), c.req.valid('json'))),
);

/** Build the access summary (DPDP Act s. 11). Releasing data, so it needs a fresh sign-in, as the export does. */
privacyRoutes.post('/requests/:id/summary', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'settings.manage');
  requireFreshAuth(ctx, 'privacy.export');
  const requestId = c.req.param('id');
  const response = runIdempotently(ctx, `/admin/privacy/requests/${requestId}/summary`, c.req.header('idempotency-key'), {}, () =>
    buildAccessSummary(ctx, requestId),
  );
  return c.json(response, 201);
});

/** Close an access, grievance or nomination request with a written answer the member reads. */
privacyRoutes.post('/requests/:id/respond', validate('json', RequestResponseInput), (c) =>
  c.json(respondToRequest(ctxOf(c), c.req.param('id'), c.req.valid('json'))),
);

/* ——— Owner settings: timers and retention (every value null until set) ——— */

privacyRoutes.get('/settings', (c) => c.json(getPrivacySettings(ctxOf(c))));

privacyRoutes.put('/settings', validate('json', PrivacySettingsInput), (c) => {
  const ctx = ctxOf(c);
  const body = c.req.valid('json');
  // A retention period deletes data once it passes: the same proof as erasure.
  if (body.retentionDays) requireFreshAuth(ctx, 'privacy.retention');
  return c.json(updatePrivacySettings(ctx, body));
});

/* ——— Privacy notices ——————————————————————————————————————— */

privacyRoutes.get('/notices', (c) => c.json(listNotices(ctxOf(c))));

privacyRoutes.post('/notices', validate('json', NoticeDraftInput), (c) => c.json(createNoticeDraft(ctxOf(c), c.req.valid('json')), 201));

privacyRoutes.put('/notices/:noticeId', validate('json', NoticeDraftInput), (c) =>
  c.json(updateNoticeDraft(ctxOf(c), c.req.param('noticeId'), c.req.valid('json'))),
);

privacyRoutes.post('/notices/:noticeId/publish', (c) => c.json(publishNotice(ctxOf(c), c.req.param('noticeId'))));

/* ——— Retention: preview (dry run) and history ——————————————————— */

privacyRoutes.post('/retention/preview', (c) => c.json(previewRetention(ctxOf(c)), 201));

privacyRoutes.get('/retention/runs', (c) => c.json(listRetentionRuns(ctxOf(c))));

/* ——— Breach incidents (owner only) ————————————————————————————— */

privacyRoutes.get('/incidents', (c) => c.json(listIncidents(ctxOf(c))));

privacyRoutes.post('/incidents', validate('json', IncidentInput), (c) => c.json(recordIncident(ctxOf(c), c.req.valid('json')), 201));

privacyRoutes.get('/incidents/:incidentId', (c) => c.json(getIncident(ctxOf(c), c.req.param('incidentId'))));

privacyRoutes.patch('/incidents/:incidentId', validate('json', IncidentUpdateInput), (c) =>
  c.json(updateIncident(ctxOf(c), c.req.param('incidentId'), c.req.valid('json'))),
);

/* ——— Children and guardians (branch scope: the member must be in yours) ——— */

privacyRoutes.get('/members/:memberId/guardian', (c) => c.json(guardianStatus(ctxOf(c), c.req.param('memberId'))));

privacyRoutes.post('/members/:memberId/guardian', validate('json', GuardianConsentInput), (c) =>
  c.json(recordGuardianConsent(ctxOf(c), c.req.param('memberId'), c.req.valid('json')), 201),
);

privacyRoutes.post('/members/:memberId/guardian/withdraw', validate('json', GuardianWithdrawInput), (c) =>
  c.json(withdrawGuardianConsent(ctxOf(c), c.req.param('memberId'), c.req.valid('json').note)),
);

privacyRoutes.put('/members/:memberId/minor', validate('json', MinorFlagInput), (c) =>
  c.json(setMinorFlag(ctxOf(c), c.req.param('memberId'), c.req.valid('json'))),
);

/* ——— Health notes: the owner, and a trainer for their own clients; reads are logged ——— */

privacyRoutes.get('/members/:memberId/health-notes', (c) => c.json(staffHealthNotes(ctxOf(c), c.req.param('memberId'))));

privacyRoutes.post('/members/:memberId/health-notes', validate('json', HealthNoteInput), (c) =>
  c.json(addStaffHealthNote(ctxOf(c), c.req.param('memberId'), c.req.valid('json')), 201),
);
