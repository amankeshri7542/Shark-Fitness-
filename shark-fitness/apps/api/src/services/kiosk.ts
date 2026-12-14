import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { and, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import type { KioskResult, KioskSearchResult, KioskSessionView, KioskUnlockResult, OfflineSyncResult } from '@shark/contracts';
import { DENIAL_COPY, can } from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { bindRequestTenant } from '../db/tenant-scope.js';
import { audit } from '../lib/audit.js';
import { requirePermission, type RequestContext } from '../lib/context.js';
import { runtimeConfig } from '../lib/config.js';
import { hashPassword, verifyPassword } from '../lib/crypto.js';
import { AppError, forbidden } from '../lib/errors.js';
import { normalizeEmail } from '../lib/ids.js';
import { requireFreshAuth } from '../lib/step-up.js';
import { HOUR, now } from '../lib/time.js';
import type { ScanResult } from './access.js';
import { loadBranchInScope, type DeskCheckInResult } from './attendance.js';
import { STAFF_SESSION_TTL, createSession, markActivity, resolveSessionById, revokeSession } from './auth.js';
import { deskOfflineSettingsFor, kioskSettingsFor } from './desk-offline.js';
import { isMfaEnrolled, verifyTotp } from './mfa.js';
import { memberScopeCondition } from './members.js';

/* ============================================================================
   Self-scan kiosk (S05, PRD-v3 §6).

   A manager or owner unlocks a tablet for one branch. That makes:

   - a dedicated, revocable session row in that person's name (labelled
     "Kiosk · <branch>" in their device list), whose cookie token is thrown
     away and never sent anywhere; and
   - a kiosk credential for the device: a signed note naming that session,
     the gym and the branch. Only the `/v1/kiosk` routes read it; it is not a
     session and every admin route refuses it.

   The person's own console session on the device is ended at the same time,
   so the tablet holds no staff session: leaving the kiosk needs a manager or
   owner to sign in again on it (`exitKiosk`). Revoking the kiosk's session
   from the device list, the person losing `attendance.kiosk` or the branch,
   the 12-hour staff session limit or the staff idle timeout each lock it.

   Why not a separate "device" role: a role is a person with a seat, a
   password and a permission row in every matrix, and every tablet would need
   an account someone has to look after. A kiosk is a narrow capability
   borrowed from the person who unlocked it, for one branch, for one session;
   that is what this models, and it is audited under their name.
   ========================================================================= */

export const KIOSK_HEADER = 'x-kiosk-token';
const KIOSK_LOCKED_MESSAGE = 'This kiosk is locked. Ask a manager to unlock it.';

interface KioskPayload {
  v: 1;
  /** The kiosk's session row. */
  sid: string;
  tid: string;
  bid: string;
  /** Epoch ms after which the credential is refused outright. */
  exp: number;
}

const signingKey = Buffer.from(
  hkdfSync('sha256', Buffer.from(runtimeConfig.passSecret, 'utf8'), Buffer.alloc(0), 'shark:kiosk-token', 32),
);

function signature(encoded: string): string {
  return createHmac('sha256', signingKey).update(encoded).digest('base64url');
}

export function signKioskToken(payload: KioskPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${encoded}.${signature(encoded)}`;
}

export function verifyKioskToken(raw: string | undefined, atMs = now()): KioskPayload | null {
  if (!raw || raw.length > 1024) return null;
  const [encoded, sig, extra] = raw.split('.');
  if (!encoded || !sig || extra !== undefined) return null;
  const expected = Buffer.from(signature(encoded));
  const supplied = Buffer.from(sig);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as KioskPayload;
    if (payload.v !== 1 || typeof payload.sid !== 'string' || typeof payload.tid !== 'string' || typeof payload.bid !== 'string') {
      return null;
    }
    if (typeof payload.exp !== 'number' || payload.exp < atMs) return null;
    return payload;
  } catch {
    return null;
  }
}

function locked(): AppError {
  return new AppError('UNAUTHENTICATED', KIOSK_LOCKED_MESSAGE, { details: { reason: 'kiosk_locked' } });
}

function sessionEnds(sessionId: string): number {
  const row = db
    .select({ createdAt: schema.sessions.createdAt, expiresAt: schema.sessions.expiresAt })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId))
    .get();
  return row ? Math.min(row.expiresAt, row.createdAt + STAFF_SESSION_TTL) : now();
}

/**
 * Unlock this device as a kiosk for one branch. Needs `attendance.kiosk`, a
 * password check within the last five minutes, and the person's own session
 * (not a support session). The caller ends its own session afterwards (the
 * route does, and drops the cookies) so the device keeps no staff session.
 */
export function unlockKiosk(ctx: RequestContext, branchId: string): KioskUnlockResult {
  requirePermission(ctx, 'attendance.kiosk');
  if (ctx.impersonatorId) throw forbidden('A kiosk cannot be unlocked during a support session.');
  const branch = loadBranchInScope(ctx, branchId);
  requireFreshAuth(ctx, 'attendance.kiosk_unlock');

  const created = createSession(ctx.userId, ctx.tenantId, ctx.ip, `Kiosk · ${branch.name}`, undefined, 'verified');
  const expiresAt = sessionEnds(created.sessionId);
  const kioskToken = signKioskToken({ v: 1, sid: created.sessionId, tid: ctx.tenantId, bid: branch.id, exp: expiresAt });

  transact(() => {
    revokeSession(ctx.sessionId);
    audit(ctx, {
      action: 'attendance.kiosk_unlocked',
      entityType: 'branch',
      entityId: branch.id,
      entityLabel: branch.name,
      branchId: branch.id,
      after: { kioskSessionId: created.sessionId, expiresAt: new Date(expiresAt).toISOString(), endedSessionId: ctx.sessionId },
    });
  });

  return {
    ...kioskView(ctx.tenantId, branch, ctx.name, expiresAt),
    kioskToken,
  };
}

function kioskView(
  tenantId: string,
  branch: { id: string; name: string; timezone: string },
  unlockedBy: string,
  expiresAtMs: number,
): KioskSessionView {
  return {
    branch: { id: branch.id, name: branch.name, timezone: branch.timezone },
    unlockedBy,
    expiresAt: new Date(expiresAtMs).toISOString(),
    settings: kioskSettingsFor(tenantId),
    offline: deskOfflineSettingsFor(tenantId),
  };
}

export interface KioskContext {
  ctx: RequestContext;
  branch: { id: string; name: string; timezone: string };
  unlockedBy: string;
  expiresAtMs: number;
}

/**
 * Resolve a kiosk credential to a narrow context: the unlocking person's
 * gym and identity (for the audit), one branch, and only `attendance.kiosk`.
 * Anything wrong answers the same "this kiosk is locked".
 */
export function resolveKiosk(raw: string | undefined, request: { requestId: string; ip: string; userAgent: string }): KioskContext {
  const payload = verifyKioskToken(raw);
  if (!payload) throw locked();
  bindRequestTenant(payload.tid);

  const session = resolveSessionById(payload.sid);
  if (!session || session.tenantId !== payload.tid || session.impersonatorId) throw locked();
  if (!can(session.role, 'attendance.kiosk') || !session.branchIds.includes(payload.bid)) throw locked();

  const branch = db
    .select({ id: schema.branches.id, name: schema.branches.name, timezone: schema.branches.timezone })
    .from(schema.branches)
    .where(and(eq(schema.branches.tenantId, payload.tid), eq(schema.branches.id, payload.bid)))
    .get();
  if (!branch) throw locked();

  markActivity(session.sessionId, session.lastActiveAt);

  const ctx: RequestContext = {
    ...session,
    requestId: request.requestId,
    authMethod: 'bearer',
    name: `Kiosk · ${branch.name} (unlocked by ${session.name})`,
    branchIds: [branch.id],
    activeBranchId: branch.id,
    permissions: ['attendance.kiosk'],
    ip: request.ip,
    userAgent: request.userAgent,
  };
  return { ctx, branch, unlockedBy: session.name, expiresAtMs: sessionEnds(session.sessionId) };
}

export function kioskSessionView(kiosk: KioskContext): KioskSessionView {
  return kioskView(kiosk.ctx.tenantId, kiosk.branch, kiosk.unlockedBy, kiosk.expiresAtMs);
}

/* — What the tablet shows ———————————————————————————————————————————— */

function refusal(tenantId: string, decision: string | null): KioskResult {
  const show = kioskSettingsFor(tenantId).showRefusalReason;
  const message = decision && decision in DENIAL_COPY ? DENIAL_COPY[decision as keyof typeof DENIAL_COPY] : null;
  return { outcome: 'refused', firstName: null, reason: show ? decision : null, message: show ? message : null };
}

export function kioskResultFromScan(tenantId: string, scan: ScanResult): KioskResult {
  if (scan.outcome === 'denied') return refusal(tenantId, scan.decision);
  return { outcome: scan.outcome, firstName: scan.firstName, reason: null, message: null };
}

export function kioskResultFromCheckIn(tenantId: string, result: DeskCheckInResult): KioskResult {
  if (!result.granted) return refusal(tenantId, result.decision);
  const firstName = result.member.name.split(' ')[0] ?? null;
  return { outcome: result.replayed ? 'already_checked_in' : 'admitted', firstName, reason: null, message: null };
}

export function kioskResultFromSync(tenantId: string, result: OfflineSyncResult): KioskResult {
  if (result.status === 'refused') return refusal(tenantId, result.problem ?? result.decision);
  return { outcome: result.status, firstName: result.memberName?.split(' ')[0] ?? null, reason: null, message: null };
}

/**
 * Self-search, when the owner has turned it on: members of this branch only,
 * five at most, each shown as a first name, a last initial and the end of the
 * member number, so a queue at the tablet does not read the gym's roster.
 */
export function kioskSearch(kiosk: KioskContext, q: string): KioskSearchResult {
  const { ctx, branch } = kiosk;
  const like = `%${q.toLowerCase()}%`;
  const rows = db
    .select({
      id: schema.members.id,
      memberNo: schema.members.memberNo,
      firstName: schema.members.firstName,
      lastName: schema.members.lastName,
    })
    .from(schema.members)
    .where(
      and(
        eq(schema.members.tenantId, ctx.tenantId),
        isNull(schema.members.deletedAt),
        isNull(schema.members.mergedIntoId),
        memberScopeCondition({ tenantId: ctx.tenantId, branchIds: [branch.id] }),
        sql`(lower(${schema.members.firstName} || ' ' || ${schema.members.lastName}) like ${like}
             or lower(${schema.members.memberNo}) like ${like})`,
      ),
    )
    .orderBy(schema.members.firstName)
    .limit(5)
    .all();

  const inside = new Set<string>();
  if (rows.length > 0) {
    for (const visit of db
      .select({ memberId: schema.checkIns.memberId })
      .from(schema.checkIns)
      .where(
        and(
          eq(schema.checkIns.tenantId, ctx.tenantId),
          inArray(
            schema.checkIns.memberId,
            rows.map((r) => r.id),
          ),
          eq(schema.checkIns.decision, 'granted'),
          isNull(schema.checkIns.exitedAt),
          gte(schema.checkIns.enteredAt, now() - 6 * HOUR),
        ),
      )
      .all()) {
      if (visit.memberId) inside.add(visit.memberId);
    }
  }

  return {
    items: rows.map((row) => ({
      memberId: row.id,
      label: `${row.firstName} ${row.lastName.slice(0, 1)}. · ••${row.memberNo.slice(-3)}`,
      insideNow: inside.has(row.id),
    })),
  };
}

/* — Leaving kiosk mode ——————————————————————————————————————————————— */

const DECOY_HASH = hashPassword('kiosk-exit-decoy-value');
const EXIT_REFUSED = 'Those details do not unlock this kiosk.';

/**
 * A manager or owner of this branch signs in on the tablet to end kiosk mode.
 * Their password (and authenticator code, when they have one) is checked; the
 * kiosk's session is revoked. It does not sign them in to the console: they
 * do that as usual afterwards.
 */
export function exitKiosk(kiosk: KioskContext, input: { email: string; password: string; code?: string | undefined }): { ok: true } {
  const { ctx, branch } = kiosk;
  const email = normalizeEmail(input.email);
  const user = email
    ? db
        .select()
        .from(schema.users)
        .where(and(eq(schema.users.tenantId, ctx.tenantId), eq(schema.users.email, email), isNull(schema.users.deletedAt)))
        .get()
    : undefined;

  const fail = (reason: string): never => {
    audit(ctx, {
      action: 'attendance.kiosk_exit_failed',
      entityType: 'branch',
      entityId: branch.id,
      entityLabel: branch.name,
      branchId: branch.id,
      reason,
    });
    throw new AppError('UNAUTHENTICATED', EXIT_REFUSED);
  };

  const passwordOk = verifyPassword(input.password, user?.passwordHash ?? DECOY_HASH);
  if (!user || !user.passwordHash || !passwordOk) return fail('Wrong email or password');
  if (user.accountState !== 'active') return fail('Account not active');
  if (!can(user.role as Parameters<typeof can>[0], 'attendance.kiosk')) return fail('No kiosk permission');
  if (!staffBranchIds(ctx.tenantId, user.id).includes(branch.id)) return fail('No access to this branch');

  if (isMfaEnrolled(user.id)) {
    if (!input.code) return fail('Authenticator code missing');
    try {
      verifyTotp(ctx, user, input.code);
    } catch (error) {
      audit(ctx, {
        action: 'attendance.kiosk_exit_failed',
        entityType: 'branch',
        entityId: branch.id,
        entityLabel: branch.name,
        branchId: branch.id,
        reason: 'Wrong authenticator code',
      });
      throw error instanceof AppError && error.code === 'VALIDATION_FAILED' ? new AppError('UNAUTHENTICATED', EXIT_REFUSED) : error;
    }
  }

  transact(() => {
    revokeSession(ctx.sessionId);
    audit(ctx, {
      action: 'attendance.kiosk_locked',
      entityType: 'branch',
      entityId: branch.id,
      entityLabel: branch.name,
      branchId: branch.id,
      after: { kioskSessionId: ctx.sessionId, endedBy: user.name },
    });
  });
  return { ok: true };
}

/** The branches a member of staff may work in: their staff row, or every branch for an owner. */
function staffBranchIds(tenantId: string, userId: string): string[] {
  const staff = db
    .select({ branchIds: schema.staff.branchIds })
    .from(schema.staff)
    .where(and(eq(schema.staff.tenantId, tenantId), eq(schema.staff.userId, userId)))
    .get();
  if (staff) return staff.branchIds;
  return db
    .select({ id: schema.branches.id })
    .from(schema.branches)
    .where(eq(schema.branches.tenantId, tenantId))
    .all()
    .map((b) => b.id);
}
