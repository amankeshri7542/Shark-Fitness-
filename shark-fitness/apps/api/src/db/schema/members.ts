import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { AccessRules, CancellationPolicy, FamilyRules, FreezeRules, PlanChangeRules, Product, TransferRules } from '@shark/contracts';

export const members = sqliteTable(
  'members',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id'),
    homeBranchId: text('home_branch_id').notNull(),
    memberNo: text('member_no').notNull(),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull(),
    initials: text('initials').notNull(),
    email: text('email'),
    phone: text('phone'),
    /** Normalised for dedup: digits only, last 10. */
    phoneNormalized: text('phone_normalized'),
    emailNormalized: text('email_normalized'),
    dob: text('dob'),
    /** S11: staff marked this member as under 18 when no date of birth is on file.
     *  A date of birth, when present, decides instead (@shark/domain isChild). */
    minorFlag: integer('minor_flag', { mode: 'boolean' }).notNull().default(false),
    gender: text('gender'),
    addressLine: text('address_line'),
    emergencyContact: text('emergency_contact', { mode: 'json' })
      .$type<{ name: string; phone: string; relationship: string } | null>(),
    lifecycle: text('lifecycle').notNull().default('active'),
    tags: text('tags', { mode: 'json' }).$type<string[]>().notNull(),
    trainerId: text('trainer_id'),
    guardianId: text('guardian_id'),
    corporateSponsorId: text('corporate_sponsor_id'),
    /** Visible to the member. */
    memberNotes: text('member_notes'),
    /** Staff only. Never serialised into a member-scoped response (PF-MEM-006). */
    staffNotes: text('staff_notes'),
    riskScore: integer('risk_score'),
    riskReasons: text('risk_reasons', { mode: 'json' })
      .$type<Array<{ code: string; label: string; points: number }>>(),
    joinedOn: text('joined_on').notNull(),
    lastVisitAt: integer('last_visit_at'),
    /** Set when a merge folded this record into another. */
    mergedIntoId: text('merged_into_id'),
    /**
     * The lead this person was before they joined (S06): set when a lead is
     * converted into this member or linked to them as a duplicate, never
     * overwritten. A win-back lead for an existing member does not set it.
     */
    sourceLeadId: text('source_lead_id'),
    /**
     * The member's own referral code (S06), made on demand and kept for good.
     * Unique within the gym; compared upper case without spaces.
     */
    referralCode: text('referral_code'),
    /**
     * The record's id in the software it came from (S09 import or sync), and
     * which software: unique per gym and source, so a re-import or a sync
     * updates this row instead of making a second one. Null for records made here.
     */
    externalSource: text('external_source'),
    externalId: text('external_id'),
    version: integer('version').notNull().default(1),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (t) => ({
    byTenant: index('members_tenant_idx').on(t.tenantId, t.lifecycle),
    byBranch: index('members_branch_idx').on(t.tenantId, t.homeBranchId),
    byPhone: index('members_phone_idx').on(t.tenantId, t.phoneNormalized),
    byEmail: index('members_email_idx').on(t.tenantId, t.emailNormalized),
    memberNoUq: uniqueIndex('members_no_uq').on(t.tenantId, t.memberNo),
    byTrainer: index('members_trainer_idx').on(t.trainerId),
    referralCodeUq: uniqueIndex('members_referral_code_uq').on(t.tenantId, t.referralCode),
    bySourceLead: index('members_source_lead_idx').on(t.tenantId, t.sourceLeadId),
    externalUq: uniqueIndex('members_external_uq').on(t.tenantId, t.externalSource, t.externalId),
    /** Retention cohorts by join month (S10 analytics). */
    byJoined: index('members_joined_idx').on(t.tenantId, t.joinedOn),
  }),
);

/** Branches a member may enter beyond their home branch. */
export const memberBranches = sqliteTable(
  'member_branches',
  {
    memberId: text('member_id').notNull(),
    branchId: text('branch_id').notNull(),
    tenantId: text('tenant_id').notNull(),
  },
  (t) => ({ uq: uniqueIndex('member_branches_uq').on(t.memberId, t.branchId) }),
);

export const products = sqliteTable(
  'products',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    version: integer('version').notNull().default(1),
    priceMinor: integer('price_minor').notNull(),
    currency: text('currency').notNull().default('INR'),
    taxRateBp: integer('tax_rate_bp').notNull().default(1800),
    cadence: text('cadence').notNull(),
    durationDays: integer('duration_days'),
    credits: integer('credits'),
    creditsExpireDays: integer('credits_expire_days'),
    access: text('access', { mode: 'json' }).$type<AccessRules>().notNull(),
    freeze: text('freeze', { mode: 'json' }).$type<FreezeRules>().notNull(),
    cancellation: text('cancellation', { mode: 'json' }).$type<CancellationPolicy>().notNull(),
    /** Branch and person transfer terms (S04). The default allows nothing:
     *  every number here is the owner's decision (PRD-v3 §13). */
    transfer: text('transfer', { mode: 'json' })
      .$type<TransferRules>()
      .notNull()
      .default({ branch: { allowed: false, maxPerTerm: 0, minGapDays: 0, feeMinor: 0 }, person: { allowed: false, feeMinor: 0 } }),
    /** Mid-term plan changes (S04). Read from the plan being left. */
    planChange: text('plan_change', { mode: 'json' })
      .$type<PlanChangeRules>()
      .notNull()
      .default({ upgradeAllowed: false, downgradeAllowed: false }),
    /** Family and couple plans (S04 round 2): people one membership covers,
     *  the payer included. The default covers the payer alone (PRD-v3 §13). */
    family: text('family', { mode: 'json' })
      .$type<FamilyRules>()
      .notNull()
      .default({ allowed: false, maxMembers: 1 }),
    eligibility: text('eligibility', { mode: 'json' })
      .$type<{ minAge: number | null; maxAge: number | null; corporateOnly: boolean; requiresApproval: boolean }>()
      .notNull(),
    branchIds: text('branch_ids', { mode: 'json' }).$type<string[]>().notNull(),
    /** S07: a PT pack (`pt_credits`) bound to one trainer; null is any trainer. */
    trainerId: text('trainer_id'),
    status: text('status').notNull().default('active'),
    /**
     * Listed on the public website (`GET /v1/public/:tenant/site`). Opt-in:
     * a new or migrated product stays off the website until an owner ticks
     * "Show on website", so an internal or corporate plan is never published
     * by accident. Only `active` products are ever shown, whatever this says.
     */
    isPublic: integer('is_public', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ byTenant: index('products_tenant_idx').on(t.tenantId, t.status) }),
);

export const memberships = sqliteTable(
  'memberships',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    memberId: text('member_id').notNull(),
    productId: text('product_id').notNull(),
    productName: text('product_name').notNull(),
    /** The purchased terms, frozen. Never rewritten when the catalogue moves. */
    productSnapshot: text('product_snapshot', { mode: 'json' }).$type<Product>().notNull(),
    state: text('state').notNull().default('draft'),
    startedOn: text('started_on').notNull(),
    endsOn: text('ends_on'),
    autoRenew: integer('auto_renew', { mode: 'boolean' }).notNull().default(true),
    priceMinor: integer('price_minor').notNull(),
    currency: text('currency').notNull().default('INR'),
    freezeDaysUsed: integer('freeze_days_used').notNull().default(0),
    freezeStartedOn: text('freeze_started_on'),
    freezeEndsOn: text('freeze_ends_on'),
    graceEndsOn: text('grace_ends_on'),
    cancelEffectiveOn: text('cancel_effective_on'),
    previousMembershipId: text('previous_membership_id'),
    /**
     * Family plans (S04 round 2): set on a dependent's linked membership, the
     * payer's membership it shares dates with. Its state and dates are copied
     * from that primary (services/family-plans.ts) and never derived on their own.
     */
    primaryMembershipId: text('primary_membership_id'),
    /**
     * The record's id in the software it came from (S09 import or sync), and
     * which software: unique per gym and source, so a re-import or a sync
     * updates this row instead of making a second one. Null for records made here.
     */
    externalSource: text('external_source'),
    externalId: text('external_id'),
    version: integer('version').notNull().default(1),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    byMember: index('memberships_member_idx').on(t.memberId, t.state),
    byTenantState: index('memberships_tenant_state_idx').on(t.tenantId, t.state, t.endsOn),
    byPrimary: index('memberships_primary_idx').on(t.tenantId, t.primaryMembershipId),
    externalUq: uniqueIndex('memberships_external_uq').on(t.tenantId, t.externalSource, t.externalId),
    /** Terms sold in a period (S10 analytics). */
    byCreated: index('memberships_tenant_created_idx').on(t.tenantId, t.createdAt),
    /** Members' terms by member, covering what churn, coverage and first-sale checks read (S10 analytics). */
    byTenantMember: index('memberships_tenant_member_idx').on(t.tenantId, t.memberId, t.state, t.startedOn, t.endsOn, t.cancelEffectiveOn, t.createdAt, t.id),
  }),
);

export const membershipEvents = sqliteTable(
  'membership_events',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    membershipId: text('membership_id').notNull(),
    fromState: text('from_state').notNull(),
    toState: text('to_state').notNull(),
    reason: text('reason').notNull(),
    actorId: text('actor_id'),
    actorName: text('actor_name').notNull(),
    source: text('source').notNull(),
    effectiveAt: integer('effective_at').notNull(),
  },
  (t) => ({
    byMembership: index('membership_events_idx').on(t.membershipId, t.effectiveAt),
    /** Terms that ended in a period, sales by person (S10 analytics). */
    byState: index('membership_events_state_idx').on(t.tenantId, t.toState, t.effectiveAt),
  }),
);

/**
 * The pause-days wallet (S04). One row per pause, scheduled or immediate.
 * While a pause runs, the membership is `frozen` and carries the same dates in
 * `freeze_started_on`/`freeze_ends_on`, which date reconciliation reads; this
 * row keeps what the wallet and the audit trail need: the chosen day, the days
 * planned and used, the extension granted and any override.
 */
export const membershipPauses = sqliteTable(
  'membership_pauses',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    membershipId: text('membership_id').notNull(),
    memberId: text('member_id').notNull(),
    /** scheduled | active | completed | resumed_early | cancelled */
    state: text('state').notNull(),
    /** The chosen day: access continues through it (end-of-day start). */
    startOn: text('start_on').notNull(),
    /** First day without access. */
    pausedFrom: text('paused_from').notNull(),
    /** First day with access again, as planned. */
    resumesOn: text('resumes_on').notNull(),
    days: integer('days').notNull(),
    /** Set when the pause ends: the days actually taken. */
    daysUsed: integer('days_used'),
    /** Days added to the membership's end date when it started. */
    extendedDays: integer('extended_days').notNull().default(0),
    /** The instant the pause takes effect: local midnight after `start_on`. */
    effectiveAt: integer('effective_at').notNull(),
    override: integer('override', { mode: 'boolean' }).notNull().default(false),
    overrideReason: text('override_reason'),
    reason: text('reason'),
    /** staff | member | system */
    source: text('source').notNull(),
    actorId: text('actor_id'),
    actorName: text('actor_name').notNull(),
    startedAt: integer('started_at'),
    endedAt: integer('ended_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    byMembership: index('membership_pauses_membership_idx').on(t.tenantId, t.membershipId, t.state),
    byDue: index('membership_pauses_due_idx').on(t.tenantId, t.state, t.effectiveAt),
  }),
);

/**
 * The record of a membership moving (S04): to another branch, to another
 * person, or to another plan. Counts branch transfers per term and holds the
 * money each change raised.
 */
export const membershipChanges = sqliteTable(
  'membership_changes',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    /** branch_transfer | person_transfer | plan_change */
    kind: text('kind').notNull(),
    membershipId: text('membership_id').notNull(),
    memberId: text('member_id').notNull(),
    fromBranchId: text('from_branch_id'),
    toBranchId: text('to_branch_id'),
    fromProductId: text('from_product_id'),
    toProductId: text('to_product_id'),
    /** Person transfer: who received the membership, and the term they got. */
    toMemberId: text('to_member_id'),
    newMembershipId: text('new_membership_id'),
    invoiceId: text('invoice_id'),
    creditNoteId: text('credit_note_id'),
    chargeMinor: integer('charge_minor').notNull().default(0),
    creditMinor: integer('credit_minor').notNull().default(0),
    feeMinor: integer('fee_minor').notNull().default(0),
    daysRemaining: integer('days_remaining').notNull().default(0),
    /** Branch-local day the change took effect. */
    effectiveOn: text('effective_on').notNull(),
    reason: text('reason').notNull(),
    /** staff | member */
    source: text('source').notNull(),
    actorId: text('actor_id'),
    actorName: text('actor_name').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    byMembership: index('membership_changes_membership_idx').on(t.tenantId, t.membershipId, t.kind, t.effectiveOn),
    byMember: index('membership_changes_member_idx').on(t.tenantId, t.memberId),
  }),
);

/** Entitlements are tracked apart from payments so a failed or refunded
 *  payment can be resolved deterministically (PF-CAT-005). */
export const credits = sqliteTable(
  'credits',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    memberId: text('member_id').notNull(),
    kind: text('kind').notNull(),
    delta: integer('delta').notNull(),
    reason: text('reason').notNull(),
    refType: text('ref_type'),
    refId: text('ref_id'),
    expiresOn: text('expires_on'),
    createdAt: integer('created_at').notNull(),
    /** The grant (lot) this row draws on or returns to. Null on a grant row
     *  itself, and on legacy rows written before lots existed (P05). */
    lotId: text('lot_id'),
    /** The credit pack a grant came from. */
    packId: text('pack_id'),
  },
  (t) => ({
    byMember: index('credits_member_idx').on(t.memberId, t.kind),
    byLot: index('credits_lot_idx').on(t.lotId),
    byRef: index('credits_ref_idx').on(t.refType, t.refId),
  }),
);

export const leads = sqliteTable(
  'leads',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    branchId: text('branch_id').notNull(),
    name: text('name').notNull(),
    phone: text('phone'),
    email: text('email'),
    phoneNormalized: text('phone_normalized'),
    emailNormalized: text('email_normalized'),
    source: text('source').notNull(),
    campaign: text('campaign'),
    stage: text('stage').notNull().default('new'),
    ownerId: text('owner_id'),
    expectedValueMinor: integer('expected_value_minor').notNull().default(0),
    nextActionAt: integer('next_action_at'),
    nextActionLabel: text('next_action_label'),
    lastTouchedAt: integer('last_touched_at'),
    lossReason: text('loss_reason'),
    convertedMemberId: text('converted_member_id'),
    duplicateOfId: text('duplicate_of_id'),
    /**
     * The existing member this lead is about (S06), for a win-back lead opened
     * from the renewal desk. Converting such a lead marks it won against this
     * member; it never enrols a second person.
     */
    memberId: text('member_id'),
    tags: text('tags', { mode: 'json' }).$type<string[]>().notNull(),
    /* — What the person told us (PRD 01 §4.3 "Lead record") ———————— */
    goal: text('goal'),
    preferredTime: text('preferred_time'),
    interestedProductId: text('interested_product_id'),
    /* — Attribution (PF-CRM-005). First touch: set when the lead is
       created and never overwritten by a later submission. ——————— */
    utm: text('utm', { mode: 'json' }).$type<{
      source: string | null;
      medium: string | null;
      campaign: string | null;
      term: string | null;
      content: string | null;
    } | null>(),
    referralCode: text('referral_code'),
    /* — Trial request from the website. Requested by the visitor, confirmed
       by staff: nothing is booked and no capacity is held until then. ——— */
    trialRequestedAt: integer('trial_requested_at'),
    trialSessionId: text('trial_session_id'),
    trialPreferredTime: text('trial_preferred_time'),
    trialConfirmedSessionId: text('trial_confirmed_session_id'),
    trialConfirmedAt: integer('trial_confirmed_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    byStage: index('leads_stage_idx').on(t.tenantId, t.stage),
    bySource: index('leads_source_idx').on(t.tenantId, t.source),
    byEmail: index('leads_email_idx').on(t.tenantId, t.emailNormalized),
    byPhone: index('leads_phone_idx').on(t.tenantId, t.phoneNormalized),
    byOwner: index('leads_owner_idx').on(t.ownerId),
    byMember: index('leads_member_idx').on(t.tenantId, t.memberId),
    byConverted: index('leads_converted_idx').on(t.tenantId, t.convertedMemberId),
    /** Leads created in a period, per branch (S10 analytics). Tenant-led: the tenant scope adds tenant_id = ? to every read, and an index that does not lead with it loses (S10 PERFORMANCE-BASELINE). */
    byBranchCreated: index('leads_branch_created_idx').on(t.tenantId, t.branchId, t.createdAt),
  }),
);

export const leadActivities = sqliteTable(
  'lead_activities',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    leadId: text('lead_id').notNull(),
    kind: text('kind').notNull(),
    body: text('body').notNull(),
    actorId: text('actor_id'),
    actorName: text('actor_name').notNull(),
    fromStage: text('from_stage'),
    toStage: text('to_stage'),
    at: integer('at').notNull(),
  },
  (t) => ({
    byLead: index('lead_activities_idx').on(t.leadId, t.at),
    /** Leads won in a period (S10 analytics). */
    byStage: index('lead_activities_stage_idx').on(t.tenantId, t.toStage, t.at),
    /** A lead's moves, by lead (S10 funnel). */
    byTenantLead: index('lead_activities_tenant_lead_idx').on(t.tenantId, t.leadId),
  }),
);

/**
 * Consent a lead gave on a public form (ENT-PRIV-002/003). Append-only: every
 * submission adds its own rows, so the record shows what was agreed, under
 * which notice version, when and through which form — and a later "no" to
 * marketing never erases an earlier "yes", it supersedes it. The current
 * state of a purpose is its latest row. Leads have no user account, which is
 * why this is not the `consents` table (keyed by user).
 */
export const leadConsents = sqliteTable(
  'lead_consents',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    leadId: text('lead_id').notNull(),
    /** `processing` (required to handle the enquiry) or `marketing` (optional). */
    purpose: text('purpose').notNull(),
    granted: integer('granted', { mode: 'boolean' }).notNull(),
    noticeVersion: text('notice_version').notNull(),
    /** The form it came through, e.g. `website:trial`. */
    source: text('source').notNull(),
    /** Ties the row to the request log line, without storing the IP here. */
    requestId: text('request_id').notNull(),
    capturedAt: integer('captured_at').notNull(),
  },
  (t) => ({ byLead: index('lead_consents_lead_idx').on(t.leadId, t.purpose, t.capturedAt) }),
);

export const staff = sqliteTable(
  'staff',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id').notNull(),
    employmentStatus: text('employment_status').notNull().default('active'),
    branchIds: text('branch_ids', { mode: 'json' }).$type<string[]>().notNull(),
    /**
     * Regions this person covers (S03). Their reach is `branch_ids` plus every
     * branch currently in these regions, so a branch added to a region is in
     * reach without editing anyone's staff row.
     */
    regionIds: text('region_ids', { mode: 'json' }).$type<string[]>().notNull().default([]),
    specialties: text('specialties', { mode: 'json' }).$type<string[]>().notNull(),
    certifications: text('certifications', { mode: 'json' })
      .$type<Array<{ name: string; expiresOn: string | null }>>()
      .notNull(),
    commissionRules: text('commission_rules', { mode: 'json' })
      .$type<Array<{ kind: string; ratePct: number }>>()
      .notNull(),
    hourlyRateMinor: integer('hourly_rate_minor'),
    joinedOn: text('joined_on').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ byTenant: index('staff_tenant_idx').on(t.tenantId, t.employmentStatus) }),
);

export const shifts = sqliteTable(
  'shifts',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    branchId: text('branch_id').notNull(),
    staffId: text('staff_id').notNull(),
    startsAt: integer('starts_at').notNull(),
    endsAt: integer('ends_at').notNull(),
    role: text('role').notNull(),
    state: text('state').notNull().default('planned'),
    coveredByStaffId: text('covered_by_staff_id'),
    note: text('note'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({ byBranchTime: index('shifts_branch_time_idx').on(t.branchId, t.startsAt) }),
);

/**
 * A period a member of staff cannot work (PF-STAFF).
 *
 * Substitution already existed as a verb — `substituteTrainer` swapped the
 * coach on one class and told everybody booked. What was missing was the thing
 * that *causes* a substitution: a manager had to already know which classes
 * were affected, because nothing recorded that Nikhil is off next week.
 *
 * Recorded as an interval rather than a set of session ids on purpose. The
 * affected classes are derived from it, so a class created after the absence
 * was recorded is still covered by it, and withdrawing the absence does not
 * have to unpick a list.
 */
export const staffUnavailability = sqliteTable(
  'staff_unavailability',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    staffId: text('staff_id').notNull(),
    /** Half-open [startsAt, endsAt) in epoch ms. */
    startsAt: integer('starts_at').notNull(),
    endsAt: integer('ends_at').notNull(),
    /** sick | leave | training | other */
    reason: text('reason').notNull(),
    note: text('note'),
    /** active | withdrawn */
    state: text('state').notNull().default('active'),
    createdByUserId: text('created_by_user_id').notNull(),
    withdrawnAt: integer('withdrawn_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ byStaff: index('staff_unavailability_staff_idx').on(t.staffId, t.startsAt) }),
);

export const commissionLines = sqliteTable(
  'commission_lines',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    staffId: text('staff_id').notNull(),
    periodStart: text('period_start').notNull(),
    periodEnd: text('period_end').notNull(),
    kind: text('kind').notNull(),
    basisMinor: integer('basis_minor').notNull(),
    ratePct: real('rate_pct').notNull(),
    amountMinor: integer('amount_minor').notNull(),
    ruleVersion: text('rule_version').notNull(),
    evidence: text('evidence', { mode: 'json' }).$type<string[]>().notNull(),
    /**
     * pending | approved | paid | reversed.
     *
     * The column default stays `accrued` — the value it shipped with — even
     * though no code path uses it: every insert states the value, and changing
     * a SQLite column default means rebuilding the table, which is not worth
     * doing for a default nothing reads. Migrations here are additive on
     * purpose.
     */
    state: text('state').notNull().default('accrued'),
    refType: text('ref_type'),
    refId: text('ref_id'),
    /** The branch the earning transaction happened at. Needed because staff
     *  work across branches and a commission report is read per branch. */
    branchId: text('branch_id'),
    /**
     * Set on a compensating entry, naming the line it reverses.
     *
     * A correction is never an edit. When a sale is returned or a line was
     * calculated against the wrong rule, a second row is written with the
     * negative amount and this column set — the original keeps saying what it
     * always said. It is also what makes the source uniqueness workable: one
     * accrual per source transaction, plus any number of corrections against
     * it.
     */
    correctionOfLineId: text('correction_of_line_id'),
    correctionReason: text('correction_reason'),
    approvedByUserId: text('approved_by_user_id'),
    approvedAt: integer('approved_at'),
    paidByUserId: text('paid_by_user_id'),
    paidAt: integer('paid_at'),
    /** How it was settled outside this system — a payroll reference, not a
     *  claim that this application moved any money. */
    paidReference: text('paid_reference'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    byStaff: index('commission_staff_idx').on(t.staffId, t.periodStart),
    byState: index('commission_state_idx').on(t.tenantId, t.state),
  }),
);
