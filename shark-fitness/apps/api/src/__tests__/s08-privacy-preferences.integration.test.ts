import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { runtimeConfig } from '../lib/config.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { deliverDuePushes, ownQuietHoursFor } from '../services/notifications.js';
import { id } from '../lib/ids.js';
import { evaluateRecipient, queueNotification } from '../services/notifications/service.js';
import { createMember } from './support/fixtures.js';
import { call, setConsent, signIn, type TestSession } from './helpers/session.js';

/* ============================================================================
   S08 privacy centre and notification preferences.

   Privacy: a member lists their own requests and consent history, asks for a
   correction, and downloads their own export package once the gym has built
   it. Adversarial: another member's package, another gym, staff without
   `settings.manage` deciding a correction, a support session, bad fields and
   server-owned fields in bodies.

   Preferences: switches per category × channel and quiet hours of the
   member's own, enforced in both send paths (the notification queue and the
   push queue). Quiet hours only ever add to the branch's.
   ========================================================================= */

const TENANT = 'ten_shark';
/** 12:00 in Bengaluru — outside the default 21:00–08:00 branch quiet hours. */
const NOON_IST = Date.UTC(2026, 10, 26, 6, 30);
/** 13:00 the same day in Bengaluru. */
const ONE_PM_IST = Date.UTC(2026, 10, 26, 7, 30);

interface Centre {
  privacyContact: string | null;
  requests: Array<{ id: string; kind: string; state: string; correctionField: string | null; downloadable: boolean }>;
  consentHistory: Array<{ purpose: string; granted: boolean }>;
}
interface Prefs {
  matrix: Record<string, Record<string, boolean>>;
  quietHours: { from: string; to: string } | null;
  branchQuietHours: { from: string; to: string } | null;
  availableChannels: string[];
}

let owner: TestSession;
let manager: TestSession;
let reefOwner: TestSession;
const members: string[] = [];
const users: string[] = [];

async function memberWithLogin(name: string) {
  const member = createMember({ withLogin: true, firstName: name });
  members.push(member.memberId);
  users.push(member.userId!);
  resetRateLimitsForTest();
  return { ...member, session: await signIn(member.email!, 'shark', true) };
}

beforeAll(async () => {
  resetRateLimitsForTest();
  owner = await signIn('owner@sharkfitness.in', 'shark', true);
  manager = await signIn('manager@sharkfitness.in', 'shark', true);
  reefOwner = await signIn('owner@reefathletic.in', 'reef', true);
});

afterAll(() => {
  if (users.length) {
    const requests = db.select({ id: schema.privacyRequests.id }).from(schema.privacyRequests).where(inArray(schema.privacyRequests.subjectUserId, users)).all().map((r) => r.id);
    if (requests.length) db.delete(schema.privacyArtifacts).where(inArray(schema.privacyArtifacts.requestId, requests)).run();
    db.delete(schema.privacyRequests).where(inArray(schema.privacyRequests.subjectUserId, users)).run();
    db.delete(schema.notificationPreferences).where(inArray(schema.notificationPreferences.userId, users)).run();
    db.delete(schema.notificationDeliveries).where(inArray(schema.notificationDeliveries.userId, users)).run();
    db.delete(schema.pushDeliveries).where(inArray(schema.pushDeliveries.userId, users)).run();
    db.delete(schema.notifications).where(inArray(schema.notifications.userId, users)).run();
    db.delete(schema.consents).where(inArray(schema.consents.userId, users)).run();
  }
});

describe('privacy centre: the member’s own requests', () => {
  it('files a correction once per detail, and lists it with the consent history', async () => {
    const member = await memberWithLogin('Correct');
    expect((await call(member.session, 'PUT', '/v1/me/consents', { purpose: 'community_visibility', granted: true })).status).toBe(200);
    expect((await call(member.session, 'PUT', '/v1/me/consents', { purpose: 'community_visibility', granted: false })).status).toBe(200);

    const first = await call(member.session, 'POST', '/v1/me/privacy/corrections', { field: 'phone', correction: 'My number is now SAMPLE 98450 00000' });
    expect(first.status, await first.clone().text()).toBe(201);
    expect((await call(member.session, 'POST', '/v1/me/privacy/corrections', { field: 'phone', correction: 'Again' })).status).toBe(200);
    expect((await call(member.session, 'POST', '/v1/me/privacy/corrections', { field: 'name', correction: 'Spelt SAMPLE Correct' })).status).toBe(201);

    const centre = (await (await call(member.session, 'GET', '/v1/me/privacy')).json()) as Centre;
    expect(centre.requests.filter((r) => r.kind === 'correction').map((r) => r.correctionField).sort()).toEqual(['name', 'phone']);
    expect(centre.consentHistory.filter((entry) => entry.purpose === 'community_visibility').map((entry) => entry.granted)).toEqual([false, true]);

    // The audit trail names the field and never carries the corrected value.
    const trail = db.select().from(schema.auditLog).where(and(eq(schema.auditLog.tenantId, TENANT), eq(schema.auditLog.action, 'privacy.correction_requested'), eq(schema.auditLog.actorId, member.userId!))).all();
    expect(trail).toHaveLength(2);
    expect(JSON.stringify(trail)).not.toContain('98450');
  });

  it('refuses unknown fields, empty corrections and server-owned fields', async () => {
    const member = await memberWithLogin('BadCorrect');
    for (const body of [
      { field: 'salary', correction: 'more' },
      { field: 'phone', correction: '' },
      { field: 'phone', correction: 'x'.repeat(501) },
      { field: 'phone', correction: 'fine', state: 'completed' },
      { field: 'phone', correction: 'fine', subjectUserId: 'usr_someone' },
      { field: 'phone', correction: 'fine', tenantId: 'ten_reef' },
    ]) {
      expect((await call(member.session, 'POST', '/v1/me/privacy/corrections', body)).status).toBe(422);
    }
  });

  it('staff with settings.manage decide a correction, others cannot', async () => {
    const member = await memberWithLogin('Decide');
    const filed = (await (await call(member.session, 'POST', '/v1/me/privacy/corrections', { field: 'email', correction: 'SAMPLE new address' })).json()) as { request: { id: string } };
    const path = `/v1/admin/privacy/requests/${filed.request.id}/correction`;

    expect((await call(manager, 'POST', path, { decision: 'corrected', note: 'Fixed it' })).status).toBe(403);
    expect((await call(reefOwner, 'POST', path, { decision: 'corrected', note: 'Fixed it' })).status).toBe(404);
    expect((await call(member.session, 'POST', path, { decision: 'corrected', note: 'Fixed it' })).status).toBe(403);
    expect((await call(owner, 'POST', path, { decision: 'maybe', note: 'Fixed it' })).status).toBe(422);
    expect((await call(owner, 'POST', path, { decision: 'corrected', note: 'ok' })).status).toBe(422);
    expect((await call(owner, 'POST', path, { decision: 'corrected', note: 'Updated in the record', state: 'refused' })).status).toBe(422);

    const decided = await call(owner, 'POST', path, { decision: 'corrected', note: 'Updated in the record' });
    expect(decided.status, await decided.clone().text()).toBe(200);
    expect(((await decided.json()) as { state: string }).state).toBe('completed');
    expect((await call(owner, 'POST', path, { decision: 'refused', note: 'Second thoughts' })).status).toBe(412);

    // An export request cannot be "corrected".
    const exported = (await (await call(member.session, 'POST', '/v1/me/data-export')).json()) as { requestId: string };
    expect((await call(owner, 'POST', `/v1/admin/privacy/requests/${exported.requestId}/correction`, { decision: 'corrected', note: 'Not a correction' })).status).toBe(422);

    const queue = (await (await call(owner, 'GET', '/v1/admin/privacy/requests')).json()) as { requests: Array<{ id: string; kind: string; correctionField: string | null }> };
    expect(queue.requests.find((r) => r.id === filed.request.id)).toMatchObject({ kind: 'correction', correctionField: 'email' });
  });

  it('downloads the member’s own export package, and nobody else’s', async () => {
    // S11: the direct download became a one-time link issued after the member
    // confirms it is them (s11-privacy-rights.integration.test.ts covers the
    // link itself: expiry, reuse, forged tokens).
    const member = await memberWithLogin('Export');
    const other = await memberWithLogin('Other');
    const filed = (await (await call(member.session, 'POST', '/v1/me/data-export')).json()) as { requestId: string };
    const linkPath = `/v1/me/privacy/requests/${filed.requestId}/download-link`;

    expect((await call(member.session, 'POST', linkPath)).status).toBe(404);
    const before = (await (await call(member.session, 'GET', '/v1/me/privacy')).json()) as Centre;
    expect(before.requests.find((r) => r.id === filed.requestId)?.downloadable).toBe(false);

    const built = await call(owner, 'POST', `/v1/admin/privacy/requests/${filed.requestId}/export`, undefined, { 'idempotency-key': `s08-export-${Date.now()}` });
    expect(built.status, await built.clone().text()).toBe(201);

    const after = (await (await call(member.session, 'GET', '/v1/me/privacy')).json()) as Centre;
    expect(after.requests.find((r) => r.id === filed.requestId)?.downloadable).toBe(true);
    const link = await call(member.session, 'POST', linkPath);
    expect(link.status).toBe(201);
    const { url } = (await link.json()) as { url: string };
    const download = await call(member.session, 'GET', url);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition')).toMatch(/attachment; filename="shark-fitness-data-\d{4}-\d{2}-\d{2}\.json"/);
    expect(download.headers.get('cache-control')).toBe('no-store');
    const payload = (await download.json()) as { subject: { userId: string }; wearableImports: unknown[]; notificationPreferences: unknown[] };
    expect(payload.subject.userId).toBe(member.userId);
    expect(payload.wearableImports).toEqual([]);
    expect(Array.isArray(payload.notificationPreferences)).toBe(true);

    for (const session of [other.session, owner, reefOwner]) {
      expect((await call(session, 'POST', linkPath)).status).toBe(404);
    }
    expect((await call(member.session, 'POST', '/v1/me/privacy/requests/dsr_missing/download-link')).status).toBe(404);
    const logged = db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, 'privacy.export_downloaded'), eq(schema.auditLog.entityId, filed.requestId))).all();
    expect(logged).toHaveLength(1);
  });
});

describe('notification preferences', () => {
  it('starts with every switch on and the branch’s quiet hours shown', async () => {
    const member = await memberWithLogin('Prefs');
    const response = await call(member.session, 'GET', '/v1/me/notification-preferences');
    expect(response.status).toBe(200);
    const prefs = (await response.json()) as Prefs;
    expect(Object.values(prefs.matrix).every((channels) => Object.values(channels).every(Boolean))).toBe(true);
    expect(prefs.quietHours).toBeNull();
    expect(prefs.branchQuietHours).toEqual({ from: '21:00', to: '08:00' });
  });

  it('saves switches and quiet hours, merging what is left out', async () => {
    const member = await memberWithLogin('Switch');
    const first = await call(member.session, 'PUT', '/v1/me/notification-preferences', { matrix: { coaching: { sms: false } }, quietHours: { from: '22:00', to: '07:00' } });
    expect(first.status, await first.clone().text()).toBe(200);
    const second = (await (await call(member.session, 'PUT', '/v1/me/notification-preferences', { matrix: { community: { push: false } }, quietHours: { from: '22:00', to: '07:00' } })).json()) as Prefs;
    expect(second.matrix.coaching!.sms).toBe(false);
    expect(second.matrix.community!.push).toBe(false);
    expect(second.matrix.operational!.sms).toBe(true);
    expect(second.quietHours).toEqual({ from: '22:00', to: '07:00' });
  });

  it('refuses bad clocks, equal ends, unknown categories or channels, and server-owned fields', async () => {
    const member = await memberWithLogin('BadPrefs');
    for (const body of [
      { matrix: {}, quietHours: { from: '25:00', to: '07:00' } },
      { matrix: {}, quietHours: { from: '22:00', to: '22:00' } },
      { matrix: { transactional: { sms: false } }, quietHours: null },
      { matrix: { coaching: { fax: false } }, quietHours: null },
      { matrix: { coaching: { sms: 'no' } }, quietHours: null },
      { matrix: {}, quietHours: null, userId: 'usr_other' },
      { matrix: {}, quietHours: null, tenantId: 'ten_reef' },
    ]) {
      expect((await call(member.session, 'PUT', '/v1/me/notification-preferences', body)).status).toBe(422);
    }
  });

  it('the notification queue honours a switch that is off, but never for a transactional message', async () => {
    const member = await memberWithLogin('Queue');
    db.update(schema.users).set({ phone: '+91 98450 11111' }).where(eq(schema.users.id, member.userId!)).run();
    await call(member.session, 'PUT', '/v1/me/notification-preferences', { matrix: { operational: { sms: false }, community: { sms: false } }, quietHours: null });
    const base = { tenantId: TENANT, userId: member.userId!, memberId: member.memberId, channel: 'sms' as const, body: 'SAMPLE: your class moved.' };

    expect(evaluateRecipient({ ...base, purpose: 'operational' }, NOON_IST)).toMatchObject({ outcome: 'exclude', code: 'opted_out' });
    expect(evaluateRecipient({ ...base, purpose: 'transactional' }, NOON_IST)).toMatchObject({ outcome: 'send' });
    expect(evaluateRecipient({ ...base, purpose: 'coaching' }, NOON_IST)).toMatchObject({ outcome: 'send' });
    expect(evaluateRecipient({ ...base, purpose: 'coaching', source: 'community' }, NOON_IST)).toMatchObject({ outcome: 'exclude', code: 'opted_out' });
    expect(evaluateRecipient({ ...base, purpose: 'operational', channel: 'in_app' }, NOON_IST)).toMatchObject({ outcome: 'send' });

    const queued = queueNotification({ ...base, purpose: 'operational', source: 'automation', title: 'Class moved' }, NOON_IST);
    expect(queued).toMatchObject({ state: 'suppressed' });
  });

  it('the member’s own quiet hours add to the branch’s and never shorten them', async () => {
    const member = await memberWithLogin('Quiet');
    db.update(schema.users).set({ phone: '+91 98450 22222' }).where(eq(schema.users.id, member.userId!)).run();
    const base = { tenantId: TENANT, userId: member.userId!, memberId: member.memberId, channel: 'sms' as const, purpose: 'operational' as const, body: 'SAMPLE' };

    await call(member.session, 'PUT', '/v1/me/notification-preferences', { matrix: {}, quietHours: { from: '11:30', to: '13:00' } });
    expect(evaluateRecipient(base, NOON_IST)).toMatchObject({ outcome: 'defer', code: 'quiet_hours' });
    const held = queueNotification({ ...base, source: 'automation', title: 'SAMPLE' }, NOON_IST);
    const row = db.select().from(schema.notificationDeliveries).where(eq(schema.notificationDeliveries.id, held.deliveryId!)).get()!;
    expect(row.dueAt).toBe(ONE_PM_IST);
    // Transactional messages are not held for anyone's quiet hours.
    expect(evaluateRecipient({ ...base, purpose: 'transactional' }, NOON_IST)).toMatchObject({ outcome: 'send' });

    // A member window of 23:00–06:00 does not open 21:00–23:00 or 06:00–08:00.
    await call(member.session, 'PUT', '/v1/me/notification-preferences', { matrix: {}, quietHours: { from: '23:00', to: '06:00' } });
    expect(evaluateRecipient(base, Date.UTC(2026, 10, 26, 16, 0))).toMatchObject({ outcome: 'defer' }); // 21:30 IST
    expect(evaluateRecipient(base, Date.UTC(2026, 10, 27, 1, 0))).toMatchObject({ outcome: 'defer' }); // 06:30 IST
    expect(evaluateRecipient(base, NOON_IST)).toMatchObject({ outcome: 'send' });
  });

  it('the push queue honours the switches and the member’s quiet hours', async () => {
    const saved = runtimeConfig.push;
    runtimeConfig.push = { vapid: { publicKey: 'test-public', privateKey: 'test-private', subject: 'mailto:ops@sharkfitness.example' }, extraEndpointOrigins: [] };
    try {
      const member = await memberWithLogin('Push');
      setConsent(member.userId!, 'push_notifications', true);
      await call(member.session, 'PUT', '/v1/me/notification-preferences', { matrix: { operational: { push: false } }, quietHours: null });
      // Queued while the member still had a phone registered; the checks
      // that matter run again when the push is sent.
      const push = (category: 'booking' | 'payment', key: string) =>
        db.insert(schema.pushDeliveries)
          .values({
            id: id('psh'),
            tenantId: TENANT,
            userId: member.userId!,
            branchId: 'br_kor',
            category,
            dedupeKey: key,
            notificationId: null,
            title: 'SAMPLE',
            body: 'SAMPLE',
            path: '/notifications',
            state: 'queued',
            reason: '',
            dueAt: NOON_IST,
            expiresAt: null,
            attempts: 0,
            lockedAt: null,
            devicesSent: 0,
            createdAt: NOON_IST,
            updatedAt: NOON_IST,
            sentAt: null,
          })
          .run();
      push('booking', `s08-booking-${member.userId}`);
      push('payment', `s08-payment-${member.userId}`);
      await deliverDuePushes(NOON_IST);
      const rows = db.select().from(schema.pushDeliveries).where(eq(schema.pushDeliveries.userId, member.userId!)).all();
      expect(rows.find((r) => r.category === 'booking')).toMatchObject({ state: 'suppressed', reason: 'opted_out' });
      // Payment pushes are transactional: no switch silences them (here, no device does).
      expect(rows.find((r) => r.category === 'payment')).toMatchObject({ state: 'suppressed', reason: 'no_device' });

      await call(member.session, 'PUT', '/v1/me/notification-preferences', { matrix: { operational: { push: true } }, quietHours: { from: '11:30', to: '13:00' } });
      push('booking', `s08-booking-2-${member.userId}`);
      await deliverDuePushes(NOON_IST);
      const held = db.select().from(schema.pushDeliveries).where(and(eq(schema.pushDeliveries.userId, member.userId!), eq(schema.pushDeliveries.dedupeKey, `s08-booking-2-${member.userId}`))).get()!;
      expect(held).toMatchObject({ state: 'queued', reason: 'quiet_hours', dueAt: ONE_PM_IST });
    } finally {
      runtimeConfig.push = saved;
    }
  });

  it('works out when the member’s own quiet hours end', () => {
    expect(ownQuietHoursFor(TENANT, 'br_kor', null, NOON_IST)).toBeNull();
    expect(ownQuietHoursFor(TENANT, 'br_kor', { fromMin: 690, toMin: 780 }, NOON_IST)).toEqual({ endsAt: ONE_PM_IST });
    expect(ownQuietHoursFor(TENANT, 'br_kor', { fromMin: 780, toMin: 840 }, NOON_IST)).toBeNull();
  });

  it('is the signed-in person’s own, for staff as well', async () => {
    const response = await call(owner, 'GET', '/v1/me/notification-preferences');
    expect(response.status).toBe(200);
    const unauthenticated = await call({ cookie: '', csrfToken: '' }, 'GET', '/v1/me/notification-preferences');
    expect(unauthenticated.status).toBe(401);
  });
});
