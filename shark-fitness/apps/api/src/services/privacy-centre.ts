import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { ConsentHistoryEntry, CorrectionInput, PrivacyCentreView, PrivacyRequestView } from '@shark/contracts/community';
import { db, schema } from '../db/client.js';
import { audit } from '../lib/audit.js';
import type { RequestContext } from '../lib/context.js';
import { forbidden, notFound } from '../lib/errors.js';
import { submitPrivacyRequest } from './privacy.js';
import { consentLedger, noticeStatus, ownGuardianStatus, requestTiming, slaDaysFor } from './privacy-rights.js';
import { now } from '../lib/time.js';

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

function requestView(row: RequestRow, sla: Record<string, number | null>, atMs: number): PrivacyRequestView {
  const timing = requestTiming(row.tenantId, row, atMs, sla);
  return {
    id: row.id,
    kind: row.kind as PrivacyRequestView['kind'],
    state: row.state,
    submittedAt: new Date(row.submittedAt).toISOString(),
    completedAt: row.completedAt ? new Date(row.completedAt).toISOString() : null,
    outcomeNote: row.outcomeNote,
    correctionField: row.correctionField,
    correctionValue: row.correctionValue,
    downloadable: (row.kind === 'export' || row.kind === 'access') && row.artifactId !== null && row.state !== 'refused',
    dueAt: timing.dueAt ? new Date(timing.dueAt).toISOString() : null,
    overdue: timing.overdue,
    nomineeName: row.nomineeName,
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

  // S11: the consent ledger is the history from now on; the audit trail fills
  // in what happened before it existed (one audit row per change, with the
  // entity id `${userId}:${purpose}`), without repeating ledger entries.
  const ledger: ConsentHistoryEntry[] = consentLedger(ctx.tenantId, ctx.userId, CONSENT_HISTORY_LIMIT).map((row) => ({
    purpose: row.purpose,
    granted: row.granted,
    at: new Date(row.at).toISOString(),
    noticeVersion: row.noticeVersion,
    channel: row.channel,
  }));
  const ledgerStart = ledger.length > 0 ? Date.parse(ledger[ledger.length - 1]!.at) : Number.POSITIVE_INFINITY;
  const earlier: ConsentHistoryEntry[] = db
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
    .filter((row) => row.at < ledgerStart && ledger.length < CONSENT_HISTORY_LIMIT)
    .map((row) => ({ purpose: row.label, granted: row.action === 'consent.granted', at: new Date(row.at).toISOString() }));
  const history = [...ledger, ...earlier].slice(0, CONSENT_HISTORY_LIMIT);

  const atMs = now();
  const sla = slaDaysFor(ctx.tenantId);
  const notice = noticeStatus(ctx.tenantId, ctx.userId);
  return {
    privacyContact: privacyContact(ctx.tenantId),
    requests: requests.map((row) => requestView(row, sla, atMs)),
    consentHistory: history,
    notice: {
      version: notice.current?.version ?? null,
      title: notice.current?.title ?? null,
      body: notice.current?.body ?? null,
      titleHi: notice.current?.titleHi ?? null,
      bodyHi: notice.current?.bodyHi ?? null,
      acceptedVersion: notice.acceptedVersion,
      acceptedAt: notice.acceptedAt,
      needsAcceptance: notice.needsAcceptance,
    },
    guardian: ownGuardianStatus(ctx.tenantId, ctx.userId),
  };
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
  return { request: requestView(row, slaDaysFor(ctx.tenantId), now()), created: result.created };
}

/** The person's own request, as the privacy centre shows it. */
export function ownRequestView(ctx: RequestContext, requestId: string): PrivacyRequestView {
  const row = db
    .select()
    .from(schema.privacyRequests)
    .where(and(eq(schema.privacyRequests.id, requestId), eq(schema.privacyRequests.tenantId, ctx.tenantId), eq(schema.privacyRequests.subjectUserId, ctx.userId)))
    .get();
  if (!row) throw notFound('That request');
  return requestView(row, slaDaysFor(ctx.tenantId), now());
}
