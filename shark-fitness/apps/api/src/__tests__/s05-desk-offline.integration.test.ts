import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, gte } from 'drizzle-orm';
import type { AccessRules } from '@shark/contracts';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { issuePassBatch } from '../lib/pass-token.js';
import { now } from '../lib/time.js';
import { TENANT, createMember, get, post, send, signIn, type Session } from './support/fixtures.js';

/* ============================================================================
   S05 — the desk's offline queue (PRD-v3 §6).

   `POST /v1/admin/attendance/offline-sync` judges an attempt the desk captured
   while it had no connection, as of the capture: the pass's rotation window,
   hours, occupancy, anti-passback and visits elsewhere then; membership,
   balance, branch state and code reuse as of the sync. It is idempotent on the
   desk's own id for the attempt, and a replay never opens a second visit. A
   capture outside the owner's window is refused, recorded, and never judged.

   The default window is "the branch's current local day" (Asia/Kolkata here),
   so the suite pins the clock fifteen minutes past local midnight when it
   happens to run in the first minutes of a day.
   ========================================================================= */

const HOME = 'br_kor';
const OTHER = 'br_ind';
const IST_OFFSET_MS = 5.5 * 3_600_000;
const MINUTE = 60_000;

let owner: Session;
let reception: Session;
let trainer: Session;
let accountant: Session;
let reefOwner: Session;
const startedAt = now();

beforeAll(async () => {
  const at = Date.now();
  const minutesIntoIstDay = ((at + IST_OFFSET_MS) % 86_400_000) / MINUTE;
  if (minutesIntoIstDay < 15) {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(at + (15 - minutesIntoIstDay) * MINUTE);
  }
  // Opening hours and branch state must not decide these tests.
  db.update(schema.branches)
    .set({ state: 'active', opensMinutes: 0, closesMinutes: 24 * 60, hours: null, holidays: [] })
    .run();
  owner = await signIn('owner@sharkfitness.in');
  reception = await signIn('reception@sharkfitness.in');
  trainer = await signIn('rehan@sharkfitness.in');
  accountant = await signIn('accounts@sharkfitness.in');
  reefOwner = await signIn('owner@reefathletic.in', 'shark1234', 'reef');
});

afterAll(() => {
  db.update(schema.checkIns).set({ exitedAt: now() }).where(gte(schema.checkIns.enteredAt, startedAt - 40 * 3_600_000)).run();
  setDeskPolicy(null);
  vi.useRealTimers();
});

function setDeskPolicy(offline: { admitOnCachedPass: boolean; maxCaptureAgeHours: number | null } | null): void {
  const tenant = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, TENANT)).get()!;
  const policy = { ...(tenant.policy as Record<string, unknown>) };
  if (offline) policy.deskOffline = offline;
  else {
    delete policy.deskOffline;
    delete policy.kiosk;
  }
  db.update(schema.tenants).set({ policy: policy as never }).where(eq(schema.tenants.id, TENANT)).run();
}

function token(memberId: string, atMs: number, tenantId = TENANT): string {
  return issuePassBatch(tenantId, memberId, Math.floor(atMs / 1000), 1)[0]!.token;
}

async function sync(session: Session, capture: Record<string, unknown>, key: string | null = id('off')) {
  const response = await post(session, '/v1/admin/attendance/offline-sync', capture, key ? { 'idempotency-key': key } : {});
  return { status: response.status, body: (await response.json()) as Record<string, unknown> & { error?: { code: string } } };
}

function scanCapture(rawToken: string, capturedAtMs: number, branchId = HOME, admittedOffline = false) {
  return { kind: 'scan', token: rawToken, branchId, capturedAt: new Date(capturedAtMs).toISOString(), admittedOffline };
}

function checkInCapture(memberId: string, capturedAtMs: number, branchId = HOME) {
  return { kind: 'check_in', memberId, branchId, capturedAt: new Date(capturedAtMs).toISOString(), admittedOffline: false };
}

function visits(memberId: string) {
  return db.select().from(schema.checkIns).where(eq(schema.checkIns.memberId, memberId)).all();
}

function auditSince(action: string) {
  return db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.tenantId, TENANT), eq(schema.auditLog.action, action), gte(schema.auditLog.at, startedAt)))
    .all();
}

function memberWith(access: Partial<AccessRules>, firstName: string) {
  const member = createMember({ branchId: HOME, firstName });
  const row = db.select().from(schema.memberships).where(eq(schema.memberships.id, member.membershipId!)).get()!;
  db.update(schema.memberships)
    .set({ productSnapshot: { ...row.productSnapshot, access: { ...row.productSnapshot.access, visitsPerWeek: null, ...access } } })
    .where(eq(schema.memberships.id, member.membershipId!))
    .run();
  return member;
}

describe('POST /v1/admin/attendance/check-in is idempotent', () => {
  it('replays the first answer for the same key and opens one visit', async () => {
    const member = createMember({ firstName: 'Retry' });
    const key = id('k');
    const first = await post(reception, '/v1/admin/attendance/check-in', { memberId: member.memberId, branchId: HOME }, { 'idempotency-key': key });
    const second = await post(reception, '/v1/admin/attendance/check-in', { memberId: member.memberId, branchId: HOME }, { 'idempotency-key': key });
    expect(first.status).toBe(200);
    const a = (await first.json()) as { checkInId: string; replayed: boolean };
    const b = (await second.json()) as { checkInId: string; replayed: boolean };
    expect(b).toEqual(a);
    expect(a.replayed).toBe(false);
    expect(visits(member.memberId)).toHaveLength(1);

    const other = await post(reception, '/v1/admin/attendance/check-in', { memberId: createMember({}).memberId, branchId: HOME }, { 'idempotency-key': key });
    expect(other.status).toBe(409);
  });
});

describe('POST /v1/admin/attendance/offline-sync — a scan', () => {
  it('judges the pass by the capture time: a code that has since rotated out is still admitted, dated at the capture', async () => {
    const member = createMember({ firstName: 'Offline' });
    const capturedAt = now() - 3 * MINUTE;
    const key = id('off');
    const code = token(member.memberId, capturedAt);
    const result = await sync(reception, scanCapture(code, capturedAt), key);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      status: 'admitted',
      decision: 'granted',
      problem: null,
      memberId: member.memberId,
      memberNo: member.memberNo,
      capturedAt: new Date(capturedAt).toISOString(),
      admittedOffline: false,
    });
    expect(result.body.judgedAtCapture).toContain('pass_rotation_window');
    expect(result.body.judgedAtSync).toContain('membership_state');

    const rows = visits(member.memberId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ decision: 'granted', method: 'qr', branchId: HOME, enteredAt: capturedAt });

    const checkedIn = auditSince('attendance.checked_in').filter((row) => row.entityId === member.memberId);
    expect(checkedIn).toHaveLength(1);
    expect(JSON.stringify(checkedIn[0]!.changes)).toContain('offline');

    // The same attempt sent again (a retried sync) replays; the same code sent
    // under another key (a second desk, or a reload that lost its id) is the
    // same arrival. Neither opens a second visit.
    const replay = await sync(reception, scanCapture(code, capturedAt), key);
    expect(replay.body).toEqual(result.body);
    const again = await sync(reception, scanCapture(code, capturedAt));
    expect(again.body.status).toBe('already_checked_in');
    expect(visits(member.memberId)).toHaveLength(1);
  });

  it('refuses a code that had already expired when it was captured', async () => {
    const member = createMember({ firstName: 'Expired' });
    const capturedAt = now() - 2 * MINUTE;
    const result = await sync(reception, scanCapture(token(member.memberId, capturedAt - 10 * MINUTE), capturedAt));
    expect(result.body).toMatchObject({ status: 'refused', decision: 'denied_token_expired', problem: null });
    expect(visits(member.memberId).filter((v) => v.decision === 'granted')).toHaveLength(0);
  });

  it('refuses a member whose membership is no longer active at sync, and records the refusal', async () => {
    const member = createMember({ firstName: 'Lapsed', state: 'expired' });
    const capturedAt = now() - MINUTE;
    const result = await sync(reception, scanCapture(token(member.memberId, capturedAt), capturedAt, HOME, true));
    expect(result.body).toMatchObject({ status: 'refused', decision: 'denied_membership_inactive', admittedOffline: true });
    const rows = visits(member.memberId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ decision: 'denied_membership_inactive', enteredAt: capturedAt });
  });

  it('refuses a capture dated in the future, without judging it', async () => {
    const member = createMember({ firstName: 'Future' });
    const capturedAt = now() + 10 * MINUTE;
    const result = await sync(reception, scanCapture(token(member.memberId, capturedAt), capturedAt));
    expect(result.body).toMatchObject({ status: 'refused', problem: 'capture_in_future', decision: null, checkInId: null });
    expect(visits(member.memberId)).toHaveLength(0);
    expect(auditSince('attendance.offline_refused').some((row) => row.reason === 'capture_in_future')).toBe(true);
  });

  it("refuses yesterday's capture by default, and judges it once the owner allows 48 hours", async () => {
    const member = createMember({ firstName: 'Yesterday' });
    const capturedAt = now() - 30 * 3_600_000;
    const refused = await sync(reception, scanCapture(token(member.memberId, capturedAt), capturedAt));
    expect(refused.body).toMatchObject({ status: 'refused', problem: 'capture_too_old' });
    expect(visits(member.memberId)).toHaveLength(0);

    const put = await send(owner, 'PUT', '/v1/admin/attendance/desk-settings', {
      offline: { admitOnCachedPass: false, maxCaptureAgeHours: 48 },
      kiosk: { selfSearch: false, showRefusalReason: false },
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ offline: { maxCaptureAgeHours: 48 }, source: { offline: 'tenant' } });
    expect(auditSince('tenant.desk_settings_updated')).not.toHaveLength(0);
    try {
      const judged = await sync(reception, scanCapture(token(member.memberId, capturedAt), capturedAt));
      expect(judged.body).toMatchObject({ status: 'admitted', problem: null });
      expect(visits(member.memberId)[0]).toMatchObject({ enteredAt: capturedAt });
    } finally {
      setDeskPolicy(null);
    }
  });

  it('needs the Idempotency-Key, so an attempt can never be counted twice', async () => {
    const member = createMember({ firstName: 'Keyless' });
    const result = await sync(reception, scanCapture(token(member.memberId, now()), now()), null);
    expect(result.status).toBe(422);
    expect(visits(member.memberId)).toHaveLength(0);
  });
});

describe('POST /v1/admin/attendance/offline-sync — a manual check-in', () => {
  it('admits as of the capture and treats a second capture of the same arrival as already checked in', async () => {
    const member = createMember({ firstName: 'Manual' });
    const capturedAt = now() - 4 * MINUTE;
    const first = await sync(reception, checkInCapture(member.memberId, capturedAt));
    expect(first.body).toMatchObject({ status: 'admitted', decision: 'granted', memberName: 'Manual Member' });
    const second = await sync(reception, checkInCapture(member.memberId, capturedAt + MINUTE));
    expect(second.body.status).toBe('already_checked_in');
    const rows = visits(member.memberId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ method: 'staff', enteredAt: capturedAt });
  });

  it('refuses, with the problem named, a member who was inside another branch at the time', async () => {
    const member = memberWith({ network: { mode: 'all', branchIds: [], visitsElsewhere: null } }, 'Elsewhere');
    const capturedAt = now() - 2 * MINUTE;
    const inside = await post(owner, '/v1/admin/attendance/check-in', { memberId: member.memberId, branchId: OTHER }, { 'idempotency-key': id('k') });
    expect(inside.status).toBe(200);
    // Backdate the open visit so it was already open at the capture.
    db.update(schema.checkIns).set({ enteredAt: capturedAt - 10 * MINUTE }).where(eq(schema.checkIns.memberId, member.memberId)).run();
    const result = await sync(owner, checkInCapture(member.memberId, capturedAt, HOME));
    expect(result.body).toMatchObject({ status: 'refused', problem: 'already_inside_elsewhere', checkInId: null });
    expect(visits(member.memberId)).toHaveLength(1);
  });
});

describe('Desk check-in records the visit at the desk’s branch, judged by S04 network rules', () => {
  it('refuses a home-only member at another branch, recorded there; admits an all-branches member there', async () => {
    const homeOnly = memberWith({ network: { mode: 'home', branchIds: [], visitsElsewhere: null } }, 'HomeOnly');
    const refused = await post(owner, '/v1/admin/attendance/check-in', { memberId: homeOnly.memberId, branchId: OTHER }, { 'idempotency-key': id('k') });
    expect(await refused.json()).toMatchObject({ granted: false, decision: 'denied_branch_not_permitted', branch: { id: OTHER } });
    expect(visits(homeOnly.memberId)[0]).toMatchObject({ branchId: OTHER, decision: 'denied_branch_not_permitted' });

    const everywhere = memberWith({ network: { mode: 'all', branchIds: [], visitsElsewhere: null } }, 'Everywhere');
    const admitted = await post(owner, '/v1/admin/attendance/check-in', { memberId: everywhere.memberId, branchId: OTHER }, { 'idempotency-key': id('k') });
    expect(await admitted.json()).toMatchObject({ granted: true, basis: 'all_branches', branch: { id: OTHER } });
    expect(visits(everywhere.memberId)[0]).toMatchObject({ branchId: OTHER, decision: 'granted' });
  });
});

describe('GET /v1/admin/attendance/roster', () => {
  it('lists members in scope with their pass state, and nothing that is not needed', async () => {
    const member = createMember({ firstName: 'Rostered' });
    const response = await get(reception, `/v1/admin/attendance/roster?branchId=${HOME}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { branchId: string; truncated: boolean; items: Array<Record<string, unknown>> };
    expect(body.branchId).toBe(HOME);
    const entry = body.items.find((row) => row.memberId === member.memberId);
    expect(entry).toMatchObject({ memberNo: member.memberNo, name: 'Rostered Member', passState: 'active', homeBranchId: HOME });
    expect(Object.keys(entry!).sort()).toEqual(['homeBranchId', 'initials', 'memberId', 'memberNo', 'name', 'passState']);
  });
});

describe('Desk settings', () => {
  it('defaults to the safest behaviour and lets reception read them', async () => {
    setDeskPolicy(null);
    const response = await get(reception, '/v1/admin/attendance/desk-settings');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      offline: { admitOnCachedPass: false, maxCaptureAgeHours: null },
      kiosk: { selfSearch: false, showRefusalReason: false },
      source: { offline: 'default', kiosk: 'default' },
    });
  });

  it('refuses a change from anyone without settings.manage, and an out-of-range window', async () => {
    const body = { offline: { admitOnCachedPass: true, maxCaptureAgeHours: null }, kiosk: { selfSearch: false, showRefusalReason: false } };
    expect((await send(reception, 'PUT', '/v1/admin/attendance/desk-settings', body)).status).toBe(403);
    const tooWide = { ...body, offline: { admitOnCachedPass: false, maxCaptureAgeHours: 500 } };
    expect((await send(owner, 'PUT', '/v1/admin/attendance/desk-settings', tooWide)).status).toBe(422);
  });
});

describe('S05 offline desk: scope, role and licence', () => {
  it("answers 404 for another gym's branch or member", async () => {
    const member = createMember({ firstName: 'Ours' });
    expect((await sync(reefOwner, checkInCapture(member.memberId, now(), HOME))).status).toBe(404);
    expect((await sync(reefOwner, checkInCapture(member.memberId, now(), 'brn_reef_main'))).status).toBe(404);
    expect((await get(reefOwner, `/v1/admin/attendance/roster?branchId=${HOME}`)).status).toBe(404);
    expect(visits(member.memberId)).toHaveLength(0);
  });

  it('answers 403 to a role without the permission', async () => {
    const member = createMember({ firstName: 'Role' });
    expect((await sync(trainer, checkInCapture(member.memberId, now()))).status).toBe(403);
    expect((await get(trainer, `/v1/admin/attendance/roster?branchId=${HOME}`)).status).toBe(403);
    expect((await get(accountant, '/v1/admin/attendance/desk-settings')).status).toBe(403);
    expect(visits(member.memberId)).toHaveLength(0);
  });

  it('answers 403 MODULE_NOT_LICENSED when the gym has no access-control module', async () => {
    const member = createMember({ firstName: 'Unlicensed' });
    const where = and(eq(schema.tenantModuleLicences.tenantId, TENANT), eq(schema.tenantModuleLicences.module, 'access'));
    const row = db.select().from(schema.tenantModuleLicences).where(where).get()!;
    db.update(schema.tenantModuleLicences).set({ status: 'cancelled' }).where(where).run();
    try {
      for (const response of [
        await post(reception, '/v1/admin/attendance/offline-sync', checkInCapture(member.memberId, now()), { 'idempotency-key': id('off') }),
        await get(reception, `/v1/admin/attendance/roster?branchId=${HOME}`),
        await get(reception, '/v1/admin/attendance/desk-settings'),
      ]) {
        expect(response.status).toBe(403);
        expect(((await response.json()) as { error: { code: string } }).error.code).toBe('MODULE_NOT_LICENSED');
      }
    } finally {
      db.update(schema.tenantModuleLicences).set({ status: row.status }).where(where).run();
    }
    expect(visits(member.memberId)).toHaveLength(0);
  });
});
