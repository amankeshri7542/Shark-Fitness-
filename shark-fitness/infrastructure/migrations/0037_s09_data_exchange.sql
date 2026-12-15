CREATE TABLE `data_import_mappings` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`entity` text NOT NULL,
	`name` text NOT NULL,
	`external_source` text NOT NULL,
	`mapping` text NOT NULL,
	`plan_map` text NOT NULL,
	`state_map` text NOT NULL,
	`created_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `data_import_mappings_name_uq` ON `data_import_mappings` (`tenant_id`,`entity`,`name`);--> statement-breakpoint
CREATE TABLE `data_import_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`entity` text NOT NULL,
	`branch_id` text NOT NULL,
	`external_source` text NOT NULL,
	`actor_user_id` text NOT NULL,
	`file_sha256` text NOT NULL,
	`row_count` integer NOT NULL,
	`created` integer DEFAULT 0 NOT NULL,
	`updated` integer DEFAULT 0 NOT NULL,
	`unchanged` integer DEFAULT 0 NOT NULL,
	`rejected` integer DEFAULT 0 NOT NULL,
	`skipped` integer DEFAULT 0 NOT NULL,
	`rows` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `data_import_runs_tenant_idx` ON `data_import_runs` (`tenant_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `schedule_feeds` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`kind` text NOT NULL,
	`staff_id` text,
	`branch_id` text,
	`token_hash` text NOT NULL,
	`created_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`revoked_at` integer,
	`last_used_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `schedule_feeds_token_uq` ON `schedule_feeds` (`token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `schedule_feeds_live_staff_uq` ON `schedule_feeds` (`tenant_id`,`staff_id`) WHERE kind = 'staff' and revoked_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX `schedule_feeds_live_branch_uq` ON `schedule_feeds` (`tenant_id`,`branch_id`) WHERE kind = 'branch' and revoked_at is null;--> statement-breakpoint
CREATE TABLE `sync_conflicts` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`entity` text NOT NULL,
	`external_id` text NOT NULL,
	`local_id` text NOT NULL,
	`reason` text NOT NULL,
	`fields` text NOT NULL,
	`theirs` text NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`resolution` text,
	`resolved_by_user_id` text,
	`resolved_at` integer,
	`run_id` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sync_conflicts_open_uq` ON `sync_conflicts` (`connection_id`,`entity`,`external_id`) WHERE state = 'open';--> statement-breakpoint
CREATE INDEX `sync_conflicts_state_idx` ON `sync_conflicts` (`tenant_id`,`state`,`created_at`);--> statement-breakpoint
CREATE TABLE `sync_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`adapter` text NOT NULL,
	`label` text NOT NULL,
	`external_source` text NOT NULL,
	`branch_id` text NOT NULL,
	`state` text DEFAULT 'active' NOT NULL,
	`schedule_enabled` integer DEFAULT false NOT NULL,
	`plan_map` text NOT NULL,
	`last_synced_at` integer,
	`created_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sync_connections_source_uq` ON `sync_connections` (`tenant_id`,`external_source`);--> statement-breakpoint
CREATE TABLE `sync_records` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`entity` text NOT NULL,
	`external_id` text NOT NULL,
	`local_id` text NOT NULL,
	`base` text NOT NULL,
	`synced_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sync_records_uq` ON `sync_records` (`connection_id`,`entity`,`external_id`);--> statement-breakpoint
CREATE INDEX `sync_records_tenant_idx` ON `sync_records` (`tenant_id`,`connection_id`);--> statement-breakpoint
CREATE TABLE `sync_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`trigger` text NOT NULL,
	`state` text NOT NULL,
	`actor_user_id` text,
	`counts` text NOT NULL,
	`problems` text NOT NULL,
	`error` text,
	`started_at` integer NOT NULL,
	`finished_at` integer
);
--> statement-breakpoint
CREATE INDEX `sync_runs_connection_idx` ON `sync_runs` (`tenant_id`,`connection_id`,`started_at`);--> statement-breakpoint
ALTER TABLE `members` ADD `external_source` text;--> statement-breakpoint
ALTER TABLE `members` ADD `external_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `members_external_uq` ON `members` (`tenant_id`,`external_source`,`external_id`);--> statement-breakpoint
ALTER TABLE `memberships` ADD `external_source` text;--> statement-breakpoint
ALTER TABLE `memberships` ADD `external_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `memberships_external_uq` ON `memberships` (`tenant_id`,`external_source`,`external_id`);--> statement-breakpoint
ALTER TABLE `check_ins` ADD `external_source` text;--> statement-breakpoint
ALTER TABLE `check_ins` ADD `external_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `checkins_external_uq` ON `check_ins` (`tenant_id`,`external_source`,`external_id`);--> statement-breakpoint
-- Hand-written below this line (the statements above are drizzle-kit generate output).
-- Tenant guards (ADR 0006): pnpm -F @shark/api db:tenant-guards, filtered to the seven new tables. The external_id
-- columns added to members, memberships and check_ins hold ids from other software, not references, so their
-- triggers are unchanged.
CREATE UNIQUE INDEX IF NOT EXISTS "data_import_mappings_tenant_key_uq" ON "data_import_mappings" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "data_import_mappings_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "data_import_mappings"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: data_import_mappings.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "data_import_runs_tenant_key_uq" ON "data_import_runs" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "data_import_runs_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "data_import_runs"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: data_import_runs.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "schedule_feeds_tenant_key_uq" ON "schedule_feeds" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "schedule_feeds_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "schedule_feeds"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: schedule_feeds.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sync_conflicts_tenant_key_uq" ON "sync_conflicts" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "sync_conflicts_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "sync_conflicts"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: sync_conflicts.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sync_connections_tenant_key_uq" ON "sync_connections" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "sync_connections_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "sync_connections"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: sync_connections.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sync_records_tenant_key_uq" ON "sync_records" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "sync_records_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "sync_records"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: sync_records.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sync_runs_tenant_key_uq" ON "sync_runs" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "sync_runs_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "sync_runs"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: sync_runs.tenant_id');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "data_import_mappings_tenant_refs_insert"
BEFORE INSERT ON "data_import_mappings"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: data_import_mappings.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "data_import_mappings_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "created_by_user_id" ON "data_import_mappings"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: data_import_mappings.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "data_import_runs_tenant_refs_insert"
BEFORE INSERT ON "data_import_runs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: data_import_runs.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: data_import_runs.actor_user_id') WHERE NEW."actor_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "data_import_runs_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "actor_user_id" ON "data_import_runs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: data_import_runs.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: data_import_runs.actor_user_id') WHERE NEW."actor_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "schedule_feeds_tenant_refs_insert"
BEFORE INSERT ON "schedule_feeds"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: schedule_feeds.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: schedule_feeds.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: schedule_feeds.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "schedule_feeds_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "staff_id", "branch_id", "created_by_user_id" ON "schedule_feeds"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: schedule_feeds.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: schedule_feeds.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: schedule_feeds.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "sync_conflicts_tenant_refs_insert"
BEFORE INSERT ON "sync_conflicts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_conflicts.connection_id') WHERE NEW."connection_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "sync_connections" p WHERE p."id" = NEW."connection_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_conflicts.local_id') WHERE NEW."local_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."local_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."local_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "check_ins" p WHERE p."id" = NEW."local_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_conflicts.resolved_by_user_id') WHERE NEW."resolved_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."resolved_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_conflicts.run_id') WHERE NEW."run_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "sync_runs" p WHERE p."id" = NEW."run_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "sync_conflicts_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "connection_id", "local_id", "resolved_by_user_id", "run_id" ON "sync_conflicts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_conflicts.connection_id') WHERE NEW."connection_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "sync_connections" p WHERE p."id" = NEW."connection_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_conflicts.local_id') WHERE NEW."local_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."local_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."local_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "check_ins" p WHERE p."id" = NEW."local_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_conflicts.resolved_by_user_id') WHERE NEW."resolved_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."resolved_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_conflicts.run_id') WHERE NEW."run_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "sync_runs" p WHERE p."id" = NEW."run_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "sync_connections_tenant_refs_insert"
BEFORE INSERT ON "sync_connections"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_connections.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_connections.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "sync_connections_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "created_by_user_id" ON "sync_connections"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_connections.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_connections.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "sync_records_tenant_refs_insert"
BEFORE INSERT ON "sync_records"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_records.connection_id') WHERE NEW."connection_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "sync_connections" p WHERE p."id" = NEW."connection_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_records.local_id') WHERE NEW."local_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."local_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."local_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "check_ins" p WHERE p."id" = NEW."local_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "sync_records_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "connection_id", "local_id" ON "sync_records"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_records.connection_id') WHERE NEW."connection_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "sync_connections" p WHERE p."id" = NEW."connection_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_records.local_id') WHERE NEW."local_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."local_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."local_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "check_ins" p WHERE p."id" = NEW."local_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "sync_runs_tenant_refs_insert"
BEFORE INSERT ON "sync_runs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_runs.connection_id') WHERE NEW."connection_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "sync_connections" p WHERE p."id" = NEW."connection_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_runs.actor_user_id') WHERE NEW."actor_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "sync_runs_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "connection_id", "actor_user_id" ON "sync_runs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_runs.connection_id') WHERE NEW."connection_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "sync_connections" p WHERE p."id" = NEW."connection_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sync_runs.actor_user_id') WHERE NEW."actor_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
