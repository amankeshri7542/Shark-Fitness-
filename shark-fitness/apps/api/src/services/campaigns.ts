import { and, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import {
  LEAD_CHANNELS,
  broadcastCostMinor,
  channelLabel,
  dltReady,
  normaliseCampaignCode,
  smsQuotaDecision,
  templateVariables,
  type NotificationChannel,
} from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchTimeZone } from '../lib/branch-time.js';
import { branchScope, requirePermission, type RequestContext } from '../lib/context.js';
import { AppError, conflict, invalid, notFound } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { requireFreshAuth } from '../lib/step-up.js';
import { DAY, MINUTE, now, relativeTime } from '../lib/time.js';
import { segmentMembers, type Segment } from './broadcasts.js';
import { engagementSettings } from './engagement-settings.js';
import { dltOf, messagingSettings, requireDltForSend, requireSmsQuota, smsQuotaFacts } from './messaging-policy.js';
import { channelAvailability, deliveryOutcomes, evaluateRecipient, queueNotification, type ExclusionCode } from './notifications/service.js';

/**
 * Campaigns (S06; PRD-v3 S06 "campaigns via messaging provider interfaces").
 *
 * A campaign is a broadcast with three more things: a template (so an SMS can
 * carry its DLT registration), a code (the `utm_campaign` that ties enquiries
 * back to it in the sources report) and an audience that may be **leads**
 * rather than members. It sends through the same NotificationService path as
 * a broadcast — `evaluateRecipient` for the preview and dry run,
 * `queueNotification` for the send — so consent, opt-outs and quiet hours are
 * checked by the same code at queue time and again at send time, and the
 * channel drivers are the same (the log driver unless a real one is
 * configured).
 *
 * Leads have no account: they are reached on email, SMS or WhatsApp only, and
 * only with their own recorded marketing consent (`lead_consents`). A lead who
 * has become a member, a lead marked as a duplicate, and a second lead with
 * the same phone or address in the same send are left out and counted.
 *
 * Refusals are 412 with `error.details.code`: CAMPAIGN_APPROVAL_REQUIRED,
 * DLT_TEMPLATE_REQUIRED, SMS_QUOTA_EXCEEDED; 409 CAMPAIGN_CODE_TAKEN and
 * CONFLICT for a campaign already sent, scheduled or cancelled.
 */

type Campaign = typeof schema.campaigns.$inferSelect;
type Template = typeof schema.messageTemplates.$inferSelect;
type Purpose = 'promotional' | 'operational';

export interface LeadAudience {
  stages?: string[];
  sources?: string[];
  /** Campaign codes: a lead matches when its `campaign` or first-touch `utm.campaign` is one of them. */
  campaigns?: string[];
  branchIds?: string[];
}

export type CampaignAudience = { kind: 'members'; segment: Segment } | ({ kind: 'leads' } & LeadAudience);

export interface CampaignInput {
  name: string;
  code: string;
  channel: NotificationChannel;
  purpose: Purpose;
  templateId: string;
  title: string;
  audience: CampaignAudience;
}

/** The longest a send may be scheduled ahead. A product limit, not a business rule. */
export const MAX_SCHEDULE_AHEAD_MS = 30 * DAY;

export type CampaignExclusion = Exclude<ExclusionCode, 'quiet_hours'> | 'converted' | 'duplicate';

const EXCLUSIONS: CampaignExclusion[] = [
  'inactive',
  'no_consent',
  'opted_out',
  'channel_unavailable',
  'no_destination',
  'missing_variable',
  'minor',
  'converted',
  'duplicate',
];

type Recipient =
  | { kind: 'member'; memberId: string; userId: string; branchId: string; firstName: string }
  | { kind: 'lead'; leadId: string; branchId: string; firstName: string };

function refuse(code: string, message: string, extra: Record<string, unknown> = {}): AppError {
  return new AppError('PRECONDITION_FAILED', message, { details: { code, ...extra } });
}

/* ——— Audience ————————————————————————————————————————————————— */

const firstNameOf = (name: string): string => name.trim().split(/\s+/)[0] ?? name;

/**
 * The leads a lead audience names, inside the campaign's frozen branch scope,
 * with the ones that must not get a lead campaign set aside and counted.
 */
function leadAudience(
  tenantId: string,
  audience: LeadAudience,
  branchIds: string[],
  channel: NotificationChannel,
): { recipients: Recipient[]; excluded: Partial<Record<CampaignExclusion, number>>; size: number } {
  const branches = audience.branchIds?.length ? branchIds.filter((b) => audience.branchIds!.includes(b)) : branchIds;
  if (branches.length === 0) return { recipients: [], excluded: {}, size: 0 };
  const conditions = [eq(schema.leads.tenantId, tenantId), inArray(schema.leads.branchId, branches)];
  if (audience.stages?.length) conditions.push(inArray(schema.leads.stage, audience.stages));
  if (audience.sources?.length) conditions.push(inArray(schema.leads.source, audience.sources));
  let rows = db.select().from(schema.leads).where(and(...conditions)).orderBy(schema.leads.createdAt, schema.leads.id).all();
  if (audience.campaigns?.length) {
    const codes = new Set(audience.campaigns.map(normaliseCampaignCode));
    rows = rows.filter(
      (lead) => (lead.campaign !== null && codes.has(normaliseCampaignCode(lead.campaign))) || (lead.utm?.campaign && codes.has(normaliseCampaignCode(lead.utm.campaign))),
    );
  }
  const excluded: Partial<Record<CampaignExclusion, number>> = {};
  const count = (code: CampaignExclusion) => (excluded[code] = (excluded[code] ?? 0) + 1);
  const seen = new Set<string>();
  const recipients: Recipient[] = [];
  for (const lead of rows) {
    if (lead.convertedMemberId !== null || lead.stage === 'won') {
      count('converted');
      continue;
    }
    if (lead.duplicateOfId !== null) {
      count('duplicate');
      continue;
    }
    // One message per person: two enquiries with the same number or address
    // are the same person, reached once.
    const destination = channel === 'email' ? lead.emailNormalized : lead.phoneNormalized;
    if (destination) {
      if (seen.has(destination)) {
        count('duplicate');
        continue;
      }
      seen.add(destination);
    }
    recipients.push({ kind: 'lead', leadId: lead.id, branchId: lead.branchId, firstName: firstNameOf(lead.name) });
  }
  return { recipients, excluded, size: rows.length };
}

function audienceOf(tenantId: string, kind: string, audience: Record<string, unknown>, branchIds: string[], channel: NotificationChannel, atMs: number) {
  if (kind === 'leads') return leadAudience(tenantId, audience as LeadAudience, branchIds, channel);
  const members = segmentMembers(tenantId, (audience.segment ?? {}) as Segment, branchIds, atMs);
  return {
    recipients: members.map((m): Recipient => ({ kind: 'member', memberId: m.memberId, userId: m.userId, branchId: m.branchId, firstName: m.firstName })),
    excluded: {} as Partial<Record<CampaignExclusion, number>>,
    size: members.length,
  };
}

/* ——— Preview ————————————————————————————————————————————————— */

export interface CampaignPreview {
  channel: NotificationChannel;
  label: string;
  audienceSize: number;
  /** Will get it now, or when quiet hours end. */
  recipients: number;
  heldForQuietHours: number;
  excluded: Record<CampaignExclusion, number>;
  excludedTotal: number;
  ratePerMessageMinor: number;
  estimatedCostMinor: number;
  approvalThreshold: number;
  approvalRequired: boolean;
  approvedFor: number | null;
  dlt: { required: boolean; ready: boolean };
  smsQuota: { limit: number | null; used: number; pending: number; remaining: number | null; enough: boolean } | null;
}

interface PreviewSource {
  audienceKind: string;
  audience: Record<string, unknown>;
  branchIds: string[];
  channel: string;
  purpose: string;
  approvedRecipients?: number | null;
}

function previewFor(ctx: RequestContext, source: PreviewSource, template: Template, atMs: number): { preview: CampaignPreview; send: Recipient[] } {
  const channel = source.channel as NotificationChannel;
  const settings = engagementSettings(ctx.tenantId);
  const { recipients: audience, excluded: audienceExcluded, size } = audienceOf(ctx.tenantId, source.audienceKind, source.audience, source.branchIds, channel, atMs);
  const excluded = Object.fromEntries(EXCLUSIONS.map((code) => [code, audienceExcluded[code] ?? 0])) as Record<CampaignExclusion, number>;
  let held = 0;
  const send: Recipient[] = [];
  for (const r of audience) {
    const verdict = evaluateRecipient(
      {
        tenantId: ctx.tenantId,
        userId: r.kind === 'member' ? r.userId : r.leadId,
        memberId: r.kind === 'member' ? r.memberId : null,
        leadId: r.kind === 'lead' ? r.leadId : null,
        branchId: r.branchId,
        channel,
        purpose: source.purpose as Purpose,
        body: template.body,
        variables: { firstName: r.firstName },
      },
      atMs,
    );
    if (verdict.outcome === 'exclude') excluded[verdict.code as CampaignExclusion] += 1;
    else {
      send.push(r);
      if (verdict.outcome === 'defer') held += 1;
    }
  }
  const rate = settings.messageRates[channel];
  const quota = channel === 'sms' ? smsQuotaFacts(ctx.tenantId, send.length, atMs) : null;
  const quotaDecision = quota ? smsQuotaDecision(quota) : null;
  return {
    send,
    preview: {
      channel,
      label: channelLabel(channel),
      audienceSize: size,
      recipients: send.length,
      heldForQuietHours: held,
      excluded,
      excludedTotal: Object.values(excluded).reduce((a, b) => a + b, 0),
      ratePerMessageMinor: rate,
      estimatedCostMinor: broadcastCostMinor(send.length, rate),
      approvalThreshold: settings.broadcastApprovalThreshold,
      approvalRequired: send.length > settings.broadcastApprovalThreshold,
      approvedFor: source.approvedRecipients ?? null,
      dlt: { required: channel === 'sms' && messagingSettings(ctx.tenantId).requireDltForSms, ready: dltReady(dltOf(template)) },
      smsQuota:
        quota && quotaDecision
          ? { limit: quota.limit, used: quota.used, pending: quota.pending, remaining: quotaDecision.remaining, enough: quotaDecision.allowed }
          : null,
    },
  };
}

/* ——— Loading and serialising ——————————————————————————————————— */

function templateRow(tenantId: string, templateId: string): Template | undefined {
  return db
    .select()
    .from(schema.messageTemplates)
    .where(and(eq(schema.messageTemplates.id, templateId), eq(schema.messageTemplates.tenantId, tenantId)))
    .get();
}

function loadCampaign(ctx: RequestContext, campaignId: string): Campaign {
  requirePermission(ctx, 'broadcast.send');
  const row = db.select().from(schema.campaigns).where(and(eq(schema.campaigns.id, campaignId), eq(schema.campaigns.tenantId, ctx.tenantId))).get();
  // Made by someone with a wider branch scope than mine: not mine to see.
  if (!row || !row.branchIds.every((b) => ctx.branchIds.includes(b))) throw notFound('That campaign');
  return row;
}

/**
 * A scheduled campaign is queued at once with a later due time, so it is
 * "sent" once that time passes. Recorded when the campaign is next read.
 */
function settleDue(tenantId: string, atMs: number): void {
  db.update(schema.campaigns)
    .set({ state: 'sent', sentAt: sql`${schema.campaigns.scheduledAt}`, updatedAt: atMs })
    .where(and(eq(schema.campaigns.tenantId, tenantId), eq(schema.campaigns.state, 'scheduled'), lte(schema.campaigns.scheduledAt, atMs)))
    .run();
}

const consoleZone = (ctx: RequestContext): string => branchTimeZone(ctx.tenantId, ctx.activeBranchId);
const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

function serialise(row: Campaign, template: Template | undefined, tz: string) {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    channel: row.channel,
    purpose: row.purpose,
    title: row.title,
    templateId: row.templateId,
    template: template ? { id: template.id, code: template.code, version: template.version, body: template.body, dltReady: dltReady(dltOf(template)) } : null,
    audienceKind: row.audienceKind,
    audience: row.audience,
    branchIds: row.branchIds,
    state: row.state,
    scheduledAt: iso(row.scheduledAt),
    recipientCount: row.recipientCount,
    excludedCount: row.excludedCount,
    estimatedCostMinor: row.estimatedCostMinor,
    approvalRequired: row.approvalRequired,
    approved: row.approvedAt !== null,
    approvedRecipients: row.approvedRecipients,
    approvedAt: iso(row.approvedAt),
    lastDryRunAt: iso(row.lastDryRunAt),
    sentAt: iso(row.sentAt),
    cancelledAt: iso(row.cancelledAt),
    createdAt: iso(row.createdAt),
    createdRelative: relativeTime(row.createdAt, now(), tz),
  };
}

/* ——— Validation ——————————————————————————————————————————————— */

function validated(ctx: RequestContext, input: CampaignInput, exceptId: string | null): Template {
  const template = templateRow(ctx.tenantId, input.templateId);
  if (!template) throw notFound('That template');
  if (template.channel !== input.channel) {
    throw invalid(`"${template.code}" is a ${channelLabel(template.channel)} message, not ${channelLabel(input.channel)}. Choose a template for this channel.`);
  }
  const unknown = templateVariables(template.body).filter((v) => v !== 'firstName');
  if (unknown.length) {
    throw invalid(`A campaign can only fill {{firstName}}. "${template.code}" also asks for ${unknown.map((v) => `{{${v}}}`).join(', ')}: choose another template or write a version without them.`);
  }
  if (input.audience.kind === 'leads') {
    if (!(LEAD_CHANNELS as readonly string[]).includes(input.channel)) {
      throw invalid('A lead has no app account: send a lead campaign by email, SMS or WhatsApp.');
    }
    if (input.purpose !== 'promotional') throw invalid('A campaign to leads is marketing: it needs their marketing consent, so its purpose is promotional.');
  }
  const named = input.audience.kind === 'members' ? (input.audience.segment.branchIds ?? []) : (input.audience.branchIds ?? []);
  for (const b of named) if (!ctx.branchIds.includes(b)) throw notFound('That branch');
  const code = normaliseCampaignCode(input.code);
  const taken = db
    .select({ id: schema.campaigns.id })
    .from(schema.campaigns)
    .where(and(eq(schema.campaigns.tenantId, ctx.tenantId), eq(schema.campaigns.code, code)))
    .get();
  if (taken && taken.id !== exceptId) {
    throw new AppError('CONFLICT', `Another campaign already uses the code "${code}". Each campaign needs its own, so enquiries are counted against the right one.`, {
      details: { code: 'CAMPAIGN_CODE_TAKEN' },
    });
  }
  return template;
}

function audienceRecord(input: CampaignAudience): Record<string, unknown> {
  if (input.kind === 'members') return { segment: input.segment };
  const out: Record<string, unknown> = {};
  if (input.stages?.length) out.stages = input.stages;
  if (input.sources?.length) out.sources = input.sources;
  if (input.campaigns?.length) out.campaigns = input.campaigns.map(normaliseCampaignCode);
  if (input.branchIds?.length) out.branchIds = input.branchIds;
  return out;
}

/* ——— Reads ———————————————————————————————————————————————————— */

export function listCampaigns(ctx: RequestContext) {
  requirePermission(ctx, 'broadcast.send');
  const atMs = now();
  settleDue(ctx.tenantId, atMs);
  const rows = db
    .select()
    .from(schema.campaigns)
    .where(eq(schema.campaigns.tenantId, ctx.tenantId))
    .orderBy(desc(schema.campaigns.createdAt))
    .limit(100)
    .all()
    .filter((r) => r.branchIds.every((b) => ctx.branchIds.includes(b)));
  const templates = db.select().from(schema.messageTemplates).where(eq(schema.messageTemplates.tenantId, ctx.tenantId)).all();
  const byId = new Map(templates.map((t) => [t.id, t]));
  const latest = new Map<string, Template>();
  for (const t of templates) {
    const held = latest.get(t.code);
    if (!held || t.version > held.version) latest.set(t.code, t);
  }
  const tz = consoleZone(ctx);
  const settings = engagementSettings(ctx.tenantId);
  return {
    items: rows.map((row) => serialise(row, byId.get(row.templateId), tz)),
    templates: [...latest.values()]
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((t) => ({
        id: t.id,
        code: t.code,
        channel: t.channel,
        version: t.version,
        subject: t.subject,
        body: t.body,
        variables: templateVariables(t.body),
        dltApprovalState: t.dltApprovalState,
        dltReady: dltReady(dltOf(t)),
      })),
    approvalThreshold: settings.broadcastApprovalThreshold,
    channels: channelAvailability(),
    settings: messagingSettings(ctx.tenantId),
  };
}

export function previewCampaignDraft(ctx: RequestContext, input: CampaignInput) {
  requirePermission(ctx, 'broadcast.send');
  const template = validated(ctx, input, '__draft__');
  return previewFor(ctx, { ...input, audienceKind: input.audience.kind, audience: audienceRecord(input.audience), branchIds: branchScope(ctx) }, template, now()).preview;
}

export function campaignDetail(ctx: RequestContext, campaignId: string) {
  settleDue(ctx.tenantId, now());
  const row = loadCampaign(ctx, campaignId);
  const template = templateRow(ctx.tenantId, row.templateId);
  const live = row.state === 'draft' && template ? previewFor(ctx, row, template, now()).preview : null;
  return {
    campaign: serialise(row, template, consoleZone(ctx)),
    preview: live,
    report: row.state === 'sent' || row.state === 'scheduled' || row.state === 'cancelled' ? campaignReport(ctx.tenantId, row) : null,
  };
}

/** What happened to a campaign's messages, and the enquiries carrying its code. */
export function campaignReport(tenantId: string, row: Campaign) {
  const counts = deliveryOutcomes(tenantId, 'campaign', row.id);
  const reasons = new Map<string, number>();
  for (const d of db
    .select({ state: schema.notificationDeliveries.state, reason: schema.notificationDeliveries.reason })
    .from(schema.notificationDeliveries)
    .where(and(eq(schema.notificationDeliveries.tenantId, tenantId), eq(schema.notificationDeliveries.source, 'campaign'), eq(schema.notificationDeliveries.sourceId, row.id)))
    .all()) {
    if (d.state === 'suppressed' || d.state === 'failed') reasons.set(d.reason, (reasons.get(d.reason) ?? 0) + 1);
  }
  const attributed = db
    .select({ stage: schema.leads.stage, campaign: schema.leads.campaign, utm: schema.leads.utm })
    .from(schema.leads)
    .where(and(eq(schema.leads.tenantId, tenantId), inArray(schema.leads.branchId, row.branchIds)))
    .all()
    .filter((l) => (l.campaign !== null && normaliseCampaignCode(l.campaign) === row.code) || (l.utm?.campaign && normaliseCampaignCode(l.utm.campaign) === row.code));
  return {
    counts,
    reasons: [...reasons.entries()].map(([reason, count]) => ({ reason, count })),
    attribution: { leads: attributed.length, won: attributed.filter((l) => l.stage === 'won').length },
  };
}

/* ——— Writes ——————————————————————————————————————————————————— */

export function createCampaign(ctx: RequestContext, input: CampaignInput) {
  requirePermission(ctx, 'broadcast.send');
  const template = validated(ctx, input, null);
  const branchIds = branchScope(ctx);
  const atMs = now();
  const audience = audienceRecord(input.audience);
  const { preview } = previewFor(ctx, { ...input, audienceKind: input.audience.kind, audience, branchIds }, template, atMs);
  const campaignId = id('cmp');
  transact(() => {
    db.insert(schema.campaigns)
      .values({
        id: campaignId,
        tenantId: ctx.tenantId,
        name: input.name.trim(),
        code: normaliseCampaignCode(input.code),
        channel: input.channel,
        purpose: input.purpose,
        templateId: template.id,
        title: input.title.trim(),
        audienceKind: input.audience.kind,
        audience,
        branchIds,
        state: 'draft',
        scheduledAt: null,
        recipientCount: preview.recipients,
        excludedCount: preview.excludedTotal,
        estimatedCostMinor: preview.estimatedCostMinor,
        approvalRequired: preview.approvalRequired,
        approvedRecipients: null,
        approvedByUserId: null,
        approvedAt: null,
        lastDryRunAt: null,
        sentAt: null,
        cancelledAt: null,
        createdByUserId: ctx.userId,
        createdAt: atMs,
        updatedAt: atMs,
      })
      .run();
    audit(ctx, {
      action: 'campaign.created',
      entityType: 'campaign',
      entityId: campaignId,
      entityLabel: input.name.trim(),
      after: { code: normaliseCampaignCode(input.code), channel: input.channel, audience: input.audience.kind, recipients: preview.recipients, templateId: template.id },
    });
  });
  return campaignDetail(ctx, campaignId);
}

/** A draft may be edited; an edit voids any approval (it covered another send). */
export function updateCampaign(ctx: RequestContext, campaignId: string, input: CampaignInput) {
  const row = loadCampaign(ctx, campaignId);
  if (row.state !== 'draft') throw conflict('Only a draft campaign can be edited.');
  const template = validated(ctx, input, row.id);
  const atMs = now();
  const audience = audienceRecord(input.audience);
  const { preview } = previewFor(ctx, { ...input, audienceKind: input.audience.kind, audience, branchIds: row.branchIds }, template, atMs);
  transact(() => {
    db.update(schema.campaigns)
      .set({
        name: input.name.trim(),
        code: normaliseCampaignCode(input.code),
        channel: input.channel,
        purpose: input.purpose,
        templateId: template.id,
        title: input.title.trim(),
        audienceKind: input.audience.kind,
        audience,
        recipientCount: preview.recipients,
        excludedCount: preview.excludedTotal,
        estimatedCostMinor: preview.estimatedCostMinor,
        approvalRequired: preview.approvalRequired,
        approvedRecipients: null,
        approvedByUserId: null,
        approvedAt: null,
        updatedAt: atMs,
      })
      .where(eq(schema.campaigns.id, row.id))
      .run();
    audit(ctx, {
      action: 'campaign.updated',
      entityType: 'campaign',
      entityId: row.id,
      entityLabel: input.name.trim(),
      before: { code: row.code, channel: row.channel, templateId: row.templateId, approved: row.approvedAt !== null },
      after: { code: normaliseCampaignCode(input.code), channel: input.channel, templateId: template.id, recipients: preview.recipients },
    });
  });
  return campaignDetail(ctx, row.id);
}

function draftTemplate(ctx: RequestContext, row: Campaign): Template {
  if (row.state !== 'draft') throw conflict(row.state === 'cancelled' ? 'That campaign was cancelled.' : 'That campaign has already gone out or is scheduled.');
  const template = templateRow(ctx.tenantId, row.templateId);
  if (!template) throw notFound('That template');
  return template;
}

/** Exactly what a send would do, recorded, with nothing sent: there is no path from here to the queue. */
export function dryRunCampaign(ctx: RequestContext, campaignId: string) {
  const row = loadCampaign(ctx, campaignId);
  const template = draftTemplate(ctx, row);
  const atMs = now();
  const { preview } = previewFor(ctx, row, template, atMs);
  transact(() => {
    db.update(schema.campaigns)
      .set({ lastDryRunAt: atMs, recipientCount: preview.recipients, excludedCount: preview.excludedTotal, estimatedCostMinor: preview.estimatedCostMinor, updatedAt: atMs })
      .where(eq(schema.campaigns.id, row.id))
      .run();
    audit(ctx, {
      action: 'campaign.dry_run',
      entityType: 'campaign',
      entityId: row.id,
      entityLabel: row.name,
      after: { recipients: preview.recipients, excluded: preview.excluded, heldForQuietHours: preview.heldForQuietHours },
    });
  });
  return { dryRun: true as const, preview };
}

export function approveCampaign(ctx: RequestContext, campaignId: string) {
  requirePermission(ctx, 'broadcast.approve');
  const row = loadCampaign(ctx, campaignId);
  const template = draftTemplate(ctx, row);
  // Releasing a large send is a high-risk action: a fresh password (and code).
  requireFreshAuth(ctx, 'campaign.approve');
  const atMs = now();
  const { preview } = previewFor(ctx, row, template, atMs);
  transact(() => {
    db.update(schema.campaigns)
      .set({ approvedRecipients: preview.recipients, approvedByUserId: ctx.userId, approvedAt: atMs, recipientCount: preview.recipients, estimatedCostMinor: preview.estimatedCostMinor, updatedAt: atMs })
      .where(eq(schema.campaigns.id, row.id))
      .run();
    audit(ctx, {
      action: 'campaign.approved',
      entityType: 'campaign',
      entityId: row.id,
      entityLabel: row.name,
      after: { recipients: preview.recipients, estimatedCostMinor: preview.estimatedCostMinor },
    });
  });
  return campaignDetail(ctx, row.id);
}

/**
 * The checks a send must pass before anything is queued, run outside the
 * idempotent transaction so that "needs an owner's approval" is kept on the
 * campaign even though the send is refused.
 */
export function guardCampaignSend(ctx: RequestContext, campaignId: string): void {
  const row = loadCampaign(ctx, campaignId);
  if (row.state !== 'draft') return; // the send itself answers 409
  const template = templateRow(ctx.tenantId, row.templateId) ?? null;
  requireDltForSend(ctx.tenantId, row.channel, template);
  if (!template) throw notFound('That template');
  const atMs = now();
  const { preview } = previewFor(ctx, row, template, atMs);
  requireSmsQuota(ctx.tenantId, row.channel, preview.recipients, atMs);
  if (!preview.approvalRequired) return;
  const approvedFor = row.approvedAt === null ? null : row.approvedRecipients;
  if (approvedFor !== null && preview.recipients <= approvedFor) return;
  transact(() => {
    db.update(schema.campaigns)
      .set({ approvalRequired: true, approvedAt: null, approvedByUserId: null, approvedRecipients: null, recipientCount: preview.recipients, estimatedCostMinor: preview.estimatedCostMinor, updatedAt: atMs })
      .where(eq(schema.campaigns.id, row.id))
      .run();
    audit(ctx, {
      action: 'campaign.approval_requested',
      entityType: 'campaign',
      entityId: row.id,
      entityLabel: row.name,
      before: { approvedFor },
      after: { recipients: preview.recipients, estimatedCostMinor: preview.estimatedCostMinor },
    });
  });
  throw refuse(
    'CAMPAIGN_APPROVAL_REQUIRED',
    approvedFor === null
      ? `This reaches ${preview.recipients} people, more than the ${preview.approvalThreshold} your gym allows without an owner's approval. An owner has to approve it first.`
      : `This now reaches ${preview.recipients} people, more than the ${approvedFor} an owner approved. An owner has to approve it again.`,
    { recipients: preview.recipients, approvalThreshold: preview.approvalThreshold, approvedFor },
  );
}

export function sendCampaign(ctx: RequestContext, campaignId: string, input: { scheduledAt?: string | null }) {
  const row = loadCampaign(ctx, campaignId);
  if (row.state === 'sent') throw conflict('That campaign was already sent.');
  if (row.state === 'scheduled') throw conflict('That campaign is already scheduled.');
  if (row.state === 'cancelled') throw conflict('That campaign was cancelled.');
  guardCampaignSend(ctx, campaignId);
  const template = draftTemplate(ctx, row);
  const atMs = now();
  let dueAt = atMs;
  if (input.scheduledAt) {
    const at = Date.parse(input.scheduledAt);
    if (!Number.isFinite(at)) throw invalid('That send time is not a date and time.');
    if (at < atMs + MINUTE) throw invalid('A scheduled send must be at least a minute from now. To send now, leave the time empty.');
    if (at > atMs + MAX_SCHEDULE_AHEAD_MS) throw invalid('A campaign can be scheduled up to 30 days ahead.');
    dueAt = at;
  }
  const { preview, send } = previewFor(ctx, row, template, atMs);
  let queued = 0;
  let suppressed = 0;
  transact(() => {
    for (const r of send) {
      const result = queueNotification(
        {
          tenantId: ctx.tenantId,
          userId: r.kind === 'member' ? r.userId : r.leadId,
          memberId: r.kind === 'member' ? r.memberId : null,
          leadId: r.kind === 'lead' ? r.leadId : null,
          branchId: r.branchId,
          channel: row.channel as NotificationChannel,
          purpose: row.purpose as Purpose,
          source: 'campaign',
          sourceId: row.id,
          dedupeKey: `campaign:${row.id}:${r.kind === 'member' ? r.memberId : r.leadId}`,
          kind: 'campaign',
          templateCode: template.code,
          title: row.title,
          body: template.body,
          variables: { firstName: r.firstName },
          dueAt,
        },
        atMs,
      );
      if (result.state === 'suppressed' || result.state === 'failed') suppressed += 1;
      else queued += 1;
    }
    const scheduled = dueAt > atMs;
    db.update(schema.campaigns)
      .set({
        state: scheduled ? 'scheduled' : 'sent',
        scheduledAt: scheduled ? dueAt : null,
        sentAt: scheduled ? null : atMs,
        recipientCount: queued,
        excludedCount: preview.excludedTotal + suppressed,
        estimatedCostMinor: broadcastCostMinor(queued, preview.ratePerMessageMinor),
        updatedAt: atMs,
      })
      .where(eq(schema.campaigns.id, row.id))
      .run();
    audit(ctx, {
      action: scheduled ? 'campaign.scheduled' : 'campaign.sent',
      entityType: 'campaign',
      entityId: row.id,
      entityLabel: row.name,
      after: { channel: row.channel, audience: row.audienceKind, recipients: queued, excluded: preview.excluded, suppressed, scheduledAt: scheduled ? iso(dueAt) : null },
    });
  });
  const after = db.select().from(schema.campaigns).where(eq(schema.campaigns.id, row.id)).get()!;
  return { campaign: serialise(after, template, consoleZone(ctx)), recipients: queued, suppressed, report: campaignReport(ctx.tenantId, after) };
}

export function cancelCampaign(ctx: RequestContext, campaignId: string) {
  settleDue(ctx.tenantId, now());
  const row = loadCampaign(ctx, campaignId);
  if (row.state === 'sent') throw conflict('A sent campaign cannot be cancelled.');
  if (row.state === 'cancelled') throw conflict('That campaign was already cancelled.');
  const atMs = now();
  let withdrawn = 0;
  transact(() => {
    if (row.state === 'scheduled') {
      // Nothing has gone yet: what is still waiting is withdrawn, in words.
      withdrawn = db
        .update(schema.notificationDeliveries)
        .set({ state: 'suppressed', reason: 'The campaign was cancelled before it went.', updatedAt: atMs })
        .where(
          and(
            eq(schema.notificationDeliveries.tenantId, ctx.tenantId),
            eq(schema.notificationDeliveries.source, 'campaign'),
            eq(schema.notificationDeliveries.sourceId, row.id),
            inArray(schema.notificationDeliveries.state, ['queued', 'deferred']),
          ),
        )
        .run().changes;
    }
    db.update(schema.campaigns).set({ state: 'cancelled', cancelledAt: atMs, updatedAt: atMs }).where(eq(schema.campaigns.id, row.id)).run();
    audit(ctx, { action: 'campaign.cancelled', entityType: 'campaign', entityId: row.id, entityLabel: row.name, before: { state: row.state }, after: { withdrawn } });
  });
  return { ok: true as const, withdrawn };
}

/* ——— Gym policy ——————————————————————————————————————————————— */

export function campaignSettings(ctx: RequestContext) {
  requirePermission(ctx, 'broadcast.send');
  return { settings: messagingSettings(ctx.tenantId), smsQuota: smsQuotaFacts(ctx.tenantId, 0) };
}
