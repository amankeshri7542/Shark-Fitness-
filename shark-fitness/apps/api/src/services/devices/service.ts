import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type {
  CreateDeviceBody,
  DeviceDetail,
  DeviceKeyIssued,
  DevicePunchResult,
  DeviceSyncSummary,
  DeviceView,
  EnrollBody,
  EnrollmentView,
  PunchOutcome,
  PunchView,
  UpdateDeviceBody,
} from '@shark/contracts';
import { db, schema, transact } from '../../db/client.js';
import { audit } from '../../lib/audit.js';
import { branchScope, requireBranch, type RequestContext } from '../../lib/context.js';
import { constantTimeEqual, hashToken } from '../../lib/crypto.js';
import { AppError, conflict, invalid, notFound } from '../../lib/errors.js';
import { id, token } from '../../lib/ids.js';
import { HOUR, MINUTE, iso, now } from '../../lib/time.js';
import { judgeMember, recordMemberEntry } from '../access-decision.js';
import { loadMemberInScope } from '../members.js';
import { DeviceUnreachableError, type DeviceRef, type DeviceUser, type RawPunch } from './adapter.js';
import { adapterFor } from './registry.js';

/* ============================================================================
   Devices (S05, ADR 0008): the console's management of door and biometric
   devices, the punch intake, and the sync that keeps each device's user list
   to the members the access rule allows.
   ========================================================================= */

type DeviceRow = typeof schema.devices.$inferSelect;

/** A punch older than this is recorded but not judged: the room it would be
 *  judged against has moved on (visits close after six hours). */
export const PUNCH_STALE_AFTER = 6 * HOUR;
/** A punch this far ahead of the server's clock means the device clock is wrong. */
export const PUNCH_CLOCK_SKEW = 5 * MINUTE;

const KEY_PREFIX = 'sfd_';

function refOf(device: DeviceRow): DeviceRef {
  return { id: device.id, tenantId: device.tenantId, vendor: device.vendor as DeviceRef['vendor'] };
}

function issueKey(): { key: string; keyHash: string; keyHint: string } {
  const key = `${KEY_PREFIX}${token(24)}`;
  return { key, keyHash: hashToken(key), keyHint: key.slice(-4) };
}

/* — Reads ————————————————————————————————————————————————————————————————— */

function viewOf(device: DeviceRow, branchName: string, enrolled: number): DeviceView {
  return {
    id: device.id,
    branchId: device.branchId,
    branchName,
    vendor: device.vendor as DeviceView['vendor'],
    name: device.name,
    state: device.state as DeviceView['state'],
    keyHint: device.keyHint,
    keyRotatedAt: iso(device.keyRotatedAt),
    lastSeenAt: device.lastSeenAt ? iso(device.lastSeenAt) : null,
    lastSync: device.lastSync ?? null,
    enrolled,
    createdAt: iso(device.createdAt),
  };
}

function enrolledCounts(tenantId: string, deviceIds: string[]): Map<string, number> {
  if (deviceIds.length === 0) return new Map();
  const rows = db
    .select({ deviceId: schema.deviceEnrollments.deviceId, n: sql<number>`count(*)` })
    .from(schema.deviceEnrollments)
    .where(
      and(
        eq(schema.deviceEnrollments.tenantId, tenantId),
        inArray(schema.deviceEnrollments.deviceId, deviceIds),
        ne(schema.deviceEnrollments.state, 'removed'),
      ),
    )
    .groupBy(schema.deviceEnrollments.deviceId)
    .all();
  return new Map(rows.map((row) => [row.deviceId, row.n]));
}

function branchNames(tenantId: string): Map<string, string> {
  return new Map(
    db
      .select({ id: schema.branches.id, name: schema.branches.name })
      .from(schema.branches)
      .where(eq(schema.branches.tenantId, tenantId))
      .all()
      .map((row) => [row.id, row.name]),
  );
}

/** A device the caller's branches reach. Another branch's or gym's device is "not found". */
export function loadDevice(ctx: RequestContext, deviceId: string): DeviceRow {
  const device = db
    .select()
    .from(schema.devices)
    .where(and(eq(schema.devices.id, deviceId), eq(schema.devices.tenantId, ctx.tenantId)))
    .get();
  if (!device || !branchScope(ctx).includes(device.branchId)) throw notFound('That device');
  return device;
}

function deviceView(ctx: RequestContext, device: DeviceRow): DeviceView {
  return viewOf(device, branchNames(ctx.tenantId).get(device.branchId) ?? '', enrolledCounts(ctx.tenantId, [device.id]).get(device.id) ?? 0);
}

export function listDevices(ctx: RequestContext): DeviceView[] {
  const scope = branchScope(ctx);
  if (scope.length === 0) return [];
  const rows = db
    .select()
    .from(schema.devices)
    .where(and(eq(schema.devices.tenantId, ctx.tenantId), inArray(schema.devices.branchId, scope)))
    .orderBy(schema.devices.name)
    .all();
  const names = branchNames(ctx.tenantId);
  const counts = enrolledCounts(
    ctx.tenantId,
    rows.map((row) => row.id),
  );
  return rows.map((row) => viewOf(row, names.get(row.branchId) ?? '', counts.get(row.id) ?? 0));
}

export function deviceDetail(ctx: RequestContext, deviceId: string): DeviceDetail {
  const device = loadDevice(ctx, deviceId);
  const enrollments: EnrollmentView[] = db
    .select({
      id: schema.deviceEnrollments.id,
      memberId: schema.deviceEnrollments.memberId,
      memberNo: schema.members.memberNo,
      firstName: schema.members.firstName,
      lastName: schema.members.lastName,
      deviceUserId: schema.deviceEnrollments.deviceUserId,
      state: schema.deviceEnrollments.state,
      lastPushedAt: schema.deviceEnrollments.lastPushedAt,
    })
    .from(schema.deviceEnrollments)
    .innerJoin(schema.members, eq(schema.members.id, schema.deviceEnrollments.memberId))
    .where(and(eq(schema.deviceEnrollments.tenantId, ctx.tenantId), eq(schema.deviceEnrollments.deviceId, device.id)))
    .orderBy(schema.deviceEnrollments.deviceUserId)
    .all()
    .map((row) => ({
      id: row.id,
      memberId: row.memberId,
      memberNo: row.memberNo,
      memberName: `${row.firstName} ${row.lastName}`.trim(),
      deviceUserId: row.deviceUserId,
      state: row.state as EnrollmentView['state'],
      lastPushedAt: row.lastPushedAt ? iso(row.lastPushedAt) : null,
    }));

  const punches: PunchView[] = db
    .select({
      id: schema.devicePunches.id,
      deviceUserId: schema.devicePunches.deviceUserId,
      memberId: schema.devicePunches.memberId,
      firstName: schema.members.firstName,
      lastName: schema.members.lastName,
      punchedAt: schema.devicePunches.punchedAt,
      receivedAt: schema.devicePunches.receivedAt,
      outcome: schema.devicePunches.outcome,
      decision: schema.devicePunches.decision,
      checkInId: schema.devicePunches.checkInId,
    })
    .from(schema.devicePunches)
    .leftJoin(schema.members, eq(schema.members.id, schema.devicePunches.memberId))
    .where(and(eq(schema.devicePunches.tenantId, ctx.tenantId), eq(schema.devicePunches.deviceId, device.id)))
    .orderBy(desc(schema.devicePunches.receivedAt), desc(schema.devicePunches.punchedAt))
    .limit(50)
    .all()
    .map((row) => ({
      id: row.id,
      deviceUserId: row.deviceUserId,
      memberId: row.memberId,
      memberName: row.firstName ? `${row.firstName} ${row.lastName ?? ''}`.trim() : null,
      punchedAt: iso(row.punchedAt),
      receivedAt: iso(row.receivedAt),
      outcome: row.outcome as PunchOutcome,
      decision: row.decision,
      checkInId: row.checkInId,
    }));

  return { device: deviceView(ctx, device), enrollments, punches };
}

/* — Writes ———————————————————————————————————————————————————————————————— */

export function createDevice(ctx: RequestContext, body: CreateDeviceBody): DeviceKeyIssued {
  requireBranch(ctx, body.branchId);
  const branch = db
    .select({ id: schema.branches.id })
    .from(schema.branches)
    .where(and(eq(schema.branches.id, body.branchId), eq(schema.branches.tenantId, ctx.tenantId)))
    .get();
  if (!branch) throw notFound('That branch');
  adapterFor(body.vendor);

  const issued = issueKey();
  const at = now();
  const deviceId = id('dev');
  return transact(() => {
    db.insert(schema.devices)
      .values({
        id: deviceId,
        tenantId: ctx.tenantId,
        branchId: body.branchId,
        vendor: body.vendor,
        name: body.name,
        state: 'active',
        keyHash: issued.keyHash,
        keyHint: issued.keyHint,
        keyRotatedAt: at,
        lastSeenAt: null,
        lastSync: null,
        createdById: ctx.staffId,
        createdAt: at,
        updatedAt: at,
      })
      .run();
    audit(ctx, {
      action: 'device.created',
      entityType: 'device',
      entityId: deviceId,
      entityLabel: body.name,
      branchId: body.branchId,
      after: { vendor: body.vendor, name: body.name, keyHint: issued.keyHint },
    });
    const device = db.select().from(schema.devices).where(eq(schema.devices.id, deviceId)).get()!;
    return { device: deviceView(ctx, device), key: issued.key };
  });
}

export function rotateDeviceKey(ctx: RequestContext, deviceId: string): DeviceKeyIssued {
  const device = loadDevice(ctx, deviceId);
  const issued = issueKey();
  const at = now();
  return transact(() => {
    db.update(schema.devices)
      .set({ keyHash: issued.keyHash, keyHint: issued.keyHint, keyRotatedAt: at, updatedAt: at })
      .where(and(eq(schema.devices.id, device.id), eq(schema.devices.tenantId, ctx.tenantId)))
      .run();
    audit(ctx, {
      action: 'device.key_rotated',
      entityType: 'device',
      entityId: device.id,
      entityLabel: device.name,
      branchId: device.branchId,
      before: { keyHint: device.keyHint },
      after: { keyHint: issued.keyHint },
    });
    return { device: deviceView(ctx, { ...device, keyHash: issued.keyHash, keyHint: issued.keyHint, keyRotatedAt: at }), key: issued.key };
  });
}

export function updateDevice(ctx: RequestContext, deviceId: string, body: UpdateDeviceBody): DeviceView {
  const device = loadDevice(ctx, deviceId);
  const next = { name: body.name ?? device.name, state: body.state ?? device.state };
  if (next.name === device.name && next.state === device.state) return deviceView(ctx, device);
  return transact(() => {
    db.update(schema.devices)
      .set({ ...next, updatedAt: now() })
      .where(and(eq(schema.devices.id, device.id), eq(schema.devices.tenantId, ctx.tenantId)))
      .run();
    audit(ctx, {
      action: 'device.updated',
      entityType: 'device',
      entityId: device.id,
      entityLabel: next.name,
      branchId: device.branchId,
      before: { name: device.name, state: device.state },
      after: next,
    });
    return deviceView(ctx, { ...device, ...next });
  });
}

function nextDeviceUserId(tenantId: string, deviceId: string): string {
  const max =
    db
      .select({ n: sql<number | null>`max(cast(${schema.deviceEnrollments.deviceUserId} as integer))` })
      .from(schema.deviceEnrollments)
      .where(
        and(
          eq(schema.deviceEnrollments.tenantId, tenantId),
          eq(schema.deviceEnrollments.deviceId, deviceId),
          sql`${schema.deviceEnrollments.deviceUserId} glob '[0-9]*' and ${schema.deviceEnrollments.deviceUserId} not glob '*[^0-9]*'`,
        ),
      )
      .get()?.n ?? 0;
  return String(Math.max(1000, max) + 1);
}

export function enrollMember(ctx: RequestContext, deviceId: string, body: EnrollBody): EnrollmentView {
  const device = loadDevice(ctx, deviceId);
  const member = loadMemberInScope(ctx, body.memberId);
  const adapter = adapterFor(device.vendor);

  const existing = db
    .select()
    .from(schema.deviceEnrollments)
    .where(
      and(
        eq(schema.deviceEnrollments.tenantId, ctx.tenantId),
        eq(schema.deviceEnrollments.deviceId, device.id),
        eq(schema.deviceEnrollments.memberId, member.id),
      ),
    )
    .get();
  if (existing && existing.state !== 'removed' && (!body.deviceUserId || body.deviceUserId === existing.deviceUserId)) {
    return enrollmentView(existing, member);
  }

  const deviceUserId = body.deviceUserId ?? existing?.deviceUserId ?? nextDeviceUserId(ctx.tenantId, device.id);
  const rule = adapter.checkUserId(deviceUserId);
  if (rule) throw invalid(rule, [{ path: 'deviceUserId', code: 'custom', message: rule }]);

  const taken = db
    .select({ memberId: schema.deviceEnrollments.memberId })
    .from(schema.deviceEnrollments)
    .where(
      and(
        eq(schema.deviceEnrollments.tenantId, ctx.tenantId),
        eq(schema.deviceEnrollments.deviceId, device.id),
        eq(schema.deviceEnrollments.deviceUserId, deviceUserId),
      ),
    )
    .get();
  if (taken && taken.memberId !== member.id) {
    throw conflict('That user number is already used on this device.', { code: 'DEVICE_USER_ID_TAKEN' });
  }

  const at = now();
  return transact(() => {
    let rowId: string;
    if (existing) {
      rowId = existing.id;
      db.update(schema.deviceEnrollments)
        .set({ deviceUserId, state: 'pending_push', updatedAt: at })
        .where(and(eq(schema.deviceEnrollments.id, existing.id), eq(schema.deviceEnrollments.tenantId, ctx.tenantId)))
        .run();
    } else {
      rowId = id('den');
      db.insert(schema.deviceEnrollments)
        .values({
          id: rowId,
          tenantId: ctx.tenantId,
          deviceId: device.id,
          memberId: member.id,
          deviceUserId,
          state: 'pending_push',
          lastPushedAt: null,
          createdById: ctx.staffId,
          createdAt: at,
          updatedAt: at,
        })
        .run();
    }
    audit(ctx, {
      action: 'device.member_enrolled',
      entityType: 'device',
      entityId: device.id,
      entityLabel: device.name,
      branchId: device.branchId,
      after: { memberId: member.id, memberNo: member.memberNo, deviceUserId },
    });
    const row = db.select().from(schema.deviceEnrollments).where(eq(schema.deviceEnrollments.id, rowId)).get()!;
    return enrollmentView(row, member);
  });
}

/** Takes a member off a device: the next sync removes them from it. */
export function unenrollMember(ctx: RequestContext, deviceId: string, memberId: string): EnrollmentView {
  const device = loadDevice(ctx, deviceId);
  const member = loadMemberInScope(ctx, memberId);
  const row = db
    .select()
    .from(schema.deviceEnrollments)
    .where(
      and(
        eq(schema.deviceEnrollments.tenantId, ctx.tenantId),
        eq(schema.deviceEnrollments.deviceId, device.id),
        eq(schema.deviceEnrollments.memberId, member.id),
      ),
    )
    .get();
  if (!row) throw notFound('That enrolment');
  if (row.state === 'removed' || row.state === 'pending_removal') return enrollmentView(row, member);
  // Never on the device yet: nothing to remove there.
  const state = row.state === 'enrolled' ? 'pending_removal' : 'removed';
  return transact(() => {
    db.update(schema.deviceEnrollments)
      .set({ state, updatedAt: now() })
      .where(and(eq(schema.deviceEnrollments.id, row.id), eq(schema.deviceEnrollments.tenantId, ctx.tenantId)))
      .run();
    audit(ctx, {
      action: 'device.member_unenrolled',
      entityType: 'device',
      entityId: device.id,
      entityLabel: device.name,
      branchId: device.branchId,
      before: { memberId: member.id, deviceUserId: row.deviceUserId, state: row.state },
      after: { state },
    });
    return enrollmentView({ ...row, state }, member);
  });
}

function enrollmentView(row: typeof schema.deviceEnrollments.$inferSelect, member: typeof schema.members.$inferSelect): EnrollmentView {
  return {
    id: row.id,
    memberId: member.id,
    memberNo: member.memberNo,
    memberName: `${member.firstName} ${member.lastName}`.trim(),
    deviceUserId: row.deviceUserId,
    state: row.state as EnrollmentView['state'],
    lastPushedAt: row.lastPushedAt ? iso(row.lastPushedAt) : null,
  };
}

/* — Punches ——————————————————————————————————————————————————————————————— */

function deviceContext(device: DeviceRow, requestId: string, ip: string, userAgent: string): RequestContext {
  return {
    requestId,
    sessionId: `device:${device.id}`,
    authMethod: 'reader',
    tenantId: device.tenantId,
    userId: `device:${device.id}`,
    memberId: null,
    staffId: null,
    role: 'reception',
    name: `Device: ${device.name}`,
    branchIds: [device.branchId],
    activeBranchId: device.branchId,
    permissions: [],
    ip,
    userAgent,
    impersonatorId: null,
  };
}

type PunchResult = DevicePunchResult['results'][number];

/**
 * Judges and records punches from one device, oldest first. A punch already
 * received (same device, user number and device time) writes nothing and
 * answers what was decided the first time.
 */
export function recordPunches(ctx: RequestContext, device: DeviceRow, punches: RawPunch[]): PunchResult[] {
  const branch = db
    .select()
    .from(schema.branches)
    .where(and(eq(schema.branches.id, device.branchId), eq(schema.branches.tenantId, device.tenantId)))
    .get();
  if (!branch) throw notFound('That branch');
  const ordered = [...punches].sort((a, b) => a.punchedAt - b.punchedAt);
  const results: PunchResult[] = [];

  for (const punch of ordered) {
    results.push(
      transact(() => {
        const seen = db
          .select()
          .from(schema.devicePunches)
          .where(
            and(
              eq(schema.devicePunches.tenantId, device.tenantId),
              eq(schema.devicePunches.deviceId, device.id),
              eq(schema.devicePunches.deviceUserId, punch.deviceUserId),
              eq(schema.devicePunches.punchedAt, punch.punchedAt),
            ),
          )
          .get();
        if (seen) {
          return { deviceUserId: punch.deviceUserId, punchedAt: iso(punch.punchedAt), outcome: seen.outcome as PunchOutcome, decision: seen.decision, duplicate: true };
        }

        const receivedAt = now();
        const enrollment = db
          .select()
          .from(schema.deviceEnrollments)
          .where(
            and(
              eq(schema.deviceEnrollments.tenantId, device.tenantId),
              eq(schema.deviceEnrollments.deviceId, device.id),
              eq(schema.deviceEnrollments.deviceUserId, punch.deviceUserId),
              ne(schema.deviceEnrollments.state, 'removed'),
            ),
          )
          .get();
        const member = enrollment
          ? db
              .select()
              .from(schema.members)
              .where(and(eq(schema.members.id, enrollment.memberId), eq(schema.members.tenantId, device.tenantId), isNull(schema.members.deletedAt)))
              .get()
          : undefined;

        let outcome: PunchOutcome;
        let decision: string | null = null;
        let checkInId: string | null = null;

        if (!member) {
          outcome = 'unknown_user';
        } else if (punch.punchedAt > receivedAt + PUNCH_CLOCK_SKEW) {
          outcome = 'denied';
          decision = 'denied_punch_clock';
        } else if (punch.punchedAt < receivedAt - PUNCH_STALE_AFTER) {
          outcome = 'denied';
          decision = 'denied_punch_stale';
        } else {
          const judgement = judgeMember({ tenantId: device.tenantId, member, branch, atMs: punch.punchedAt, mode: 'entry' });
          if (judgement.openSession && judgement.openSession.branchId === branch.id) {
            // Already inside this branch: a second punch (the member tapped
            // twice, or on the way out) is not a second visit.
            outcome = 'already_inside';
            decision = 'granted';
            checkInId = judgement.openSession.id;
          } else {
            const recorded = recordMemberEntry({
              ctx,
              member,
              branch,
              judgement,
              atMs: punch.punchedAt,
              method: 'device',
              auditAfter: { deviceId: device.id, deviceUserId: punch.deviceUserId },
            });
            outcome = judgement.outcome.granted ? 'admitted' : 'denied';
            decision = judgement.outcome.decision;
            checkInId = recorded.checkInId;
          }
        }

        db.insert(schema.devicePunches)
          .values({
            id: id('dpn'),
            tenantId: device.tenantId,
            deviceId: device.id,
            branchId: device.branchId,
            deviceUserId: punch.deviceUserId,
            punchedAt: punch.punchedAt,
            receivedAt,
            memberId: member?.id ?? null,
            checkInId,
            outcome,
            decision,
          })
          .run();
        return { deviceUserId: punch.deviceUserId, punchedAt: iso(punch.punchedAt), outcome, decision, duplicate: false };
      }),
    );
  }

  if (results.some((result) => !result.duplicate)) {
    const fresh = results.filter((result) => !result.duplicate);
    audit(ctx, {
      action: 'device.punches_received',
      entityType: 'device',
      entityId: device.id,
      entityLabel: device.name,
      branchId: device.branchId,
      after: {
        received: fresh.length,
        duplicates: results.length - fresh.length,
        admitted: fresh.filter((r) => r.outcome === 'admitted').length,
        denied: fresh.filter((r) => r.outcome === 'denied').length,
        unknownUsers: fresh.filter((r) => r.outcome === 'unknown_user').length,
      },
    });
  }
  return results;
}

/**
 * The punch intake (POST /v1/devices/punches). The route finds the device by
 * the id it sends (outside any gym's scope: the device names its gym) and this
 * checks the key. A wrong id, a wrong key and a disabled device all get the
 * same answer, so the route says nothing about which devices exist.
 */
export function authenticateDevice(device: DeviceRow | undefined, key: string): DeviceRow {
  // Hash and compare even when there is no device, so the time taken does not say whether it exists.
  const ok = constantTimeEqual(device?.keyHash ?? hashToken('no-device'), hashToken(key));
  if (!device || !ok || device.state !== 'active') {
    throw new AppError('UNAUTHENTICATED', 'Device authentication failed.');
  }
  return device;
}

export function receivePunches(
  device: DeviceRow,
  punches: Array<{ deviceUserId: string; punchedAt: string }>,
  actor: { requestId: string; ip: string; userAgent: string },
): DevicePunchResult {
  const ctx = deviceContext(device, actor.requestId, actor.ip, actor.userAgent);
  db.update(schema.devices)
    .set({ lastSeenAt: now() })
    .where(and(eq(schema.devices.id, device.id), eq(schema.devices.tenantId, device.tenantId)))
    .run();
  const results = recordPunches(
    ctx,
    device,
    punches.map((punch) => ({ deviceUserId: punch.deviceUserId, punchedAt: Date.parse(punch.punchedAt) })),
  );
  return { results };
}

/* — Sync ———————————————————————————————————————————————————————————————— */

/**
 * Brings one device's user list to the members its branch's access rule
 * allows now, then collects any punches the device logged.
 *
 * Who should be on it: every enrolled member (not taken off by staff) whose
 * membership, plan network and balance let them into this branch at all
 * (`judgeMember` in `eligibility` mode). What is on it: the adapter's own
 * list, so a device that lost its memory is refilled rather than trusted.
 * A device that does not answer changes nothing and says so.
 */
export async function syncDevice(ctx: RequestContext, device: DeviceRow): Promise<DeviceSyncSummary> {
  const adapter = adapterFor(device.vendor);
  const ref = refOf(device);
  const at = now();
  const branch = db
    .select()
    .from(schema.branches)
    .where(and(eq(schema.branches.id, device.branchId), eq(schema.branches.tenantId, device.tenantId)))
    .get();
  if (!branch) throw notFound('That branch');

  const enrollments = db
    .select()
    .from(schema.deviceEnrollments)
    .where(
      and(
        eq(schema.deviceEnrollments.tenantId, device.tenantId),
        eq(schema.deviceEnrollments.deviceId, device.id),
        ne(schema.deviceEnrollments.state, 'removed'),
      ),
    )
    .all();
  const members = new Map(
    enrollments.length === 0
      ? []
      : db
          .select()
          .from(schema.members)
          .where(
            and(
              eq(schema.members.tenantId, device.tenantId),
              inArray(
                schema.members.id,
                enrollments.map((row) => row.memberId),
              ),
              isNull(schema.members.deletedAt),
            ),
          )
          .all()
          .map((member) => [member.id, member]),
  );

  const desired = new Map<string, DeviceUser>();
  const allowedIds = new Set<string>();
  for (const row of enrollments) {
    if (row.state === 'pending_removal') continue;
    const member = members.get(row.memberId);
    if (!member) continue;
    const { outcome } = judgeMember({ tenantId: device.tenantId, member, branch, atMs: at, mode: 'eligibility' });
    if (!outcome.granted) continue;
    allowedIds.add(row.id);
    desired.set(row.deviceUserId, { deviceUserId: row.deviceUserId, label: member.initials });
  }

  let summary: DeviceSyncSummary;
  let pushedIds = new Set<string>();
  let failedIds = new Set<string>();
  let punches: RawPunch[] = [];
  try {
    const actual = new Set((await adapter.listUsers(ref)).map((user) => user.deviceUserId));
    const toPush = [...desired.values()].filter((user) => !actual.has(user.deviceUserId));
    const toRemove = [...actual].filter((deviceUserId) => !desired.has(deviceUserId));
    const pushed = toPush.length > 0 ? await adapter.pushUsers(ref, toPush) : { done: [], failed: [] };
    const removed = toRemove.length > 0 ? await adapter.removeUsers(ref, toRemove) : { done: [], failed: [] };
    punches = await adapter.takePunches(ref);
    pushedIds = new Set(pushed.done);
    failedIds = new Set([...pushed.failed, ...removed.failed].map((f) => f.deviceUserId));
    summary = {
      at: iso(at),
      pushed: pushed.done.length,
      removed: removed.done.length,
      unchanged: [...desired.keys()].filter((deviceUserId) => actual.has(deviceUserId)).length,
      failed: failedIds.size,
      error: null,
    };
  } catch (error) {
    if (!(error instanceof DeviceUnreachableError)) throw error;
    summary = { at: iso(at), pushed: 0, removed: 0, unchanged: 0, failed: 0, error: error.message };
  }

  transact(() => {
    if (!summary.error) {
      for (const row of enrollments) {
        let state = row.state;
        let lastPushedAt = row.lastPushedAt;
        if (row.state === 'pending_removal') {
          if (!failedIds.has(row.deviceUserId)) state = 'removed';
        } else if (allowedIds.has(row.id)) {
          if (pushedIds.has(row.deviceUserId)) {
            state = 'enrolled';
            lastPushedAt = at;
          } else if (!failedIds.has(row.deviceUserId)) {
            state = 'enrolled';
          }
        } else if (!failedIds.has(row.deviceUserId)) {
          // Not allowed in now (lapsed, unpaid in grace, branch not in plan):
          // off the device, back on at the first sync after that changes.
          state = 'pending_push';
        }
        if (state !== row.state || lastPushedAt !== row.lastPushedAt) {
          db.update(schema.deviceEnrollments)
            .set({ state, lastPushedAt, updatedAt: at })
            .where(and(eq(schema.deviceEnrollments.id, row.id), eq(schema.deviceEnrollments.tenantId, device.tenantId)))
            .run();
        }
      }
    }
    db.update(schema.devices)
      .set({ lastSync: summary, ...(summary.error ? {} : { lastSeenAt: at }), updatedAt: at })
      .where(and(eq(schema.devices.id, device.id), eq(schema.devices.tenantId, device.tenantId)))
      .run();
    audit(ctx, {
      action: summary.error ? 'device.sync_failed' : 'device.synced',
      entityType: 'device',
      entityId: device.id,
      entityLabel: device.name,
      branchId: device.branchId,
      reason: summary.error,
      after: { pushed: summary.pushed, removed: summary.removed, unchanged: summary.unchanged, failed: summary.failed, punches: punches.length },
    });
  });

  if (punches.length > 0) recordPunches(deviceContext(device, ctx.requestId, ctx.ip, 'device-sync'), device, punches);
  return summary;
}

/** "Sync now" from the console. */
export async function syncDeviceNow(ctx: RequestContext, deviceId: string): Promise<DeviceDetail> {
  const device = loadDevice(ctx, deviceId);
  if (device.state !== 'active') {
    throw new AppError('PRECONDITION_FAILED', 'Turn the device back on before syncing it.', { details: { code: 'DEVICE_DISABLED' } });
  }
  await syncDevice(ctx, device);
  return deviceDetail(ctx, deviceId);
}
