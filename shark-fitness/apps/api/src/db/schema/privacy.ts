import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/* ============================================================================
   S11 personal data (builder B). Migration 0040 (renumbered from 0041 at the S11 merge).

   - `privacy_notices`: the gym's privacy notice as numbered versions. A draft
     is edited; a published version is frozen (a trigger refuses edits to its
     text); publishing a new one retires the old.
   - `notice_acceptances`: who accepted which version, when, and through what.
   - `consent_events`: an append-only ledger of every consent given or
     withdrawn, with the notice version in force and the channel. `consents`
     (core.ts) stays the current state; this is the history.
   - `privacy_settings`: the owner's timers and retention periods, one row per
     gym. Every number is null until the owner sets it.
   - `retention_runs`: each dry run and each applied run of the retention job,
     with what it counted, so the owner can read what would happen first.
   - `privacy_incidents`: the owner's record of a personal-data breach.
   - `guardian_consents`: a parent's or lawful guardian's verified consent for
     a member under 18 (DPDP Act 2023 s. 9(1)).
   - `health_notes`: free-text medical notes, encrypted field by field.
   - `privacy_download_grants`: a one-time, short-lived link for a member to
     download their own package after proving it is them again.
   ========================================================================= */

export const privacyNotices = sqliteTable(
  'privacy_notices',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    version: integer('version').notNull(),
    /** draft | published | retired */
    state: text('state').notNull().default('draft'),
    title: text('title').notNull(),
    body: text('body').notNull(),
    /** Hindi draft translation; shown with a "draft translation" label. */
    titleHi: text('title_hi'),
    bodyHi: text('body_hi'),
    publishedAt: integer('published_at'),
    publishedByUserId: text('published_by_user_id'),
    retiredAt: integer('retired_at'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ versionUq: uniqueIndex('privacy_notices_version_uq').on(t.tenantId, t.version) }),
);

export const noticeAcceptances = sqliteTable(
  'notice_acceptances',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id').notNull(),
    noticeId: text('notice_id').notNull(),
    version: integer('version').notNull(),
    /** app | console | desk */
    channel: text('channel').notNull(),
    acceptedAt: integer('accepted_at').notNull(),
  },
  (t) => ({
    once: uniqueIndex('notice_acceptances_user_version_uq').on(t.tenantId, t.userId, t.version),
    byUser: index('notice_acceptances_user_idx').on(t.tenantId, t.userId, t.acceptedAt),
  }),
);

export const consentEvents = sqliteTable(
  'consent_events',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id').notNull(),
    purpose: text('purpose').notNull(),
    granted: integer('granted', { mode: 'boolean' }).notNull(),
    /** The consent text version (tenants.data_processing.consentVersion). */
    consentVersion: text('consent_version').notNull(),
    /** The privacy notice version in force, or null when none was published. */
    noticeVersion: integer('notice_version'),
    /** app | console | desk | guardian | system */
    channel: text('channel').notNull(),
    /** Who pressed the button: the person, or staff/guardian on their behalf. */
    actorUserId: text('actor_user_id'),
    at: integer('at').notNull(),
  },
  (t) => ({ byUser: index('consent_events_user_idx').on(t.tenantId, t.userId, t.at) }),
);

export const privacySettings = sqliteTable(
  'privacy_settings',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    /** Request kind → days to answer, or null (no timer). */
    slaDays: text('sla_days', { mode: 'json' }).$type<Record<string, number | null>>().notNull(),
    /** Retention category → days to keep, or null (keep). */
    retentionDays: text('retention_days', { mode: 'json' }).$type<Record<string, number | null>>().notNull(),
    /** Null keeps the product default. */
    downloadLinkMinutes: integer('download_link_minutes'),
    updatedByUserId: text('updated_by_user_id'),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ onePerGym: uniqueIndex('privacy_settings_tenant_uq').on(t.tenantId) }),
);

export const retentionRuns = sqliteTable(
  'retention_runs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    /** dry_run | applied */
    mode: text('mode').notNull(),
    result: text('result', { mode: 'json' }).$type<unknown>().notNull(),
    /** Null for the scheduled job. */
    runByUserId: text('run_by_user_id'),
    at: integer('at').notNull(),
  },
  (t) => ({ byTenant: index('retention_runs_tenant_idx').on(t.tenantId, t.at) }),
);

export const privacyIncidents = sqliteTable(
  'privacy_incidents',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    /** open | contained | notified | closed */
    state: text('state').notNull().default('open'),
    detectedAt: integer('detected_at').notNull(),
    containedAt: integer('contained_at'),
    boardNotifiedAt: integer('board_notified_at'),
    peopleNotifiedAt: integer('people_notified_at'),
    closedAt: integer('closed_at'),
    affectedCount: integer('affected_count'),
    dataCategories: text('data_categories', { mode: 'json' }).$type<string[]>().notNull(),
    /** Dated notes, newest last: what was done and decided. */
    log: text('log', { mode: 'json' }).$type<Array<{ at: number; note: string; state: string; byUserId: string }>>().notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ byTenant: index('privacy_incidents_tenant_idx').on(t.tenantId, t.state) }),
);

export const guardianConsents = sqliteTable(
  'guardian_consents',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    memberId: text('member_id').notNull(),
    guardianName: text('guardian_name').notNull(),
    relationship: text('relationship').notNull(),
    /** A phone number or email for the guardian. Erased with the member. */
    contact: text('contact'),
    /** in_person_id | existing_adult_member | signed_form | other */
    verificationMethod: text('verification_method').notNull(),
    verificationNote: text('verification_note').notNull(),
    /** active | withdrawn */
    state: text('state').notNull().default('active'),
    recordedByUserId: text('recorded_by_user_id').notNull(),
    recordedAt: integer('recorded_at').notNull(),
    withdrawnAt: integer('withdrawn_at'),
    withdrawnByUserId: text('withdrawn_by_user_id'),
  },
  (t) => ({ byMember: index('guardian_consents_member_idx').on(t.tenantId, t.memberId, t.state) }),
);

export const healthNotes = sqliteTable(
  'health_notes',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    memberId: text('member_id').notNull(),
    /** injury | condition | medication | other */
    kind: text('kind').notNull(),
    /** AES-256-GCM (lib/field-encryption.ts, purpose 'health-note', bound to this row's id). */
    bodyCiphertext: text('body_ciphertext').notNull(),
    /** member | staff */
    author: text('author').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: integer('created_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (t) => ({ byMember: index('health_notes_member_idx').on(t.tenantId, t.memberId, t.createdAt) }),
);

export const privacyDownloadGrants = sqliteTable(
  'privacy_download_grants',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    requestId: text('request_id').notNull(),
    artifactId: text('artifact_id').notNull(),
    /** The only person the link works for. */
    userId: text('user_id').notNull(),
    /** sha-256 of the token; the token itself is shown once and never stored. */
    tokenHash: text('token_hash').notNull(),
    expiresAt: integer('expires_at').notNull(),
    usedAt: integer('used_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({ byRequest: index('privacy_download_grants_request_idx').on(t.tenantId, t.requestId) }),
);
