import { z } from 'zod';
import { LeadStage } from '../enums.js';
import { Id, IsoDate, IsoDateTime } from './identity.js';

/* ============================================================================
   CRM (S06, PRD-v3 §7): lead sources, linking a lead to a member, the
   follow-up pool, the renewal desk, win-back and referrals.

   Every business number here is the gym owner's (PRD-v3 §13): hours per stage
   for the follow-up SLA, and what a referral earns. Both are stored in
   `tenants.policy` and default to "not set": the shipped follow-up rule, and
   referrals that pay nothing.
   ========================================================================= */

/**
 * Where a lead came from. `website` is the public site's forms (set by the
 * site, never typed by staff) and `win_back` a lead opened from the renewal
 * desk for a member whose membership ended. The pipeline filters by any of
 * them; staff capture a lead with one of `StaffLeadSource`.
 */
export const LeadSource = z.enum(['walk_in', 'web_form', 'website', 'referral', 'campaign', 'import', 'trial', 'api', 'call', 'win_back']);
export type LeadSource = z.infer<typeof LeadSource>;

export const StaffLeadSource = LeadSource.exclude(['website', 'win_back']);
export type StaffLeadSource = z.infer<typeof StaffLeadSource>;

/* — Linking a lead to an existing member ——————————————————————————————— */

export const LinkLeadMemberBody = z.object({ memberId: Id }).strict();
export type LinkLeadMemberBody = z.infer<typeof LinkLeadMemberBody>;

/** Where a member came from, on their profile: the lead that became them. */
export const MemberOrigin = z.object({
  leadId: Id,
  source: LeadSource.or(z.string()),
  campaign: z.string().nullable(),
  utm: z
    .object({
      source: z.string().nullable(),
      medium: z.string().nullable(),
      campaign: z.string().nullable(),
      term: z.string().nullable(),
      content: z.string().nullable(),
    })
    .nullable(),
  referralCode: z.string().nullable(),
  capturedAt: IsoDateTime,
  wonAt: IsoDateTime.nullable(),
});
export type MemberOrigin = z.infer<typeof MemberOrigin>;

/* — Follow-up pool and SLA ——————————————————————————————————————————————— */

export const AssignLeadBody = z.object({ ownerId: Id }).strict();
export type AssignLeadBody = z.infer<typeof AssignLeadBody>;

export const LeadPoolItem = z.object({
  id: Id,
  name: z.string(),
  stage: LeadStage,
  source: z.string(),
  campaign: z.string().nullable(),
  branchId: Id,
  branchName: z.string(),
  nextActionLabel: z.string().nullable(),
  createdAt: IsoDateTime,
  /** When the follow-up falls due under the gym's rule; null never happens for an open lead. */
  dueAt: IsoDateTime.nullable(),
  overdue: z.boolean(),
});
export type LeadPoolItem = z.infer<typeof LeadPoolItem>;

export const LeadPoolView = z.object({
  /** The server's clock when the list was read: countdowns are measured from it, not the browser's. */
  serverNow: IsoDateTime,
  items: z.array(LeadPoolItem),
  total: z.number().int(),
  /** Whether the caller may give a lead to someone else (`lead.assign`). */
  canAssign: z.boolean(),
});
export type LeadPoolView = z.infer<typeof LeadPoolView>;

/** Hours per open stage; null (or a stage left out) keeps the shipped rule. A closed list of stages, not a free-form map. */
const SlaHours = z.number().int().nullable();
export const LeadSlaHoursBody = z
  .object({
    slaHoursByStage: z
      .object({
        new: SlaHours,
        contacted: SlaHours,
        qualified: SlaHours,
        trial_booked: SlaHours,
        trial_completed: SlaHours,
        nurture: SlaHours,
        reopened: SlaHours,
      })
      .partial()
      .strict()
      .nullable(),
  })
  .strict();
export type LeadSlaHoursBody = z.infer<typeof LeadSlaHoursBody>;

export const LeadSlaPolicyView = z.object({
  slaHoursByStage: z.record(z.string(), z.number().int()).nullable(),
  /** `default` until the owner saves hours for at least one stage. */
  source: z.enum(['default', 'tenant']),
  defaultStaleHours: z.number().int(),
  minHours: z.number().int(),
  maxHours: z.number().int(),
  stages: z.array(LeadStage),
});
export type LeadSlaPolicyView = z.infer<typeof LeadSlaPolicyView>;

/* — Renewal desk ———————————————————————————————————————————————————————— */

export const RenewalWithin = z.enum(['7', '15', '30']);
export const LapsedDays = z.enum(['30', '60', '90']);

export const RenewalContactOutcome = z.enum(['reached', 'no_answer', 'will_renew', 'declined', 'wrong_number']);
export type RenewalContactOutcome = z.infer<typeof RenewalContactOutcome>;

export const RenewalContactBody = z
  .object({
    outcome: RenewalContactOutcome,
    note: z.string().trim().max(500).optional(),
    followUpAt: IsoDateTime.optional(),
  })
  .strict();
export type RenewalContactBody = z.infer<typeof RenewalContactBody>;

export const RenewalContactView = z.object({
  id: Id,
  outcome: RenewalContactOutcome,
  note: z.string().nullable(),
  followUpAt: IsoDateTime.nullable(),
  staffName: z.string(),
  at: IsoDateTime,
});
export type RenewalContactView = z.infer<typeof RenewalContactView>;

export const ChurnRiskView = z.object({
  score: z.number().int(),
  band: z.enum(['low', 'watch', 'high']),
  reasons: z.array(z.object({ code: z.string(), label: z.string(), points: z.number().int() })),
  recommendedAction: z.string(),
  suppressed: z.string().nullable(),
});
export type ChurnRiskView = z.infer<typeof ChurnRiskView>;

export const RenewalRow = z.object({
  memberId: Id,
  memberNo: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  branchId: Id,
  branchName: z.string(),
  membershipId: Id,
  planName: z.string(),
  state: z.string(),
  endsOn: IsoDate,
  daysLeft: z.number().int(),
  autoRenew: z.boolean(),
  /** Unpaid invoices; null when the caller may not see balances (`billing.view`). */
  duesMinor: z.number().int().nullable(),
  lastVisitAt: IsoDateTime.nullable(),
  risk: ChurnRiskView,
  lastContact: RenewalContactView.nullable(),
});
export type RenewalRow = z.infer<typeof RenewalRow>;

export const RenewalsView = z.object({
  within: z.number().int(),
  today: IsoDate,
  items: z.array(RenewalRow),
});
export type RenewalsView = z.infer<typeof RenewalsView>;

export const LapsedRow = z.object({
  memberId: Id,
  memberNo: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  branchId: Id,
  branchName: z.string(),
  membershipId: Id,
  planName: z.string(),
  endedOn: IsoDate,
  daysSince: z.number().int(),
  lastVisitAt: IsoDateTime.nullable(),
  /** The open win-back lead for this member, if one is being worked. */
  winBackLeadId: Id.nullable(),
  lastContact: RenewalContactView.nullable(),
});
export type LapsedRow = z.infer<typeof LapsedRow>;

export const LapsedView = z.object({
  days: z.number().int(),
  today: IsoDate,
  items: z.array(LapsedRow),
});
export type LapsedView = z.infer<typeof LapsedView>;

export const WinBackResult = z.object({
  leadId: Id,
  /** False when an open win-back lead for the member already existed and was returned. */
  created: z.boolean(),
});
export type WinBackResult = z.infer<typeof WinBackResult>;

/* — Referrals ——————————————————————————————————————————————————————————— */

export const ReferralRewardKind = z.enum(['class', 'pt']);
export type ReferralRewardKind = z.infer<typeof ReferralRewardKind>;

export const ReferralPolicyBody = z
  .object({
    enabled: z.boolean(),
    rewardKind: ReferralRewardKind.nullable(),
    rewardUnits: z.number().int().nullable(),
    rewardValidDays: z.number().int().nullable(),
    requiresApproval: z.boolean(),
  })
  .strict();
export type ReferralPolicyBody = z.infer<typeof ReferralPolicyBody>;

export const ReferralPolicyView = ReferralPolicyBody.extend({
  source: z.enum(['default', 'tenant']),
  /** True when switched on with a kind and an amount: only then can a reward be issued. */
  configured: z.boolean(),
});
export type ReferralPolicyView = z.infer<typeof ReferralPolicyView>;

/**
 * `invited` and `joined` are the rows the member app has always shown;
 * S06 adds `pending` (a lead used the code), `converted` (that lead became a
 * member), `approved` (the reward was issued) and `rejected`.
 */
export const ReferralState = z.enum(['invited', 'joined', 'pending', 'converted', 'approved', 'rejected']);
export type ReferralState = z.infer<typeof ReferralState>;

export const ReferralRow = z.object({
  id: Id,
  code: z.string(),
  state: ReferralState.or(z.string()),
  referrer: z.object({ memberId: Id, memberNo: z.string(), name: z.string() }),
  inviteeName: z.string().nullable(),
  leadId: Id.nullable(),
  referredMemberId: Id.nullable(),
  suspicious: z.boolean(),
  suspiciousReason: z.string().nullable(),
  reward: z
    .object({
      kind: ReferralRewardKind,
      units: z.number().int(),
      issuedAt: IsoDateTime,
    })
    .nullable(),
  decidedByName: z.string().nullable(),
  decidedAt: IsoDateTime.nullable(),
  rejectedReason: z.string().nullable(),
  createdAt: IsoDateTime,
});
export type ReferralRow = z.infer<typeof ReferralRow>;

export const ReferralsView = z.object({
  items: z.array(ReferralRow),
  policy: ReferralPolicyView,
  canApprove: z.boolean(),
});
export type ReferralsView = z.infer<typeof ReferralsView>;

export const RejectReferralBody = z.object({ reason: z.string().trim().min(3).max(300) }).strict();
export type RejectReferralBody = z.infer<typeof RejectReferralBody>;

export const MemberReferralCode = z.object({ memberId: Id, code: z.string(), created: z.boolean() });
export type MemberReferralCode = z.infer<typeof MemberReferralCode>;
