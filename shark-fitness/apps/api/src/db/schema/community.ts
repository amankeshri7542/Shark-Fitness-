import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { PreferenceMatrix } from '@shark/domain';

/* ============================================================================
   S08 member community (builder B). Migration 0035.

   Announcements stay gym posts (`posts`, author_kind 'gym'); this file adds
   who has read them, polls, high-fives on the PR board, wearable imports and
   the member's own notification settings. A privacy correction request is a
   `privacy_requests` row of kind 'correction' (core.ts).
   ========================================================================= */

/** A member opened a gym announcement. One row per member and post. */
export const announcementReads = sqliteTable(
  'announcement_reads',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    postId: text('post_id').notNull(),
    memberId: text('member_id').notNull(),
    readAt: integer('read_at').notNull(),
  },
  (t) => ({
    uq: uniqueIndex('announcement_reads_uq').on(t.postId, t.memberId),
    byPost: index('announcement_reads_post_idx').on(t.tenantId, t.postId),
    byMember: index('announcement_reads_member_idx').on(t.tenantId, t.memberId),
  }),
);

/**
 * A question staff put to members. `branch_id` null asks the whole gym. Open
 * until `closes_at`; withdrawing closes it early and keeps the votes.
 */
export const polls = sqliteTable(
  'polls',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    branchId: text('branch_id'),
    question: text('question').notNull(),
    closesAt: integer('closes_at').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: integer('created_at').notNull(),
    withdrawnAt: integer('withdrawn_at'),
    withdrawnByUserId: text('withdrawn_by_user_id'),
  },
  (t) => ({ byTenant: index('polls_tenant_idx').on(t.tenantId, t.branchId, t.closesAt) }),
);

export const pollOptions = sqliteTable(
  'poll_options',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    pollId: text('poll_id').notNull(),
    position: integer('position').notNull(),
    label: text('label').notNull(),
  },
  (t) => ({ uq: uniqueIndex('poll_options_position_uq').on(t.pollId, t.position) }),
);

/**
 * One vote per member and poll, enforced by the database: two taps at once
 * leave one row. A member may change their answer until the poll closes.
 */
export const pollVotes = sqliteTable(
  'poll_votes',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    pollId: text('poll_id').notNull(),
    optionId: text('option_id').notNull(),
    memberId: text('member_id').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    uq: uniqueIndex('poll_votes_member_uq').on(t.pollId, t.memberId),
    byPoll: index('poll_votes_poll_idx').on(t.tenantId, t.pollId, t.optionId),
  }),
);

/** A high-five on a personal record shown on the PR board. */
export const prHighFives = sqliteTable(
  'pr_high_fives',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    recordId: text('record_id').notNull(),
    memberId: text('member_id').notNull(),
    at: integer('at').notNull(),
  },
  (t) => ({
    uq: uniqueIndex('pr_high_fives_uq').on(t.recordId, t.memberId),
    byRecord: index('pr_high_fives_record_idx').on(t.tenantId, t.recordId),
  }),
);

/**
 * One upload of a Health Connect or Apple Health export. The file itself is
 * never kept: only its SHA-256 (so the same file is imported once) and what it
 * did to the member's days.
 */
export const wearableImports = sqliteTable(
  'wearable_imports',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    memberId: text('member_id').notNull(),
    /** health_connect | apple_health */
    source: text('source').notNull(),
    fileSha256: text('file_sha256').notNull(),
    byteSize: integer('byte_size').notNull(),
    /** completed | failed */
    state: text('state').notNull(),
    /** Why a failed file was refused, as a stable code. */
    errorCode: text('error_code'),
    daysFound: integer('days_found').notNull().default(0),
    created: integer('created').notNull().default(0),
    updated: integer('updated').notNull().default(0),
    unchanged: integer('unchanged').notNull().default(0),
    kept: integer('kept').notNull().default(0),
    rejected: integer('rejected').notNull().default(0),
    outOfRange: integer('out_of_range').notNull().default(0),
    firstDate: text('first_date'),
    lastDate: text('last_date'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    byMember: index('wearable_imports_member_idx').on(t.tenantId, t.memberId, t.createdAt),
    fileUq: uniqueIndex('wearable_imports_file_uq')
      .on(t.tenantId, t.memberId, t.source, t.fileSha256)
      .where(sql`state = 'completed'`),
  }),
);

/**
 * A person's own notification settings: which categories may reach them on
 * which channel (absent = on), and their own quiet hours, which only ever add
 * to the branch's. One row per account.
 */
export const notificationPreferences = sqliteTable(
  'notification_preferences',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id').notNull(),
    matrix: text('matrix', { mode: 'json' }).$type<PreferenceMatrix>().notNull(),
    quietFrom: text('quiet_from'),
    quietTo: text('quiet_to'),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ uq: uniqueIndex('notification_preferences_user_uq').on(t.tenantId, t.userId) }),
);
