import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type {
  DeskModeSettings,
  DeskModeSettingsView,
  DeskOfflineSettings,
  DeskRoster,
  KioskSettings,
  OfflineCapture,
  OfflineCaptureProblem,
  OfflineSyncResult,
} from '@shark/contracts';
import {
  DESK_OFFLINE_POLICY_KEY,
  KIOSK_POLICY_KEY,
  OFFLINE_JUDGED_AT_CAPTURE,
  OFFLINE_JUDGED_AT_SYNC,
  checkCaptureTime,
  deskOfflineSettingsOf,
  kioskSettingsOf,
} from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchScope, requirePermission, type RequestContext } from '../lib/context.js';
import { AppError } from '../lib/errors.js';
import { now } from '../lib/time.js';
import { scanSignedPass, type ScanActor } from './access.js';
import { loadBranchInScope, manualCheckIn } from './attendance.js';
import { passStateFor } from './member-pass.js';
import { memberScopeCondition } from './members.js';

/* ============================================================================
   The desk's offline queue (S05, PRD-v3 §6).

   A desk that loses its connection keeps recording attempts. Each one comes
   back here with the time it was captured and is judged as of then, where the
   data allows (domain/desk-offline.ts lists what is judged at capture and what
   only at sync). The caller sends the desk's own id for the attempt as the
   Idempotency-Key, so a retried sync replays its first answer and never opens
   a second visit.

   The gym owner's choices (PRD-v3 §13) live in `tenants.policy`: whether the
   desk may say "come in" offline on the saved pass state, how old an attempt
   may be at sync, and the kiosk's two switches. All default to the safest
   behaviour.
   ========================================================================= */

function tenantPolicy(tenantId: string): Record<string, unknown> {
  const row = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get();
  return (row?.policy ?? {}) as Record<string, unknown>;
}

export function deskOfflineSettingsFor(tenantId: string): DeskOfflineSettings {
  return deskOfflineSettingsOf(tenantPolicy(tenantId));
}

export function kioskSettingsFor(tenantId: string): KioskSettings {
  return kioskSettingsOf(tenantPolicy(tenantId));
}

/** The desk reads these to behave offline; reception holds `attendance.view`. */
export function deskModeSettings(ctx: RequestContext): DeskModeSettingsView {
  requirePermission(ctx, 'attendance.view');
  const policy = tenantPolicy(ctx.tenantId);
  return {
    offline: deskOfflineSettingsOf(policy),
    kiosk: kioskSettingsOf(policy),
    source: {
      offline: policy[DESK_OFFLINE_POLICY_KEY] ? 'tenant' : 'default',
      kiosk: policy[KIOSK_POLICY_KEY] ? 'tenant' : 'default',
    },
  };
}

export function updateDeskModeSettings(ctx: RequestContext, input: DeskModeSettings): DeskModeSettingsView {
  requirePermission(ctx, 'settings.manage');
  const policy = tenantPolicy(ctx.tenantId);
  const before = { offline: deskOfflineSettingsOf(policy), kiosk: kioskSettingsOf(policy) };
  const next = {
    offline: { admitOnCachedPass: input.offline.admitOnCachedPass, maxCaptureAgeHours: input.offline.maxCaptureAgeHours },
    kiosk: { selfSearch: input.kiosk.selfSearch, showRefusalReason: input.kiosk.showRefusalReason },
  };
  transact(() => {
    db.update(schema.tenants)
      .set({
        policy: { ...policy, [DESK_OFFLINE_POLICY_KEY]: next.offline, [KIOSK_POLICY_KEY]: next.kiosk } as never,
        updatedAt: now(),
      })
      .where(eq(schema.tenants.id, ctx.tenantId))
      .run();
    audit(ctx, {
      action: 'tenant.desk_settings_updated',
      entityType: 'tenant',
      entityId: ctx.tenantId,
      entityLabel: 'Front desk offline and kiosk',
      before,
      after: next,
    });
  });
  return deskModeSettings(ctx);
}

/* — Sync ——————————————————————————————————————————————————————————————— */

const JUDGED_AT_CAPTURE = [...OFFLINE_JUDGED_AT_CAPTURE];
const JUDGED_AT_SYNC = [...OFFLINE_JUDGED_AT_SYNC];

/**
 * Judge one attempt the desk (or the kiosk) captured offline. Never throws for
 * a judgement: an attempt that cannot be judged (a capture time out of
 * bounds, a member already inside another branch at the time) comes back
 * `refused` with the problem, and is audited, so staff see "Synced: refused".
 * It still throws for a request that is not the caller's to make (a branch or
 * member outside their scope: 404; the access module not licensed: 403).
 */
export function syncOfflineCapture(
  ctx: RequestContext,
  capture: OfflineCapture,
  actor: ScanActor,
  method: { scan: 'qr' | 'kiosk'; checkIn: 'staff' | 'kiosk' } = { scan: 'qr', checkIn: 'staff' },
): OfflineSyncResult {
  const branch = loadBranchInScope(ctx, capture.branchId);
  const syncedAtMs = now();
  const capturedAtMs = Date.parse(capture.capturedAt);
  const base = {
    capturedAt: new Date(capturedAtMs).toISOString(),
    syncedAt: new Date(syncedAtMs).toISOString(),
    admittedOffline: capture.admittedOffline,
    judgedAtCapture: JUDGED_AT_CAPTURE,
    judgedAtSync: JUDGED_AT_SYNC,
  };

  const refuseUnjudged = (problem: OfflineCaptureProblem, memberId: string | null): OfflineSyncResult => {
    audit(ctx, {
      action: 'attendance.offline_refused',
      entityType: 'branch',
      entityId: branch.id,
      entityLabel: branch.name,
      branchId: branch.id,
      reason: problem,
      after: { kind: capture.kind, memberId, capturedAt: base.capturedAt, admittedOffline: capture.admittedOffline },
    });
    return { ...base, status: 'refused', decision: null, problem, checkInId: null, memberId, memberName: null, memberNo: null };
  };

  const settings = deskOfflineSettingsFor(ctx.tenantId);
  const bounds = checkCaptureTime({
    capturedAtMs,
    nowMs: syncedAtMs,
    timeZone: branch.timezone,
    maxCaptureAgeHours: settings.maxCaptureAgeHours,
  });
  if (!bounds.ok) return refuseUnjudged(bounds.reason, capture.kind === 'check_in' ? capture.memberId : null);

  const offline = { capturedAtMs, admittedOffline: capture.admittedOffline };

  if (capture.kind === 'scan') {
    const scan = scanSignedPass({ rawToken: capture.token, branchId: branch.id, staff: ctx, actor, deskMethod: method.scan, offline });
    return {
      ...base,
      status: scan.outcome === 'admitted' ? 'admitted' : scan.outcome === 'already_checked_in' ? 'already_checked_in' : 'refused',
      decision: scan.decision,
      problem: null,
      checkInId: scan.checkInId ?? scan.denialCheckInId,
      memberId: scan.memberId,
      memberName: scan.memberName,
      memberNo: scan.memberNo,
    };
  }

  try {
    const result = manualCheckIn(ctx, { memberId: capture.memberId, branchId: branch.id, method: method.checkIn }, { offline });
    return {
      ...base,
      status: result.replayed ? 'already_checked_in' : result.granted ? 'admitted' : 'refused',
      decision: result.decision,
      problem: null,
      checkInId: result.checkInId,
      memberId: result.member.id,
      memberName: result.member.name,
      memberNo: result.member.memberNo,
    };
  } catch (error) {
    // Inside another branch at the time of the capture: there is nothing to
    // record here without double-counting a room, so it is refused, not lost.
    if (error instanceof AppError && error.code === 'CONFLICT') return refuseUnjudged('already_inside_elsewhere', capture.memberId);
    throw error;
  }
}

/* — The desk's saved roster ———————————————————————————————————————————— */

/** One roster carries at most this many members; a larger gym is told it is cut. */
export const ROSTER_LIMIT = 5000;

/**
 * The members a desk may look up, with the pass state each had when the
 * roster was saved: offline search, and the cached-pass check the owner may
 * turn on. Names and member numbers only; no phone numbers leave the server.
 */
export function deskRoster(ctx: RequestContext, branchId: string): DeskRoster {
  requirePermission(ctx, 'attendance.checkin');
  const branch = loadBranchInScope(ctx, branchId);
  const scope = branchScope(ctx);
  const rows = db
    .select({
      id: schema.members.id,
      memberNo: schema.members.memberNo,
      firstName: schema.members.firstName,
      lastName: schema.members.lastName,
      initials: schema.members.initials,
      homeBranchId: schema.members.homeBranchId,
    })
    .from(schema.members)
    .where(
      and(
        eq(schema.members.tenantId, ctx.tenantId),
        isNull(schema.members.deletedAt),
        isNull(schema.members.mergedIntoId),
        memberScopeCondition({ tenantId: ctx.tenantId, branchIds: scope }),
        ctx.role === 'trainer' ? eq(schema.members.trainerId, ctx.staffId ?? '') : undefined,
      ),
    )
    .orderBy(schema.members.firstName, schema.members.lastName)
    .limit(ROSTER_LIMIT + 1)
    .all();

  const truncated = rows.length > ROSTER_LIMIT;
  const members = rows.slice(0, ROSTER_LIMIT);

  // The newest membership per member, as the member pass reads it.
  const latest = new Map<string, string>();
  for (let i = 0; i < members.length; i += 500) {
    const ids = members.slice(i, i + 500).map((m) => m.id);
    for (const row of db
      .select({ memberId: schema.memberships.memberId, state: schema.memberships.state })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.tenantId, ctx.tenantId), inArray(schema.memberships.memberId, ids)))
      .orderBy(desc(schema.memberships.createdAt))
      .all()) {
      if (!latest.has(row.memberId)) latest.set(row.memberId, row.state);
    }
  }

  return {
    branchId: branch.id,
    savedAt: new Date(now()).toISOString(),
    truncated,
    items: members.map((m) => ({
      memberId: m.id,
      memberNo: m.memberNo,
      name: `${m.firstName} ${m.lastName}`,
      initials: m.initials,
      homeBranchId: m.homeBranchId,
      passState: passStateFor(latest.get(m.id) ?? null),
    })),
  };
}
