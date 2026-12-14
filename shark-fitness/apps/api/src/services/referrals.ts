import { and, asc, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { MemberReferralCode, ReferralRow, ReferralsView } from '@shark/contracts';
import { SELF_REFERRAL_REASON, assessReferral, normalizeReferralCode, referralRewardConfigured } from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchTimeZone } from '../lib/branch-time.js';
import { branchScope, requirePermission, type RequestContext } from '../lib/context.js';
import { AppError, conflict, notFound } from '../lib/errors.js';
import { id, referralCode as makeReferralCode } from '../lib/ids.js';
import { MINUTE, addDays, isoDate, now } from '../lib/time.js';
import { grantCredits } from './credit-ledger.js';
import { referralPolicy, referralPolicyView } from './crm-settings.js';
import { loadMemberInScope } from './members.js';

/* ============================================================================
   Referrals (S06, PRD-v3 §7).

   A member's code is made on demand and kept. A lead that gives a code that
   belongs to a member of the gym, at the desk or on the website, becomes a
   `pending` referral; converting that lead makes it `converted`. A reward is
   the owner's rule (`tenants.policy.referrals`, off by default) and is issued
   only as credits on the member's existing credit ledger, once per referral,
   after a manager approves it (or, if the owner switched approval off, when
   the lead converts and nothing about the referral looks wrong). No money
   moves: nothing here pays anyone.
   ========================================================================= */

/** Upper bound on tries to find an unused code before giving up (collisions are rare: 9000 per name stem). */
const CODE_ATTEMPTS = 8;

/** Gives the member a referral code if they have none. Idempotent: a second call returns the same code. */
export function ensureMemberReferralCode(ctx: RequestContext, memberId: string): MemberReferralCode {
  requirePermission(ctx, 'lead.manage');
  const member = loadMemberInScope(ctx, memberId);
  if (member.mergedIntoId) throw notFound('That member');
  if (member.referralCode) return { memberId, code: member.referralCode, created: false };

  // A code the member already shared before S06 (on their oldest referral
  // row, which the member app shows) is tried first, so it keeps working.
  const shared = db
    .select({ code: schema.referrals.code })
    .from(schema.referrals)
    .where(and(eq(schema.referrals.tenantId, ctx.tenantId), eq(schema.referrals.memberId, memberId)))
    .orderBy(asc(schema.referrals.createdAt))
    .get();
  const sharedCode = normalizeReferralCode(shared?.code);

  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt += 1) {
    const candidate = attempt === 0 && sharedCode ? sharedCode : makeReferralCode(member.firstName);
    const taken = db
      .select({ id: schema.members.id })
      .from(schema.members)
      .where(and(eq(schema.members.tenantId, ctx.tenantId), eq(schema.members.referralCode, candidate)))
      .get();
    if (taken) continue;
    const written = transact(() => {
      // Conditional: two staff pressing at once give the member one code, not two.
      const result = db
        .update(schema.members)
        .set({ referralCode: candidate, updatedAt: now() })
        .where(and(eq(schema.members.id, memberId), eq(schema.members.tenantId, ctx.tenantId), isNull(schema.members.referralCode)))
        .run();
      if (result.changes === 1) {
        audit(ctx, {
          action: 'member.referral_code_created',
          entityType: 'member',
          entityId: memberId,
          entityLabel: `${member.firstName} ${member.lastName}`.trim(),
          branchId: member.homeBranchId,
          after: { referralCode: candidate },
        });
      }
      return result.changes === 1;
    });
    if (written) return { memberId, code: candidate, created: true };
    const current = db.select({ code: schema.members.referralCode }).from(schema.members).where(eq(schema.members.id, memberId)).get();
    if (current?.code) return { memberId, code: current.code, created: false };
  }
  throw conflict('Could not find a free referral code for this member. Try again.', { code: 'REFERRAL_CODE_UNAVAILABLE' });
}

interface LeadForReferral {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  phoneNormalized: string | null;
  emailNormalized: string | null;
}

/**
 * Records a referral for a lead that gave a code. Call inside the
 * transaction that writes the lead. Returns the referral id, or null when the
 * code belongs to no member of this gym (the code stays on the lead as typed)
 * or this person was already referred on this code.
 *
 * Self-referral (the lead shares a phone or email with the member whose code
 * it is) and same-device bursts on the website are recorded but held as
 * suspicious: a person decides, never the code.
 */
export function recordReferralForLead(
  ctx: RequestContext,
  input: { lead: LeadForReferral; code: string | null | undefined; fingerprint: string | null; atMs: number },
): string | null {
  const code = normalizeReferralCode(input.code);
  if (!code) return null;
  const referrer = db
    .select()
    .from(schema.members)
    .where(
      and(
        eq(schema.members.tenantId, ctx.tenantId),
        eq(schema.members.referralCode, code),
        isNull(schema.members.deletedAt),
        isNull(schema.members.mergedIntoId),
      ),
    )
    .get();
  if (!referrer) return null;

  const already = db
    .select({ id: schema.referrals.id })
    .from(schema.referrals)
    .where(and(eq(schema.referrals.tenantId, ctx.tenantId), eq(schema.referrals.leadId, input.lead.id)))
    .get();
  if (already) return already.id;

  const contact = input.lead.email ?? input.lead.phone ?? null;
  const selfReferral =
    (input.lead.phoneNormalized !== null && input.lead.phoneNormalized === referrer.phoneNormalized) ||
    (input.lead.emailNormalized !== null && input.lead.emailNormalized === referrer.emailNormalized);

  const sameDevice = input.fingerprint
    ? db
        .select({ createdAt: schema.referrals.createdAt })
        .from(schema.referrals)
        .where(
          and(
            eq(schema.referrals.tenantId, ctx.tenantId),
            eq(schema.referrals.code, code),
            eq(schema.referrals.deviceFingerprint, input.fingerprint),
          ),
        )
        .all()
    : [];
  const nearest = sameDevice.reduce((min, row) => Math.min(min, Math.abs(input.atMs - row.createdAt) / MINUTE), Number.POSITIVE_INFINITY);
  const verdict = assessReferral({
    selfReferral,
    sameDeviceCount: sameDevice.length + 1,
    joinedWithinMinutes: Number.isFinite(nearest) ? Math.round(nearest) : 10_000,
  });

  // A friend the member invited by name before (a legacy `invited` row with
  // the same contact) is that invitation coming true, not a second referral.
  const invited = contact
    ? db
        .select()
        .from(schema.referrals)
        .where(and(eq(schema.referrals.tenantId, ctx.tenantId), eq(schema.referrals.code, code), eq(schema.referrals.inviteeContact, contact)))
        .get()
    : undefined;
  if (invited && invited.leadId) return null;

  let referralId: string;
  if (invited) {
    referralId = invited.id;
    db.update(schema.referrals)
      .set({
        state: 'pending',
        leadId: input.lead.id,
        inviteeName: invited.inviteeName ?? input.lead.name,
        deviceFingerprint: input.fingerprint,
        suspiciousReason: verdict.reason,
        updatedAt: input.atMs,
      })
      .where(eq(schema.referrals.id, invited.id))
      .run();
  } else {
    referralId = id('ref');
    db.insert(schema.referrals)
      .values({
        id: referralId,
        tenantId: ctx.tenantId,
        memberId: referrer.id,
        code,
        inviteeName: input.lead.name,
        inviteeContact: contact,
        state: 'pending',
        rewardMinor: 0,
        rewardPaidAt: null,
        expiresOn: null,
        deviceFingerprint: input.fingerprint,
        suspiciousReason: verdict.reason,
        createdAt: input.atMs,
        leadId: input.lead.id,
        updatedAt: input.atMs,
      })
      .run();
  }

  audit(ctx, {
    action: 'referral.recorded',
    entityType: 'referral',
    entityId: referralId,
    entityLabel: input.lead.name,
    branchId: referrer.homeBranchId,
    after: { leadId: input.lead.id, referrerMemberId: referrer.id, code, suspicious: verdict.suspicious, reason: verdict.reason },
  });
  return referralId;
}

/**
 * The lead behind a pending referral became a member: the referral is now
 * `converted`. Call inside the conversion's transaction. When the owner's
 * rule is on, configured and does not ask for approval, and nothing about the
 * referral looks wrong, the reward is issued here; otherwise it waits for a
 * manager on the Referrals screen.
 */
export function markReferralConverted(ctx: RequestContext, leadId: string, memberId: string, atMs: number): void {
  const referral = db
    .select()
    .from(schema.referrals)
    .where(and(eq(schema.referrals.tenantId, ctx.tenantId), eq(schema.referrals.leadId, leadId), eq(schema.referrals.state, 'pending')))
    .get();
  if (!referral) return;
  db.update(schema.referrals)
    .set({ state: 'converted', referredMemberId: memberId, updatedAt: atMs })
    .where(and(eq(schema.referrals.id, referral.id), eq(schema.referrals.state, 'pending')))
    .run();
  audit(ctx, {
    action: 'referral.converted',
    entityType: 'referral',
    entityId: referral.id,
    entityLabel: referral.inviteeName ?? '',
    before: { state: 'pending' },
    after: { state: 'converted', referredMemberId: memberId },
  });

  const policy = referralPolicy(ctx.tenantId);
  if (referralRewardConfigured(policy) && !policy.requiresApproval && !referral.suspiciousReason) {
    issueReward(ctx, { ...referral, state: 'converted', referredMemberId: memberId }, atMs, 'automatic');
  }
}

type ReferralRowDb = typeof schema.referrals.$inferSelect;

function refuse(status: 'conflict' | 'precondition', code: string, message: string): AppError {
  return new AppError(status === 'conflict' ? 'CONFLICT' : 'PRECONDITION_FAILED', message, { details: { code } });
}

/**
 * Issues the reward for a converted referral, once. Inside a transaction:
 * the state moves `converted` → `approved` with a conditional update, so two
 * approvals at once issue one grant, and the grant itself is keyed on the
 * referral (`grantCredits` is idempotent per ref).
 */
function issueReward(ctx: RequestContext, referral: ReferralRowDb, atMs: number, how: 'approved' | 'automatic'): boolean {
  const policy = referralPolicy(ctx.tenantId);
  if (!referralRewardConfigured(policy) || policy.rewardKind === null || policy.rewardUnits === null) return false;
  const moved = db
    .update(schema.referrals)
    .set({ state: 'approved', decidedById: ctx.userId, decidedAt: atMs, updatedAt: atMs })
    .where(and(eq(schema.referrals.id, referral.id), eq(schema.referrals.state, 'converted')))
    .run();
  if (moved.changes !== 1) return false;

  const referrer = db.select().from(schema.members).where(eq(schema.members.id, referral.memberId)).get()!;
  const tz = branchTimeZone(ctx.tenantId, referrer.homeBranchId);
  const expiresOn = policy.rewardValidDays ? addDays(isoDate(atMs, tz), policy.rewardValidDays) : null;
  const grant = grantCredits(
    ctx.tenantId,
    referral.memberId,
    policy.rewardKind,
    policy.rewardUnits,
    { reason: `Referral reward: ${referral.inviteeName ?? 'a friend'} joined`, refType: 'referral', refId: referral.id },
    expiresOn,
    atMs,
  );
  db.update(schema.referrals)
    .set({ rewardKind: policy.rewardKind, rewardUnits: policy.rewardUnits, rewardCreditId: grant.lotId, rewardPaidAt: atMs })
    .where(eq(schema.referrals.id, referral.id))
    .run();
  audit(ctx, {
    action: how === 'approved' ? 'referral.approved' : 'referral.rewarded_automatically',
    entityType: 'referral',
    entityId: referral.id,
    entityLabel: referral.inviteeName ?? '',
    branchId: referrer.homeBranchId,
    before: { state: 'converted' },
    after: { state: 'approved', rewardKind: policy.rewardKind, rewardUnits: policy.rewardUnits, expiresOn, creditId: grant.lotId },
  });
  return true;
}

/** A referral whose referrer is a member the caller can reach; anything else is "not found". */
function loadReferralInScope(ctx: RequestContext, referralId: string): ReferralRowDb {
  const referral = db
    .select()
    .from(schema.referrals)
    .where(and(eq(schema.referrals.id, referralId), eq(schema.referrals.tenantId, ctx.tenantId)))
    .get();
  if (!referral) throw notFound('That referral');
  loadMemberInScope(ctx, referral.memberId);
  return referral;
}

export function approveReferral(ctx: RequestContext, referralId: string): { referral: ReferralRow; alreadyApproved: boolean } {
  requirePermission(ctx, 'referral.approve');
  const referral = loadReferralInScope(ctx, referralId);
  if (referral.state === 'approved') return { referral: referralRow(referral.id), alreadyApproved: true };
  if (referral.state === 'rejected') throw refuse('conflict', 'REFERRAL_REJECTED', 'This referral was rejected. Nothing was issued.');
  if (referral.state !== 'converted') {
    throw refuse('conflict', 'REFERRAL_NOT_CONVERTED', 'The person referred has not become a member yet. A reward can be approved once they join.');
  }
  if (referral.suspiciousReason === SELF_REFERRAL_REASON) {
    throw refuse('conflict', 'REFERRAL_SELF', 'A member cannot be rewarded for referring themselves. Reject this referral instead.');
  }
  if (!referralRewardConfigured(referralPolicy(ctx.tenantId))) {
    throw refuse('precondition', 'REFERRAL_REWARD_NOT_CONFIGURED', 'The gym has not set a referral reward. The owner sets it in Referrals → Rules.');
  }
  const issued = transact(() => issueReward(ctx, referral, now(), 'approved'));
  return { referral: referralRow(referral.id), alreadyApproved: !issued };
}

export function rejectReferral(ctx: RequestContext, referralId: string, reason: string): ReferralRow {
  requirePermission(ctx, 'referral.approve');
  const referral = loadReferralInScope(ctx, referralId);
  if (referral.state === 'rejected') return referralRow(referral.id);
  if (referral.state === 'approved') {
    throw refuse('conflict', 'REFERRAL_ALREADY_REWARDED', 'The reward for this referral was already issued, so it cannot be rejected.');
  }
  const atMs = now();
  transact(() => {
    const moved = db
      .update(schema.referrals)
      .set({ state: 'rejected', rejectedReason: reason, decidedById: ctx.userId, decidedAt: atMs, updatedAt: atMs })
      .where(and(eq(schema.referrals.id, referral.id), ne(schema.referrals.state, 'approved'), ne(schema.referrals.state, 'rejected')))
      .run();
    if (moved.changes !== 1) throw refuse('conflict', 'REFERRAL_ALREADY_DECIDED', 'Someone decided this referral a moment ago. Reload to see it.');
    audit(ctx, {
      action: 'referral.rejected',
      entityType: 'referral',
      entityId: referral.id,
      entityLabel: referral.inviteeName ?? '',
      reason,
      before: { state: referral.state },
      after: { state: 'rejected' },
    });
  });
  return referralRow(referral.id);
}

/* — Reading ——————————————————————————————————————————————————————————— */

function toRows(rows: ReferralRowDb[]): ReferralRow[] {
  const memberIds = [...new Set(rows.map((r) => r.memberId))];
  const members = new Map(
    (memberIds.length
      ? db
          .select({ id: schema.members.id, memberNo: schema.members.memberNo, firstName: schema.members.firstName, lastName: schema.members.lastName })
          .from(schema.members)
          .where(inArray(schema.members.id, memberIds))
          .all()
      : []
    ).map((m) => [m.id, m]),
  );
  const deciderIds = [...new Set(rows.map((r) => r.decidedById).filter((x): x is string => Boolean(x)))];
  const deciders = new Map(
    (deciderIds.length
      ? db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, deciderIds)).all()
      : []
    ).map((u) => [u.id, u.name]),
  );
  return rows.map((r) => {
    const m = members.get(r.memberId);
    return {
      id: r.id,
      code: r.code,
      state: r.state,
      referrer: { memberId: r.memberId, memberNo: m?.memberNo ?? '', name: m ? `${m.firstName} ${m.lastName}`.trim() : '' },
      inviteeName: r.inviteeName,
      leadId: r.leadId,
      referredMemberId: r.referredMemberId,
      suspicious: r.suspiciousReason !== null,
      suspiciousReason: r.suspiciousReason,
      reward:
        r.rewardKind && r.rewardUnits && r.rewardPaidAt
          ? { kind: r.rewardKind as 'class' | 'pt', units: r.rewardUnits, issuedAt: new Date(r.rewardPaidAt).toISOString() }
          : null,
      decidedByName: r.decidedById ? (deciders.get(r.decidedById) ?? null) : null,
      decidedAt: r.decidedAt ? new Date(r.decidedAt).toISOString() : null,
      rejectedReason: r.rejectedReason,
      createdAt: new Date(r.createdAt).toISOString(),
    };
  });
}

function referralRow(referralId: string): ReferralRow {
  const row = db.select().from(schema.referrals).where(eq(schema.referrals.id, referralId)).get()!;
  return toRows([row])[0]!;
}

/**
 * Referrals whose referrer is a member of a branch in the caller's scope,
 * newest first. `state` narrows the list; `converted` is the queue of
 * rewards waiting for a decision.
 */
export function listReferrals(ctx: RequestContext, filters: { state?: string | null; branchId?: string | null } = {}): ReferralsView {
  requirePermission(ctx, 'lead.view');
  const scope = branchScope(ctx, filters.branchId ?? null);
  const rows = db
    .select({ referral: schema.referrals })
    .from(schema.referrals)
    .innerJoin(schema.members, eq(schema.members.id, schema.referrals.memberId))
    .where(
      and(
        eq(schema.referrals.tenantId, ctx.tenantId),
        inArray(schema.members.homeBranchId, scope),
        filters.state ? eq(schema.referrals.state, filters.state) : undefined,
      ),
    )
    .orderBy(desc(schema.referrals.createdAt))
    .limit(500)
    .all()
    .map((r) => r.referral);
  return {
    items: toRows(rows),
    policy: referralPolicyView(ctx),
    canApprove: ctx.permissions.includes('referral.approve'),
  };
}
