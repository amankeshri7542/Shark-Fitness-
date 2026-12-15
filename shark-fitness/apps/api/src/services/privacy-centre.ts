import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { ConsentHistoryEntry, CorrectionInput, PrivacyCentreView, PrivacyRequestView } from '@shark/contracts/community';
import { db, schema } from '../db/client.js';
import { audit } from '../lib/audit.js';
import type { RequestContext } from '../lib/context.js';
import { forbidden, notFound } from '../lib/errors.js';
import { submitPrivacyRequest } from './privacy.js';

/**
 * The member's own privacy centre (S08, DPDP).
 *
 * Everything here is about the signed-in person and nobody else: their
 * requests, their consent history, and their own export package once the gym
 * has built it. A request id that belongs to somebody else answers 404, the
 * same as one that does not exist, so ids cannot be probed.
 *
 * A support session (impersonation) can read the list, which is what support
 * needs to answer "did my request arrive?", but cannot file a correction or
 * download the package: both would act on a person's data in their name.
 */

const CONSENT_HISTORY_LIMIT = 50;
const REQUEST_LIMIT = 50;

type RequestRow = typeof schema.privacyRequests.$inferSelect;

function privacyContact(tenantId: string): string | null {
  const tenant = db
    .select({ dataProcessing: schema.tenants.dataProcessing })
    .from(schema.tenants)
    .where(eq(schema.tenants.id, tenantId))
    .get();
  const contact = tenant?.dataProcessing?.privacyContact;
  return typeof contact === 'string' && contact.trim() ? contact : null;
}

function requestView(row: RequestRow): PrivacyRequestView {
  return {
    id: row.id,
    kind: row.kind as PrivacyRequestView['kind'],
    state: row.state,
    submittedAt: new Date(row.submittedAt).toISOString(),
    completedAt: row.completedAt ? new Date(row.completedAt).toISOString() : null,
    outcomeNote: row.outcomeNote,
    correctionField: row.correctionField,
    correctionValue: row.correctionValue,
    downloadable: row.kind === 'export' && row.artifactId !== null && row.state !== 'refused',
  };
}

export function privacyCentre(ctx: RequestContext): PrivacyCentreView {
  const requests = db
    .select()
    .from(schema.privacyRequests)
    .where(and(eq(schema.privacyRequests.tenantId, ctx.tenantId), eq(schema.privacyRequests.subjectUserId, ctx.userId)))
    .orderBy(desc(schema.privacyRequests.submittedAt))
    .limit(REQUEST_LIMIT)
    .all();

  // The consent screen writes one audit row per change (routes/me.ts), with
  // the entity id `${userId}:${purpose}`; that trail is the history.
  const history: ConsentHistoryEntry[] = db
    .select({ action: schema.auditLog.action, label: schema.auditLog.entityLabel, at: schema.auditLog.at })
    .from(schema.auditLog)
    .where(
      and(
        eq(schema.auditLog.tenantId, ctx.tenantId),
        eq(schema.auditLog.entityType, 'consent'),
        // A prefix comparison, not LIKE: ids contain `_`, a LIKE wildcard.
        sql`substr(${schema.auditLog.entityId}, 1, ${ctx.userId.length + 1}) = ${`${ctx.userId}:`}`,
        inArray(schema.auditLog.action, ['consent.granted', 'consent.withdrawn']),
      ),
    )
    .orderBy(desc(schema.auditLog.at))
    .limit(CONSENT_HISTORY_LIMIT)
    .all()
    .map((row) => ({ purpose: row.label, granted: row.action === 'consent.granted', at: new Date(row.at).toISOString() }));

  return { privacyContact: privacyContact(ctx.tenantId), requests: requests.map(requestView), consentHistory: history };
}

export function submitCorrection(ctx: RequestContext, input: CorrectionInput): { request: PrivacyRequestView; created: boolean } {
  if (ctx.impersonatorId) throw forbidden('A support session cannot file a correction for the account it is using.');
  const result = submitPrivacyRequest(ctx, {
    subjectUserId: ctx.userId,
    kind: 'correction',
    reason: null,
    correction: { field: input.field, value: input.correction },
  });
  if (result.created) {
    audit(ctx, {
      action: 'privacy.correction_requested',
      entityType: 'privacy_request',
      entityId: result.requestId,
      entityLabel: ctx.name,
      // The field, never the corrected value: the audit trail outlives erasure.
      after: { field: input.field },
    });
  }
  const row = db
    .select()
    .from(schema.privacyRequests)
    .where(and(eq(schema.privacyRequests.id, result.requestId), eq(schema.privacyRequests.tenantId, ctx.tenantId)))
    .get();
  if (!row) throw notFound('That request');
  return { request: requestView(row), created: result.created };
}

/** The person's own export package, once the gym has built it. */
export function ownExportPackage(ctx: RequestContext, requestId: string) {
  if (ctx.impersonatorId) throw forbidden('A support session cannot download the data package of the account it is using.');
  const request = db
    .select()
    .from(schema.privacyRequests)
    .where(
      and(
        eq(schema.privacyRequests.id, requestId),
        eq(schema.privacyRequests.tenantId, ctx.tenantId),
        eq(schema.privacyRequests.subjectUserId, ctx.userId),
        eq(schema.privacyRequests.kind, 'export'),
      ),
    )
    .get();
  if (!request || !request.artifactId || request.state === 'refused') throw notFound('A data package for that request');
  const artifact = db
    .select()
    .from(schema.privacyArtifacts)
    .where(
      and(
        eq(schema.privacyArtifacts.id, request.artifactId),
        eq(schema.privacyArtifacts.tenantId, ctx.tenantId),
        eq(schema.privacyArtifacts.requestId, request.id),
      ),
    )
    .get();
  if (!artifact) throw notFound('A data package for that request');

  audit(ctx, {
    action: 'privacy.export_downloaded',
    entityType: 'privacy_request',
    entityId: request.id,
    entityLabel: ctx.name,
    after: { artifactId: artifact.id, checksum: artifact.checksum },
  });
  return {
    fileName: `shark-fitness-data-${new Date(artifact.generatedAt).toISOString().slice(0, 10)}.json`,
    checksum: artifact.checksum,
    body: JSON.stringify(artifact.payload, null, 2),
  };
}
