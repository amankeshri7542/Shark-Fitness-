/* ============================================================================
   Personal-data rules (S11, India's Digital Personal Data Protection Act 2023
   and the DPDP Rules).

   This file holds mechanisms, never legal numbers. Every period here (how many
   days a request may take, how long a category of data is kept) is the gym
   owner's setting and defaults to "not set" (null). Null means: no timer is
   shown and nothing is deleted. The product never invents a statutory period
   and never claims that a gym is compliant; the owner decides the values with
   their counsel (docs/privacy/BREACH-RUNBOOK.md, docs/phases/S11).

   What is taken from the Act itself, and so is not a setting:
   - a "child" is an individual who has not completed eighteen years of age
     (DPDP Act 2023, section 2(f)); CHILD_AGE_YEARS below;
   - processing a child's personal data needs the verifiable consent of a
     parent or lawful guardian (section 9(1)), and a fiduciary must not track,
     behaviourally monitor or target advertising at children (section 9(3)).
   ========================================================================= */

/** DPDP Act 2023, s. 2(f): a child has not completed eighteen years. */
export const CHILD_AGE_YEARS = 18;

/* ——— Rights requests ———————————————————————————————————————————— */

/**
 * What a person can ask for. `export` and `deletion` existed before S11,
 * `correction` since S08. S11 adds:
 * - `access`: a summary of the personal data held and what it is used for
 *   (DPDP Act s. 11);
 * - `grievance`: a complaint to the gym about how their data was handled
 *   (s. 13);
 * - `nomination`: naming someone to exercise these rights if they die or
 *   cannot (s. 14).
 */
export const PRIVACY_REQUEST_KINDS = ['access', 'export', 'correction', 'deletion', 'grievance', 'nomination'] as const;
export type PrivacyRequestKind = (typeof PRIVACY_REQUEST_KINDS)[number];

export const PRIVACY_REQUEST_STATES = ['submitted', 'in_review', 'on_hold', 'completed', 'refused'] as const;
export type PrivacyRequestState = (typeof PRIVACY_REQUEST_STATES)[number];

export const OPEN_REQUEST_STATES: readonly PrivacyRequestState[] = ['submitted', 'in_review', 'on_hold'];

export function isOpenRequest(state: string): boolean {
  return (OPEN_REQUEST_STATES as readonly string[]).includes(state);
}

/** Days per request kind. Null (the default) means no timer for that kind. */
export type RequestSlaDays = Record<PrivacyRequestKind, number | null>;

export const EMPTY_SLA: RequestSlaDays = {
  access: null,
  export: null,
  correction: null,
  deletion: null,
  grievance: null,
  nomination: null,
};

/** The largest number an owner may type for a timer or a retention period. A
 *  sanity bound on input (ten years), not a legal value. */
export const MAX_SETTING_DAYS = 3650;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * When a request is due: the day it was submitted plus the owner's number of
 * days for its kind, or null when the owner has not set one. Calendar days
 * from the moment it arrived; the Act and Rules do not state a business-day
 * rule here that this product could apply (to confirm with counsel).
 */
export function requestDueAt(kind: string, submittedAt: number, sla: Partial<RequestSlaDays> | null | undefined): number | null {
  const days = sla?.[kind as PrivacyRequestKind];
  if (days === null || days === undefined || !Number.isInteger(days) || days < 1) return null;
  return submittedAt + days * DAY_MS;
}

/** Overdue: still open and past its due time. A request with no timer is never overdue. */
export function requestOverdue(state: string, dueAt: number | null, atMs: number): boolean {
  return dueAt !== null && isOpenRequest(state) && atMs > dueAt;
}

/* ——— Retention ——————————————————————————————————————————————— */

/**
 * Categories of personal data the retention job can act on, and what it does
 * to each once the owner's period has passed. Every period starts from an
 * event that really happened (the relationship ended, the lead last moved, the package was built), never from a guess.
 */
export const RETENTION_CATEGORIES = [
  /** A former member's identity (name, contact, address, date of birth): pseudonymised the way erasure does it. */
  'former_member_profile',
  /** A former member's health data: body measurements, daily metrics and health notes: deleted. */
  'former_member_health',
  /** A former member's progress photos: destroyed (a tombstone row stays), as erasure does. */
  'former_member_photos',
  /** A lead who never joined, counted from their last update: name and contact overwritten. */
  'unconverted_leads',
  /** A built export or access summary, counted from when it was built: the package body is removed. */
  'privacy_packages',
] as const;
export type RetentionCategory = (typeof RETENTION_CATEGORIES)[number];

export type RetentionDays = Record<RetentionCategory, number | null>;

export const EMPTY_RETENTION: RetentionDays = {
  former_member_profile: null,
  former_member_health: null,
  former_member_photos: null,
  unconverted_leads: null,
  privacy_packages: null,
};

/** True when `from + days` has passed. Null days (not set) never pass. */
export function retentionElapsed(fromMs: number | null, days: number | null, atMs: number): boolean {
  if (fromMs === null || days === null || !Number.isInteger(days) || days < 1) return false;
  return atMs >= fromMs + days * DAY_MS;
}

/** `YYYY-MM-DD` plus `days` → epoch ms at 00:00 UTC that many days later. */
export function isoDayPlusDays(isoDay: string, days: number): number {
  return Date.parse(`${isoDay.slice(0, 10)}T00:00:00Z`) + days * DAY_MS;
}

/* ——— Minors ————————————————————————————————————————————————— */

/** Whole years between an ISO date of birth and an ISO day; null when unknown or malformed. */
export function ageInYears(dob: string | null | undefined, isoDay: string): number | null {
  if (!dob || !/^\d{4}-\d{2}-\d{2}/.test(dob)) return null;
  const [by, bm, bd] = dob.slice(0, 10).split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = isoDay.slice(0, 10).split('-').map(Number) as [number, number, number];
  let age = ty - by;
  if (tm < bm || (tm === bm && td < bd)) age -= 1;
  return age;
}

/**
 * A child under the Act on that day: a date of birth less than eighteen years
 * before, or, with no date of birth on file, staff having marked the member as
 * under 18 (`minorFlag`). A recorded date of birth wins over the flag both
 * ways, because it is the better evidence.
 */
export function isChild(input: { dob: string | null | undefined; minorFlag?: boolean | null }, isoDay: string): boolean {
  const age = ageInYears(input.dob, isoDay);
  if (age !== null) return age < CHILD_AGE_YEARS;
  return input.minorFlag === true;
}

/**
 * Consents a child may hold, and on what condition.
 *
 * - Needed to run the membership at all (`terms`, `privacy`, operational
 *   notifications): no extra condition. Processing that is necessary for the
 *   service the child (through the guardian) signed up for.
 * - Anything optional beyond that (photos, health imports, push, coaching
 *   nudges): only with a verified guardian consent on record (s. 9(1)).
 * - Marketing and public visibility (leaderboards by name): never, even with a
 *   guardian's consent (s. 9(3): no tracking, behavioural monitoring or
 *   targeted advertising directed at children).
 */
export const CHILD_NEVER_PURPOSES = ['marketing_email', 'marketing_sms', 'marketing_whatsapp', 'community_visibility'] as const;
export const CHILD_NECESSARY_PURPOSES = ['terms', 'privacy', 'notifications_operational'] as const;

export type ChildConsentVerdict = 'allowed' | 'needs_guardian' | 'never_for_children';

export function childConsentVerdict(purpose: string, granting: boolean, hasGuardianConsent: boolean): ChildConsentVerdict {
  // Withdrawing is always allowed: less processing is never refused.
  if (!granting) return 'allowed';
  if ((CHILD_NEVER_PURPOSES as readonly string[]).includes(purpose)) return 'never_for_children';
  if ((CHILD_NECESSARY_PURPOSES as readonly string[]).includes(purpose)) return 'allowed';
  return hasGuardianConsent ? 'allowed' : 'needs_guardian';
}

/** How the person at the desk checked that the guardian is who they say. */
export const GUARDIAN_VERIFICATION_METHODS = ['in_person_id', 'existing_adult_member', 'signed_form', 'other'] as const;
export type GuardianVerificationMethod = (typeof GUARDIAN_VERIFICATION_METHODS)[number];

/* ——— Identity checks on requests raised for someone ——————————————— */

/** How staff checked the identity of a person who asked by phone, letter or at the desk. */
export const IDENTITY_CHECK_METHODS = ['in_person_id', 'signed_in_app', 'call_back_on_file_number', 'email_from_file_address', 'other'] as const;
export type IdentityCheckMethod = (typeof IDENTITY_CHECK_METHODS)[number];

/* ——— Breach incidents ——————————————————————————————————————————— */

export const INCIDENT_STATES = ['open', 'contained', 'notified', 'closed'] as const;
export type IncidentState = (typeof INCIDENT_STATES)[number];

const INCIDENT_NEXT: Record<IncidentState, readonly IncidentState[]> = {
  open: ['contained', 'notified', 'closed'],
  contained: ['notified', 'closed'],
  notified: ['closed'],
  closed: [],
};

export function canMoveIncident(from: string, to: string): boolean {
  return (INCIDENT_NEXT[from as IncidentState] ?? []).includes(to as IncidentState);
}

/* ——— Health data ——————————————————————————————————————————————— */

/**
 * Tables that hold health data about a member. The Act has no separate
 * "sensitive" class (it treats all personal data alike); this product treats
 * these as sensitive by design: read only by the member, their assigned
 * trainer and the owner, every staff read logged, never in staff exports or
 * analytics. Whether any of them is a special category under another law is
 * to confirm with counsel.
 */
export const HEALTH_TABLES = [
  'measurements',
  'assessments',
  'daily_metrics',
  'weekly_check_ins',
  'progress_photos',
  'health_notes',
] as const;

export const HEALTH_NOTE_KINDS = ['injury', 'condition', 'medication', 'other'] as const;
export type HealthNoteKind = (typeof HEALTH_NOTE_KINDS)[number];
