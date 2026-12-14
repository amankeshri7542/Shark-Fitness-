import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { channels, type AdmitGuestBody, type AdmitGuestResult, type BranchState, type GuestAllowance, type GuestRefusal, type GuestVisitView } from '@shark/contracts';
import { branchTrades, guestAllowance, guestPolicyOf, monthOf, phoneLast4 } from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchScope, requireBranch, type RequestContext } from '../lib/context.js';
import { emit } from '../lib/events.js';
import { AppError, notFound } from '../lib/errors.js';
import { id, normalizePhone } from '../lib/ids.js';
import { openWindow } from '../lib/policy.js';
import { iso, isoDate, localMinutes, now } from '../lib/time.js';
import { currentMembership, insideNow, judgeMember } from './access-decision.js';
import { loadMemberInScope } from './members.js';

/* ============================================================================
   Guest passes (S05, PRD-v3 §6). A guest comes in with a host member. How
   many guests a plan brings each month is the plan's
   `access.guestPassesPerMonth` (0 unless the owner sets it); the month is the
   visited branch's local month. Whether reception must record a waiver or an
   ID check is the gym's policy (`tenants.policy.guests`, both off).

   The guest's visit is a `check_ins` row with no member and method `guest`,
   so the room's count and the closing sweep include them.
   ========================================================================= */

function refuse(code: GuestRefusal, message: string, extra: Record<string, unknown> = {}): AppError {
  return new AppError('PRECONDITION_FAILED', message, { details: { code, ...extra } });
}

function loadBranch(ctx: RequestContext, branchId: string) {
  requireBranch(ctx, branchId);
  const branch = db
    .select()
    .from(schema.branches)
    .where(and(eq(schema.branches.id, branchId), eq(schema.branches.tenantId, ctx.tenantId)))
    .get();
  if (!branch) throw notFound('That branch');
  return branch;
}

function usedThisMonth(tenantId: string, hostMemberId: string, month: string): number {
  return (
    db
      .select({ n: sql<number>`count(*)` })
      .from(schema.guestVisits)
      .where(and(eq(schema.guestVisits.tenantId, tenantId), eq(schema.guestVisits.hostMemberId, hostMemberId), eq(schema.guestVisits.month, month)))
      .get()?.n ?? 0
  );
}

function allowanceFor(tenantId: string, hostMemberId: string, branchTimezone: string, atMs: number) {
  const membership = currentMembership(tenantId, hostMemberId);
  const perMonth = membership?.productSnapshot.access.guestPassesPerMonth ?? 0;
  const month = monthOf(isoDate(atMs, branchTimezone));
  const used = usedThisMonth(tenantId, hostMemberId, month);
  return { membership, month, used, allowed: Number.isInteger(perMonth) && perMonth > 0 ? perMonth : 0 };
}

/** What a host has left this month at a branch, before reception admits anyone. */
export function hostAllowance(ctx: RequestContext, hostMemberId: string, branchId: string): GuestAllowance {
  const branch = loadBranch(ctx, branchId);
  const host = loadMemberInScope(ctx, hostMemberId);
  const { month, used, allowed } = allowanceFor(ctx.tenantId, host.id, branch.timezone, now());
  return { month, used, allowed };
}

export function admitGuest(ctx: RequestContext, body: AdmitGuestBody): AdmitGuestResult {
  const branch = loadBranch(ctx, body.branchId);
  const host = loadMemberInScope(ctx, body.hostMemberId);
  const atMs = now();
  const tenant = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, ctx.tenantId)).get();
  const policy = guestPolicyOf(tenant?.policy as Record<string, unknown> | null | undefined);

  if (policy.waiverRequired && !body.waiverRecorded) {
    throw refuse('GUEST_WAIVER_REQUIRED', "This gym asks reception to record the guest's signed waiver first.");
  }
  if (policy.idCheckRequired && !body.idChecked) {
    throw refuse('GUEST_ID_CHECK_REQUIRED', "This gym asks reception to check the guest's ID first.");
  }

  // The host must be someone the door would let in here now: inside already,
  // or allowed by the same access rule (anti-passback aside: a host who has
  // just walked in is the usual case).
  const judgement = judgeMember({ tenantId: ctx.tenantId, member: host, branch, atMs, mode: 'host' });
  const hostInside = Boolean(judgement.openSession && judgement.openSession.branchId === branch.id);
  if (!hostInside && !judgement.outcome.granted) {
    throw refuse('GUEST_HOST_NOT_ELIGIBLE', 'The host member cannot come in here right now, so they cannot bring a guest.', {
      decision: judgement.outcome.decision,
    });
  }

  const hours = openWindow(branch, atMs);
  const minute = localMinutes(atMs, branch.timezone);
  if (!branchTrades(branch.state as BranchState) || hours.closed || minute < hours.openMinutes || minute >= hours.closeMinutes) {
    throw refuse('GUEST_BRANCH_CLOSED', 'The branch is not open right now.');
  }
  if (insideNow(ctx.tenantId, branch.id, atMs) >= branch.capacity) {
    throw refuse('GUEST_BRANCH_FULL', 'The branch is at capacity right now.');
  }

  return transact(() => {
    const { membership, month, used, allowed } = allowanceFor(ctx.tenantId, host.id, branch.timezone, atMs);
    const verdict = guestAllowance(allowed, used);
    if (!verdict.allowed) {
      throw refuse(
        verdict.code,
        verdict.code === 'GUEST_NOT_IN_PLAN' ? "The host's plan does not include guests." : 'The host has used all guest passes for this month.',
        { allowance: { month, used, allowed } },
      );
    }

    const checkInId = id('chk');
    db.insert(schema.checkIns)
      .values({
        id: checkInId,
        tenantId: ctx.tenantId,
        branchId: branch.id,
        memberId: null,
        method: 'guest',
        decision: 'granted',
        enteredAt: atMs,
        exitedAt: null,
        autoClosed: false,
        overrideById: null,
        overrideByName: null,
        overrideReason: null,
        visitNumber: null,
      })
      .run();

    const visitId = id('gst');
    const guestPhone = body.guestPhone ?? null;
    db.insert(schema.guestVisits)
      .values({
        id: visitId,
        tenantId: ctx.tenantId,
        branchId: branch.id,
        hostMemberId: host.id,
        hostMembershipId: membership?.id ?? null,
        sourceProductId: membership?.productId ?? null,
        guestName: body.guestName,
        guestPhone,
        guestPhoneNormalized: normalizePhone(guestPhone),
        visitOn: isoDate(atMs, branch.timezone),
        month,
        checkInId,
        waiverRecorded: Boolean(body.waiverRecorded),
        idChecked: Boolean(body.idChecked),
        staffId: ctx.staffId,
        staffName: ctx.name,
        createdAt: atMs,
      })
      .run();

    audit(ctx, {
      action: 'guest.admitted',
      entityType: 'member',
      entityId: host.id,
      entityLabel: host.memberNo,
      branchId: branch.id,
      after: {
        guestVisitId: visitId,
        checkInId,
        // The guest's name and number stay in the visit row, not the audit trail.
        guestPhoneLast4: phoneLast4(guestPhone),
        month,
        used: used + 1,
        allowed,
        waiverRecorded: Boolean(body.waiverRecorded),
        idChecked: Boolean(body.idChecked),
      },
    });

    emit({
      tenantId: ctx.tenantId,
      branchId: branch.id,
      channel: channels.branch(branch.id),
      topic: 'attendance.checked_in',
      payload: { memberId: null, memberNo: null, decision: 'granted', checkInId, source: 'guest' },
    });

    const visit = db.select().from(schema.guestVisits).where(eq(schema.guestVisits.id, visitId)).get()!;
    return {
      visit: visitView(visit, host),
      allowance: { month, used: used + 1, allowed },
    };
  });
}

function visitView(
  row: typeof schema.guestVisits.$inferSelect,
  host: { firstName: string; lastName: string; memberNo: string },
): GuestVisitView {
  return {
    id: row.id,
    branchId: row.branchId,
    hostMemberId: row.hostMemberId,
    hostName: `${host.firstName} ${host.lastName}`.trim(),
    hostMemberNo: host.memberNo,
    guestName: row.guestName,
    guestPhoneLast4: phoneLast4(row.guestPhone),
    visitOn: row.visitOn,
    checkInId: row.checkInId,
    waiverRecorded: row.waiverRecorded,
    idChecked: row.idChecked,
    staffName: row.staffName,
    createdAt: iso(row.createdAt),
  };
}

/** Guests admitted on one branch-local day (today by default), newest first. */
export function listGuestVisits(ctx: RequestContext, query: { branchId?: string; day?: string }): GuestVisitView[] {
  const scope = branchScope(ctx, query.branchId);
  if (scope.length === 0) return [];
  const branches = db
    .select({ id: schema.branches.id, timezone: schema.branches.timezone })
    .from(schema.branches)
    .where(and(eq(schema.branches.tenantId, ctx.tenantId), inArray(schema.branches.id, scope)))
    .all();
  const atMs = now();
  const rows = branches.flatMap((branch) =>
    db
      .select({ visit: schema.guestVisits, host: { firstName: schema.members.firstName, lastName: schema.members.lastName, memberNo: schema.members.memberNo } })
      .from(schema.guestVisits)
      .innerJoin(schema.members, eq(schema.members.id, schema.guestVisits.hostMemberId))
      .where(
        and(
          eq(schema.guestVisits.tenantId, ctx.tenantId),
          eq(schema.guestVisits.branchId, branch.id),
          eq(schema.guestVisits.visitOn, query.day ?? isoDate(atMs, branch.timezone)),
        ),
      )
      .orderBy(desc(schema.guestVisits.createdAt))
      .limit(200)
      .all(),
  );
  return rows.sort((a, b) => b.visit.createdAt - a.visit.createdAt).map((row) => visitView(row.visit, row.host));
}
