import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, gte } from 'drizzle-orm';
import { app } from '../app.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { issuePassBatch } from '../lib/pass-token.js';
import { now } from '../lib/time.js';
import { signKioskToken } from '../services/kiosk.js';
import { testTotp, signInRequest } from './helpers/mfa.js';
import { ORIGIN, TENANT, createMember, get, post, signIn, type Session } from './support/fixtures.js';

/* ============================================================================
   S05 — the self-scan kiosk (PRD-v3 §6).

   A manager or owner unlocks a device for one branch with `attendance.kiosk`
   and a recent password check. Their console session on the device ends; the
   device holds a kiosk credential that only `/v1/kiosk` reads. The kiosk
   scans passes (method `kiosk`), shows a first name, says "see the front
   desk" to a refused member unless the owner allows the reason, and offers
   self-search only when the owner turns it on. Leaving needs a manager or
   owner of the branch to sign in on it.

   Unlocking ends the session that did it, so every unlock here signs in
   afresh rather than through the cached fixture sessions.
   ========================================================================= */

const BRANCH = 'br_kor';
const startedAt = now();

let reception: Session;

beforeAll(async () => {
  // An offline capture from yesterday (IST) is refused by default, so a run in
  // the first minutes after midnight would see a capture made "two minutes
  // ago" refused. Start those runs a quarter of an hour into the day.
  const at = Date.now();
  const minutesIntoIstDay = ((at + 330 * 60_000) % 86_400_000) / 60_000;
  if (minutesIntoIstDay < 15) {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(at + (15 - minutesIntoIstDay) * 60_000);
  }
  db.update(schema.branches)
    .set({ state: 'active', opensMinutes: 0, closesMinutes: 24 * 60, hours: null, holidays: [] })
    .run();
  reception = await signIn('reception@sharkfitness.in');
});

afterAll(() => {
  db.update(schema.checkIns).set({ exitedAt: now() }).where(gte(schema.checkIns.enteredAt, startedAt)).run();
  setKioskPolicy(null);
  vi.useRealTimers();
});

function setKioskPolicy(kiosk: { selfSearch: boolean; showRefusalReason: boolean } | null): void {
  const tenant = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, TENANT)).get()!;
  const policy = { ...(tenant.policy as Record<string, unknown>) };
  if (kiosk) policy.kiosk = kiosk;
  else delete policy.kiosk;
  db.update(schema.tenants).set({ policy: policy as never }).where(eq(schema.tenants.id, TENANT)).run();
}

/** A new, uncached console session: unlocking a kiosk ends the one that did it. */
async function freshSignIn(email: string): Promise<Session> {
  resetRateLimitsForTest();
  const response = await signInRequest({
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ tenantSlug: 'shark', email, password: 'shark1234' }),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { csrfToken: string };
  const raw = (response.headers.get('set-cookie') ?? '').match(/shark_session=([^;,]+)/)?.[1];
  return { cookie: `shark_session=${raw}; shark_csrf=${body.csrfToken}`, csrfToken: body.csrfToken };
}

async function unlock(email = 'manager@sharkfitness.in', branchId = BRANCH) {
  const session = await freshSignIn(email);
  const response = await post(session, '/v1/admin/attendance/kiosk/unlock', { branchId });
  const body = (await response.json()) as Record<string, unknown> & { kioskToken: string };
  return { session, response, body, kioskToken: body.kioskToken };
}

function kiosk(kioskToken: string, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  return app.request(`/v1/kiosk${path}`, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: {
      origin: ORIGIN,
      'x-kiosk-token': kioskToken,
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function code(memberId: string, atMs = now(), tenantId = TENANT): string {
  return issuePassBatch(tenantId, memberId, Math.floor(atMs / 1000), 1)[0]!.token;
}

function visits(memberId: string) {
  return db.select().from(schema.checkIns).where(eq(schema.checkIns.memberId, memberId)).all();
}

function userIdOf(email: string): string {
  return db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.tenantId, TENANT), eq(schema.users.email, email))).get()!.id;
}

describe('POST /v1/admin/attendance/kiosk/unlock', () => {
  it('refuses reception, which does not hold attendance.kiosk', async () => {
    const response = await post(reception, '/v1/admin/attendance/kiosk/unlock', { branchId: BRANCH });
    expect(response.status).toBe(403);
  });

  it('asks for a fresh password check when the sign-in is older than five minutes', async () => {
    const session = await freshSignIn('manager@sharkfitness.in');
    db.update(schema.sessions)
      .set({ reauthenticatedAt: now() - 10 * 60_000 })
      .where(and(eq(schema.sessions.userId, userIdOf('manager@sharkfitness.in')), gte(schema.sessions.createdAt, now() - 60_000)))
      .run();
    const response = await post(session, '/v1/admin/attendance/kiosk/unlock', { branchId: BRANCH });
    expect(response.status).toBe(401);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('STEP_UP_REQUIRED');
  });

  it('refuses a branch outside the manager’s scope', async () => {
    const session = await freshSignIn('manager@sharkfitness.in');
    const response = await post(session, '/v1/admin/attendance/kiosk/unlock', { branchId: 'br_ind' });
    expect(response.status).toBe(404);
  });

  it('unlocks the device for one branch, ends the console session on it and drops its cookies', async () => {
    const { session, response, body, kioskToken } = await unlock();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      branch: { id: BRANCH },
      settings: { selfSearch: false, showRefusalReason: false },
      offline: { admitOnCachedPass: false, maxCaptureAgeHours: null },
    });
    expect(kioskToken).toEqual(expect.any(String));
    expect(response.headers.get('set-cookie') ?? '').toMatch(/shark_session=;/);
    expect((await get(session, '/v1/me')).status).toBe(401);

    const view = await kiosk(kioskToken, '/session');
    expect(view.status).toBe(200);
    expect(await view.json()).toMatchObject({ branch: { id: BRANCH }, unlockedBy: expect.any(String) });

    const audit = db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.action, 'attendance.kiosk_unlocked'), gte(schema.auditLog.at, startedAt)))
      .all();
    expect(audit).not.toHaveLength(0);
  });
});

describe('The kiosk credential', () => {
  let kioskToken: string;

  beforeAll(async () => {
    kioskToken = (await unlock()).kioskToken;
  });

  it('scans a pass and records the visit with method kiosk, showing only a first name', async () => {
    const member = createMember({ firstName: 'Selfie' });
    const response = await kiosk(kioskToken, '/scan', { body: { token: code(member.memberId) }, headers: { 'idempotency-key': id('k') } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ outcome: 'admitted', firstName: 'Selfie', reason: null, message: null });
    expect(visits(member.memberId)[0]).toMatchObject({ method: 'kiosk', branchId: BRANCH, decision: 'granted' });
  });

  it('tells a refused member to see the desk, and gives the reason only when the owner allows it', async () => {
    const lapsed = createMember({ firstName: 'Lapsed', state: 'expired' });
    const quiet = await kiosk(kioskToken, '/scan', { body: { token: code(lapsed.memberId) } });
    expect(await quiet.json()).toEqual({ outcome: 'refused', firstName: null, reason: null, message: null });

    setKioskPolicy({ selfSearch: false, showRefusalReason: true });
    try {
      const other = createMember({ firstName: 'Told', state: 'expired' });
      const told = await kiosk(kioskToken, '/scan', { body: { token: code(other.memberId) } });
      expect(await told.json()).toMatchObject({ outcome: 'refused', reason: 'denied_membership_inactive', message: expect.any(String) });
    } finally {
      setKioskPolicy(null);
    }
  });

  it('refuses another gym’s pass without a visit', async () => {
    const reef = createMember({ tenantId: 'ten_reef', branchId: 'brn_reef_main', firstName: 'Reef' });
    const response = await kiosk(kioskToken, '/scan', { body: { token: code(reef.memberId, now(), 'ten_reef') } });
    expect(await response.json()).toMatchObject({ outcome: 'refused' });
    expect(visits(reef.memberId)).toHaveLength(0);
  });

  it('offers self-search only when the owner turns it on, masked, and checks in with method kiosk', async () => {
    const member = createMember({ firstName: 'Findable' });
    expect((await kiosk(kioskToken, `/search?q=findable`)).status).toBe(403);
    expect((await kiosk(kioskToken, '/check-in', { body: { memberId: member.memberId } })).status).toBe(403);

    setKioskPolicy({ selfSearch: true, showRefusalReason: false });
    try {
      const search = await kiosk(kioskToken, `/search?q=findable`);
      expect(search.status).toBe(200);
      const { items } = (await search.json()) as { items: Array<{ memberId: string; label: string }> };
      const hit = items.find((row) => row.memberId === member.memberId)!;
      expect(hit.label).toBe(`Findable M. · ••${member.memberNo.slice(-3)}`);

      const checkIn = await kiosk(kioskToken, '/check-in', { body: { memberId: member.memberId } });
      expect(await checkIn.json()).toMatchObject({ outcome: 'admitted', firstName: 'Findable' });
      expect(visits(member.memberId)[0]).toMatchObject({ method: 'kiosk', branchId: BRANCH });
    } finally {
      setKioskPolicy(null);
    }
  });

  it('syncs an offline capture as of the capture, once', async () => {
    const member = createMember({ firstName: 'Queued' });
    const capturedAt = now() - 2 * 60_000;
    const body = { kind: 'scan', token: code(member.memberId, capturedAt), capturedAt: new Date(capturedAt).toISOString(), admittedOffline: false };
    const key = id('off');
    const first = await kiosk(kioskToken, '/sync', { body, headers: { 'idempotency-key': key } });
    expect(await first.json()).toMatchObject({ outcome: 'admitted', firstName: 'Queued' });
    const replay = await kiosk(kioskToken, '/sync', { body, headers: { 'idempotency-key': key } });
    expect(replay.status).toBe(200);
    expect(visits(member.memberId)).toHaveLength(1);
    expect(visits(member.memberId)[0]).toMatchObject({ method: 'kiosk', enteredAt: capturedAt });
  });

  it('cannot do anything a member of staff does: every admin route refuses it', async () => {
    const member = createMember({ firstName: 'NotStaff' });
    for (const [method, path, body] of [
      ['POST', '/v1/admin/attendance/check-in', { memberId: member.memberId, branchId: BRANCH }],
      ['GET', '/v1/admin/attendance/current', undefined],
      ['GET', '/v1/admin/members', undefined],
      ['PUT', '/v1/admin/attendance/desk-settings', { offline: { admitOnCachedPass: true, maxCaptureAgeHours: null }, kiosk: { selfSearch: true, showRefusalReason: true } }],
    ] as const) {
      const response = await app.request(path, {
        method,
        headers: { origin: ORIGIN, 'x-kiosk-token': kioskToken, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      expect(response.status, `${method} ${path}`).toBe(401);
    }
    expect(visits(member.memberId)).toHaveLength(0);
  });

  it('refuses a forged or tampered credential', async () => {
    const [payload] = kioskToken.split('.');
    for (const bad of ['', 'nonsense', `${payload}.${'A'.repeat(43)}`]) {
      expect((await kiosk(bad, '/session')).status).toBe(401);
    }
    // A well-signed credential naming a session that is not a kiosk's own still
    // needs that session to be live and to hold attendance.kiosk.
    const receptionSession = db
      .select({ id: schema.sessions.id })
      .from(schema.sessions)
      .where(eq(schema.sessions.userId, userIdOf('reception@sharkfitness.in')))
      .get()!;
    const forged = signKioskToken({ v: 1, sid: receptionSession.id, tid: TENANT, bid: BRANCH, exp: now() + 60_000 });
    expect((await kiosk(forged, '/session')).status).toBe(401);
  });

  it('answers 403 MODULE_NOT_LICENSED when the gym has no access-control module', async () => {
    const where = and(eq(schema.tenantModuleLicences.tenantId, TENANT), eq(schema.tenantModuleLicences.module, 'access'));
    const row = db.select().from(schema.tenantModuleLicences).where(where).get()!;
    db.update(schema.tenantModuleLicences).set({ status: 'cancelled' }).where(where).run();
    try {
      const member = createMember({ firstName: 'NoModule' });
      const response = await kiosk(kioskToken, '/scan', { body: { token: code(member.memberId) } });
      expect(response.status).toBe(403);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('MODULE_NOT_LICENSED');
      expect(visits(member.memberId)).toHaveLength(0);
    } finally {
      db.update(schema.tenantModuleLicences).set({ status: row.status }).where(where).run();
    }
  });
});

describe('POST /v1/kiosk/exit', () => {
  it('needs a manager or owner of the branch; reception and a wrong password are refused', async () => {
    const { kioskToken } = await unlock();
    const managerId = userIdOf('manager@sharkfitness.in');

    const byReception = await kiosk(kioskToken, '/exit', { body: { email: 'reception@sharkfitness.in', password: 'shark1234' } });
    expect(byReception.status).toBe(401);
    const wrong = await kiosk(kioskToken, '/exit', { body: { email: 'manager@sharkfitness.in', password: 'nope-nope', code: testTotp(managerId) } });
    expect(wrong.status).toBe(401);
    expect((await kiosk(kioskToken, '/session')).status).toBe(200);

    const ok = await kiosk(kioskToken, '/exit', { body: { email: 'manager@sharkfitness.in', password: 'shark1234', code: testTotp(managerId) } });
    expect(ok.status).toBe(200);
    expect((await kiosk(kioskToken, '/session')).status).toBe(401);

    const actions = db
      .select({ action: schema.auditLog.action })
      .from(schema.auditLog)
      .where(gte(schema.auditLog.at, startedAt))
      .all()
      .map((row) => row.action);
    expect(actions).toContain('attendance.kiosk_exit_failed');
    expect(actions).toContain('attendance.kiosk_locked');
  });
});
