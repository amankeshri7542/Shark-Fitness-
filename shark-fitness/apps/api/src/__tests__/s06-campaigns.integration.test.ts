import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, like } from 'drizzle-orm';
import { db, schema, sqlite } from '../db/client.js';
import { id, normalizePhone } from '../lib/ids.js';
import { HOUR, MINUTE, localMinutes, now } from '../lib/time.js';
import { processNotificationQueue } from '../services/notifications/service.js';
import { guardMessages, type MessageGuard } from './helpers/no-real-messages.js';
import { testTotp } from './helpers/mfa.js';
import { call, memberIdFor, signIn, userIdFor, type TestSession } from './helpers/session.js';

/* ============================================================================
   S06 campaigns, DLT on SMS templates and the SMS allowance (K-04).

   Every message in this file goes to the log driver: `guardMessages` checks
   the environment selects it, swaps in a recording log driver (the mock log),
   watches fetch, and `assertOnlyMockLog` checks each delivery row afterwards.

   Rows made here are removed in afterAll; the gym's policy, quotas and licence
   are put back exactly as they were.
   ========================================================================= */

const SHARK = 'ten_shark';
let owner: TestSession;
let manager: TestSession;
let reception: TestSession;
let reefOwner: TestSession;
let guard: MessageGuard;
let ownerId = '';

const campaigns: string[] = [];
const broadcasts: string[] = [];
const leadIds: string[] = [];
const L: Record<string, string> = {};
let smsTemplateId = '';
let savedPolicy: unknown;
let savedQuotas: unknown;
let messagingLicence: typeof schema.tenantModuleLicences.$inferSelect | undefined;
let keySeq = 0;
const key = () => `s06t-cmp-${Date.now()}-${++keySeq}`;

type ErrorBody = { error: { code: string; message: string; details?: Record<string, unknown> } };
interface Preview {
  audienceSize: number;
  recipients: number;
  heldForQuietHours: number;
  excluded: Record<string, number>;
  excludedTotal: number;
  approvalRequired: boolean;
  dlt: { required: boolean; ready: boolean };
  smsQuota: { limit: number | null; used: number; pending: number; remaining: number | null; enough: boolean } | null;
}
interface Detail {
  campaign: { id: string; state: string; code: string; approvalRequired: boolean; approved: boolean; recipientCount: number; excludedCount: number; scheduledAt: string | null; branchIds: string[] };
  preview: Preview | null;
  report: { counts: Record<string, number>; attribution: { leads: number; won: number } } | null;
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}
async function errorOf(response: Response) {
  return (await json<ErrorBody>(response)).error;
}

function tenantRow() {
  return db.select().from(schema.tenants).where(eq(schema.tenants.id, SHARK)).get()!;
}
function setPolicy(patch: Record<string, unknown>) {
  const policy = { ...(tenantRow().policy as Record<string, unknown>), ...patch };
  db.update(schema.tenants).set({ policy: policy as never }).where(eq(schema.tenants.id, SHARK)).run();
}
function setSmsQuota(limit: number) {
  const quotas = { ...(tenantRow().quotas as Record<string, unknown>), smsPerMonth: limit };
  db.update(schema.tenants).set({ quotas: quotas as never }).where(eq(schema.tenants.id, SHARK)).run();
}
/** Quiet hours that never apply (from = to), or a window around now at Koramangala. */
function quietHours(on: boolean) {
  if (!on) return setPolicy({ quietHoursFrom: '00:00', quietHoursTo: '00:00' });
  const tz = db.select({ tz: schema.branches.timezone }).from(schema.branches).where(eq(schema.branches.id, 'br_kor')).get()!.tz;
  const current = localMinutes(now(), tz);
  const clock = (m: number) => {
    const v = ((m % 1440) + 1440) % 1440;
    return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
  };
  setPolicy({ quietHoursFrom: clock(current - 60), quietHoursTo: clock(current + 60) });
}

function deliveries(campaignId: string) {
  return db
    .select()
    .from(schema.notificationDeliveries)
    .where(and(eq(schema.notificationDeliveries.source, 'campaign'), eq(schema.notificationDeliveries.sourceId, campaignId)))
    .all();
}

function addLead(keyName: string, opts: { branchId?: string; phone?: string | null; consent?: Array<{ purpose: string; granted: boolean; minutesAgo: number }>; convertedMemberId?: string; createdMinutesAgo?: number }) {
  const leadId = id('lead');
  const created = now() - (opts.createdMinutesAgo ?? 60) * MINUTE;
  const phone = opts.phone === undefined ? null : opts.phone;
  db.insert(schema.leads)
    .values({
      id: leadId,
      tenantId: SHARK,
      branchId: opts.branchId ?? 'br_kor',
      name: `SAMPLE S06 ${keyName} Lead`,
      phone,
      email: null,
      phoneNormalized: normalizePhone(phone),
      emailNormalized: null,
      source: 'campaign',
      campaign: 's06t-leads',
      stage: 'new',
      tags: [],
      convertedMemberId: opts.convertedMemberId ?? null,
      createdAt: created,
      updatedAt: created,
    })
    .run();
  for (const c of opts.consent ?? []) {
    db.insert(schema.leadConsents)
      .values({ id: id('lcon'), tenantId: SHARK, leadId, purpose: c.purpose, granted: c.granted, noticeVersion: 'SAMPLE', source: 'website:test', requestId: 'req_s06t', capturedAt: now() - c.minutesAgo * MINUTE })
      .run();
  }
  leadIds.push(leadId);
  L[keyName] = leadId;
  return leadId;
}

const leadAudience = { kind: 'leads' as const, stages: ['new'], campaigns: ['s06t-leads'] };
function body(code: string, extra: Record<string, unknown> = {}) {
  return { name: `SAMPLE S06 ${code}`, code, channel: 'sms', purpose: 'promotional', templateId: smsTemplateId, title: 'SAMPLE offer', audience: leadAudience, ...extra };
}
async function create(session: TestSession, code: string, extra: Record<string, unknown> = {}): Promise<Detail> {
  const response = await call(session, 'POST', '/v1/admin/campaigns', body(code, extra), { 'idempotency-key': key() });
  expect(response.status, await response.clone().text()).toBe(201);
  const detail = await json<Detail>(response);
  campaigns.push(detail.campaign.id);
  return detail;
}
async function stepUp() {
  expect((await call(owner, 'POST', '/v1/auth/step-up', { password: 'shark1234', code: testTotp(ownerId) })).status).toBe(200);
}
function staleOwner() {
  db.update(schema.sessions).set({ reauthenticatedAt: now() - 10 * MINUTE }).where(eq(schema.sessions.userId, ownerId)).run();
}

beforeAll(async () => {
  [owner, manager, reception, reefOwner] = await Promise.all([
    signIn('owner@sharkfitness.in', 'shark', true),
    signIn('manager@sharkfitness.in', 'shark', true),
    signIn('reception@sharkfitness.in', 'shark', true),
    signIn('owner@reefathletic.in', 'reef', true),
  ]);
  ownerId = userIdFor('owner@sharkfitness.in');
  const tenant = tenantRow();
  savedPolicy = tenant.policy;
  savedQuotas = tenant.quotas;
  messagingLicence = db
    .select()
    .from(schema.tenantModuleLicences)
    .where(and(eq(schema.tenantModuleLicences.tenantId, SHARK), eq(schema.tenantModuleLicences.module, 'messaging')))
    .get();
  expect(messagingLicence, 'Shark is licensed for messaging in the seed').toBeTruthy();
  guard = guardMessages();
  quietHours(false);
  setPolicy({ broadcastApprovalThreshold: 100_000 });

  const template = await call(owner, 'POST', '/v1/admin/automations/templates', { code: 's06t.offer', channel: 'sms', subject: null, body: 'Hi {{firstName}}, your SAMPLE trial offer is ready.' });
  expect(template.status).toBe(201);
  smsTemplateId = (await json<{ template: { id: string } }>(template)).template.id;

  // Created oldest first, so "the same number twice" keeps the first.
  addLead('ok', { phone: '+91 90000 61001', consent: [{ purpose: 'marketing', granted: true, minutesAgo: 50 }], createdMinutesAgo: 90 });
  addLead('noConsent', { phone: '+91 90000 61002', consent: [{ purpose: 'processing', granted: true, minutesAgo: 50 }] });
  addLead('optedOut', { phone: '+91 90000 61003', consent: [{ purpose: 'marketing', granted: true, minutesAgo: 50 }, { purpose: 'marketing_sms', granted: false, minutesAgo: 10 }] });
  addLead('converted', { phone: '+91 90000 61004', consent: [{ purpose: 'marketing', granted: true, minutesAgo: 50 }], convertedMemberId: memberIdFor('aman@sharkfitness.in') });
  addLead('duplicate', { phone: '+91 90000 61001', consent: [{ purpose: 'marketing', granted: true, minutesAgo: 50 }], createdMinutesAgo: 30 });
  addLead('noPhone', { phone: null, consent: [{ purpose: 'marketing', granted: true, minutesAgo: 50 }] });
  addLead('indiranagar', { branchId: 'br_ind', phone: '+91 90000 61007', consent: [{ purpose: 'marketing_sms', granted: true, minutesAgo: 50 }] });
});

afterAll(() => {
  guard?.restore();
  // The gym's settings first, so a failed delete below cannot leave them changed.
  db.update(schema.tenants).set({ policy: savedPolicy as never, quotas: savedQuotas as never }).where(eq(schema.tenants.id, SHARK)).run();
  const licence = db
    .select()
    .from(schema.tenantModuleLicences)
    .where(and(eq(schema.tenantModuleLicences.tenantId, SHARK), eq(schema.tenantModuleLicences.module, 'messaging')))
    .get();
  if (!licence && messagingLicence) db.insert(schema.tenantModuleLicences).values(messagingLicence).run();
  const deliveryIds = db
    .select({ id: schema.notificationDeliveries.id })
    .from(schema.notificationDeliveries)
    .where(
      inArray(schema.notificationDeliveries.sourceId, [...campaigns, ...broadcasts, 'none']),
    )
    .all()
    .map((r) => r.id);
  if (deliveryIds.length) db.delete(schema.notificationDeliveries).where(inArray(schema.notificationDeliveries.id, deliveryIds)).run();
  if (broadcasts.length) db.delete(schema.broadcasts).where(inArray(schema.broadcasts.id, broadcasts)).run();
  if (campaigns.length) db.delete(schema.campaigns).where(inArray(schema.campaigns.id, campaigns)).run();
  db.delete(schema.messageTemplates).where(and(eq(schema.messageTemplates.tenantId, SHARK), like(schema.messageTemplates.code, 's06t.%'))).run();
  if (leadIds.length) {
    // Consent rows are append-only by trigger. Test rows only: lift the delete
    // trigger, remove them, and put it back from its stored SQL in one transaction.
    const trigger = sqlite.prepare("select sql from sqlite_master where type = 'trigger' and name = 'lead_consent_no_delete'").get() as { sql: string };
    sqlite.transaction(() => {
      sqlite.exec('DROP TRIGGER lead_consent_no_delete');
      db.delete(schema.leadConsents).where(inArray(schema.leadConsents.leadId, leadIds)).run();
      sqlite.exec(trigger.sql);
    })();
    db.delete(schema.leads).where(inArray(schema.leads.id, leadIds)).run();
  }
  db.delete(schema.idempotencyKeys).where(like(schema.idempotencyKeys.key, 's06t-cmp-%')).run();
});

/* — Audience, consent and the dry run ———————————————————————————————— */

describe('a lead campaign: who it reaches and why the rest are left out', () => {
  it('counts each exclusion: no consent, opted out, converted, the same number twice, no number', async () => {
    const response = await call(owner, 'POST', '/v1/admin/campaigns/preview', body('s06t-preview'));
    expect(response.status).toBe(200);
    const preview = await json<Preview>(response);
    expect(preview.audienceSize).toBe(7);
    expect(preview.recipients).toBe(2);
    expect(preview.excluded).toMatchObject({ no_consent: 1, opted_out: 1, converted: 1, duplicate: 1, no_destination: 1 });
    expect(preview.excludedTotal).toBe(5);
    expect(preview.recipients + preview.excludedTotal).toBe(preview.audienceSize);
    expect(preview.dlt).toEqual({ required: false, ready: false });
    expect(preview.smsQuota?.limit).toBeGreaterThan(0);
  });

  it('a dry run records the counts and queues nothing', async () => {
    const detail = await create(owner, 's06t-dry');
    const dry = await call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/dry-run`);
    expect(dry.status).toBe(200);
    const result = await json<{ dryRun: boolean; preview: Preview }>(dry);
    expect(result.dryRun).toBe(true);
    expect(result.preview.recipients).toBe(2);
    expect(deliveries(detail.campaign.id)).toHaveLength(0);
    const row = db.select().from(schema.campaigns).where(eq(schema.campaigns.id, detail.campaign.id)).get()!;
    expect(row.state).toBe('draft');
    expect(row.lastDryRunAt).not.toBeNull();
  });

  it('sends to the two leads with consent, to the mock log only, and a second press changes nothing', async () => {
    const detail = await create(owner, 's06t-send');
    const sendKey = key();
    const sent = await call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/send`, {}, { 'idempotency-key': sendKey });
    expect(sent.status, await sent.clone().text()).toBe(200);
    const result = await json<{ recipients: number; campaign: { state: string; excludedCount: number } }>(sent);
    expect(result.recipients).toBe(2);
    expect(result.campaign.state).toBe('sent');
    expect(result.campaign.excludedCount).toBe(5);

    const rows = deliveries(detail.campaign.id);
    expect(rows.map((r) => r.leadId).sort()).toEqual([L.ok, L.indiranagar].sort());
    // A lead has no account: the row's user id holds the lead id.
    expect(rows.every((r) => r.userId === r.leadId && r.memberId === null && r.purpose === 'promotional')).toBe(true);

    // Same key: the stored answer, nothing new. Another key: refused.
    const replay = await call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/send`, {}, { 'idempotency-key': sendKey });
    expect(replay.status).toBe(200);
    expect((await json<{ recipients: number }>(replay)).recipients).toBe(2);
    const again = await call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/send`, {}, { 'idempotency-key': key() });
    expect(again.status).toBe(409);
    expect(deliveries(detail.campaign.id)).toHaveLength(2);

    await processNotificationQueue(now() + MINUTE);
    const after = deliveries(detail.campaign.id);
    expect(after.every((r) => r.state === 'logged')).toBe(true);
    guard.assertOnlyMockLog(after.map((r) => r.id));
    const toPhones = guard.log.filter((m) => after.some((r) => r.id === m.deliveryId)).map((m) => m.to).sort();
    expect(toPhones).toEqual(['+919000061001', '+919000061007']);

    const read = await json<Detail>(await call(owner, 'GET', `/v1/admin/campaigns/${detail.campaign.id}`));
    expect(read.report?.counts.logged).toBe(2);
    expect(read.preview).toBeNull();
  });

  it('holds lead messages for quiet hours instead of sending them', async () => {
    quietHours(true);
    try {
      const detail = await create(owner, 's06t-quiet');
      expect(detail.preview?.heldForQuietHours).toBe(2);
      const sent = await call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/send`, {}, { 'idempotency-key': key() });
      expect(sent.status).toBe(200);
      const rows = deliveries(detail.campaign.id);
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.state === 'deferred' && r.dueAt > now())).toBe(true);
      await processNotificationQueue(now());
      expect(deliveries(detail.campaign.id).every((r) => r.state === 'deferred')).toBe(true);
      guard.assertOnlyMockLog(rows.map((r) => r.id));
      expect(guard.log.some((m) => rows.some((r) => r.id === m.deliveryId))).toBe(false);
    } finally {
      quietHours(false);
    }
  });

  it('sends to members by segment through the same path, excluding those without SMS consent', async () => {
    const detail = await create(owner, 's06t-members', { audience: { kind: 'members', segment: { statuses: ['active'], branchIds: ['br_kor'] } } });
    const preview = detail.preview!;
    expect(preview.audienceSize).toBeGreaterThan(0);
    expect((preview.excluded.no_consent ?? 0) + (preview.excluded.opted_out ?? 0)).toBeGreaterThan(0);
    const sent = await call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/send`, {}, { 'idempotency-key': key() });
    expect(sent.status).toBe(200);
    expect((await json<{ recipients: number }>(sent)).recipients).toBe(preview.recipients);
    await processNotificationQueue(now() + MINUTE);
    const rows = deliveries(detail.campaign.id);
    expect(rows.every((r) => r.memberId !== null && r.leadId === null)).toBe(true);
    guard.assertOnlyMockLog(rows.map((r) => r.id));
  });

  it('refuses a lead campaign in the app, an operational one, a template with other fields, and a code in use', async () => {
    expect((await call(owner, 'POST', '/v1/admin/campaigns', body('s06t-bad1', { channel: 'in_app' }), { 'idempotency-key': key() })).status).toBe(422);
    expect((await call(owner, 'POST', '/v1/admin/campaigns', body('s06t-bad2', { purpose: 'operational' }), { 'idempotency-key': key() })).status).toBe(422);
    const other = await call(owner, 'POST', '/v1/admin/automations/templates', { code: 's06t.other', channel: 'sms', subject: null, body: 'Hi {{firstName}}, pay {{amount}}.' });
    const otherId = (await json<{ template: { id: string } }>(other)).template.id;
    expect((await call(owner, 'POST', '/v1/admin/campaigns', body('s06t-bad3', { templateId: otherId }), { 'idempotency-key': key() })).status).toBe(422);
    const taken = await call(owner, 'POST', '/v1/admin/campaigns', body('S06T-SEND'), { 'idempotency-key': key() });
    expect(taken.status).toBe(409);
    expect((await errorOf(taken)).details?.code).toBe('CAMPAIGN_CODE_TAKEN');
  });
});

/* — Editing, scheduling and cancelling ————————————————————————————— */

describe('drafts, scheduling and cancelling', () => {
  it('edits a draft, schedules it within 30 days, and a cancel withdraws what was waiting', async () => {
    const detail = await create(owner, 's06t-sched');
    const edited = await call(owner, 'PATCH', `/v1/admin/campaigns/${detail.campaign.id}`, body('s06t-sched', { name: 'SAMPLE S06 scheduled' }));
    expect(edited.status).toBe(200);
    const sendTo = (at: number) => call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/send`, { scheduledAt: new Date(at).toISOString() }, { 'idempotency-key': key() });
    expect((await sendTo(now() + 10_000)).status).toBe(422);
    expect((await sendTo(now() + 31 * 24 * HOUR)).status).toBe(422);
    const scheduled = await sendTo(now() + 2 * HOUR);
    expect(scheduled.status).toBe(200);
    expect((await json<{ campaign: { state: string } }>(scheduled)).campaign.state).toBe('scheduled');
    const rows = deliveries(detail.campaign.id);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.state === 'queued' && r.dueAt > now() + HOUR)).toBe(true);
    // Not due: the queue leaves them alone.
    await processNotificationQueue(now());
    expect(deliveries(detail.campaign.id).every((r) => r.state === 'queued')).toBe(true);
    // A scheduled campaign is not edited.
    expect((await call(owner, 'PATCH', `/v1/admin/campaigns/${detail.campaign.id}`, body('s06t-sched'))).status).toBe(409);

    const cancelled = await call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/cancel`);
    expect(cancelled.status).toBe(200);
    expect((await json<{ withdrawn: number }>(cancelled)).withdrawn).toBe(2);
    expect(deliveries(detail.campaign.id).every((r) => r.state === 'suppressed')).toBe(true);
    expect((await call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/cancel`)).status).toBe(409);
    guard.assertOnlyMockLog(rows.map((r) => r.id));
  });
});

/* — DLT ——————————————————————————————————————————————————————————————— */

describe('DLT: an SMS template must be registered when the gym says so', () => {
  it('refuses a campaign and a broadcast by SMS when DLT is required and the template is not approved, then sends once it is', async () => {
    const settings = await call(owner, 'PUT', '/v1/admin/campaigns/settings', { requireDltForSms: true });
    expect(settings.status).toBe(200);
    try {
      const detail = await create(owner, 's06t-dlt');
      expect(detail.preview?.dlt).toEqual({ required: true, ready: false });
      const refused = await call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/send`, {}, { 'idempotency-key': key() });
      expect(refused.status).toBe(412);
      const error = await errorOf(refused);
      expect(error.details?.code).toBe('DLT_TEMPLATE_REQUIRED');
      expect(deliveries(detail.campaign.id)).toHaveLength(0);

      // A hand-written broadcast SMS has no registered template at all.
      const broadcast = await call(owner, 'POST', '/v1/admin/broadcasts', {
        name: 'SAMPLE S06 DLT', channel: 'sms', purpose: 'promotional', segment: { statuses: ['active'], branchIds: ['br_kor'] }, title: 'SAMPLE', body: 'Hi {{firstName}}, SAMPLE.',
      });
      expect(broadcast.status).toBe(201);
      const broadcastId = (await json<{ broadcast: { id: string } }>(broadcast)).broadcast.id;
      broadcasts.push(broadcastId);
      const bRefused = await call(owner, 'POST', `/v1/admin/broadcasts/${broadcastId}/send`);
      expect(bRefused.status).toBe(412);
      expect((await errorOf(bRefused)).details?.code).toBe('DLT_TEMPLATE_REQUIRED');

      // Invalid registration details are refused field by field.
      const bad = await call(owner, 'PATCH', `/v1/admin/automations/templates/${smsTemplateId}/dlt`, { dltEntityId: '12ab', senderId: 'AB12CD', dltApprovalState: 'approved' });
      expect(bad.status).toBe(422);
      // SAMPLE identifiers in the documented shape: digits, and a six-letter header.
      const good = await call(owner, 'PATCH', `/v1/admin/automations/templates/${smsTemplateId}/dlt`, {
        dltEntityId: '1201000000000000001', dltTemplateId: '1207000000000000001', senderId: 'smplft', dltApprovalState: 'approved',
      });
      expect(good.status).toBe(200);
      const template = (await json<{ template: { senderId: string; dltReady: boolean } }>(good)).template;
      expect(template).toMatchObject({ senderId: 'SMPLFT', dltReady: true });

      const ok = await call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/send`, {}, { 'idempotency-key': key() });
      expect(ok.status).toBe(200);
      await processNotificationQueue(now() + MINUTE);
      guard.assertOnlyMockLog(deliveries(detail.campaign.id).map((r) => r.id));
    } finally {
      // Turning the safeguard off needs a fresh sign-in.
      staleOwner();
      const off = await call(owner, 'PUT', '/v1/admin/campaigns/settings', { requireDltForSms: false });
      expect(off.status).toBe(401);
      expect((await errorOf(off)).code).toBe('STEP_UP_REQUIRED');
      await stepUp();
      expect((await call(owner, 'PUT', '/v1/admin/campaigns/settings', { requireDltForSms: false })).status).toBe(200);
    }
    const read = await json<{ settings: { requireDltForSms: boolean } }>(await call(owner, 'GET', '/v1/admin/campaigns/settings'));
    expect(read.settings.requireDltForSms).toBe(false);
  });

  it('refuses DLT details on a template that is not SMS', async () => {
    const mail = await call(owner, 'POST', '/v1/admin/automations/templates', { code: 's06t.mail', channel: 'email', subject: 'SAMPLE', body: 'Hi {{firstName}}.' });
    const mailId = (await json<{ template: { id: string } }>(mail)).template.id;
    expect((await call(owner, 'PATCH', `/v1/admin/automations/templates/${mailId}/dlt`, { dltApprovalState: 'submitted' })).status).toBe(422);
  });
});

/* — The SMS allowance (K-04) ———————————————————————————————————————— */

describe('the SMS allowance is checked before a campaign or a broadcast goes', () => {
  it('refuses a send that would go past the month’s allowance, with the numbers', async () => {
    const facts = (await json<{ smsQuota: { used: number; pending: number } }>(await call(owner, 'GET', '/v1/admin/campaigns/settings'))).smsQuota;
    setSmsQuota(facts.used + facts.pending + 1);
    try {
      const detail = await create(owner, 's06t-quota');
      expect(detail.preview?.smsQuota?.enough).toBe(false);
      const refused = await call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/send`, {}, { 'idempotency-key': key() });
      expect(refused.status).toBe(412);
      const error = await errorOf(refused);
      expect(error.details).toMatchObject({ code: 'SMS_QUOTA_EXCEEDED', needed: 2, remaining: 1 });
      expect(deliveries(detail.campaign.id)).toHaveLength(0);

      const broadcast = await call(owner, 'POST', '/v1/admin/broadcasts', {
        name: 'SAMPLE S06 quota', channel: 'sms', purpose: 'promotional', segment: { statuses: ['active'], branchIds: ['br_kor'] }, title: 'SAMPLE', body: 'Hi {{firstName}}, SAMPLE.',
      });
      const broadcastId = (await json<{ broadcast: { id: string } }>(broadcast)).broadcast.id;
      broadcasts.push(broadcastId);
      const bRefused = await call(owner, 'POST', `/v1/admin/broadcasts/${broadcastId}/send`);
      expect(bRefused.status).toBe(412);
      expect((await errorOf(bRefused)).details?.code).toBe('SMS_QUOTA_EXCEEDED');
    } finally {
      setSmsQuota((savedQuotas as { smsPerMonth: number }).smsPerMonth);
    }
  });
});

/* — Approval ——————————————————————————————————————————————————————————— */

describe('an owner approves a campaign above the gym’s threshold', () => {
  it('holds the send, refuses a manager’s approval, needs a fresh sign-in, then sends', async () => {
    setPolicy({ broadcastApprovalThreshold: 1 });
    try {
      const detail = await create(owner, 's06t-approve');
      expect(detail.preview?.approvalRequired).toBe(true);
      const held = await call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/send`, {}, { 'idempotency-key': key() });
      expect(held.status).toBe(412);
      expect((await errorOf(held)).details?.code).toBe('CAMPAIGN_APPROVAL_REQUIRED');
      expect(db.select().from(schema.campaigns).where(eq(schema.campaigns.id, detail.campaign.id)).get()!.approvalRequired).toBe(true);

      staleOwner();
      const stale = await call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/approve`);
      expect(stale.status).toBe(401);
      await stepUp();
      expect((await call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/approve`)).status).toBe(200);
      const sent = await call(owner, 'POST', `/v1/admin/campaigns/${detail.campaign.id}/send`, {}, { 'idempotency-key': key() });
      expect(sent.status).toBe(200);
      expect(deliveries(detail.campaign.id)).toHaveLength(2);
    } finally {
      setPolicy({ broadcastApprovalThreshold: 100_000 });
    }
  });
});

/* — Who may see and do what ———————————————————————————————————————— */

describe('tenant, branch, permission and licence boundaries', () => {
  it('another gym cannot read, send, change or borrow a template from this one', async () => {
    const mine = await create(owner, 's06t-tenant');
    expect((await call(reefOwner, 'GET', `/v1/admin/campaigns/${mine.campaign.id}`)).status).toBe(404);
    expect((await call(reefOwner, 'POST', `/v1/admin/campaigns/${mine.campaign.id}/send`, {}, { 'idempotency-key': key() })).status).toBe(404);
    expect((await call(reefOwner, 'POST', `/v1/admin/campaigns/${mine.campaign.id}/cancel`)).status).toBe(404);
    expect((await call(reefOwner, 'PATCH', `/v1/admin/automations/templates/${smsTemplateId}/dlt`, { dltApprovalState: 'submitted' })).status).toBe(404);
    const list = await call(reefOwner, 'GET', '/v1/admin/campaigns');
    expect(list.status).toBe(200);
    const text = await list.text();
    expect(text).not.toContain(mine.campaign.id);
    expect(text).not.toContain('s06t-');
    const borrow = await call(reefOwner, 'POST', '/v1/admin/campaigns/preview', body('s06t-reef'));
    expect(borrow.status).toBe(404);
    expect(deliveries(mine.campaign.id)).toHaveLength(0);
  });

  it('a branch manager reaches their branch’s leads only, and cannot see a campaign made across branches', async () => {
    const preview = await json<Preview>(await call(manager, 'POST', '/v1/admin/campaigns/preview', body('s06t-mgr')));
    // Koramangala: the Indiranagar lead is out of scope, not merely excluded.
    expect(preview.audienceSize).toBe(6);
    expect(preview.recipients).toBe(1);
    const wide = await create(owner, 's06t-wide');
    expect((await call(manager, 'GET', `/v1/admin/campaigns/${wide.campaign.id}`)).status).toBe(404);
    expect((await call(manager, 'POST', `/v1/admin/campaigns/${wide.campaign.id}/send`, {}, { 'idempotency-key': key() })).status).toBe(404);
    const other = await call(manager, 'POST', '/v1/admin/campaigns', body('s06t-mgr-ind', { audience: { ...leadAudience, branchIds: ['br_ind'] } }), { 'idempotency-key': key() });
    expect(other.status).toBe(404);
    expect(deliveries(wide.campaign.id)).toHaveLength(0);
  });

  it('refuses roles without the permission', async () => {
    expect((await call(reception, 'GET', '/v1/admin/campaigns')).status).toBe(403);
    expect((await call(reception, 'POST', '/v1/admin/campaigns', body('s06t-rcp'), { 'idempotency-key': key() })).status).toBe(403);
    const draft = await create(manager, 's06t-mgr-draft');
    expect(draft.campaign.branchIds).toEqual(['br_kor']);
    // Approving is the owner's; DLT details are template work; the DLT rule is a setting.
    expect((await call(manager, 'POST', `/v1/admin/campaigns/${draft.campaign.id}/approve`)).status).toBe(403);
    expect((await call(manager, 'PATCH', `/v1/admin/automations/templates/${smsTemplateId}/dlt`, { dltApprovalState: 'submitted' })).status).toBe(403);
    expect((await call(manager, 'PUT', '/v1/admin/campaigns/settings', { requireDltForSms: true })).status).toBe(403);
    expect((await call(reception, 'POST', `/v1/admin/campaigns/${draft.campaign.id}/send`, {}, { 'idempotency-key': key() })).status).toBe(403);
    expect(deliveries(draft.campaign.id)).toHaveLength(0);
  });

  it('refuses everything when the gym is not licensed for messaging', async () => {
    db.delete(schema.tenantModuleLicences).where(eq(schema.tenantModuleLicences.id, messagingLicence!.id)).run();
    try {
      for (const [method, path] of [['GET', '/v1/admin/campaigns'], ['POST', '/v1/admin/campaigns/preview']] as const) {
        const response = await call(owner, method, path, method === 'POST' ? body('s06t-lic') : undefined);
        expect(response.status).toBe(403);
        expect((await errorOf(response)).code).toBe('MODULE_NOT_LICENSED');
      }
    } finally {
      db.insert(schema.tenantModuleLicences).values(messagingLicence!).run();
    }
    expect((await call(owner, 'GET', '/v1/admin/campaigns')).status).toBe(200);
  });

  it('never reached a real provider in this file', () => {
    const all = db
      .select({ id: schema.notificationDeliveries.id })
      .from(schema.notificationDeliveries)
      .where(inArray(schema.notificationDeliveries.sourceId, campaigns))
      .all();
    guard.assertOnlyMockLog(all.map((r) => r.id));
  });
});
