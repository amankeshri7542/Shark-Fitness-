import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, gte, inArray, isNull } from 'drizzle-orm';
import type { AccessRules, DeviceDetail, DeviceKeyIssued, DevicePunchResult } from '@shark/contracts';
import { app } from '../app.js';
import { db, schema } from '../db/client.js';
import { hashToken } from '../lib/crypto.js';
import { id } from '../lib/ids.js';
import { DAY, HOUR, MINUTE, now } from '../lib/time.js';
import { jobsForTest } from '../jobs/scheduler.js';
import { mockDeviceControl } from '../services/devices/mock.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { TENANT, createMember, get, post, send, signIn, type Session } from './support/fixtures.js';

/* ============================================================================
   S05 front desk: door and biometric devices behind an adapter (mocks only),
   guest passes, and staff clock-in/out.

   Devices: a key shown once and stored hashed; members enrolled, pushed to
   the device by sync when the access rule allows them and taken off when it
   no longer does; punches judged by the same rule as the door scan (S04
   network rules included) and recorded once however often they are replayed.
   Guests: the plan's monthly allowance per host, a host who could come in
   now, the gym's waiver and ID policy, all refused with a code. Clock: one
   open entry per person, at their own branch, tied to the rostered shift;
   a manager's correction carries a reason and is audited.
   ========================================================================= */

const KOR = 'br_kor';
const IND = 'br_ind';
const startedAt = now();

let owner: Session;
let manager: Session;
let reception: Session;
let trainer: Session;
let reefOwner: Session;

/* Every branch this file opens round the clock is put back as it was, so the
   public site and other suites that read the seeded hours see the seed. */
const branchesBefore = [KOR, IND].map((branchId) => db.select().from(schema.branches).where(eq(schema.branches.id, branchId)).get()!);

beforeAll(async () => {
  for (const branchId of [KOR, IND]) {
    db.update(schema.branches)
      .set({ state: 'active', opensMinutes: 0, closesMinutes: 24 * 60, hours: null, holidays: [], capacity: 500 })
      .where(eq(schema.branches.id, branchId))
      .run();
  }
  owner = await signIn('owner@sharkfitness.in');
  manager = await signIn('manager@sharkfitness.in');
  reception = await signIn('reception@sharkfitness.in');
  trainer = await signIn('rehan@sharkfitness.in');
  reefOwner = await signIn('owner@reefathletic.in', 'shark1234', 'reef');
});

afterAll(() => {
  db.update(schema.checkIns).set({ exitedAt: now() }).where(and(gte(schema.checkIns.enteredAt, startedAt - DAY), isNull(schema.checkIns.exitedAt))).run();
  db.update(schema.staffClockEntries).set({ clockOutAt: now() }).where(isNull(schema.staffClockEntries.clockOutAt)).run();
  db.update(schema.tenants).set({ policy: tenantPolicyBefore }).where(eq(schema.tenants.id, TENANT)).run();
  mockDeviceControl.reset();
  if (createdMemberIds.length > 0) {
    db.update(schema.members).set({ deletedAt: now() }).where(inArray(schema.members.id, createdMemberIds)).run();
  }
  for (const row of branchesBefore) {
    db.update(schema.branches)
      .set({ state: row.state, opensMinutes: row.opensMinutes, closesMinutes: row.closesMinutes, hours: row.hours, holidays: row.holidays, capacity: row.capacity })
      .where(eq(schema.branches.id, row.id))
      .run();
  }
});

const tenantPolicyBefore = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, TENANT)).get()!.policy;

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

/* Members this file makes are retired when it ends, so suites that run after
   it (automations over every active membership, say) see only the seed and
   their own. */
const createdMemberIds: string[] = [];

function memberWith(access: Partial<AccessRules>, input: { branchId?: string; state?: string; firstName?: string } = {}) {
  const member = createMember({ branchId: input.branchId ?? KOR, firstName: input.firstName ?? 'Front', state: input.state });
  createdMemberIds.push(member.memberId);
  const row = db.select().from(schema.memberships).where(eq(schema.memberships.id, member.membershipId!)).get()!;
  db.update(schema.memberships)
    .set({ productSnapshot: { ...row.productSnapshot, access: { ...row.productSnapshot.access, visitsPerWeek: null, ...access } } })
    .where(eq(schema.memberships.id, member.membershipId!))
    .run();
  return member;
}

const visitsOf = (memberId: string) => db.select().from(schema.checkIns).where(eq(schema.checkIns.memberId, memberId)).all();

function setLicence(module: string, status: 'active' | 'none'): void {
  const row = db
    .select()
    .from(schema.tenantModuleLicences)
    .where(and(eq(schema.tenantModuleLicences.tenantId, TENANT), eq(schema.tenantModuleLicences.module, module)))
    .get();
  if (status === 'none') {
    if (row) db.delete(schema.tenantModuleLicences).where(eq(schema.tenantModuleLicences.id, row.id)).run();
    return;
  }
  if (!row) {
    db.insert(schema.tenantModuleLicences)
      .values({ id: id('lic'), tenantId: TENANT, module, status: 'active', trialEndsAt: null, expiresAt: null, createdAt: now(), updatedAt: now() })
      .run();
  }
}

/* — Devices ————————————————————————————————————————————————————————————— */

describe('S05 devices: management, sync and punch intake', () => {
  let device: DeviceKeyIssued;
  const ref = () => ({ id: device.device.id, tenantId: TENANT, vendor: 'mock_essl' as const });
  const punch = (punches: Array<{ deviceUserId: string; punchedAt: number }>, key = device.key, deviceId = device.device.id) =>
    app.request('/v1/devices/punches', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-device-id': deviceId, 'x-device-key': key },
      body: JSON.stringify({ punches: punches.map((p) => ({ deviceUserId: p.deviceUserId, punchedAt: new Date(p.punchedAt).toISOString() })) }),
    });

  const active = memberWith({}, { firstName: 'Punch' });
  const lapsed = memberWith({}, { state: 'expired', firstName: 'Lapsed' });
  // A member of Indiranagar whose plan is home-only (S04): the Koramangala device refuses them.
  const elsewhere = memberWith({ network: { mode: 'home', branchIds: [], visitsElsewhere: null } }, { branchId: IND, firstName: 'Away' });
  let activeUserId = '';
  let lapsedUserId = '';
  let elsewhereUserId = '';

  it('creates a mock device, shows its key once and stores only a hash', async () => {
    resetRateLimitsForTest();
    const response = await post(owner, '/v1/admin/access/devices', { branchId: KOR, vendor: 'mock_essl', name: 'Turnstile A' });
    expect(response.status).toBe(201);
    device = await json<DeviceKeyIssued>(response);
    expect(device.key).toMatch(/^sfd_/);
    expect(device.device.keyHint).toBe(device.key.slice(-4));
    const row = db.select().from(schema.devices).where(eq(schema.devices.id, device.device.id)).get()!;
    expect(row.keyHash).toBe(hashToken(device.key));
    expect(JSON.stringify(row)).not.toContain(device.key);
    const detail = await json<DeviceDetail>(await get(owner, `/v1/admin/access/devices/${device.device.id}`));
    expect(JSON.stringify(detail)).not.toContain(device.key);
    const audits = db.select().from(schema.auditLog).where(and(eq(schema.auditLog.entityId, device.device.id), eq(schema.auditLog.action, 'device.created'))).all();
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0])).not.toContain(device.key);
  });

  it('lists the device under Settings: the owner sees it, a branch manager may not', async () => {
    const list = await json<{ devices: Array<{ id: string }> }>(await get(owner, '/v1/admin/access/devices'));
    expect(list.devices.map((d) => d.id)).toContain(device.device.id);
    expect((await get(manager, '/v1/admin/access/devices')).status).toBe(403);
  });

  it('enrols members with the next free user number and refuses a number the vendor cannot hold', async () => {
    const enrol = async (memberId: string) => {
      const response = await post(owner, `/v1/admin/access/devices/${device.device.id}/enrollments`, { memberId });
      expect(response.status).toBe(201);
      return (await json<{ enrollment: { deviceUserId: string; state: string } }>(response)).enrollment;
    };
    const first = await enrol(active.memberId);
    expect(first.state).toBe('pending_push');
    expect(Number(first.deviceUserId)).toBeGreaterThan(1000);
    activeUserId = first.deviceUserId;
    lapsedUserId = (await enrol(lapsed.memberId)).deviceUserId;
    elsewhereUserId = (await enrol(elsewhere.memberId)).deviceUserId;
    expect(new Set([activeUserId, lapsedUserId, elsewhereUserId]).size).toBe(3);
    // Enrolling twice is the same enrolment.
    expect((await enrol(active.memberId)).deviceUserId).toBe(activeUserId);

    const zk = await json<DeviceKeyIssued>(await post(owner, '/v1/admin/access/devices', { branchId: KOR, vendor: 'mock_zkteco', name: 'Biometric B' }));
    const refused = await post(owner, `/v1/admin/access/devices/${zk.device.id}/enrollments`, { memberId: active.memberId, deviceUserId: 'ABC' });
    expect(refused.status).toBe(422);
    const taken = await post(owner, `/v1/admin/access/devices/${device.device.id}/enrollments`, { memberId: lapsed.memberId, deviceUserId: activeUserId });
    expect(taken.status).toBe(409);
  });

  it('syncs only members the access rule allows here onto the device', async () => {
    resetRateLimitsForTest();
    const response = await post(owner, `/v1/admin/access/devices/${device.device.id}/sync`);
    expect(response.status).toBe(200);
    const detail = await json<DeviceDetail>(response);
    expect(mockDeviceControl.users(ref())).toEqual([activeUserId]);
    const states = Object.fromEntries(detail.enrollments.map((e) => [e.deviceUserId, e.state]));
    expect(states[activeUserId]).toBe('enrolled');
    expect(states[lapsedUserId]).toBe('pending_push');
    expect(states[elsewhereUserId]).toBe('pending_push');
    expect(detail.device.lastSync).toMatchObject({ pushed: 1, removed: 0, failed: 0, error: null });
  });

  it('admits a punch through the same access rule and records a device check-in', async () => {
    const at = now() - MINUTE;
    const response = await punch([{ deviceUserId: activeUserId, punchedAt: at }]);
    expect(response.status).toBe(200);
    const body = await json<DevicePunchResult>(response);
    expect(body.results).toEqual([{ deviceUserId: activeUserId, punchedAt: new Date(at).toISOString(), outcome: 'admitted', decision: 'granted', duplicate: false }]);
    const visits = visitsOf(active.memberId);
    expect(visits).toHaveLength(1);
    expect(visits[0]).toMatchObject({ method: 'device', decision: 'granted', branchId: KOR, enteredAt: at });
  });

  it('treats a replayed punch as the same punch: nothing new is written', async () => {
    const original = db.select().from(schema.devicePunches).where(eq(schema.devicePunches.deviceUserId, activeUserId)).all();
    const at = original[0]!.punchedAt;
    const body = await json<DevicePunchResult>(await punch([{ deviceUserId: activeUserId, punchedAt: at }, { deviceUserId: activeUserId, punchedAt: at }]));
    expect(body.results.map((r) => [r.outcome, r.duplicate])).toEqual([
      ['admitted', true],
      ['admitted', true],
    ]);
    expect(visitsOf(active.memberId)).toHaveLength(1);
    expect(db.select().from(schema.devicePunches).where(eq(schema.devicePunches.deviceUserId, activeUserId)).all()).toHaveLength(1);
  });

  it('does not open a second visit for a member already inside', async () => {
    const body = await json<DevicePunchResult>(await punch([{ deviceUserId: activeUserId, punchedAt: now() }]));
    expect(body.results[0]).toMatchObject({ outcome: 'already_inside', duplicate: false });
    expect(visitsOf(active.memberId)).toHaveLength(1);
  });

  it('records refusals with the door’s reasons, including the S04 network rule', async () => {
    const body = await json<DevicePunchResult>(
      await punch([
        { deviceUserId: lapsedUserId, punchedAt: now() - 2 * MINUTE },
        { deviceUserId: elsewhereUserId, punchedAt: now() - 2 * MINUTE },
        { deviceUserId: '999999', punchedAt: now() - 2 * MINUTE },
      ]),
    );
    const byUser = Object.fromEntries(body.results.map((r) => [r.deviceUserId, r]));
    expect(byUser[lapsedUserId]).toMatchObject({ outcome: 'denied', decision: 'denied_membership_inactive' });
    expect(byUser[elsewhereUserId]).toMatchObject({ outcome: 'denied', decision: 'denied_branch_not_permitted' });
    expect(byUser['999999']).toMatchObject({ outcome: 'unknown_user', decision: null });
    expect(visitsOf(lapsed.memberId)).toEqual([expect.objectContaining({ method: 'device', decision: 'denied_membership_inactive' })]);
    expect(visitsOf(elsewhere.memberId).every((v) => v.decision !== 'granted')).toBe(true);
  });

  it('records a stale or future punch without judging it', async () => {
    const second = memberWith({}, { firstName: 'Late' });
    const { enrollment } = await json<{ enrollment: { deviceUserId: string } }>(
      await post(owner, `/v1/admin/access/devices/${device.device.id}/enrollments`, { memberId: second.memberId }),
    );
    const body = await json<DevicePunchResult>(
      await punch([
        { deviceUserId: enrollment.deviceUserId, punchedAt: now() - 7 * HOUR },
        { deviceUserId: enrollment.deviceUserId, punchedAt: now() + HOUR },
      ]),
    );
    expect(body.results.map((r) => r.decision)).toEqual(['denied_punch_stale', 'denied_punch_clock']);
    expect(visitsOf(second.memberId)).toEqual([]);
  });

  it('refuses a wrong key, an unknown device, a missing header and a disabled device alike', async () => {
    const sample = [{ deviceUserId: activeUserId, punchedAt: now() }];
    expect((await punch(sample, 'sfd_wrong')).status).toBe(401);
    expect((await punch(sample, device.key, 'dev_nope')).status).toBe(401);
    const bare = await app.request('/v1/devices/punches', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ punches: [{ deviceUserId: '1', punchedAt: new Date().toISOString() }] }),
    });
    expect(bare.status).toBe(401);
    expect((await send(owner, 'PATCH', `/v1/admin/access/devices/${device.device.id}`, { state: 'disabled' })).status).toBe(200);
    expect((await punch(sample)).status).toBe(401);
    expect((await send(owner, 'PATCH', `/v1/admin/access/devices/${device.device.id}`, { state: 'active' })).status).toBe(200);
  });

  it('rotates the key: the old one stops working at once', async () => {
    const oldKey = device.key;
    const rotated = await json<DeviceKeyIssued>(await post(owner, `/v1/admin/access/devices/${device.device.id}/rotate-key`));
    expect(rotated.key).not.toBe(oldKey);
    expect((await punch([{ deviceUserId: '999998', punchedAt: now() }], oldKey)).status).toBe(401);
    device = rotated;
    expect((await punch([{ deviceUserId: '999998', punchedAt: now() }])).status).toBe(200);
  });

  it('takes a member off the device when they are no longer allowed, and refills a device that lost its list', async () => {
    db.update(schema.memberships).set({ state: 'expired' }).where(eq(schema.memberships.id, active.membershipId!)).run();
    resetRateLimitsForTest();
    const detail = await json<DeviceDetail>(await post(owner, `/v1/admin/access/devices/${device.device.id}/sync`));
    expect(mockDeviceControl.users(ref())).not.toContain(activeUserId);
    expect(detail.enrollments.find((e) => e.deviceUserId === activeUserId)!.state).toBe('pending_push');
    expect(detail.device.lastSync).toMatchObject({ removed: 1 });

    db.update(schema.memberships).set({ state: 'active' }).where(eq(schema.memberships.id, active.membershipId!)).run();
    // The device loses its memory; the scheduled sync puts the list back.
    mockDeviceControl.reset();
    await jobsForTest.execute('sync-devices');
    expect(mockDeviceControl.users(ref())).toContain(activeUserId);
  });

  it('collects punches the device logged when it syncs', async () => {
    // Their earlier visit is over and long enough ago that anti-passback has nothing to say.
    db.update(schema.checkIns).set({ enteredAt: now() - 20 * MINUTE, exitedAt: now() - 10 * MINUTE }).where(eq(schema.checkIns.memberId, active.memberId)).run();
    const at = now() - 30_000;
    mockDeviceControl.punch(ref(), activeUserId, at);
    resetRateLimitsForTest();
    const detail = await json<DeviceDetail>(await post(owner, `/v1/admin/access/devices/${device.device.id}/sync`));
    expect(detail.punches.find((p) => p.punchedAt === new Date(at).toISOString())).toMatchObject({ outcome: 'admitted' });
    expect(visitsOf(active.memberId).filter((v) => v.decision === 'granted')).toHaveLength(2);
  });

  it('says so when the device does not answer, and changes nothing', async () => {
    mockDeviceControl.setOffline(ref(), true);
    resetRateLimitsForTest();
    const detail = await json<DeviceDetail>(await post(owner, `/v1/admin/access/devices/${device.device.id}/sync`));
    expect(detail.device.lastSync?.error).toEqual(expect.any(String));
    expect(detail.enrollments.find((e) => e.deviceUserId === activeUserId)!.state).toBe('enrolled');
    mockDeviceControl.setOffline(ref(), false);
  });

  it('unenrols: the next sync removes the member from the device', async () => {
    const response = await send(owner, 'DELETE', `/v1/admin/access/devices/${device.device.id}/enrollments/${active.memberId}`);
    expect((await json<{ enrollment: { state: string } }>(response)).enrollment.state).toBe('pending_removal');
    resetRateLimitsForTest();
    const detail = await json<DeviceDetail>(await post(owner, `/v1/admin/access/devices/${device.device.id}/sync`));
    expect(detail.enrollments.find((e) => e.deviceUserId === activeUserId)!.state).toBe('removed');
    expect(mockDeviceControl.users(ref())).not.toContain(activeUserId);
    // A removed number is an unknown user at the door.
    const body = await json<DevicePunchResult>(await punch([{ deviceUserId: activeUserId, punchedAt: now() - 10_000 }]));
    expect(body.results[0]!.outcome).toBe('unknown_user');
  });

  it('keeps devices to settings managers, and another gym’s devices out of reach', async () => {
    expect((await get(reception, '/v1/admin/access/devices')).status).toBe(403);
    expect((await post(trainer, '/v1/admin/access/devices', { branchId: KOR, vendor: 'mock_essl', name: 'Sneaky' })).status).toBe(403);
    expect((await get(reefOwner, `/v1/admin/access/devices/${device.device.id}`)).status).toBe(404);
    expect((await post(reefOwner, `/v1/admin/access/devices/${device.device.id}/rotate-key`)).status).toBe(404);
    expect((await post(reefOwner, `/v1/admin/access/devices/${device.device.id}/enrollments`, { memberId: active.memberId })).status).toBe(404);
    const reefList = await json<{ devices: Array<{ id: string }> }>(await get(reefOwner, '/v1/admin/access/devices'));
    expect(reefList.devices.map((d) => d.id)).not.toContain(device.device.id);
  });

  it('refuses the intake and the console without the access module, recording nothing', async () => {
    setLicence('access', 'none');
    try {
      const before = db.select().from(schema.devicePunches).all().length;
      const intake = await punch([{ deviceUserId: lapsedUserId, punchedAt: now() - 5_000 }]);
      expect(intake.status).toBe(403);
      expect((await json<{ error: { code: string } }>(intake)).error.code).toBe('MODULE_NOT_LICENSED');
      expect(db.select().from(schema.devicePunches).all()).toHaveLength(before);
      const consoleRead = await get(owner, '/v1/admin/access/devices');
      expect(consoleRead.status).toBe(403);
      expect((await json<{ error: { code: string } }>(consoleRead)).error.code).toBe('MODULE_NOT_LICENSED');
    } finally {
      setLicence('access', 'active');
    }
  });
});

/* — Guests —————————————————————————————————————————————————————————————— */

describe('S05 guest passes', () => {
  const admit = (session: Session, body: Record<string, unknown>, key = id('k')) =>
    post(session, '/v1/admin/access/guests', { branchId: KOR, guestName: 'Guest Person', ...body }, { 'idempotency-key': key });
  const refusalCode = async (response: Response) => (await json<{ error: { details?: { code?: string } } }>(response)).error.details?.code;

  it('refuses a guest when the host’s plan brings none (the default)', async () => {
    const host = memberWith({ guestPassesPerMonth: 0 }, { firstName: 'NoGuests' });
    const response = await admit(reception, { hostMemberId: host.memberId });
    expect(response.status).toBe(412);
    expect(await refusalCode(response)).toBe('GUEST_NOT_IN_PLAN');
  });

  it('admits guests up to the plan’s monthly allowance, then refuses', async () => {
    const host = memberWith({ guestPassesPerMonth: 2 }, { firstName: 'Host' });
    const first = await admit(reception, { hostMemberId: host.memberId, guestPhone: '+91 98765 43210' });
    expect(first.status).toBe(201);
    const body = await json<{ visit: { checkInId: string; guestPhoneLast4: string }; allowance: { used: number; allowed: number } }>(first);
    expect(body.allowance).toMatchObject({ used: 1, allowed: 2 });
    expect(body.visit.guestPhoneLast4).toBe('3210');
    const checkIn = db.select().from(schema.checkIns).where(eq(schema.checkIns.id, body.visit.checkInId)).get()!;
    expect(checkIn).toMatchObject({ memberId: null, method: 'guest', decision: 'granted', branchId: KOR });

    expect((await admit(reception, { hostMemberId: host.memberId })).status).toBe(201);
    const third = await admit(reception, { hostMemberId: host.memberId });
    expect(third.status).toBe(412);
    expect(await refusalCode(third)).toBe('GUEST_ALLOWANCE_USED');

    const audit = db.select().from(schema.auditLog).where(and(eq(schema.auditLog.entityId, host.memberId), eq(schema.auditLog.action, 'guest.admitted'))).all();
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toContain('98765');

    const list = await json<{ visits: Array<{ hostMemberId: string }> }>(await get(reception, `/v1/admin/access/guests?branchId=${KOR}`));
    expect(list.visits.filter((v) => v.hostMemberId === host.memberId)).toHaveLength(2);
    const allowance = await json<{ allowance: { used: number; allowed: number } }>(
      await get(reception, `/v1/admin/access/guests/allowance?hostMemberId=${host.memberId}&branchId=${KOR}`),
    );
    expect(allowance.allowance).toMatchObject({ used: 2, allowed: 2 });
  });

  it('replays a retried admission instead of using a second pass', async () => {
    const host = memberWith({ guestPassesPerMonth: 1 }, { firstName: 'Retry' });
    const key = id('k');
    const first = await json<{ visit: { id: string } }>(await admit(reception, { hostMemberId: host.memberId }, key));
    const again = await admit(reception, { hostMemberId: host.memberId }, key);
    expect(again.status).toBe(201);
    expect((await json<{ visit: { id: string } }>(again)).visit.id).toBe(first.visit.id);
    expect(db.select().from(schema.guestVisits).where(eq(schema.guestVisits.hostMemberId, host.memberId)).all()).toHaveLength(1);
  });

  it('refuses a host the door would not let in', async () => {
    const host = memberWith({ guestPassesPerMonth: 5 }, { state: 'expired', firstName: 'Expired' });
    const response = await admit(reception, { hostMemberId: host.memberId });
    expect(response.status).toBe(412);
    expect(await refusalCode(response)).toBe('GUEST_HOST_NOT_ELIGIBLE');
  });

  it('refuses a guest when the branch is full', async () => {
    const host = memberWith({ guestPassesPerMonth: 5 }, { firstName: 'Full' });
    db.update(schema.branches).set({ capacity: 0 }).where(eq(schema.branches.id, KOR)).run();
    try {
      const response = await admit(reception, { hostMemberId: host.memberId });
      expect(await refusalCode(response)).toBe('GUEST_BRANCH_FULL');
    } finally {
      db.update(schema.branches).set({ capacity: 500 }).where(eq(schema.branches.id, KOR)).run();
    }
  });

  it('asks for the waiver and ID check only when the gym’s policy says so', async () => {
    const settings = await json<{ guests: { waiverRequired: boolean }; source: { guests: string } }>(await get(reception, '/v1/admin/access/settings'));
    expect(settings.guests.waiverRequired).toBe(false);
    const policy = { guests: { waiverRequired: true, idCheckRequired: true }, staffClock: { lateAfterMinutes: null, geofence: { enabled: false, radiusMeters: 0 } } };
    expect((await send(reception, 'PUT', '/v1/admin/access/settings', policy)).status).toBe(403);
    expect((await send(owner, 'PUT', '/v1/admin/access/settings', policy)).status).toBe(200);

    const host = memberWith({ guestPassesPerMonth: 5 }, { firstName: 'Waiver' });
    expect(await refusalCode(await admit(reception, { hostMemberId: host.memberId }))).toBe('GUEST_WAIVER_REQUIRED');
    expect(await refusalCode(await admit(reception, { hostMemberId: host.memberId, waiverRecorded: true }))).toBe('GUEST_ID_CHECK_REQUIRED');
    expect((await admit(reception, { hostMemberId: host.memberId, waiverRecorded: true, idChecked: true })).status).toBe(201);

    const geofence = await send(owner, 'PUT', '/v1/admin/access/settings', { ...policy, staffClock: { lateAfterMinutes: null, geofence: { enabled: true, radiusMeters: 100 } } });
    expect(geofence.status).toBe(412);
    expect((await send(owner, 'PUT', '/v1/admin/access/settings', { ...policy, guests: { waiverRequired: false, idCheckRequired: false } })).status).toBe(200);
  });

  it('keeps admission to desk roles and to the gym’s own members', async () => {
    const host = memberWith({ guestPassesPerMonth: 5 }, { firstName: 'Scoped' });
    expect((await admit(trainer, { hostMemberId: host.memberId })).status).toBe(403);
    const reefBranch = db.select({ id: schema.branches.id }).from(schema.branches).where(eq(schema.branches.tenantId, 'ten_reef')).get()!;
    expect((await admit(reefOwner, { hostMemberId: host.memberId, branchId: reefBranch.id })).status).toBe(404);
    expect((await admit(reefOwner, { hostMemberId: host.memberId })).status).toBe(403);
  });
});

/* — Staff clock ————————————————————————————————————————————————————————— */

describe('S05 staff clock-in/out', () => {
  type Mine = { isStaff: boolean; open: { id: string; branchId: string; shiftId: string | null; late: boolean | null } | null };
  const receptionStaffId = () =>
    db
      .select({ id: schema.staff.id })
      .from(schema.staff)
      .innerJoin(schema.users, eq(schema.users.id, schema.staff.userId))
      .where(eq(schema.users.email, 'reception@sharkfitness.in'))
      .get()!.id;

  it('clocks in once at the person’s own branch, ties the rostered shift, and clocks out', async () => {
    await post(reception, '/v1/admin/access/clock/out');
    const shiftId = id('sft');
    db.insert(schema.shifts)
      .values({ id: shiftId, tenantId: TENANT, branchId: KOR, staffId: receptionStaffId(), startsAt: now() - 30 * MINUTE, endsAt: now() + 4 * HOUR, role: 'reception', state: 'planned', coveredByStaffId: null, note: null, createdAt: now() })
      .run();

    const first = await json<Mine>(await post(reception, '/v1/admin/access/clock/in', { branchId: KOR }));
    expect(first.open).toMatchObject({ branchId: KOR, shiftId });
    expect(db.select().from(schema.shifts).where(eq(schema.shifts.id, shiftId)).get()!.state).toBe('in_progress');

    const again = await json<Mine>(await post(reception, '/v1/admin/access/clock/in', { branchId: KOR }));
    expect(again.open!.id).toBe(first.open!.id);
    expect(db.select().from(schema.staffClockEntries).where(and(eq(schema.staffClockEntries.staffId, receptionStaffId()), isNull(schema.staffClockEntries.clockOutAt))).all()).toHaveLength(1);

    // Not a branch reception works at.
    expect((await post(reception, '/v1/admin/access/clock/in', { branchId: IND })).status).toBe(403);

    const out = await json<Mine>(await post(reception, '/v1/admin/access/clock/out'));
    expect(out.open).toBeNull();
    expect(db.select().from(schema.shifts).where(eq(schema.shifts.id, shiftId)).get()!.state).toBe('completed');
    expect((await post(reception, '/v1/admin/access/clock/out')).status).toBe(200);
    const actions = db.select({ action: schema.auditLog.action }).from(schema.auditLog).where(eq(schema.auditLog.entityId, receptionStaffId())).all().map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['staff.clocked_in', 'staff.clocked_out']));
  });

  it('ties a night shift that began before midnight and is still under way', async () => {
    await post(reception, '/v1/admin/access/clock/out');
    // Began half an hour before today's midnight in Kolkata (the seeded branches' zone), so
    // always on yesterday's date whatever hour this runs, and has not ended.
    const istMidnight = now() - ((now() + 330 * MINUTE) % DAY);
    const startsAt = istMidnight - 30 * MINUTE;
    const shiftId = id('sft');
    db.insert(schema.shifts)
      .values({ id: shiftId, tenantId: TENANT, branchId: KOR, staffId: receptionStaffId(), startsAt, endsAt: now() + HOUR, role: 'reception', state: 'planned', coveredByStaffId: null, note: null, createdAt: now() })
      .run();
    const mine = await json<Mine>(await post(reception, '/v1/admin/access/clock/in', { branchId: KOR }));
    expect(mine.open).toMatchObject({ branchId: KOR, shiftId });
    await post(reception, '/v1/admin/access/clock/out');
    expect(db.select().from(schema.shifts).where(eq(schema.shifts.id, shiftId)).get()!.state).toBe('completed');
  });

  it('refuses a second open entry at another branch', async () => {
    await post(trainer, '/v1/admin/access/clock/out');
    expect((await post(trainer, '/v1/admin/access/clock/in', { branchId: KOR })).status).toBe(200);
    const elsewhere = await post(trainer, '/v1/admin/access/clock/in', { branchId: IND });
    expect(elsewhere.status).toBe(409);
    expect((await json<{ error: { details: { code: string } } }>(elsewhere)).error.details.code).toBe('CLOCK_OPEN_ELSEWHERE');
  });

  it('marks lateness only by the gym’s own threshold', async () => {
    const policy = { guests: { waiverRequired: false, idCheckRequired: false }, staffClock: { lateAfterMinutes: 10, geofence: { enabled: false, radiusMeters: 0 } } };
    expect((await send(owner, 'PUT', '/v1/admin/access/settings', policy)).status).toBe(200);
    await post(reception, '/v1/admin/access/clock/out');
    db.insert(schema.shifts)
      .values({ id: id('sft'), tenantId: TENANT, branchId: KOR, staffId: receptionStaffId(), startsAt: now() - 20 * MINUTE, endsAt: now() + HOUR, role: 'reception', state: 'confirmed', coveredByStaffId: null, note: null, createdAt: now() })
      .run();
    const mine = await json<Mine>(await post(reception, '/v1/admin/access/clock/in', { branchId: KOR }));
    expect(mine.open!.late).toBe(true);
  });

  it('shows the manager who is on shift and lets them correct an entry with a reason', async () => {
    expect((await get(reception, '/v1/admin/access/clock/board')).status).toBe(403);
    const board = await json<{ rows: Array<{ staffId: string; status: string; entry: { id: string } | null }> }>(await get(manager, '/v1/admin/access/clock/board'));
    const row = board.rows.find((r) => r.staffId === receptionStaffId())!;
    expect(row.status).toBe('clocked_in');
    const entryId = row.entry!.id;

    expect((await send(manager, 'PATCH', `/v1/admin/access/clock/entries/${entryId}`, { clockOutAt: new Date().toISOString() })).status).toBe(422);
    const backwards = await send(manager, 'PATCH', `/v1/admin/access/clock/entries/${entryId}`, {
      clockInAt: new Date(now() - 10 * MINUTE).toISOString(),
      clockOutAt: new Date(now() - 20 * MINUTE).toISOString(),
      reason: 'Forgot to clock out',
    });
    expect(backwards.status).toBe(422);
    const fixed = await send(manager, 'PATCH', `/v1/admin/access/clock/entries/${entryId}`, {
      clockInAt: new Date(now() - 30 * MINUTE).toISOString(),
      clockOutAt: new Date(now() - MINUTE).toISOString(),
      reason: 'Forgot to clock out',
    });
    expect(fixed.status).toBe(200);
    expect((await json<{ entry: { corrected: boolean; clockOutAt: string } }>(fixed)).entry.corrected).toBe(true);
    const audit = db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, 'staff.clock_corrected'), eq(schema.auditLog.entityId, receptionStaffId()))).all();
    expect(audit.at(-1)!.reason).toBe('Forgot to clock out');

    expect((await send(reefOwner, 'PATCH', `/v1/admin/access/clock/entries/${entryId}`, { clockOutAt: new Date().toISOString(), reason: 'not mine' })).status).toBe(404);
  });
});
