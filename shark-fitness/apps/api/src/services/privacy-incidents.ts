import { and, desc, eq } from 'drizzle-orm';
import { canMoveIncident } from '@shark/domain';
import type { IncidentInput, IncidentUpdateInput, IncidentView } from '@shark/contracts/privacy';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { requirePermission, type RequestContext } from '../lib/context.js';
import { invalid, notFound, precondition } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { now } from '../lib/time.js';

/**
 * The owner's record of a personal-data breach (S11). A record, not a
 * workflow engine: what happened, when it was found and contained, when the
 * Data Protection Board and the people affected were told, and a dated log of
 * what was done and decided. docs/privacy/BREACH-RUNBOOK.md is the procedure.
 *
 * Owner only (`privacy.incident.manage`), and every change is audited. The
 * product does not decide whether or when to notify: the runbook says who
 * decides, and the deadlines are to confirm with counsel.
 */

type Row = typeof schema.privacyIncidents.$inferSelect;

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

function view(row: Row): IncidentView {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    state: row.state as IncidentView['state'],
    detectedAt: new Date(row.detectedAt).toISOString(),
    containedAt: iso(row.containedAt),
    boardNotifiedAt: iso(row.boardNotifiedAt),
    peopleNotifiedAt: iso(row.peopleNotifiedAt),
    closedAt: iso(row.closedAt),
    affectedCount: row.affectedCount,
    dataCategories: row.dataCategories,
    log: row.log.map((entry) => ({ at: new Date(entry.at).toISOString(), note: entry.note, state: entry.state })),
  };
}

function load(ctx: RequestContext, incidentId: string): Row {
  const row = db
    .select()
    .from(schema.privacyIncidents)
    .where(and(eq(schema.privacyIncidents.id, incidentId), eq(schema.privacyIncidents.tenantId, ctx.tenantId)))
    .get();
  if (!row) throw notFound('That incident');
  return row;
}

export function listIncidents(ctx: RequestContext): { incidents: IncidentView[] } {
  requirePermission(ctx, 'privacy.incident.manage');
  return {
    incidents: db
      .select()
      .from(schema.privacyIncidents)
      .where(eq(schema.privacyIncidents.tenantId, ctx.tenantId))
      .orderBy(desc(schema.privacyIncidents.detectedAt))
      .all()
      .map(view),
  };
}

export function getIncident(ctx: RequestContext, incidentId: string): IncidentView {
  requirePermission(ctx, 'privacy.incident.manage');
  return view(load(ctx, incidentId));
}

export function recordIncident(ctx: RequestContext, input: IncidentInput): IncidentView {
  requirePermission(ctx, 'privacy.incident.manage');
  const atMs = now();
  const detectedAt = Date.parse(input.detectedAt);
  if (detectedAt > atMs) throw invalid('An incident cannot be found in the future.');
  const row: Row = {
    id: id('pin'),
    tenantId: ctx.tenantId,
    title: input.title,
    description: input.description,
    state: 'open',
    detectedAt,
    containedAt: null,
    boardNotifiedAt: null,
    peopleNotifiedAt: null,
    closedAt: null,
    affectedCount: input.affectedCount,
    dataCategories: input.dataCategories,
    log: [{ at: atMs, note: 'Incident recorded.', state: 'open', byUserId: ctx.userId }],
    createdByUserId: ctx.userId,
    createdAt: atMs,
    updatedAt: atMs,
  };
  transact(() => {
    db.insert(schema.privacyIncidents).values(row).run();
    audit(ctx, { action: 'privacy.incident_recorded', entityType: 'privacy_incident', entityId: row.id, entityLabel: row.title, after: { state: 'open' } });
  });
  return view(row);
}

export function updateIncident(ctx: RequestContext, incidentId: string, input: IncidentUpdateInput): IncidentView {
  requirePermission(ctx, 'privacy.incident.manage');
  const row = load(ctx, incidentId);
  const atMs = now();
  if (row.state === 'closed') throw precondition('That incident is closed.');
  const next = input.state ?? row.state;
  if (next !== row.state && !canMoveIncident(row.state, next)) throw precondition(`An incident cannot move from ${row.state} to ${next}.`);
  const stamp = (value: string | null | undefined, current: number | null) => {
    if (value === undefined) return current;
    if (value === null) return null;
    const ms = Date.parse(value);
    if (ms > atMs) throw invalid('A notification time cannot be in the future.');
    return ms;
  };
  const patch = {
    state: next,
    containedAt: next === 'contained' && row.containedAt === null ? atMs : row.containedAt,
    closedAt: next === 'closed' ? atMs : row.closedAt,
    boardNotifiedAt: stamp(input.boardNotifiedAt, row.boardNotifiedAt),
    peopleNotifiedAt: stamp(input.peopleNotifiedAt, row.peopleNotifiedAt),
    affectedCount: input.affectedCount === undefined ? row.affectedCount : input.affectedCount,
    log: [...row.log, { at: atMs, note: input.note, state: next, byUserId: ctx.userId }],
    updatedAt: atMs,
  };
  transact(() => {
    db.update(schema.privacyIncidents).set(patch).where(eq(schema.privacyIncidents.id, row.id)).run();
    audit(ctx, {
      action: 'privacy.incident_updated',
      entityType: 'privacy_incident',
      entityId: row.id,
      entityLabel: row.title,
      reason: input.note,
      before: { state: row.state },
      after: { state: next },
    });
  });
  return view({ ...row, ...patch });
}
