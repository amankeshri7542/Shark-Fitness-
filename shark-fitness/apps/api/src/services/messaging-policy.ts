import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  DLT_APPROVAL_STATES,
  dltFieldErrors,
  dltReady,
  normaliseSenderId,
  smsQuotaDecision,
  templateVariables,
  type DltFields,
  type SmsQuotaFacts,
} from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { requirePermission, type RequestContext } from '../lib/context.js';
import { AppError, invalid, notFound } from '../lib/errors.js';
import { requireFreshAuth } from '../lib/step-up.js';
import { now } from '../lib/time.js';
import { meterPeriod } from './usage-meters.js';

/**
 * Messaging guards shared by broadcasts and campaigns (S06): India DLT on SMS,
 * and the month's SMS allowance (K-04).
 *
 * Both are the gym's or the platform's numbers, read here and never invented:
 * `messaging.requireDltForSms` is a gym policy, off until the owner turns it
 * on; the SMS allowance is the licence quota `tenants.quotas.smsPerMonth` the
 * platform sets (absent or 0: no limit), counted against the usage meter of
 * messages a provider accepted plus the SMS still waiting to go.
 *
 * Refusals are 412 with `error.details.code`: `DLT_TEMPLATE_REQUIRED`,
 * `SMS_QUOTA_EXCEEDED`.
 */

export interface MessagingSettings {
  /** An SMS send needs a template whose DLT registration is approved. Owner decision; default off. */
  requireDltForSms: boolean;
}

function tenantPolicy(tenantId: string): Record<string, unknown> {
  const tenant = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get();
  if (!tenant) throw notFound('That gym');
  return (tenant.policy ?? {}) as Record<string, unknown>;
}

export function messagingSettings(tenantId: string): MessagingSettings {
  const messaging = (tenantPolicy(tenantId).messaging ?? {}) as Record<string, unknown>;
  return { requireDltForSms: messaging.requireDltForSms === true };
}

export function updateMessagingSettings(ctx: RequestContext, patch: Partial<MessagingSettings>): MessagingSettings {
  requirePermission(ctx, 'settings.manage');
  const before = messagingSettings(ctx.tenantId);
  // Turning a safeguard off is as sensitive as what it guards.
  if (patch.requireDltForSms === false && before.requireDltForSms) requireFreshAuth(ctx, 'settings.messaging');
  const policy = { ...tenantPolicy(ctx.tenantId) };
  const messaging = { ...((policy.messaging ?? {}) as Record<string, unknown>) };
  if (patch.requireDltForSms !== undefined) messaging.requireDltForSms = patch.requireDltForSms;
  policy.messaging = messaging;
  transact(() => {
    db.update(schema.tenants).set({ policy: policy as never, updatedAt: now() }).where(eq(schema.tenants.id, ctx.tenantId)).run();
    audit(ctx, {
      action: 'tenant.messaging_settings_updated',
      entityType: 'tenant',
      entityId: ctx.tenantId,
      entityLabel: 'Messaging settings',
      before: before as unknown as Record<string, unknown>,
      after: messagingSettings(ctx.tenantId) as unknown as Record<string, unknown>,
    });
  });
  return messagingSettings(ctx.tenantId);
}

/* ——— DLT ————————————————————————————————————————————————————— */

type TemplateRow = typeof schema.messageTemplates.$inferSelect;

export function dltOf(row: TemplateRow): DltFields {
  return { dltEntityId: row.dltEntityId, dltTemplateId: row.dltTemplateId, senderId: row.senderId, dltApprovalState: row.dltApprovalState };
}

/**
 * Refuses an SMS send the gym's DLT rule does not allow. `template` is null for
 * a send written by hand (a broadcast), which has no registration at all.
 */
export function requireDltForSend(tenantId: string, channel: string, template: TemplateRow | null): void {
  if (channel !== 'sms' || !messagingSettings(tenantId).requireDltForSms) return;
  if (template && dltReady(dltOf(template))) return;
  throw new AppError(
    'PRECONDITION_FAILED',
    template
      ? `Your gym sends SMS only from a template with an approved DLT registration. "${template.code}" v${template.version} has none yet: add its DLT entity id, template id and sender id, and mark it approved once the operator has.`
      : 'Your gym sends SMS only from a template with an approved DLT registration. A message written here has none: send it on another channel, or as a campaign from an approved template.',
    { details: { code: 'DLT_TEMPLATE_REQUIRED', templateId: template?.id ?? null } },
  );
}

export interface DltInput {
  dltEntityId?: string | null;
  dltTemplateId?: string | null;
  senderId?: string | null;
  dltApprovalState?: string;
}

/** Validated, normalised DLT fields, or a 422 that names each bad field. */
export function cleanDlt(input: DltInput, base: DltFields): DltFields {
  // Absent keeps what the version holds; null or blank clears it.
  const pick = (value: string | null | undefined, held: string | null): string | null =>
    value === undefined ? held : value === null || value.trim() === '' ? null : value.trim();
  const senderId = pick(input.senderId, base.senderId);
  const next: DltFields = {
    dltEntityId: pick(input.dltEntityId, base.dltEntityId),
    dltTemplateId: pick(input.dltTemplateId, base.dltTemplateId),
    senderId: senderId === null ? null : normaliseSenderId(senderId),
    dltApprovalState: input.dltApprovalState ?? base.dltApprovalState,
  };
  const errors = dltFieldErrors(next);
  if (errors.length) {
    throw invalid(errors[0]!.message, errors.map((e) => ({ path: e.field, code: 'invalid', message: e.message })));
  }
  return next;
}

/**
 * Records a template version's DLT registration (where it stands with the
 * operator). The words do not change, so this is not a new version; the
 * change is audited with the before and after.
 */
export function updateTemplateDlt(ctx: RequestContext, templateId: string, input: DltInput) {
  requirePermission(ctx, 'automation.manage');
  const row = db
    .select()
    .from(schema.messageTemplates)
    .where(and(eq(schema.messageTemplates.id, templateId), eq(schema.messageTemplates.tenantId, ctx.tenantId)))
    .get();
  if (!row) throw notFound('That template');
  if (row.channel !== 'sms') throw invalid('DLT registration applies to SMS templates only.');
  const next = cleanDlt(input, dltOf(row));
  transact(() => {
    db.update(schema.messageTemplates).set({ ...next, updatedAt: now() }).where(eq(schema.messageTemplates.id, row.id)).run();
    audit(ctx, {
      action: 'template.dlt_updated',
      entityType: 'template',
      entityId: row.id,
      entityLabel: `${row.code} v${row.version}`,
      before: dltOf(row) as unknown as Record<string, unknown>,
      after: next as unknown as Record<string, unknown>,
    });
  });
  return { template: serialiseTemplate({ ...row, ...next }) };
}

export function serialiseTemplate(row: TemplateRow) {
  return {
    id: row.id,
    code: row.code,
    channel: row.channel,
    version: row.version,
    subject: row.subject,
    body: row.body,
    variables: templateVariables(row.body),
    dltEntityId: row.dltEntityId,
    dltTemplateId: row.dltTemplateId,
    senderId: row.senderId,
    dltApprovalState: row.dltApprovalState,
    dltReady: dltReady(dltOf(row)),
  };
}

export { DLT_APPROVAL_STATES };

/* ——— SMS allowance (K-04) ——————————————————————————————————————— */

export function smsQuotaFacts(tenantId: string, needed: number, atMs = now()): SmsQuotaFacts {
  const quotas = db.select({ quotas: schema.tenants.quotas }).from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get()?.quotas as
    | Record<string, unknown>
    | undefined;
  const raw = quotas?.smsPerMonth;
  const limit = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null;
  const used =
    db
      .select({ used: schema.usageMeters.used })
      .from(schema.usageMeters)
      .where(and(eq(schema.usageMeters.tenantId, tenantId), eq(schema.usageMeters.meter, 'sms'), eq(schema.usageMeters.period, meterPeriod(atMs))))
      .get()?.used ?? 0;
  const pending =
    db
      .select({ n: sql<number>`count(*)` })
      .from(schema.notificationDeliveries)
      .where(
        and(
          eq(schema.notificationDeliveries.tenantId, tenantId),
          eq(schema.notificationDeliveries.channel, 'sms'),
          inArray(schema.notificationDeliveries.state, ['queued', 'deferred', 'processing']),
        ),
      )
      .get()?.n ?? 0;
  return { limit, used, pending, needed };
}

/** Refuses an SMS send that would not fit in what is left of the month's allowance. */
export function requireSmsQuota(tenantId: string, channel: string, needed: number, atMs = now()): void {
  if (channel !== 'sms' || needed <= 0) return;
  const facts = smsQuotaFacts(tenantId, needed, atMs);
  const decision = smsQuotaDecision(facts);
  if (decision.allowed) return;
  throw new AppError(
    'PRECONDITION_FAILED',
    `This would send ${needed} SMS, and ${decision.remaining} of this month's ${facts.limit} are left (${facts.used} sent, ${facts.pending} waiting to go). Send to fewer people, use another channel, or ask Shark support about the SMS allowance.`,
    { details: { code: 'SMS_QUOTA_EXCEEDED', limit: facts.limit, used: facts.used, pending: facts.pending, needed, remaining: decision.remaining } },
  );
}
