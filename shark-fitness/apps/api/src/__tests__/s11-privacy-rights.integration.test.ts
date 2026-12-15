import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROBLEM_CONTENT_TYPE, ProblemDetails } from '@shark/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { hashToken } from '../lib/crypto.js';
import { encryptField } from '../lib/field-encryption.js';
import { id } from '../lib/ids.js';
import { now } from '../lib/time.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { systemContext } from '../services/membership-pauses.js';
import { evaluateRecipient } from '../services/notifications/service.js';
import { updatePrivacySettings } from '../services/privacy-rights.js';
import { runRetention } from '../services/privacy-retention.js';
import { createMember } from './support/fixtures.js';
import { call, signIn, staffIdFor, type TestSession } from './helpers/session.js';

/* ============================================================================
   S11 personal data (DPDP Act 2023): rights requests with owner-set timers,
   one-time downloads, the privacy notice and its acceptances, the consent
   ledger, children and guardians, health notes, retention and breach
   incidents.

   Adversarial throughout: another member's request or link, another gym, a
   forged or reused or expired download token, a support session, a child
   trying to opt in to what a child may not, a trainer reading someone else's
   client, staff without the permission.

   Errors are checked by status and, where it matters, by the problem+json
   `code` (ADR 0009); the older `error` member must agree while it is sent.
   ========================================================================= */

const TENANT = 'ten_shark';
const DAY = 86_400_000;

let owner: TestSession;
let manager: TestSession;
let trainer: TestSession;
let reefOwner: TestSession;
const users: string[] = [];
const memberIds: string[] = [];
let settingsExisted = false;

/** The problem+json `code` (ADR 0009); the legacy `error` member, while it is still sent (K-130), must agree. */
function codeOf(body: unknown): string | undefined {
  const value = body as { code?: string; error?: { code?: string } };
  if (value.error) expect(value.error.code).toBe(value.code);
  return value.code;
}

async function memberWithLogin(name: string, extra: { dob?: string | null } = {}) {
  const member = createMember({ withLogin: true, firstName: name });
  users.push(member.userId!);
  memberIds.push(member.memberId);
  if (extra.dob !== undefined) db.update(schema.members).set({ dob: extra.dob }).where(eq(schema.members.id, member.memberId)).run();
  resetRateLimitsForTest();
  return { ...member, session: await signIn(member.email!, 'shark', true) };
}

function sessionRow(session: TestSession) {
  const token = session.cookie.match(/shark_session=([^;]+)/)![1]!;
  return eq(schema.sessions.tokenHash, hashToken(token));
}

/** A date of birth that makes someone `years` old today (in UTC, a day's margin). */
function dobAged(years: number): string {
  const d = new Date(now() - 2 * DAY);
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString().slice(0, 10);
}

beforeAll(async () => {
  resetRateLimitsForTest();
  owner = await signIn('owner@sharkfitness.in', 'shark', true);
  manager = await signIn('manager@sharkfitness.in', 'shark', true);
  trainer = await signIn('rehan@sharkfitness.in', 'shark', true);
  reefOwner = await signIn('owner@reefathletic.in', 'reef', true);
  settingsExisted = Boolean(db.select().from(schema.privacySettings).where(eq(schema.privacySettings.tenantId, TENANT)).get());
});

afterAll(() => {
  // Timers are the owner's: put them back as the seed left them (unset).
  if (!settingsExisted) db.delete(schema.privacySettings).where(eq(schema.privacySettings.tenantId, TENANT)).run();
  if (users.length) {
    const requests = db.select({ id: schema.privacyRequests.id }).from(schema.privacyRequests).where(inArray(schema.privacyRequests.subjectUserId, users)).all().map((r) => r.id);
    if (requests.length) {
      db.delete(schema.privacyDownloadGrants).where(inArray(schema.privacyDownloadGrants.requestId, requests)).run();
      db.delete(schema.privacyArtifacts).where(inArray(schema.privacyArtifacts.requestId, requests)).run();
    }
    db.delete(schema.privacyRequests).where(inArray(schema.privacyRequests.subjectUserId, users)).run();
    db.delete(schema.notifications).where(inArray(schema.notifications.userId, users)).run();
    db.delete(schema.consents).where(inArray(schema.consents.userId, users)).run();
    db.delete(schema.noticeAcceptances).where(inArray(schema.noticeAcceptances.userId, users)).run();
  }
  if (memberIds.length) {
    db.delete(schema.healthNotes).where(inArray(schema.healthNotes.memberId, memberIds)).run();
    db.delete(schema.guardianConsents).where(inArray(schema.guardianConsents.memberId, memberIds)).run();
  }
});

/* ——— Owner settings ————————————————————————————————————————————— */

describe('owner settings: nothing is decided for the gym', () => {
  it('starts with every timer and retention period unset, and says so', async () => {
    if (settingsExisted) return;
    const res = await call(owner, 'GET', '/v1/admin/privacy/settings');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { slaDays: Record<string, number | null>; retentionDays: Record<string, number | null>; unset: string[] };
    expect(Object.values(body.slaDays).every((v) => v === null)).toBe(true);
    expect(Object.values(body.retentionDays).every((v) => v === null)).toBe(true);
    expect(body.unset).toContain('sla.export');
    expect(body.unset).toContain('retention.former_member_profile');
  });

  it('is the owner’s: a manager and another gym cannot read or change it', async () => {
    expect((await call(manager, 'GET', '/v1/admin/privacy/settings')).status).toBe(403);
    expect((await call(manager, 'PUT', '/v1/admin/privacy/settings', { slaDays: { export: 5 } })).status).toBe(403);
    // Reef's owner changes Reef's settings, never Shark's.
    const reef = (await (await call(reefOwner, 'GET', '/v1/admin/privacy/settings')).json()) as { slaDays: Record<string, number | null> };
    expect(reef.slaDays.export).toBeNull();
  });

  it('refuses nonsense days and unknown keys', async () => {
    for (const body of [{ slaDays: { export: 0 } }, { slaDays: { export: 1.5 } }, { slaDays: { export: 99999 } }, { slaDays: { refunds: 3 } }, { downloadLinkMinutes: 600 }, { tenantId: 'ten_reef' }]) {
      expect((await call(owner, 'PUT', '/v1/admin/privacy/settings', body)).status).toBe(422);
    }
  });

  it('needs a fresh sign-in to set a retention period, which deletes data once it passes', async () => {
    const stale = await signIn('owner@sharkfitness.in', 'shark', true);
    db.update(schema.sessions).set({ reauthenticatedAt: now() - 30 * 60_000 }).where(sessionRow(stale)).run();
    const res = await call(stale, 'PUT', '/v1/admin/privacy/settings', { retentionDays: { privacy_packages: 3650 } });
    expect(res.status).toBe(401);
    expect(codeOf(await res.json())).toBe('STEP_UP_REQUIRED');
    // Timers alone delete nothing and need no fresh sign-in.
    expect((await call(stale, 'PUT', '/v1/admin/privacy/settings', { slaDays: { grievance: null } })).status).toBe(200);
    owner = await signIn('owner@sharkfitness.in', 'shark', true);
  });
});

/* ——— Rights requests and timers ————————————————————————————————— */

describe('rights requests: kinds, timers, overdue, answers', () => {
  it('files access, grievance and nomination requests, one open of each kind', async () => {
    const member = await memberWithLogin('Rights');
    const access = await call(member.session, 'POST', '/v1/me/privacy/requests', { kind: 'access' });
    expect(access.status, await access.clone().text()).toBe(201);
    expect((await call(member.session, 'POST', '/v1/me/privacy/requests', { kind: 'access' })).status).toBe(200);

    const grievance = await call(member.session, 'POST', '/v1/me/privacy/requests', { kind: 'grievance', reason: 'My photo was shown on the screen at the front desk.' });
    expect(grievance.status).toBe(201);
    const nomination = await call(member.session, 'POST', '/v1/me/privacy/requests', {
      kind: 'nomination',
      nomineeName: 'SAMPLE Nominee',
      nomineeContact: 'sample-nominee@example.test',
      nomineeRelationship: 'Sibling',
    });
    expect(nomination.status).toBe(201);

    for (const body of [
      { kind: 'grievance', reason: 'short' },
      { kind: 'nomination', nomineeName: 'X' },
      { kind: 'deletion' },
      { kind: 'export', state: 'completed' },
      { kind: 'access', subjectUserId: 'usr_someone_else' },
    ]) {
      expect((await call(member.session, 'POST', '/v1/me/privacy/requests', body)).status).toBe(422);
    }

    // The queue shows the nominee's name for context but never their contact details.
    const queue = (await (await call(owner, 'GET', '/v1/admin/privacy/requests?kind=nomination')).json()) as { requests: Array<Record<string, unknown>> };
    const nominationId = ((await nomination.json()) as { request: { id: string } }).request.id;
    const row = queue.requests.find((r) => r.id === nominationId);
    expect(row).toMatchObject({ kind: 'nomination', nomineeName: 'SAMPLE Nominee' });
    expect(JSON.stringify(queue)).not.toContain('sample-nominee@example.test');
    // A grievance's text is not copied into the audit trail.
    const trail = db.select().from(schema.auditLog).where(and(eq(schema.auditLog.tenantId, TENANT), eq(schema.auditLog.actorId, member.userId!))).all();
    expect(JSON.stringify(trail)).not.toContain('front desk');
  });

  it('has no due date until the owner sets a timer; then counts from submission and flags late ones', async () => {
    const member = await memberWithLogin('Timer');
    const filed = (await (await call(member.session, 'POST', '/v1/me/privacy/requests', { kind: 'grievance', reason: 'Nobody answered my email about my data.' })).json()) as { request: { id: string; dueAt: string | null; overdue: boolean } };
    expect(filed.request.dueAt).toBeNull();
    expect(filed.request.overdue).toBe(false);

    expect((await call(owner, 'PUT', '/v1/admin/privacy/settings', { slaDays: { grievance: 5 } })).status).toBe(200);
    // Six days ago.
    const submittedAt = now() - 6 * DAY;
    db.update(schema.privacyRequests).set({ submittedAt }).where(eq(schema.privacyRequests.id, filed.request.id)).run();

    const late = (await (await call(owner, 'GET', '/v1/admin/privacy/requests?overdue=true')).json()) as { requests: Array<{ id: string; dueAt: string | null; overdue: boolean; timerSet: boolean }> };
    const row = late.requests.find((r) => r.id === filed.request.id);
    expect(row).toMatchObject({ overdue: true, timerSet: true, dueAt: new Date(submittedAt + 5 * DAY).toISOString() });

    const centre = (await (await call(member.session, 'GET', '/v1/me/privacy')).json()) as { requests: Array<{ id: string; overdue: boolean; dueAt: string | null }> };
    expect(centre.requests.find((r) => r.id === filed.request.id)).toMatchObject({ overdue: true });

    // Answered: no longer late, and the member is told in the app.
    expect((await call(manager, 'POST', `/v1/admin/privacy/requests/${filed.request.id}/respond`, { decision: 'completed', note: 'We replied and fixed the screen.' })).status).toBe(403);
    expect((await call(reefOwner, 'POST', `/v1/admin/privacy/requests/${filed.request.id}/respond`, { decision: 'completed', note: 'We replied and fixed the screen.' })).status).toBe(404);
    const answered = await call(owner, 'POST', `/v1/admin/privacy/requests/${filed.request.id}/respond`, { decision: 'completed', note: 'We replied and fixed the screen.' });
    expect(answered.status, await answered.clone().text()).toBe(200);
    expect((await call(owner, 'POST', `/v1/admin/privacy/requests/${filed.request.id}/respond`, { decision: 'refused', note: 'Second thoughts here.' })).status).toBe(412);
    const after = (await (await call(owner, 'GET', '/v1/admin/privacy/requests?overdue=true')).json()) as { requests: Array<{ id: string }> };
    expect(after.requests.some((r) => r.id === filed.request.id)).toBe(false);
    const inbox = db.select().from(schema.notifications).where(and(eq(schema.notifications.userId, member.userId!), eq(schema.notifications.kind, 'privacy'))).all();
    expect(inbox.length).toBeGreaterThan(0);

    expect((await call(owner, 'PUT', '/v1/admin/privacy/settings', { slaDays: { grievance: null } })).status).toBe(200);
  });

  it('builds an access summary only once the person is known, and only for an access request', async () => {
    const member = await memberWithLogin('Summary');
    const filed = (await (await call(member.session, 'POST', '/v1/me/privacy/requests', { kind: 'access' })).json()) as { request: { id: string } };
    const path = `/v1/admin/privacy/requests/${filed.request.id}`;
    // Closing an access request before the summary exists is refused.
    expect((await call(owner, 'POST', `${path}/respond`, { decision: 'completed', note: 'Sent the summary.' })).status).toBe(412);
    expect((await call(manager, 'POST', `${path}/summary`, undefined, { 'idempotency-key': `s11-sum-m-${Date.now()}` })).status).toBe(403);
    const built = await call(owner, 'POST', `${path}/summary`, undefined, { 'idempotency-key': `s11-sum-${Date.now()}` });
    expect(built.status, await built.clone().text()).toBe(201);
    const artifact = db.select().from(schema.privacyArtifacts).where(eq(schema.privacyArtifacts.requestId, filed.request.id)).get()!;
    expect(artifact.format).toBe('summary');
    expect(JSON.stringify(artifact.payload)).toContain('Health');

    // An export request is not summarised; a correction is not "answered" here.
    const exported = (await (await call(member.session, 'POST', '/v1/me/privacy/requests', { kind: 'export' })).json()) as { request: { id: string } };
    expect((await call(owner, 'POST', `/v1/admin/privacy/requests/${exported.request.id}/summary`, undefined, { 'idempotency-key': `s11-sum-x-${Date.now()}` })).status).toBe(422);
    expect((await call(owner, 'POST', `/v1/admin/privacy/requests/${exported.request.id}/respond`, { decision: 'completed', note: 'Done here.' })).status).toBe(422);
  });

  it('releases nothing for a request staff raised until they record how they checked who asked', async () => {
    const member = await memberWithLogin('Phoned');
    const raised = await call(owner, 'POST', '/v1/admin/privacy/requests', { subjectUserId: member.userId, kind: 'export', reason: 'Asked at the desk' }, { 'idempotency-key': `s11-raise-${Date.now()}` });
    expect(raised.status).toBe(201);
    const requestId = ((await raised.json()) as { requestId: string }).requestId;

    const blocked = await call(owner, 'POST', `/v1/admin/privacy/requests/${requestId}/export`, undefined, { 'idempotency-key': `s11-exp-a-${Date.now()}` });
    expect(blocked.status).toBe(412);
    expect(codeOf(await blocked.json())).toBe('PRECONDITION_FAILED');

    expect((await call(manager, 'POST', `/v1/admin/privacy/requests/${requestId}/verify-identity`, { method: 'in_person_id', note: 'Saw their Aadhaar card at the desk' })).status).toBe(403);
    expect((await call(reefOwner, 'POST', `/v1/admin/privacy/requests/${requestId}/verify-identity`, { method: 'in_person_id', note: 'Saw their card at the desk' })).status).toBe(404);
    expect((await call(owner, 'POST', `/v1/admin/privacy/requests/${requestId}/verify-identity`, { method: 'retina', note: 'Looked at them' })).status).toBe(422);
    const checked = await call(owner, 'POST', `/v1/admin/privacy/requests/${requestId}/verify-identity`, { method: 'call_back_on_file_number', note: 'Called back on the number on file' });
    expect(checked.status).toBe(200);
    const built = await call(owner, 'POST', `/v1/admin/privacy/requests/${requestId}/export`, undefined, { 'idempotency-key': `s11-exp-b-${Date.now()}` });
    expect(built.status, await built.clone().text()).toBe(201);
  });
});

/* ——— One-time downloads ———————————————————————————————————————— */

describe('downloads: in the app, once, by the person, before it expires', () => {
  async function readyExport(name: string) {
    const member = await memberWithLogin(name);
    const filed = (await (await call(member.session, 'POST', '/v1/me/privacy/requests', { kind: 'export' })).json()) as { request: { id: string } };
    const built = await call(owner, 'POST', `/v1/admin/privacy/requests/${filed.request.id}/export`, undefined, { 'idempotency-key': `s11-dl-${name}-${Date.now()}` });
    expect(built.status, await built.clone().text()).toBe(201);
    return { ...member, requestId: filed.request.id, linkPath: `/v1/me/privacy/requests/${filed.request.id}/download-link` };
  }

  it('gives the member a link that works once and tells them the package is ready', async () => {
    const member = await readyExport('Once');
    const ready = db.select().from(schema.notifications).where(and(eq(schema.notifications.userId, member.userId!), eq(schema.notifications.title, 'Your data is ready'))).all();
    expect(ready).toHaveLength(1);
    // The message says only that something is ready: no data in it.
    expect(ready[0]!.body).not.toMatch(/@|\d{5}/);

    const link = (await (await call(member.session, 'POST', member.linkPath)).json()) as { grantId: string; url: string; expiresAt: string };
    expect(Date.parse(link.expiresAt) - now()).toBeLessThanOrEqual(15 * 60_000 + 1000);
    const first = await call(member.session, 'GET', link.url);
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(first.headers.get('content-disposition')).toMatch(/attachment/);
    const second = await call(member.session, 'GET', link.url);
    expect(second.status).toBe(412);
    // The token is never stored as given.
    const grant = db.select().from(schema.privacyDownloadGrants).where(eq(schema.privacyDownloadGrants.id, link.grantId)).get()!;
    expect(link.url).not.toContain(grant.tokenHash);
  });

  it('is not found for another member, and refuses another gym', async () => {
    const member = await readyExport('Mine');
    const other = await memberWithLogin('Theirs');
    expect((await call(other.session, 'POST', member.linkPath)).status).toBe(404);
    expect((await call(reefOwner, 'POST', member.linkPath)).status).toBe(404);
    const link = (await (await call(member.session, 'POST', member.linkPath)).json()) as { url: string };
    expect((await call(other.session, 'GET', link.url)).status).toBe(404);
    expect((await call(reefOwner, 'GET', link.url)).status).toBe(404);
    // Staff cannot use a member's link either.
    expect((await call(owner, 'GET', link.url)).status).toBe(404);
    // And it still works for its owner.
    expect((await call(member.session, 'GET', link.url)).status).toBe(200);
  });

  it('refuses a forged token and records the attempt', async () => {
    const member = await readyExport('Forged');
    const link = (await (await call(member.session, 'POST', member.linkPath)).json()) as { grantId: string; url: string };
    const forged = await call(member.session, 'GET', `/v1/me/privacy/downloads/${link.grantId}?token=${'A'.repeat(43)}`);
    expect(forged.status).toBe(403);
    expect((await call(member.session, 'GET', `/v1/me/privacy/downloads/${link.grantId}?token=short`)).status).toBe(422);
    const refused = db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, 'privacy.download_refused'), eq(schema.auditLog.entityId, member.requestId))).all();
    expect(refused).toHaveLength(1);
    // The real link is unspent by the forgery.
    expect((await call(member.session, 'GET', link.url)).status).toBe(200);
  });

  it('expires', async () => {
    const member = await readyExport('Expired');
    const link = (await (await call(member.session, 'POST', member.linkPath)).json()) as { grantId: string; url: string };
    db.update(schema.privacyDownloadGrants).set({ expiresAt: now() - 1 }).where(eq(schema.privacyDownloadGrants.id, link.grantId)).run();
    const res = await call(member.session, 'GET', link.url);
    expect(res.status).toBe(412);
    expect(codeOf(await res.json())).toBe('PRECONDITION_FAILED');
  });

  it('asks the member to sign in again when the session is old, and never serves a support session', async () => {
    const member = await readyExport('Stale');
    db.update(schema.sessions).set({ reauthenticatedAt: now() - 60 * 60_000 }).where(sessionRow(member.session)).run();
    const stale = await call(member.session, 'POST', member.linkPath);
    expect(stale.status).toBe(401);
    expect(codeOf(await stale.json())).toBe('STEP_UP_REQUIRED');

    const fresh = await signIn(member.email!, 'shark', true);
    const link = (await (await call(fresh, 'POST', member.linkPath)).json()) as { url: string };
    db.update(schema.sessions).set({ impersonatorId: userIdOf('owner@sharkfitness.in') }).where(sessionRow(fresh)).run();
    expect((await call(fresh, 'GET', link.url)).status).toBe(403);
    expect((await call(fresh, 'POST', member.linkPath)).status).toBe(403);
    expect((await call(fresh, 'POST', '/v1/me/privacy/requests', { kind: 'access' })).status).toBe(403);
  });

  it('carries the member’s own health notes and consent history, decrypted, in their package', async () => {
    const member = await memberWithLogin('Package');
    expect((await call(member.session, 'POST', '/v1/me/privacy/health-notes', { kind: 'injury', body: 'SAMPLE left knee, no deep squats' })).status).toBe(201);
    expect((await call(member.session, 'PUT', '/v1/me/consents', { purpose: 'marketing_email', granted: true })).status).toBe(200);
    const filed = (await (await call(member.session, 'POST', '/v1/me/privacy/requests', { kind: 'export' })).json()) as { request: { id: string } };
    expect((await call(owner, 'POST', `/v1/admin/privacy/requests/${filed.request.id}/export`, undefined, { 'idempotency-key': `s11-pkg-${Date.now()}` })).status).toBe(201);
    const link = (await (await call(member.session, 'POST', `/v1/me/privacy/requests/${filed.request.id}/download-link`)).json()) as { url: string };
    const text = await (await call(member.session, 'GET', link.url)).text();
    expect(text).toContain('SAMPLE left knee');
    expect(text).toContain('marketing_email');
  });
});

function userIdOf(email: string): string {
  return db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.email, email), eq(schema.users.tenantId, TENANT))).get()!.id;
}

/* ——— Privacy notice and the consent ledger ———————————————————————————— */

describe('privacy notice: versioned, published by the owner, accepted per version', () => {
  it('edits a draft, publishes it, asks members to accept, and again for a new version', async () => {
    const member = await memberWithLogin('Notice');
    expect((await call(manager, 'GET', '/v1/admin/privacy/notices')).status).toBe(403);

    // Start from a draft: the seeded SAMPLE one, or a new one when it was already published.
    const list = (await (await call(owner, 'GET', '/v1/admin/privacy/notices')).json()) as { notices: Array<{ id: string; state: string; version: number }> };
    let draft = list.notices.find((n) => n.state === 'draft');
    if (!draft) {
      const created = await call(owner, 'POST', '/v1/admin/privacy/notices', { title: 'SAMPLE notice', body: 'SAMPLE body that says what is collected and why.' });
      expect(created.status).toBe(201);
      draft = (await created.json()) as { id: string; state: string; version: number };
    }
    // One draft at a time.
    expect((await call(owner, 'POST', '/v1/admin/privacy/notices', { title: 'SAMPLE second', body: 'SAMPLE another draft body text.' })).status).toBe(412);
    const edited = await call(owner, 'PUT', `/v1/admin/privacy/notices/${draft.id}`, {
      title: 'SAMPLE notice, edited',
      body: 'SAMPLE body: what we collect, why, and how to ask for a copy.',
      titleHi: 'SAMPLE सूचना (मसौदा)',
      bodyHi: 'SAMPLE मसौदा पाठ',
    });
    expect(edited.status, await edited.clone().text()).toBe(200);
    expect((await call(reefOwner, 'POST', `/v1/admin/privacy/notices/${draft.id}/publish`)).status).toBe(404);
    expect((await call(owner, 'POST', `/v1/admin/privacy/notices/${draft.id}/publish`)).status).toBe(200);

    // Published text is frozen, in the service and in the database.
    expect((await call(owner, 'PUT', `/v1/admin/privacy/notices/${draft.id}`, { title: 'Sneaky', body: 'A quietly changed published body.' })).status).toBe(412);
    expect(() => db.update(schema.privacyNotices).set({ body: 'changed' }).where(eq(schema.privacyNotices.id, draft!.id)).run()).toThrow();
    expect(() => db.delete(schema.privacyNotices).where(eq(schema.privacyNotices.id, draft!.id)).run()).toThrow();

    const status = (await (await call(member.session, 'GET', '/v1/me/privacy/notice')).json()) as { current: { version: number; titleHi: string | null }; needsAcceptance: boolean };
    expect(status.needsAcceptance).toBe(true);
    expect(status.current.titleHi).toContain('SAMPLE');
    expect((await call(member.session, 'POST', '/v1/me/privacy/notice/accept', { version: status.current.version + 7 })).status).toBe(412);
    const accepted = (await (await call(member.session, 'POST', '/v1/me/privacy/notice/accept', { version: status.current.version })).json()) as { needsAcceptance: boolean; acceptedVersion: number };
    expect(accepted).toMatchObject({ needsAcceptance: false, acceptedVersion: status.current.version });

    // A consent given now records the notice version and channel.
    expect((await call(member.session, 'PUT', '/v1/me/consents', { purpose: 'community_visibility', granted: true })).status).toBe(200);
    const event = db.select().from(schema.consentEvents).where(and(eq(schema.consentEvents.userId, member.userId!), eq(schema.consentEvents.purpose, 'community_visibility'))).get()!;
    expect(event).toMatchObject({ granted: true, noticeVersion: status.current.version, channel: 'app' });
    // The ledger is append-only.
    expect(() => db.update(schema.consentEvents).set({ granted: false }).where(eq(schema.consentEvents.id, event.id)).run()).toThrow();
    expect(() => db.delete(schema.consentEvents).where(eq(schema.consentEvents.id, event.id)).run()).toThrow();

    // A new version asks again.
    const next = await call(owner, 'POST', '/v1/admin/privacy/notices', { title: 'SAMPLE notice v-next', body: 'SAMPLE body for the next version of the notice.' });
    expect(next.status).toBe(201);
    const nextNotice = (await next.json()) as { id: string; version: number };
    expect(nextNotice.version).toBe(status.current.version + 1);
    expect((await call(owner, 'POST', `/v1/admin/privacy/notices/${nextNotice.id}/publish`)).status).toBe(200);
    const again = (await (await call(member.session, 'GET', '/v1/me/privacy')).json()) as { notice: { version: number; acceptedVersion: number; needsAcceptance: boolean } };
    expect(again.notice).toMatchObject({ version: nextNotice.version, acceptedVersion: status.current.version, needsAcceptance: true });
    const notices = (await (await call(owner, 'GET', '/v1/admin/privacy/notices')).json()) as { notices: Array<{ id: string; state: string }> };
    expect(notices.notices.find((n) => n.id === draft!.id)?.state).toBe('retired');
  });
});

/* ——— Children and guardians ——————————————————————————————————————— */

describe('children (under 18): guardian consent, no marketing, no public boards', () => {
  it('refuses a child’s opt-in to marketing and leaderboards outright, and optional ones without a guardian', async () => {
    const child = await memberWithLogin('Child', { dob: dobAged(15) });
    for (const purpose of ['marketing_email', 'marketing_sms', 'marketing_whatsapp', 'community_visibility']) {
      expect((await call(child.session, 'PUT', '/v1/me/consents', { purpose, granted: true })).status).toBe(403);
    }
    expect((await call(child.session, 'PUT', '/v1/me/consents', { purpose: 'progress_photos', granted: true })).status).toBe(403);
    expect((await call(child.session, 'PUT', '/v1/me/consents', { purpose: 'push_notifications', granted: true })).status).toBe(403);
    // Withdrawing is always allowed; what the membership needs is not optional.
    expect((await call(child.session, 'PUT', '/v1/me/consents', { purpose: 'marketing_email', granted: false })).status).toBe(200);
    expect((await call(child.session, 'PUT', '/v1/me/consents', { purpose: 'terms', granted: true })).status).toBe(200);

    const path = `/v1/admin/privacy/members/${child.memberId}/guardian`;
    const body = { guardianName: 'SAMPLE Parent', relationship: 'Mother', contact: 'SAMPLE 90000 00000', method: 'in_person_id', note: 'Parent came in with the child and showed ID' };
    expect((await call(trainer, 'POST', path, body)).status).toBe(403);
    expect((await call(reefOwner, 'POST', path, body)).status).toBe(404);
    expect((await call(owner, 'POST', path, { ...body, method: 'trust_me' })).status).toBe(422);
    const recorded = await call(owner, 'POST', path, body);
    expect(recorded.status, await recorded.clone().text()).toBe(201);
    expect((await call(owner, 'POST', path, body)).status).toBe(412);

    // With a guardian: optional purposes yes, marketing and public boards still never.
    expect((await call(child.session, 'PUT', '/v1/me/consents', { purpose: 'progress_photos', granted: true })).status).toBe(200);
    expect((await call(child.session, 'PUT', '/v1/me/consents', { purpose: 'marketing_email', granted: true })).status).toBe(403);
    expect((await call(child.session, 'PUT', '/v1/me/consents', { purpose: 'community_visibility', granted: true })).status).toBe(403);

    const own = (await (await call(child.session, 'GET', '/v1/me/privacy')).json()) as { guardian: { isChild: boolean; consentRecorded: boolean } };
    expect(own.guardian).toMatchObject({ isChild: true, consentRecorded: true });
    // The guardian's contact is not written to the audit trail.
    const trail = db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, 'privacy.guardian_consent_recorded'), eq(schema.auditLog.entityId, child.memberId))).all();
    expect(JSON.stringify(trail)).not.toContain('90000');

    // Withdrawing the guardian's consent withdraws what it allowed.
    const withdrawn = (await (await call(owner, 'POST', `${path}/withdraw`, { note: 'Parent withdrew at the desk' })).json()) as { consentsWithdrawn: string[] };
    expect(withdrawn.consentsWithdrawn).toContain('progress_photos');
    const photos = db.select().from(schema.consents).where(and(eq(schema.consents.userId, child.userId!), eq(schema.consents.purpose, 'progress_photos'))).get();
    expect(photos?.granted).toBe(false);
  });

  it('tells staff in scope whether a member is a child and who the guardian is, and nobody outside the gym', async () => {
    const child = await memberWithLogin('Status', { dob: dobAged(14) });
    const path = `/v1/admin/privacy/members/${child.memberId}/guardian`;
    expect((await call(reefOwner, 'GET', path)).status).toBe(404);
    const before = (await (await call(owner, 'GET', path)).json()) as { isChild: boolean; basis: string; consent: unknown };
    expect(before).toMatchObject({ isChild: true, basis: 'dob', consent: null });
    await call(owner, 'POST', path, { guardianName: 'SAMPLE Guardian', relationship: 'Father', contact: 'SAMPLE contact', method: 'signed_form', note: 'Signed form kept at the desk' });
    const after = (await (await call(manager, 'GET', path)).json()) as { consent: { guardianName: string; method: string } | null };
    expect(after.consent).toMatchObject({ guardianName: 'SAMPLE Guardian', method: 'signed_form' });
    // The guardian's contact is not part of the status staff read.
    expect(JSON.stringify(after)).not.toContain('SAMPLE contact');
  });

  it('does not record a guardian for an adult', async () => {
    const adult = await memberWithLogin('Adult', { dob: dobAged(30) });
    const res = await call(owner, 'POST', `/v1/admin/privacy/members/${adult.memberId}/guardian`, { guardianName: 'SAMPLE Someone', relationship: 'Friend', contact: 'SAMPLE', method: 'other', note: 'Trying to add a guardian' });
    expect(res.status).toBe(412);
  });

  it('marks a member with no date of birth as under 18, which withdraws marketing at once', async () => {
    const teen = await memberWithLogin('Flagged', { dob: null });
    expect((await call(teen.session, 'PUT', '/v1/me/consents', { purpose: 'marketing_sms', granted: true })).status).toBe(200);
    const path = `/v1/admin/privacy/members/${teen.memberId}/minor`;
    expect((await call(trainer, 'PUT', path, { minor: true, note: 'Parent says they are 16' })).status).toBe(403);
    expect((await call(reefOwner, 'PUT', path, { minor: true, note: 'Parent says they are 16' })).status).toBe(404);
    const flagged = (await (await call(owner, 'PUT', path, { minor: true, note: 'Parent says they are 16' })).json()) as { isChild: boolean; consentsWithdrawn: string[] };
    expect(flagged).toMatchObject({ isChild: true });
    expect(flagged.consentsWithdrawn).toContain('marketing_sms');
    // And the child cannot switch it back on.
    expect((await call(teen.session, 'PUT', '/v1/me/consents', { purpose: 'marketing_sms', granted: true })).status).toBe(403);
  });

  it('keeps promotional messages from children even with a consent row left over, but not what the membership needs', async () => {
    const child = await memberWithLogin('NoPromo', { dob: dobAged(16) });
    // A stale consent from before the date of birth was known.
    db.insert(schema.consents).values({ id: id('cns'), tenantId: TENANT, userId: child.userId!, purpose: 'marketing_sms', granted: true, version: 'test', updatedAt: now(), ip: null }).run();
    const base = { tenantId: TENANT, userId: child.userId!, memberId: child.memberId, leadId: null, branchId: 'br_kor', channel: 'in_app' as const, body: 'SAMPLE offer', variables: {} };
    const promo = evaluateRecipient({ ...base, purpose: 'promotional' }, Date.UTC(2026, 10, 26, 6, 30));
    expect(promo).toMatchObject({ outcome: 'exclude', code: 'minor' });
    const service = evaluateRecipient({ ...base, purpose: 'transactional' }, Date.UTC(2026, 10, 26, 6, 30));
    expect(service.code).not.toBe('minor');
  });
});

/* ——— Health notes ————————————————————————————————————————————— */

describe('health notes: encrypted, the member, their trainer and the owner only, reads logged', () => {
  it('lets a member keep, read and delete their own notes, stored encrypted', async () => {
    const member = await memberWithLogin('Health');
    const added = await call(member.session, 'POST', '/v1/me/privacy/health-notes', { kind: 'condition', body: 'SAMPLE asthma, carries an inhaler' });
    expect(added.status).toBe(201);
    const note = (await added.json()) as { id: string };
    const raw = db.get<{ body: string }>(sql`select body_ciphertext as body from health_notes where id = ${note.id}`)!;
    expect(raw.body).not.toContain('asthma');
    expect(((await (await call(member.session, 'GET', '/v1/me/privacy/health-notes')).json()) as { notes: Array<{ body: string }> }).notes[0]!.body).toContain('asthma');

    for (const body of [{ kind: 'gossip', body: 'x' }, { kind: 'injury', body: '' }, { kind: 'injury', body: 'x'.repeat(2001) }, { kind: 'injury', body: 'ok', memberId: 'mbr_other' }]) {
      expect((await call(member.session, 'POST', '/v1/me/privacy/health-notes', body)).status).toBe(422);
    }
    const other = await memberWithLogin('NotYours');
    expect((await call(other.session, 'DELETE', `/v1/me/privacy/health-notes/${note.id}`)).status).toBe(404);
    expect((await call(member.session, 'DELETE', `/v1/me/privacy/health-notes/${note.id}`)).status).toBe(200);
    expect(db.select().from(schema.healthNotes).where(eq(schema.healthNotes.id, note.id)).get()).toBeUndefined();
  });

  it('shows a member’s notes to the owner and their own trainer, logs each read, and hides them from everyone else', async () => {
    const member = await memberWithLogin('Client');
    await call(member.session, 'POST', '/v1/me/privacy/health-notes', { kind: 'injury', body: 'SAMPLE shoulder, no overhead press' });
    const path = `/v1/admin/privacy/members/${member.memberId}/health-notes`;

    expect((await call(manager, 'GET', path)).status).toBe(403);
    expect((await call(await signIn('reception@sharkfitness.in', 'shark'), 'GET', path)).status).toBe(403);
    expect((await call(reefOwner, 'GET', path)).status).toBe(404);
    // Not the trainer's client: the same answer as no such member.
    expect((await call(trainer, 'GET', path)).status).toBe(404);

    db.update(schema.members).set({ trainerId: staffIdFor('rehan@sharkfitness.in') }).where(eq(schema.members.id, member.memberId)).run();
    const asTrainer = await call(trainer, 'GET', path);
    expect(asTrainer.status).toBe(200);
    expect(JSON.stringify(await asTrainer.json())).toContain('shoulder');
    expect((await call(owner, 'GET', path)).status).toBe(200);

    const reads = db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, 'health.read'), eq(schema.auditLog.entityId, member.memberId))).all();
    expect(reads).toHaveLength(2);
    expect(JSON.stringify(reads)).not.toContain('shoulder');
  });

  it('lets the owner and the member’s own trainer add a note, stored encrypted, and nobody else', async () => {
    const member = await memberWithLogin('StaffNote');
    const path = `/v1/admin/privacy/members/${member.memberId}/health-notes`;
    const body = { kind: 'injury', body: 'SAMPLE-STAFF-NOTE: sprained ankle' };
    expect((await call(manager, 'POST', path, body)).status).toBe(403);
    expect((await call(reefOwner, 'POST', path, body)).status).toBe(404);
    expect((await call(trainer, 'POST', path, body)).status).toBe(404);
    expect((await call(owner, 'POST', path, { kind: 'rumour', body: 'x' })).status).toBe(422);

    const added = await call(owner, 'POST', path, body);
    expect(added.status).toBe(201);
    expect(await added.json()).toMatchObject({ kind: 'injury', body: body.body, author: 'staff' });
    db.update(schema.members).set({ trainerId: staffIdFor('rehan@sharkfitness.in') }).where(eq(schema.members.id, member.memberId)).run();
    expect((await call(trainer, 'POST', path, { kind: 'other', body: 'SAMPLE: warm up longer' })).status).toBe(201);

    const stored = db.select().from(schema.healthNotes).where(eq(schema.healthNotes.memberId, member.memberId)).all();
    expect(stored).toHaveLength(2);
    expect(JSON.stringify(stored)).not.toContain('sprained');
    const own = (await (await call(member.session, 'GET', '/v1/me/privacy/health-notes')).json()) as { notes: Array<{ body: string }> };
    expect(own.notes.map((n) => n.body)).toContain(body.body);
  });

  it('keeps health notes out of what staff can export', async () => {
    const member = await memberWithLogin('NoLeak');
    await call(member.session, 'POST', '/v1/me/privacy/health-notes', { kind: 'medication', body: 'SAMPLE-UNIQUE-MEDICATION-TEXT' });
    const detail = await call(owner, 'GET', `/v1/admin/members/${member.memberId}`);
    expect(detail.status).toBe(200);
    expect(await detail.text()).not.toContain('SAMPLE-UNIQUE-MEDICATION-TEXT');
  });
});

/* ——— Breach incidents ————————————————————————————————————————————— */

describe('breach incidents: the owner’s record, forward only, audited', () => {
  it('records and moves an incident; nobody else sees it', async () => {
    const input = { title: 'SAMPLE lost desk tablet', description: 'SAMPLE: the front desk tablet went missing overnight.', detectedAt: new Date(now() - DAY).toISOString(), dataCategories: ['contact details'], affectedCount: null };
    expect((await call(manager, 'POST', '/v1/admin/privacy/incidents', input)).status).toBe(403);
    expect((await call(manager, 'GET', '/v1/admin/privacy/incidents')).status).toBe(403);
    const created = await call(owner, 'POST', '/v1/admin/privacy/incidents', input);
    expect(created.status, await created.clone().text()).toBe(201);
    const incident = (await created.json()) as { id: string; state: string };
    expect(incident.state).toBe('open');

    const path = `/v1/admin/privacy/incidents/${incident.id}`;
    expect((await call(reefOwner, 'GET', path)).status).toBe(404);
    expect((await call(reefOwner, 'PATCH', path, { state: 'contained', note: 'Wiped it remotely' })).status).toBe(404);
    expect((await call(owner, 'PATCH', path, { state: 'sealed', note: 'Not a state' })).status).toBe(422);
    expect((await call(owner, 'PATCH', path, { state: 'contained', note: 'Wiped it remotely' })).status).toBe(200);
    expect((await call(owner, 'PATCH', path, { state: 'open', note: 'Going back' })).status).toBe(412);
    const notified = await call(owner, 'PATCH', path, { state: 'notified', note: 'Told the people affected', peopleNotifiedAt: new Date().toISOString() });
    expect(notified.status).toBe(200);
    expect((await call(owner, 'PATCH', path, { state: 'contained', note: 'Going back a step' })).status).toBe(412);
    const view = (await (await call(owner, 'GET', path)).json()) as { state: string; log: unknown[] };
    expect(view.state).toBe('notified');
    expect(view.log.length).toBeGreaterThanOrEqual(2);
    const trail = db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, incident.id)).all();
    expect(trail.length).toBeGreaterThanOrEqual(3);
    db.delete(schema.privacyIncidents).where(eq(schema.privacyIncidents.id, incident.id)).run();
  });
});

/* ——— Retention ————————————————————————————————————————————————— */

describe('retention: owner-set periods, a dry run first, holds and open requests respected', () => {
  const tenantId = id('ten');
  const branchId = id('brn');
  const AT = Date.UTC(2027, 0, 15, 6, 30);
  let gone: ReturnType<typeof createMember>;
  let held: ReturnType<typeof createMember>;
  let asking: ReturnType<typeof createMember>;
  let recent: ReturnType<typeof createMember>;
  let current: ReturnType<typeof createMember>;

  function formerMember(name: string, endedOn: string) {
    const member = createMember({ tenantId, branchId, withLogin: true, firstName: name, state: 'expired' });
    db.update(schema.memberships).set({ endsOn: endedOn }).where(eq(schema.memberships.memberId, member.memberId)).run();
    const noteId = id('hnt');
    db.insert(schema.healthNotes).values({ id: noteId, tenantId, memberId: member.memberId, kind: 'injury', bodyCiphertext: encryptField('health-note', noteId, 'SAMPLE note'), author: 'member', createdByUserId: member.userId!, createdAt: AT - 900 * DAY, deletedAt: null }).run();
    return member;
  }

  beforeAll(() => {
    const atMs = now();
    db.insert(schema.tenants).values({
      id: tenantId, slug: `retention-${tenantId}`, legalName: 'Retention Test Gym Private Limited', displayName: 'Retention Test Gym',
      plan: 'growth', kind: 'customer', locale: 'en-IN', currency: 'INR', timezone: 'Asia/Kolkata', unitSystem: 'metric', status: 'active',
      featureFlags: {}, quotas: {}, branding: {}, policy: {}, taxProfile: null, dataProcessing: null, createdAt: atMs, updatedAt: atMs,
    }).run();
    db.insert(schema.branches).values({
      id: branchId, tenantId, name: 'Retention test branch', slug: branchId, addressLine: '1 Test Way', city: 'Nowhere', timezone: 'Asia/Kolkata',
      capacity: 10, opensMinutes: 0, closesMinutes: 24 * 60 - 1, state: 'active', amenities: [], holidays: [], phone: null, email: null, hours: null,
      policy: {}, stateChangedAt: null, stateNote: null, createdAt: atMs, updatedAt: atMs,
    }).run();
    gone = formerMember('Gone', '2024-01-01');
    held = formerMember('Held', '2024-01-01');
    asking = formerMember('Asking', '2024-01-01');
    recent = formerMember('Recent', '2026-12-01');
    current = createMember({ tenantId, branchId, withLogin: true, firstName: 'Current' });
    db.insert(schema.legalHolds).values({ id: id('lgh'), tenantId, subjectUserId: held.userId!, subjectMemberId: held.memberId, reason: 'SAMPLE dispute', reference: null, placedByUserId: gone.userId!, placedAt: atMs, releasedAt: null, releasedByUserId: null, releaseReason: null }).run();
    db.insert(schema.privacyRequests).values({ id: id('prq'), tenantId, subjectUserId: asking.userId!, subjectMemberId: asking.memberId, kind: 'export', state: 'submitted', requestedByUserId: asking.userId!, reason: null, submittedAt: atMs, createdAt: atMs, updatedAt: atMs }).run();
  });

  afterAll(() => {
    // The audit trail is append-only, so its rows for this gym stay.
    for (const table of [schema.healthNotes, schema.legalHolds, schema.privacyRequests, schema.retentionRuns, schema.privacySettings, schema.memberships, schema.members, schema.sessions, schema.users, schema.products, schema.branches] as const) {
      db.delete(table).where(eq(table.tenantId, tenantId)).run();
    }
    db.delete(schema.tenants).where(eq(schema.tenants.id, tenantId)).run();
  });

  const ctx = () => systemContext(tenantId, 'Retention test');
  const nameOf = (memberId: string) => db.select({ firstName: schema.members.firstName }).from(schema.members).where(eq(schema.members.id, memberId)).get()!.firstName;
  const notesOf = (memberId: string) => db.select().from(schema.healthNotes).where(eq(schema.healthNotes.memberId, memberId)).all().length;

  it('touches nothing while every period is unset', () => {
    const run = runRetention(ctx(), 'applied', AT);
    expect(run.categories.every((c) => c.notSet && c.applied === 0)).toBe(true);
    expect(nameOf(gone.memberId)).toBe('Gone');
  });

  it('previews without changing anything, then applies what the preview said', () => {
    updatePrivacySettings(ctx(), { retentionDays: { former_member_profile: 365, former_member_health: 365 } });
    const preview = runRetention(ctx(), 'dry_run', AT);
    const profile = preview.categories.find((c) => c.category === 'former_member_profile')!;
    expect(profile).toMatchObject({ notSet: false, eligible: 1, skippedForLegalHold: 1, skippedForOpenRequest: 1, applied: 0 });
    expect(preview.categories.find((c) => c.category === 'former_member_photos')!.notSet).toBe(true);
    expect(nameOf(gone.memberId)).toBe('Gone');
    expect(notesOf(gone.memberId)).toBe(1);

    const applied = runRetention(ctx(), 'applied', AT);
    expect(applied.categories.find((c) => c.category === 'former_member_profile')!.applied).toBe(1);
    expect(applied.categories.find((c) => c.category === 'former_member_health')!.applied).toBe(1);
    expect(nameOf(gone.memberId)).toMatch(/^Former member/);
    expect(notesOf(gone.memberId)).toBe(0);
    const user = db.select().from(schema.users).where(eq(schema.users.id, gone.userId!)).get()!;
    expect(user.accountState).toBe('erased');

    // Held, asking, recent and current members keep everything.
    for (const member of [held, asking, recent]) expect(notesOf(member.memberId)).toBe(1);
    expect(nameOf(held.memberId)).toBe('Held');
    expect(nameOf(asking.memberId)).toBe('Asking');
    expect(nameOf(recent.memberId)).toBe('Recent');
    expect(nameOf(current.memberId)).toBe('Current');

    // Both runs are on record, and a second run finds nothing new.
    expect(db.select().from(schema.retentionRuns).where(eq(schema.retentionRuns.tenantId, tenantId)).all().length).toBe(3);
    const again = runRetention(ctx(), 'applied', AT);
    expect(again.categories.find((c) => c.category === 'former_member_profile')!.applied).toBe(0);
    const audits = db.select().from(schema.auditLog).where(and(eq(schema.auditLog.tenantId, tenantId), eq(schema.auditLog.action, 'privacy.retention_applied'))).all();
    expect(audits.length).toBe(3);
  });

  it('is the owner’s to preview in the console, and another gym sees only its own', async () => {
    expect((await call(manager, 'POST', '/v1/admin/privacy/retention/preview')).status).toBe(403);
    const preview = await call(owner, 'POST', '/v1/admin/privacy/retention/preview');
    expect(preview.status).toBe(201);
    const runs = (await (await call(reefOwner, 'GET', '/v1/admin/privacy/retention/runs')).json()) as { runs: Array<{ runId: string }> };
    const ours = ((await preview.json()) as { runId: string }).runId;
    expect(runs.runs.some((r) => r.runId === ours)).toBe(false);
  });
});

/* ——— Error shape ——————————————————————————————————————————————— */

describe('privacy refusals are application/problem+json (ADR 0009)', () => {
  it('answers a signed-in caller’s refusals on the privacy routes as problems with a code', async () => {
    const member = await memberWithLogin('Problem');
    const checks: Array<[string, Response, number, string]> = [
      ['settings out of range', await call(owner, 'PUT', '/v1/admin/privacy/settings', { slaDays: { export: 0 } }), 422, 'VALIDATION_FAILED'],
      ['a trainer on the console privacy settings', await call(trainer, 'GET', '/v1/admin/privacy/settings'), 403, 'FORBIDDEN'],
      ['another gym’s request', await call(reefOwner, 'POST', '/v1/admin/privacy/requests/prq_nowhere/review', { decision: 'accept', note: 'SAMPLE probe' }), 404, 'NOT_FOUND'],
      ['a malformed download token', await call(member.session, 'GET', '/v1/me/privacy/downloads/pdg_nowhere?token=short'), 422, 'VALIDATION_FAILED'],
      ['a health note that is not theirs', await call(member.session, 'DELETE', '/v1/me/privacy/health-notes/hn_nowhere'), 404, 'NOT_FOUND'],
    ];
    for (const [label, response, status, code] of checks) {
      expect(response.status, label).toBe(status);
      expect(response.headers.get('content-type')?.startsWith(PROBLEM_CONTENT_TYPE), label).toBe(true);
      const body = ProblemDetails.parse(await response.json());
      expect(body.status, label).toBe(status);
      expect(codeOf(body), label).toBe(code);
    }
  });
});
