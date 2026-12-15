import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/* ============================================================================
   S09 data exchange (builder B). Migration 0037.

   - CSV import: saved column mappings and the record of each committed run.
     Records carry `external_source` + `external_id` (members, memberships,
     check_ins), unique per gym and source, so a re-import updates instead of
     duplicating.
   - Sync with other gym software through an adapter (services/sync/): one
     connection per source, the field values both sides agreed on at the last
     sync (`sync_records.base`, what conflicts are judged against), a queue of
     conflicts for staff to resolve, and a log of runs.
   - Calendar feeds for staff (their own classes, PT and shifts) and for a
     branch's public class timetable.
   ========================================================================= */

/** A column mapping someone saved, to reuse for the next file from the same software. */
export const dataImportMappings = sqliteTable(
  'data_import_mappings',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    /** members | memberships | attendance */
    entity: text('entity').notNull(),
    name: text('name').notNull(),
    /** The source slug these files come from (`legacy-app`). */
    externalSource: text('external_source').notNull(),
    /** Field → CSV column header. */
    mapping: text('mapping', { mode: 'json' }).$type<Record<string, string>>().notNull(),
    /** Their plan label → our product id (memberships). */
    planMap: text('plan_map', { mode: 'json' }).$type<Record<string, string>>().notNull(),
    /** Their state label → our membership state (memberships). */
    stateMap: text('state_map', { mode: 'json' }).$type<Record<string, string>>().notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    nameUq: uniqueIndex('data_import_mappings_name_uq').on(t.tenantId, t.entity, t.name),
  }),
);

/** One committed import: who, what, and what happened to each row. */
export const dataImportRuns = sqliteTable(
  'data_import_runs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    entity: text('entity').notNull(),
    branchId: text('branch_id').notNull(),
    externalSource: text('external_source').notNull(),
    actorUserId: text('actor_user_id').notNull(),
    /** SHA-256 of the CSV text, to recognise the same file again. */
    fileSha256: text('file_sha256').notNull(),
    rowCount: integer('row_count').notNull(),
    created: integer('created').notNull().default(0),
    updated: integer('updated').notNull().default(0),
    unchanged: integer('unchanged').notNull().default(0),
    rejected: integer('rejected').notNull().default(0),
    skipped: integer('skipped').notNull().default(0),
    /** Row results that were not plain "unchanged", capped (services/data-import.ts). */
    rows: text('rows', { mode: 'json' }).$type<unknown[]>().notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({ byTenant: index('data_import_runs_tenant_idx').on(t.tenantId, t.createdAt) }),
);

/** A link to another gym software's data, through a registered adapter. */
export const syncConnections = sqliteTable(
  'sync_connections',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    /** A key of the adapter registry (`mock_gym_software`). */
    adapter: text('adapter').notNull(),
    label: text('label').notNull(),
    /** External ids from this connection are stored under this source. */
    externalSource: text('external_source').notNull(),
    /** Where members that exist only on the other side are created. */
    branchId: text('branch_id').notNull(),
    /** active | paused */
    state: text('state').notNull().default('active'),
    /** Run on the job schedule as well as on demand. Off by default. */
    scheduleEnabled: integer('schedule_enabled', { mode: 'boolean' }).notNull().default(false),
    /** Their plan label → our product id. */
    planMap: text('plan_map', { mode: 'json' }).$type<Record<string, string>>().notNull(),
    lastSyncedAt: integer('last_synced_at'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    sourceUq: uniqueIndex('sync_connections_source_uq').on(t.tenantId, t.externalSource),
  }),
);

/**
 * The values both sides held after the last successful sync of one record.
 * A field is "changed on our side" when ours differs from this, and "changed
 * on theirs" when theirs does; both changed and different is a conflict.
 */
export const syncRecords = sqliteTable(
  'sync_records',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    connectionId: text('connection_id').notNull(),
    entity: text('entity').notNull(),
    externalId: text('external_id').notNull(),
    /** The member, membership or check-in id on our side. */
    localId: text('local_id').notNull(),
    base: text('base', { mode: 'json' }).$type<Record<string, string | null>>().notNull(),
    syncedAt: integer('synced_at').notNull(),
  },
  (t) => ({
    recordUq: uniqueIndex('sync_records_uq').on(t.connectionId, t.entity, t.externalId),
    byTenant: index('sync_records_tenant_idx').on(t.tenantId, t.connectionId),
  }),
);

/** A record both sides changed differently. Held out of sync until someone resolves it. */
export const syncConflicts = sqliteTable(
  'sync_conflicts',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    connectionId: text('connection_id').notNull(),
    entity: text('entity').notNull(),
    externalId: text('external_id').notNull(),
    localId: text('local_id').notNull(),
    /** first_link (no earlier sync to compare with) | both_changed */
    reason: text('reason').notNull(),
    /** Per field: the agreed value (null on a first link), ours and theirs. */
    fields: text('fields', { mode: 'json' }).$type<Array<{ field: string; base: string | null; ours: string | null; theirs: string | null }>>().notNull(),
    /** Every field the other side sent, so taking theirs needs no second read. */
    theirs: text('theirs', { mode: 'json' }).$type<Record<string, string | null>>().notNull(),
    /** open | resolved | dismissed */
    state: text('state').notNull().default('open'),
    /** keep_ours | take_theirs | merge */
    resolution: text('resolution'),
    resolvedByUserId: text('resolved_by_user_id'),
    resolvedAt: integer('resolved_at'),
    runId: text('run_id'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    openUq: uniqueIndex('sync_conflicts_open_uq').on(t.connectionId, t.entity, t.externalId).where(sql`state = 'open'`),
    byState: index('sync_conflicts_state_idx').on(t.tenantId, t.state, t.createdAt),
  }),
);

/** One sync, on demand or scheduled, and what it did. */
export const syncRuns = sqliteTable(
  'sync_runs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    connectionId: text('connection_id').notNull(),
    /** manual | schedule */
    trigger: text('trigger').notNull(),
    /** running | succeeded | failed */
    state: text('state').notNull(),
    actorUserId: text('actor_user_id'),
    counts: text('counts', { mode: 'json' }).$type<Record<string, number>>().notNull(),
    /** Records the run could not take, with why (a plan nobody mapped, a bad value). */
    problems: text('problems', { mode: 'json' }).$type<Array<{ entity: string; externalId: string; reason: string }>>().notNull(),
    error: text('error'),
    startedAt: integer('started_at').notNull(),
    finishedAt: integer('finished_at'),
  },
  (t) => ({ byConnection: index('sync_runs_connection_idx').on(t.tenantId, t.connectionId, t.startedAt) }),
);

/**
 * A secret calendar address for a member of staff (their classes, PT
 * sessions and shifts) or for a branch's public class timetable. Only the
 * SHA-256 of the token is kept; one live feed per person or branch.
 */
export const scheduleFeeds = sqliteTable(
  'schedule_feeds',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    /** staff | branch */
    kind: text('kind').notNull(),
    staffId: text('staff_id'),
    branchId: text('branch_id'),
    tokenHash: text('token_hash').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: integer('created_at').notNull(),
    revokedAt: integer('revoked_at'),
    lastUsedAt: integer('last_used_at'),
  },
  (t) => ({
    tokenUq: uniqueIndex('schedule_feeds_token_uq').on(t.tokenHash),
    liveStaffUq: uniqueIndex('schedule_feeds_live_staff_uq').on(t.tenantId, t.staffId).where(sql`kind = 'staff' and revoked_at is null`),
    liveBranchUq: uniqueIndex('schedule_feeds_live_branch_uq').on(t.tenantId, t.branchId).where(sql`kind = 'branch' and revoked_at is null`),
  }),
);
