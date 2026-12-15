import { z } from 'zod';

/* ============================================================================
   S11 personal data (builder B): privacy notices, consent ledger, rights
   requests with timers, identity checks, in-app downloads, retention,
   breach incidents, guardian consent for children and health notes.

   Request schemas are imported from '@shark/contracts/privacy'; the index
   re-exports types only (K-61: keep the member app's main chunk small).

   Every number an owner sets here (days to answer a request, days to keep a
   category of data) is nullable and null by default: null means "not set",
   which shows no timer and deletes nothing. These are business and legal
   decisions the product does not make (docs/phases/S11/PHASE-NOTES-privacy.md).
   ========================================================================= */

/** Mirrors @shark/domain PRIVACY_REQUEST_KINDS (contracts does not depend on domain). */
export const REQUEST_KINDS = ['access', 'export', 'correction', 'deletion', 'grievance', 'nomination'] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

export const RETENTION_CATEGORY_KEYS = [
  'former_member_profile',
  'former_member_health',
  'former_member_photos',
  'unconverted_leads',
  'privacy_packages',
] as const;
export type RetentionCategoryKey = (typeof RETENTION_CATEGORY_KEYS)[number];

/** A number of days the owner chose, or null for "not set". 3650 is an input bound, not a legal value. */
const Days = z.number().int().min(1).max(3650).nullable();

/* ——— Owner settings ————————————————————————————————————————— */

export const PrivacySettingsInput = z
  .object({
    slaDays: z
      .object({ access: Days, export: Days, correction: Days, deletion: Days, grievance: Days, nomination: Days })
      .partial()
      .strict()
      .optional(),
    retentionDays: z
      .object({
        former_member_profile: Days,
        former_member_health: Days,
        former_member_photos: Days,
        unconverted_leads: Days,
        privacy_packages: Days,
      })
      .partial()
      .strict()
      .optional(),
    /** Minutes a member's download link stays valid. Null keeps the product default (15). */
    downloadLinkMinutes: z.number().int().min(1).max(60).nullable().optional(),
  })
  .strict();
export type PrivacySettingsInput = z.infer<typeof PrivacySettingsInput>;

export interface PrivacySettingsView {
  slaDays: Record<RequestKind, number | null>;
  retentionDays: Record<RetentionCategoryKey, number | null>;
  downloadLinkMinutes: number;
  /** Settings still "not set", said so a screen can flag them. */
  unset: string[];
  updatedAt: string | null;
}

/* ——— Privacy notices ————————————————————————————————————————— */

export const NoticeDraftInput = z
  .object({
    title: z.string().trim().min(3).max(160),
    body: z.string().trim().min(20).max(20000),
    /** Hindi draft: shown to Hindi readers with a "draft translation" label. */
    titleHi: z.string().trim().min(1).max(160).nullable().optional(),
    bodyHi: z.string().trim().min(1).max(20000).nullable().optional(),
  })
  .strict();
export type NoticeDraftInput = z.infer<typeof NoticeDraftInput>;

export const NoticeAcceptInput = z.object({ version: z.number().int().min(1) }).strict();
export type NoticeAcceptInput = z.infer<typeof NoticeAcceptInput>;

export interface PrivacyNoticeView {
  id: string;
  version: number;
  state: 'draft' | 'published' | 'retired';
  title: string;
  body: string;
  titleHi: string | null;
  bodyHi: string | null;
  publishedAt: string | null;
  acceptedCount?: number;
}

export interface NoticeStatusView {
  /** The published notice, or null when the gym has not published one yet. */
  current: PrivacyNoticeView | null;
  /** The version this person accepted last, and when. */
  acceptedVersion: number | null;
  acceptedAt: string | null;
  /** True when a notice is published and this person has not accepted that version. */
  needsAcceptance: boolean;
}

/* ——— Requests ——————————————————————————————————————————————— */

/** What a member files from the privacy centre (export/deletion/correction keep their own endpoints). */
export const MemberRequestInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('access'), reason: z.string().trim().max(500).nullable().optional() }).strict(),
  z.object({ kind: z.literal('export'), reason: z.string().trim().max(500).nullable().optional() }).strict(),
  z.object({ kind: z.literal('grievance'), reason: z.string().trim().min(10).max(2000) }).strict(),
  z
    .object({
      kind: z.literal('nomination'),
      nomineeName: z.string().trim().min(2).max(120),
      nomineeContact: z.string().trim().min(5).max(160),
      nomineeRelationship: z.string().trim().min(2).max(60),
    })
    .strict(),
]);
export type MemberRequestInput = z.infer<typeof MemberRequestInput>;

export const IdentityCheckInput = z
  .object({
    method: z.enum(['in_person_id', 'signed_in_app', 'call_back_on_file_number', 'email_from_file_address', 'other']),
    note: z.string().trim().min(4).max(500),
  })
  .strict();
export type IdentityCheckInput = z.infer<typeof IdentityCheckInput>;

export const RequestResponseInput = z
  .object({
    decision: z.enum(['completed', 'refused']),
    note: z.string().trim().min(4).max(2000),
  })
  .strict();
export type RequestResponseInput = z.infer<typeof RequestResponseInput>;

export interface DownloadLinkView {
  grantId: string;
  /** Path to fetch once, with the token; relative to the API. */
  url: string;
  expiresAt: string;
}

/* ——— Retention ———————————————————————————————————————————————— */

export interface RetentionPreviewView {
  runId: string;
  mode: 'dry_run' | 'applied';
  at: string;
  categories: Array<{
    category: RetentionCategoryKey;
    days: number | null;
    /** True when the owner has not set a period: nothing in this category is touched. */
    notSet: boolean;
    eligible: number;
    skippedForLegalHold: number;
    skippedForOpenRequest: number;
    applied: number;
  }>;
}

/* ——— Incidents ———————————————————————————————————————————————— */

export const IncidentInput = z
  .object({
    title: z.string().trim().min(4).max(160),
    description: z.string().trim().min(10).max(5000),
    detectedAt: z.string().datetime(),
    dataCategories: z.array(z.string().trim().min(2).max(60)).max(20),
    affectedCount: z.number().int().min(0).max(10_000_000).nullable(),
  })
  .strict();
export type IncidentInput = z.infer<typeof IncidentInput>;

export const IncidentUpdateInput = z
  .object({
    state: z.enum(['open', 'contained', 'notified', 'closed']).optional(),
    note: z.string().trim().min(4).max(2000),
    boardNotifiedAt: z.string().datetime().nullable().optional(),
    peopleNotifiedAt: z.string().datetime().nullable().optional(),
    affectedCount: z.number().int().min(0).max(10_000_000).nullable().optional(),
  })
  .strict();
export type IncidentUpdateInput = z.infer<typeof IncidentUpdateInput>;

export interface IncidentView {
  id: string;
  title: string;
  description: string;
  state: 'open' | 'contained' | 'notified' | 'closed';
  detectedAt: string;
  containedAt: string | null;
  boardNotifiedAt: string | null;
  peopleNotifiedAt: string | null;
  closedAt: string | null;
  affectedCount: number | null;
  dataCategories: string[];
  log: Array<{ at: string; note: string; state: string }>;
}

/* ——— Children and guardians ———————————————————————————————————— */

export const GuardianConsentInput = z
  .object({
    guardianName: z.string().trim().min(2).max(120),
    relationship: z.string().trim().min(2).max(60),
    contact: z.string().trim().min(5).max(160),
    method: z.enum(['in_person_id', 'existing_adult_member', 'signed_form', 'other']),
    note: z.string().trim().min(4).max(500),
  })
  .strict();
export type GuardianConsentInput = z.infer<typeof GuardianConsentInput>;

export const GuardianWithdrawInput = z.object({ note: z.string().trim().min(4).max(500) }).strict();

export const MinorFlagInput = z.object({ minor: z.boolean(), note: z.string().trim().min(4).max(500) }).strict();

export interface GuardianStatusView {
  /** Under 18 on today's date by date of birth, or flagged by staff with no date of birth on file. */
  isChild: boolean;
  /** Where that came from. */
  basis: 'dob' | 'flag' | 'none';
  minorFlag: boolean;
  consent: {
    id: string;
    guardianName: string;
    relationship: string;
    method: string;
    recordedAt: string;
  } | null;
}

/* ——— Health notes ———————————————————————————————————————————— */

export const HealthNoteInput = z
  .object({
    kind: z.enum(['injury', 'condition', 'medication', 'other']),
    body: z.string().trim().min(2).max(2000),
  })
  .strict();
export type HealthNoteInput = z.infer<typeof HealthNoteInput>;

export interface HealthNoteView {
  id: string;
  kind: 'injury' | 'condition' | 'medication' | 'other';
  body: string;
  createdAt: string;
  /** Who wrote it: the member themselves or a member of staff. */
  author: 'member' | 'staff';
}
