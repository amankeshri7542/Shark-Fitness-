import { reconcileMembershipDates } from './membership-dates.js';
import { and, desc, eq, gt, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { channels, type BranchState } from '@shark/contracts';
import { DENIAL_COPY, branchTrades, decideAccess, occupancyLabel } from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { asSystem, withTenant } from '../db/tenant-scope.js';
import { openWindow, policyValue } from '../lib/policy.js';
import type { RequestContext } from '../lib/context.js';
import { audit } from '../lib/audit.js';
import { emit } from '../lib/events.js';
import { AppError, notFound } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { verifyPassToken } from '../lib/pass-token.js';
import { HOUR, localMinutes, now } from '../lib/time.js';
import { emitIntegrationEvent } from './integration-events.js';
import { assertLicensed } from './licences.js';
import { networkFacts, networkVisitsSummary } from './access-network.js';
import { recordSettlementEntry } from './settlement.js';

export interface ScanActor {
  requestId: string;
  name: string;
  ip: string;
  userAgent: string;
}

export interface ScanResult {
  granted: boolean;
  decision: string;
  /** `admitted`, `already_checked_in` (the same code scanned twice: no second
   *  visit is written) or `denied`. */
  outcome: 'admitted' | 'already_checked_in' | 'denied';
  checkInId: string | null;
  /** The recorded refusal, for the desk's override path (attendance.override). */
  denialCheckInId: string | null;
  overridable: boolean;
  memberId: string | null;
  memberNo: string | null;
  initials: string | null;
  at: string;
  visitNumber: number | null;
  memberName: string | null;
  firstName: string | null;
  branchName: string | null;
  occupancy: { inside: number; capacity: number; label: string } | null;
  message: string | null;
  resolution: { kind: string; amountMinor: number | null; invoiceId: string | null; message: string } | null;
  graceEndsOn: string | null;
  /** S04: why a grant was given (home, listed, all branches, a staff grant, a visit elsewhere). */
  basis: string | null;
  /** S04: the plan's visits elsewhere this period, when this scan used one or was refused for them. */
  networkVisits: { used: number; allowed: number; period: 'week' | 'month' } | null;
}

/**
 * The gym a door reader is configured for, by its slug, or null for the
 * development reader that serves every gym (`*`). An unknown slug is a
 * misconfigured reader and is refused like a wrong key.
 */
export function readerTenantId(tenantSlug: string): string | null {
  if (tenantSlug === '*') return null;
  const tenant = asSystem('door reader: resolve its gym by slug', () =>
    db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.slug, tenantSlug)).get(),
  );
  if (!tenant) throw new AppError('UNAUTHENTICATED', 'Reader authentication failed.');
  return tenant.id;
}

export function scanSignedPass(input: {
  rawToken: string;
  branchId: string;
  actor: ScanActor;
  /** The gym a door reader is installed in (null: a development reader for any gym). */
  allowedTenantId?: string | null;
  allowedTenantSlug?: string;
  allowedBranchSlugs?: string[];
  /** A member of staff scanning at the desk: the code must belong to their
   *  gym, and the audit names them rather than a reader. */
  staff?: RequestContext;
  /** How the visit is recorded at the desk: `qr` (reception) or `kiosk` (self-scan tablet). */
  deskMethod?: 'qr' | 'kiosk';
  /**
   * A scan the desk captured while offline (S05): it is judged as of
   * `capturedAtMs`, the pass's rotation window included, and the visit is
   * dated then. What cannot be known as of then (membership state, balance,
   * branch state, whether the code was used since) is read now.
   */
  offline?: OfflineContext;
}): ScanResult {
  const atMs = input.offline?.capturedAtMs ?? now();
  const verified = verifyPassToken(input.rawToken, Math.floor(atMs / 1000));
  const staff = input.staff;

  if (!verified.valid && verified.reason !== 'expired') {
    if (staff) auditEarlyDenial(staff, input.branchId, 'denied_token_invalid', null);
    return deniedToken('denied_token_invalid');
  }

  const { tenantId, memberId, window } = verified.payload;

  // A genuine code from another gym. Said plainly, without naming its owner or
  // recording a visit in either gym.
  if (staff && tenantId !== staff.tenantId) {
    auditEarlyDenial(staff, input.branchId, 'denied_wrong_tenant', null);
    return deniedToken('denied_wrong_tenant');
  }
  // A door reader of another gym: the same answer, before any lookup, so the
  // reply does not depend on which branch id the reader sent.
  if (input.allowedTenantId && tenantId !== input.allowedTenantId) return deniedToken('denied_wrong_tenant');

  // Access module (S03): a gym without it has no pass scanning. The door is
  // told so plainly rather than given a member-shaped denial, and no visit is
  // recorded. Scans fail closed: the door stays shut.
  assertLicensed(tenantId, 'access');

  // The signed pass names its gym. A door reader's request has no session, so
  // the decision runs in that gym's scope (ADR 0006); a desk scan is already
  // bound to the same gym by the check above.
  return withTenant(tenantId, () => decideScan(input, verified, tenantId, memberId, window, atMs), 'pass scan');
}

/** An attempt the desk recorded while it had no connection (S05). */
export interface OfflineContext {
  capturedAtMs: number;
  /** The desk told the member to come in at the time (the owner's setting). */
  admittedOffline: boolean;
}

/**
 * Visits open at `atMs`. For a live scan (`atMs` is now) this is the plain
 * "not tapped out" test; for an offline capture it is the room as it stood
 * then: entered before the capture and not yet left at it.
 */
export function openAt(atMs: number, offline: boolean) {
  return offline
    ? and(
        gt(schema.checkIns.enteredAt, atMs - 6 * HOUR),
        lte(schema.checkIns.enteredAt, atMs),
        or(isNull(schema.checkIns.exitedAt), gt(schema.checkIns.exitedAt, atMs)),
      )
    : and(isNull(schema.checkIns.exitedAt), gt(schema.checkIns.enteredAt, atMs - 6 * HOUR));
}

function decideScan(
  input: Parameters<typeof scanSignedPass>[0],
  verified: ReturnType<typeof verifyPassToken>,
  tenantId: string,
  memberId: string,
  window: number,
  atMs: number,
): ScanResult {
  const staff = input.staff;
  const offline = input.offline ?? null;
  const member = db
    .select()
    .from(schema.members)
    .where(and(eq(schema.members.id, memberId), eq(schema.members.tenantId, tenantId), isNull(schema.members.deletedAt)))
    .get();
  if (!member) {
    if (staff) auditEarlyDenial(staff, input.branchId, 'denied_token_invalid', null);
    return deniedToken('denied_token_invalid');
  }

  const branch = db
    .select()
    .from(schema.branches)
    .where(and(eq(schema.branches.id, input.branchId), eq(schema.branches.tenantId, tenantId)))
    .get();
  if (!branch) throw notFound('That branch');

  const tenant = db
    .select({ slug: schema.tenants.slug })
    .from(schema.tenants)
    .where(eq(schema.tenants.id, tenantId))
    .get();
  if (
    input.allowedTenantSlug &&
    input.allowedTenantSlug !== '*' &&
    input.allowedTenantSlug !== tenant?.slug
  ) {
    return deniedToken('denied_branch_not_permitted');
  }

  if (
    input.allowedBranchSlugs &&
    !input.allowedBranchSlugs.includes('*') &&
    !input.allowedBranchSlugs.includes(branch.slug)
  ) {
    return deniedToken('denied_branch_not_permitted');
  }

  const extraBranches = db
    .select({ branchId: schema.memberBranches.branchId })
    .from(schema.memberBranches)
    .where(eq(schema.memberBranches.memberId, memberId))
    .all()
    .map((row) => row.branchId);
  const permittedBranchIds = [...new Set([member.homeBranchId, ...extraBranches])];

  reconcileMembershipDates(memberId);
  const membership = db
    .select()
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.tenantId, tenantId),
        eq(schema.memberships.memberId, memberId),
        sql`${schema.memberships.state} != 'cancelled'`,
      ),
    )
    .orderBy(desc(schema.memberships.createdAt))
    .get();

  const outstanding = db
    .select({
      total: sql<number>`coalesce(sum(${schema.invoices.totalMinor} - ${schema.invoices.paidMinor}), 0)`,
      firstId: sql<string | null>`min(${schema.invoices.id})`,
    })
    .from(schema.invoices)
    .where(
      and(
        eq(schema.invoices.tenantId, tenantId),
        eq(schema.invoices.memberId, memberId),
        sql`${schema.invoices.voided} = 0 and ${schema.invoices.totalMinor} > ${schema.invoices.paidMinor}`,
      ),
    )
    .get();

  const openSession =
    db
      .select()
      .from(schema.checkIns)
      .where(
        and(
          eq(schema.checkIns.tenantId, tenantId),
          eq(schema.checkIns.memberId, memberId),
          eq(schema.checkIns.decision, 'granted'),
          openAt(atMs, Boolean(offline)),
        ),
      )
      .get() ??
    // Offline: a visit opened after the capture and still open now is the same
    // arrival recorded twice (the desk came back online and checked them in by
    // hand), never a second visit.
    (offline
      ? db
          .select()
          .from(schema.checkIns)
          .where(
            and(
              eq(schema.checkIns.tenantId, tenantId),
              eq(schema.checkIns.memberId, memberId),
              eq(schema.checkIns.branchId, input.branchId),
              eq(schema.checkIns.decision, 'granted'),
              gt(schema.checkIns.enteredAt, atMs),
              isNull(schema.checkIns.exitedAt),
            ),
          )
          .get()
      : undefined);

  const inside = db
    .select({ n: sql<number>`count(*)` })
    .from(schema.checkIns)
    .where(
      and(
        eq(schema.checkIns.tenantId, tenantId),
        eq(schema.checkIns.branchId, branch.id),
        eq(schema.checkIns.decision, 'granted'),
        openAt(atMs, Boolean(offline)),
      ),
    )
    .get()?.n ?? 0;

  const lastCheckIn = db
    .select({ enteredAt: schema.checkIns.enteredAt })
    .from(schema.checkIns)
    .where(
      and(
        eq(schema.checkIns.tenantId, tenantId),
        eq(schema.checkIns.memberId, memberId),
        eq(schema.checkIns.decision, 'granted'),
        offline ? lt(schema.checkIns.enteredAt, atMs) : undefined,
      ),
    )
    .orderBy(desc(schema.checkIns.enteredAt))
    .get();

  // Plan network rules and visit caps (S04): which branches the plan opens,
  // the visits elsewhere used this period and the visits this week.
  const network = networkFacts(tenantId, member, extraBranches, membership?.productSnapshot.access, atMs, offline ? { until: atMs } : {});

  // Branch-resolved, not tenant-wide. Door hardware differs by site, and the
  // settings screen lets a branch override both of these (PF-TEN-003).
  const hours = openWindow(branch, atMs);
  const graceAllowsEntry = policyValue(tenantId, branch.id, 'graceAllowsEntry', false);
  const antiPassbackSeconds = policyValue(tenantId, branch.id, 'antiPassbackSeconds', 90);

  const alreadyUsed = Boolean(
    db
      .select({ id: schema.usedAccessWindows.id })
      .from(schema.usedAccessWindows)
      .where(
        and(
          eq(schema.usedAccessWindows.tenantId, tenantId),
          eq(schema.usedAccessWindows.memberId, memberId),
          eq(schema.usedAccessWindows.window, window),
        ),
      )
      .get(),
  );

  // The same code scanned twice at the desk (a double tap, a slow screen, a
  // wedge scanner that fires twice): the first scan already admitted them on
  // this window, so say so and write nothing new (PRD 01 §6.2 "Double scan
  // creates one attendance event").
  // At the desk, a member already inside this branch is never admitted twice:
  // the same code scanned again (a double tap, a wedge scanner firing twice)
  // or a fresh one shown a minute later both read "Already checked in", and
  // nothing new is written (PRD 01 §6.2 "Double scan creates one attendance
  // event"). The code is not burnt, so it stays usable for a real entry later.
  // The door reader keeps its own rules (a burnt window reads as replayed).
  if (staff && verified.valid && openSession && openSession.branchId === branch.id) {
    audit(staff, {
      action: 'attendance.scan_duplicate',
      entityType: 'member',
      entityId: memberId,
      entityLabel: member.memberNo,
      reason: 'already_checked_in',
      branchId: branch.id,
      after: { checkInId: openSession.id, ...offlineAudit(offline) },
    });
    return {
      decision: 'granted',
      granted: true,
      outcome: 'already_checked_in',
      checkInId: openSession.id,
      denialCheckInId: null,
      overridable: false,
      memberId,
      memberNo: member.memberNo,
      initials: member.initials,
      at: new Date(openSession.enteredAt).toISOString(),
      visitNumber: openSession.visitNumber,
      memberName: `${member.firstName} ${member.lastName}`,
      firstName: member.firstName,
      branchName: branch.name,
      occupancy: { inside, capacity: branch.capacity, label: occupancyLabel(inside, branch.capacity) },
      message: 'Already checked in.',
      resolution: null,
      graceEndsOn: membership?.graceEndsOn ?? null,
      basis: null,
      networkVisits: null,
    };
  }

  let outcome = !verified.valid
    ? // Expired but genuine: the member is known, the code is not usable.
      { decision: 'denied_token_expired' as const, granted: false, overridable: true }
    : decideAccess({
        membershipState: (membership?.state ?? 'expired') as 'active',
        permittedBranchIds,
        branchId: branch.id,
        branchTrading: branchTrades(branch.state as BranchState),
        nowMinutes: localMinutes(atMs, branch.timezone),
        // The day's own hours where the branch sets them, the branch's typical
        // day otherwise, and a holiday closes the door outright (PF-TEN-002).
        opensMinutes: hours.openMinutes,
        closesMinutes: hours.closeMinutes,
        windowStartMin: membership?.productSnapshot.access.windowStartMin ?? null,
        windowEndMin: membership?.productSnapshot.access.windowEndMin ?? null,
        outstandingMinor: outstanding?.total ?? 0,
        graceAllowsEntry: Boolean(graceAllowsEntry),
        occupancy: inside,
        capacity: branch.capacity,
        tokenValid: true,
        tokenReplayed: alreadyUsed,
        secondsSinceLastCheckIn: lastCheckIn ? Math.round((atMs - lastCheckIn.enteredAt) / 1000) : null,
        antiPassbackSeconds: Number(antiPassbackSeconds),
        alreadyInside: Boolean(openSession),
        network: { member: network.member, rules: network.rules, visitsElsewhereUsed: network.visitsElsewhereUsed },
        weeklyVisits: network.weeklyVisits,
      });

  const checkInId = id('chk');
  let visitNumber: number | null = null;

  transact(() => {
    if (outcome.granted) {
      const burned = db
        .insert(schema.usedAccessWindows)
        .values({ id: id('uaw'), tenantId, memberId, window, usedAt: now() })
        .onConflictDoNothing()
        .run();

      if (burned.changes === 0) {
        outcome = { decision: 'denied_token_replayed', granted: false, overridable: false };
      } else {
        const visits = db
          .select({ n: sql<number>`count(*)` })
          .from(schema.checkIns)
          .where(
            and(
              eq(schema.checkIns.tenantId, tenantId),
              eq(schema.checkIns.memberId, memberId),
              eq(schema.checkIns.decision, 'granted'),
            ),
          )
          .get();
        visitNumber = (visits?.n ?? 0) + 1;
        // An offline visit synced later never moves "last visit" backwards.
        db.update(schema.members)
          .set({ lastVisitAt: atMs })
          .where(and(eq(schema.members.id, memberId), offline ? or(isNull(schema.members.lastVisitAt), lt(schema.members.lastVisitAt, atMs)) : undefined))
          .run();
      }
    }

    db.insert(schema.checkIns)
      .values({
        id: checkInId,
        tenantId,
        branchId: branch.id,
        memberId,
        method: staff ? (input.deskMethod ?? 'qr') : 'signed_qr',
        decision: outcome.decision,
        enteredAt: atMs,
        exitedAt: null,
        autoClosed: false,
        overrideById: null,
        overrideByName: null,
        overrideReason: null,
        visitNumber,
      })
      .run();

    if (outcome.granted) {
      recordSettlementEntry({
        tenantId,
        checkInId,
        memberId,
        homeBranchId: member.homeBranchId,
        branchId: branch.id,
        basis: 'basis' in outcome ? outcome.basis : null,
        enteredAt: atMs,
      });
    }
  });

  const auditCtx: RequestContext = staff ?? readerContext(input.actor, tenantId, branch.id);

  audit(auditCtx, {
    action: outcome.granted ? 'attendance.checked_in' : 'attendance.denied',
    entityType: 'member',
    entityId: memberId,
    entityLabel: member.memberNo,
    reason: outcome.granted ? null : outcome.decision,
    branchId: branch.id,
    after: {
      decision: outcome.decision,
      basis: outcome.granted && 'basis' in outcome ? (outcome.basis ?? null) : null,
      networkVisits: networkVisitsSummary(network, outcome),
      ...(staff ? { method: input.deskMethod ?? 'qr' } : {}),
      ...offlineAudit(offline),
    },
  });

  emit({
    tenantId,
    branchId: branch.id,
    channel: channels.branch(branch.id),
    topic: outcome.granted ? 'attendance.checked_in' : 'attendance.denied',
    payload: { memberId, memberNo: member.memberNo, decision: outcome.decision, checkInId, source: staff ? 'desk_scan' : 'door' },
  });
  if (outcome.granted) {
    emitIntegrationEvent({ tenantId, branchId: branch.id, type: 'attendance.checked_in', data: { checkInId, memberId, branchId: branch.id, method: staff ? 'desk_scan' : 'door' } });
    emit({
      tenantId,
      branchId: branch.id,
      channel: channels.member(memberId),
      topic: 'attendance.checked_in',
      payload: { checkInId, branchName: branch.name },
    });
  }

  const nowInside = outcome.granted ? inside + 1 : inside;
  return {
    decision: outcome.decision,
    granted: outcome.granted,
    outcome: outcome.granted ? 'admitted' : 'denied',
    checkInId: outcome.granted ? checkInId : null,
    denialCheckInId: outcome.granted ? null : checkInId,
    overridable: !outcome.granted && outcome.overridable,
    memberId,
    memberNo: member.memberNo,
    initials: member.initials,
    at: new Date(atMs).toISOString(),
    visitNumber,
    memberName: `${member.firstName} ${member.lastName}`,
    firstName: member.firstName,
    branchName: branch.name,
    occupancy: {
      inside: nowInside,
      capacity: branch.capacity,
      label: occupancyLabel(nowInside, branch.capacity),
    },
    message: outcome.granted ? null : DENIAL_COPY[outcome.decision as keyof typeof DENIAL_COPY],
    resolution:
      !outcome.granted &&
      (outcome.decision === 'denied_grace_outstanding' || outcome.decision === 'denied_membership_inactive')
        ? {
            kind: (outstanding?.total ?? 0) > 0 ? 'pay_outstanding' : 'contact_reception',
            amountMinor: outstanding?.total ?? null,
            invoiceId: outstanding?.firstId ?? null,
            message:
              (outstanding?.total ?? 0) > 0
                ? 'Settling the balance restores access immediately.'
                : 'Reception can sort this out in a minute.',
          }
        : null,
    graceEndsOn: membership?.graceEndsOn ?? null,
    basis: outcome.granted ? (('basis' in outcome ? outcome.basis : undefined) ?? null) : null,
    networkVisits: networkVisitsSummary(network, outcome),
  };
}

function deniedToken(decision: 'denied_token_invalid' | 'denied_branch_not_permitted' | 'denied_wrong_tenant'): ScanResult {
  return {
    granted: false,
    decision,
    outcome: 'denied',
    checkInId: null,
    denialCheckInId: null,
    overridable: false,
    memberId: null,
    memberNo: null,
    initials: null,
    at: new Date(now()).toISOString(),
    visitNumber: null,
    memberName: null,
    firstName: null,
    branchName: null,
    occupancy: null,
    message: DENIAL_COPY[decision],
    resolution: null,
    graceEndsOn: null,
    basis: null,
    networkVisits: null,
  };
}

function readerContext(actor: ScanActor, tenantId: string, branchId: string): RequestContext {
  return {
    requestId: actor.requestId,
    sessionId: `reader:${actor.name}`,
    authMethod: 'reader',
    tenantId,
    userId: `reader:${actor.name}`,
    memberId: null,
    staffId: null,
    role: 'reception',
    name: actor.name,
    branchIds: [branchId],
    activeBranchId: branchId,
    permissions: [],
    ip: actor.ip,
    userAgent: actor.userAgent,
    impersonatorId: null,
  };
}

/** What an offline capture adds to the audit: when it happened and what the desk said then. */
export function offlineAudit(offline: OfflineContext | null | undefined): Record<string, unknown> {
  return offline
    ? { offline: true, capturedAt: new Date(offline.capturedAtMs).toISOString(), admittedOffline: offline.admittedOffline }
    : {};
}

/** A refusal decided before any member is known (forged, unreadable or another
 *  gym's code) is still a decision at the desk, and is audited as one. */
function auditEarlyDenial(staff: RequestContext, branchId: string, decision: string, memberId: string | null): void {
  audit(staff, {
    action: 'attendance.denied',
    entityType: 'pass',
    entityId: memberId ?? 'unidentified',
    reason: decision,
    branchId,
  });
}
