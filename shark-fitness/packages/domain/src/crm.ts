import type { LeadStage } from '@shark/contracts';
import { referralIsSuspicious } from './gamification.js';

/* ============================================================================
   CRM rules (S06, PRD-v3 §7): the lead pipeline, follow-up SLA, referral
   checks and the renewal desk's fixed windows.

   The pipeline moved here from apps/api (services/leads.ts) so the console's
   "Move to…" menu offers exactly the moves the server accepts.

   Every business number in this file is the gym owner's (PRD-v3 §13). The
   SLA per stage and the referral reward are stored in `tenants.policy`, and
   their defaults are "not set": the follow-up rule stays the one the product
   shipped with (an overdue next action, or a lead untouched for three days),
   and referrals pay nothing.
   ========================================================================= */

/* — Pipeline —————————————————————————————————————————————————————————— */

/**
 * Canonical lead pipeline (PRD "Lead state machine").
 *
 * `won` is deliberately unreachable from this table. A lead only becomes
 * `won` as a side effect of converting it or linking it to a member, which
 * names the member in the same transaction: a bare stage move must never be
 * able to produce a "won" lead with no member behind it.
 */
export const LEAD_STAGE_TRANSITIONS: Record<LeadStage, LeadStage[]> = {
  new: ['contacted', 'lost', 'disqualified'],
  contacted: ['qualified', 'nurture', 'lost', 'disqualified'],
  qualified: ['trial_booked', 'nurture', 'lost', 'disqualified'],
  trial_booked: ['trial_completed', 'nurture', 'lost', 'disqualified'],
  trial_completed: ['nurture', 'lost', 'disqualified'],
  nurture: ['contacted', 'qualified', 'trial_booked', 'lost', 'disqualified'],
  won: [],
  lost: ['reopened'],
  disqualified: ['reopened'],
  reopened: ['contacted', 'qualified', 'nurture'],
};

/** Stages a lead is still being worked in. */
export const OPEN_LEAD_STAGES = ['new', 'contacted', 'qualified', 'trial_booked', 'trial_completed', 'nurture', 'reopened'] as const satisfies readonly LeadStage[];
export type OpenLeadStage = (typeof OPEN_LEAD_STAGES)[number];

export const CLOSED_LEAD_STAGES = ['won', 'lost', 'disqualified'] as const satisfies readonly LeadStage[];

export function isOpenLeadStage(stage: string): stage is OpenLeadStage {
  return (OPEN_LEAD_STAGES as readonly string[]).includes(stage);
}

/** Moves that need a reason the timeline keeps. */
export const LEAD_REASON_REQUIRED: readonly LeadStage[] = ['lost', 'disqualified'];

export function leadMoveNeedsReason(to: LeadStage): boolean {
  return LEAD_REASON_REQUIRED.includes(to);
}

export function canTransitionLead(input: {
  from: LeadStage;
  to: LeadStage;
  reason?: string;
}): { ok: true } | { ok: false; message: string } {
  if (input.from === input.to) return { ok: false, message: 'Already in that stage.' };
  const allowed = LEAD_STAGE_TRANSITIONS[input.from] ?? [];
  if (!allowed.includes(input.to)) {
    return { ok: false, message: `A lead cannot move from ${input.from} to ${input.to} directly.` };
  }
  if (leadMoveNeedsReason(input.to) && !input.reason?.trim()) {
    return { ok: false, message: 'A reason is required to mark a lead lost or disqualified.' };
  }
  return { ok: true };
}

/** The stages a lead may be moved to by hand: every allowed move. */
export function leadMoveTargets(from: string): LeadStage[] {
  return LEAD_STAGE_TRANSITIONS[from as LeadStage] ?? [];
}

/* — Follow-up SLA ————————————————————————————————————————————————————— */

/**
 * The rule the product shipped with (PF-CRM-006): a lead with no next action
 * is overdue once it has gone three days untouched. Kept as the default while
 * the gym has set no hours for a stage.
 */
export const DEFAULT_LEAD_STALE_HOURS = 72;

/** Bounds on an hours value the owner may store (one hour to thirty days). */
export const LEAD_SLA_MIN_HOURS = 1;
export const LEAD_SLA_MAX_HOURS = 720;

/** Hours per open stage. A stage missing from the map keeps the default rule. */
export type LeadSlaHours = Partial<Record<OpenLeadStage, number>>;

export interface LeadSlaInput {
  stage: string;
  nextActionAt: number | null;
  lastTouchedAt: number | null;
  createdAt: number;
}

const HOUR_MS = 3_600_000;

/**
 * When a lead's follow-up falls due, or null for a closed lead.
 *
 * A next action somebody set is the promise that counts: it is due then,
 * whatever the stage's hours say. Without one, the lead is due its stage's
 * hours after it was last touched (or created), when the gym has set hours
 * for that stage; otherwise the shipped three days.
 */
export function leadSlaDueAt(lead: LeadSlaInput, slaHoursByStage: LeadSlaHours | null = null): number | null {
  if (!isOpenLeadStage(lead.stage)) return null;
  if (lead.nextActionAt !== null) return lead.nextActionAt;
  const hours = slaHoursByStage?.[lead.stage];
  const window = typeof hours === 'number' ? hours : DEFAULT_LEAD_STALE_HOURS;
  return (lead.lastTouchedAt ?? lead.createdAt) + window * HOUR_MS;
}

export function leadSlaBreached(lead: LeadSlaInput, nowMs: number, slaHoursByStage: LeadSlaHours | null = null): boolean {
  const due = leadSlaDueAt(lead, slaHoursByStage);
  if (due === null) return false;
  // A next action is overdue the moment it passes; the stale window is
  // breached only once it has been exceeded, as before S06.
  return lead.nextActionAt !== null ? due < nowMs : nowMs > due;
}

/**
 * Reads a stored `crm.slaHoursByStage`. Anything that is not a whole number of
 * hours inside the bounds, for an open stage, is dropped rather than trusted:
 * a damaged policy falls back to the shipped rule, never to "always overdue".
 */
export function slaHoursOf(raw: unknown): LeadSlaHours | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: LeadSlaHours = {};
  for (const stage of OPEN_LEAD_STAGES) {
    const value = (raw as Record<string, unknown>)[stage];
    if (Number.isInteger(value) && (value as number) >= LEAD_SLA_MIN_HOURS && (value as number) <= LEAD_SLA_MAX_HOURS) {
      out[stage] = value as number;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function validateSlaHours(
  input: Record<string, number | null> | null,
): { ok: true; hours: LeadSlaHours | null } | { ok: false; message: string } {
  if (input === null) return { ok: true, hours: null };
  const out: LeadSlaHours = {};
  for (const [stage, value] of Object.entries(input)) {
    if (!isOpenLeadStage(stage)) return { ok: false, message: `${stage.replace(/_/g, ' ')} is not an open stage.` };
    if (value === null) continue;
    if (!Number.isInteger(value) || value < LEAD_SLA_MIN_HOURS || value > LEAD_SLA_MAX_HOURS) {
      return { ok: false, message: `Hours for ${stage.replace(/_/g, ' ')} must be a whole number from ${LEAD_SLA_MIN_HOURS} to ${LEAD_SLA_MAX_HOURS}.` };
    }
    out[stage] = value;
  }
  return { ok: true, hours: Object.keys(out).length > 0 ? out : null };
}

/* — Referrals ——————————————————————————————————————————————————————————— */

/** What a referral reward is issued as: credits on the member's existing ledger. */
export const REFERRAL_REWARD_KINDS = ['class', 'pt'] as const;
export type ReferralRewardKind = (typeof REFERRAL_REWARD_KINDS)[number];

/**
 * The gym's referral rule. The owner's to set; the shipped value pays
 * nothing and, once switched on, still asks a manager to approve each reward.
 */
export interface ReferralPolicy {
  enabled: boolean;
  /** Credits issued to the referrer, on the credit ledger (class or PT sessions). */
  rewardKind: ReferralRewardKind | null;
  rewardUnits: number | null;
  /** Days the issued credits stay usable; null means they do not expire. */
  rewardValidDays: number | null;
  requiresApproval: boolean;
}

export const DEFAULT_REFERRAL_POLICY: ReferralPolicy = Object.freeze({
  enabled: false,
  rewardKind: null,
  rewardUnits: null,
  rewardValidDays: null,
  requiresApproval: true,
});

export const REFERRAL_REWARD_MAX_UNITS = 100;
export const REFERRAL_REWARD_MAX_VALID_DAYS = 730;

/** Reads a stored policy. Anything malformed falls back to the default: off. */
export function referralPolicyOf(raw: unknown): ReferralPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_REFERRAL_POLICY };
  const r = raw as Record<string, unknown>;
  const kind = (REFERRAL_REWARD_KINDS as readonly unknown[]).includes(r.rewardKind) ? (r.rewardKind as ReferralRewardKind) : null;
  const units = Number.isInteger(r.rewardUnits) && (r.rewardUnits as number) >= 1 && (r.rewardUnits as number) <= REFERRAL_REWARD_MAX_UNITS ? (r.rewardUnits as number) : null;
  const days =
    Number.isInteger(r.rewardValidDays) && (r.rewardValidDays as number) >= 1 && (r.rewardValidDays as number) <= REFERRAL_REWARD_MAX_VALID_DAYS
      ? (r.rewardValidDays as number)
      : null;
  return {
    enabled: r.enabled === true,
    rewardKind: kind,
    rewardUnits: units,
    rewardValidDays: days,
    // Only an explicit `false` turns approval off.
    requiresApproval: r.requiresApproval !== false,
  };
}

/** Whether a reward can be issued at all: switched on, with a kind and an amount. */
export function referralRewardConfigured(policy: ReferralPolicy): boolean {
  return policy.enabled && policy.rewardKind !== null && policy.rewardUnits !== null;
}

export function validateReferralPolicy(input: ReferralPolicy): { ok: true } | { ok: false; message: string } {
  if (input.rewardUnits !== null && (!Number.isInteger(input.rewardUnits) || input.rewardUnits < 1 || input.rewardUnits > REFERRAL_REWARD_MAX_UNITS)) {
    return { ok: false, message: `The reward must be a whole number of credits from 1 to ${REFERRAL_REWARD_MAX_UNITS}.` };
  }
  if (
    input.rewardValidDays !== null &&
    (!Number.isInteger(input.rewardValidDays) || input.rewardValidDays < 1 || input.rewardValidDays > REFERRAL_REWARD_MAX_VALID_DAYS)
  ) {
    return { ok: false, message: `Credits must stay valid for 1 to ${REFERRAL_REWARD_MAX_VALID_DAYS} days, or never expire.` };
  }
  if (input.enabled && (input.rewardKind === null || input.rewardUnits === null)) {
    return { ok: false, message: 'Choose what the reward is and how many credits before switching referrals on.' };
  }
  return { ok: true };
}

/** Referral codes are compared without case or spaces: "aman-1234 " is AMAN-1234. */
export function normalizeReferralCode(code: string | null | undefined): string | null {
  if (!code) return null;
  const value = code.trim().toUpperCase().replace(/\s+/g, '');
  return /^[A-Z0-9-]{3,24}$/.test(value) ? value : null;
}

export interface ReferralAssessmentInput {
  /** The person referred shares a phone or email with the member whose code it is. */
  selfReferral: boolean;
  /** Referrals on this code from the same browser or device, this one included. */
  sameDeviceCount: number;
  /** Minutes to the nearest other referral on this code from that device. */
  joinedWithinMinutes: number;
}

/**
 * Whether a referral should be held for a person to check. Self-referral is
 * checked first (a member cannot earn a reward for themselves); the rest is
 * the existing anti-fraud rule (`referralIsSuspicious`, PF-GAME-006).
 */
/** The reason recorded on a self-referral; a self-referral can never be rewarded. */
export const SELF_REFERRAL_REASON = 'The referred person has the same phone or email as the member';

export function assessReferral(input: ReferralAssessmentInput): { suspicious: boolean; reason: string | null } {
  if (input.selfReferral) return { suspicious: true, reason: SELF_REFERRAL_REASON };
  return referralIsSuspicious({
    sameDeviceCount: input.sameDeviceCount,
    joinedWithinMinutes: input.joinedWithinMinutes,
    sharedPaymentInstrument: false,
  });
}

/* — Renewal desk —————————————————————————————————————————————————————— */

/** The desk's fixed tabs: memberships ending within this many days. */
export const RENEWAL_WINDOWS = [7, 15, 30] as const;
export type RenewalWindow = (typeof RENEWAL_WINDOWS)[number];

/** Win-back: memberships that ended within this many days, with nothing active since. */
export const LAPSED_WINDOWS = [30, 60, 90] as const;
export type LapsedWindow = (typeof LAPSED_WINDOWS)[number];

export const RENEWAL_CONTACT_OUTCOMES = ['reached', 'no_answer', 'will_renew', 'declined', 'wrong_number'] as const;
export type RenewalContactOutcome = (typeof RENEWAL_CONTACT_OUTCOMES)[number];

/** Membership states that still give the member a term to renew. */
export const RENEWABLE_MEMBERSHIP_STATES = ['active', 'frozen', 'grace', 'cancel_scheduled'] as const;

/** States in which a member counts as still having a membership (nothing to win back). */
export const LIVE_MEMBERSHIP_STATES = ['active', 'frozen', 'grace', 'cancel_scheduled', 'pending_payment', 'suspended'] as const;
