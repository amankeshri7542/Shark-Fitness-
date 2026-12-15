CREATE TABLE `announcement_reads` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`post_id` text NOT NULL,
	`member_id` text NOT NULL,
	`read_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `announcement_reads_uq` ON `announcement_reads` (`post_id`,`member_id`);--> statement-breakpoint
CREATE INDEX `announcement_reads_post_idx` ON `announcement_reads` (`tenant_id`,`post_id`);--> statement-breakpoint
CREATE INDEX `announcement_reads_member_idx` ON `announcement_reads` (`tenant_id`,`member_id`);--> statement-breakpoint
CREATE TABLE `notification_preferences` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`matrix` text NOT NULL,
	`quiet_from` text,
	`quiet_to` text,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notification_preferences_user_uq` ON `notification_preferences` (`tenant_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `poll_options` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`poll_id` text NOT NULL,
	`position` integer NOT NULL,
	`label` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `poll_options_position_uq` ON `poll_options` (`poll_id`,`position`);--> statement-breakpoint
CREATE TABLE `poll_votes` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`poll_id` text NOT NULL,
	`option_id` text NOT NULL,
	`member_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `poll_votes_member_uq` ON `poll_votes` (`poll_id`,`member_id`);--> statement-breakpoint
CREATE INDEX `poll_votes_poll_idx` ON `poll_votes` (`tenant_id`,`poll_id`,`option_id`);--> statement-breakpoint
CREATE TABLE `polls` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`branch_id` text,
	`question` text NOT NULL,
	`closes_at` integer NOT NULL,
	`created_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`withdrawn_at` integer,
	`withdrawn_by_user_id` text
);
--> statement-breakpoint
CREATE INDEX `polls_tenant_idx` ON `polls` (`tenant_id`,`branch_id`,`closes_at`);--> statement-breakpoint
CREATE TABLE `pr_high_fives` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`record_id` text NOT NULL,
	`member_id` text NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pr_high_fives_uq` ON `pr_high_fives` (`record_id`,`member_id`);--> statement-breakpoint
CREATE INDEX `pr_high_fives_record_idx` ON `pr_high_fives` (`tenant_id`,`record_id`);--> statement-breakpoint
CREATE TABLE `wearable_imports` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`member_id` text NOT NULL,
	`source` text NOT NULL,
	`file_sha256` text NOT NULL,
	`byte_size` integer NOT NULL,
	`state` text NOT NULL,
	`error_code` text,
	`days_found` integer DEFAULT 0 NOT NULL,
	`created` integer DEFAULT 0 NOT NULL,
	`updated` integer DEFAULT 0 NOT NULL,
	`unchanged` integer DEFAULT 0 NOT NULL,
	`kept` integer DEFAULT 0 NOT NULL,
	`rejected` integer DEFAULT 0 NOT NULL,
	`out_of_range` integer DEFAULT 0 NOT NULL,
	`first_date` text,
	`last_date` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `wearable_imports_member_idx` ON `wearable_imports` (`tenant_id`,`member_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `wearable_imports_file_uq` ON `wearable_imports` (`tenant_id`,`member_id`,`source`,`file_sha256`) WHERE state = 'completed';--> statement-breakpoint
ALTER TABLE `privacy_requests` ADD `correction_field` text;--> statement-breakpoint
ALTER TABLE `privacy_requests` ADD `correction_value` text;--> statement-breakpoint
-- Hand-written below this line (the statements above are drizzle-kit generate output).
-- Tenant guards (ADR 0006): pnpm -F @shark/api db:tenant-guards, filtered to the seven new tables. The two columns
-- privacy_requests gained hold text, not references, so its triggers are unchanged.
CREATE UNIQUE INDEX IF NOT EXISTS "announcement_reads_tenant_key_uq" ON "announcement_reads" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "announcement_reads_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "announcement_reads"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: announcement_reads.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "notification_preferences_tenant_key_uq" ON "notification_preferences" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "notification_preferences_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "notification_preferences"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: notification_preferences.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "poll_options_tenant_key_uq" ON "poll_options" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "poll_options_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "poll_options"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: poll_options.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "poll_votes_tenant_key_uq" ON "poll_votes" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "poll_votes_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "poll_votes"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: poll_votes.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "polls_tenant_key_uq" ON "polls" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "polls_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "polls"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: polls.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "pr_high_fives_tenant_key_uq" ON "pr_high_fives" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "pr_high_fives_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "pr_high_fives"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: pr_high_fives.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "wearable_imports_tenant_key_uq" ON "wearable_imports" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "wearable_imports_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "wearable_imports"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: wearable_imports.tenant_id');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "announcement_reads_tenant_refs_insert"
BEFORE INSERT ON "announcement_reads"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: announcement_reads.post_id') WHERE NEW."post_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "posts" p WHERE p."id" = NEW."post_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: announcement_reads.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "announcement_reads_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "post_id", "member_id" ON "announcement_reads"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: announcement_reads.post_id') WHERE NEW."post_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "posts" p WHERE p."id" = NEW."post_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: announcement_reads.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "notification_preferences_tenant_refs_insert"
BEFORE INSERT ON "notification_preferences"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_preferences.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "notification_preferences_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "user_id" ON "notification_preferences"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_preferences.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "poll_options_tenant_refs_insert"
BEFORE INSERT ON "poll_options"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: poll_options.poll_id') WHERE NEW."poll_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "polls" p WHERE p."id" = NEW."poll_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "poll_options_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "poll_id" ON "poll_options"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: poll_options.poll_id') WHERE NEW."poll_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "polls" p WHERE p."id" = NEW."poll_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "poll_votes_tenant_refs_insert"
BEFORE INSERT ON "poll_votes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: poll_votes.poll_id') WHERE NEW."poll_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "polls" p WHERE p."id" = NEW."poll_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: poll_votes.option_id') WHERE NEW."option_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "poll_options" p WHERE p."id" = NEW."option_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: poll_votes.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "poll_votes_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "poll_id", "option_id", "member_id" ON "poll_votes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: poll_votes.poll_id') WHERE NEW."poll_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "polls" p WHERE p."id" = NEW."poll_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: poll_votes.option_id') WHERE NEW."option_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "poll_options" p WHERE p."id" = NEW."option_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: poll_votes.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "polls_tenant_refs_insert"
BEFORE INSERT ON "polls"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: polls.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: polls.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: polls.withdrawn_by_user_id') WHERE NEW."withdrawn_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."withdrawn_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "polls_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "created_by_user_id", "withdrawn_by_user_id" ON "polls"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: polls.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: polls.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: polls.withdrawn_by_user_id') WHERE NEW."withdrawn_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."withdrawn_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "pr_high_fives_tenant_refs_insert"
BEFORE INSERT ON "pr_high_fives"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pr_high_fives.record_id') WHERE NEW."record_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "personal_records" p WHERE p."id" = NEW."record_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pr_high_fives.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "pr_high_fives_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "record_id", "member_id" ON "pr_high_fives"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pr_high_fives.record_id') WHERE NEW."record_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "personal_records" p WHERE p."id" = NEW."record_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pr_high_fives.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "wearable_imports_tenant_refs_insert"
BEFORE INSERT ON "wearable_imports"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: wearable_imports.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "wearable_imports_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id" ON "wearable_imports"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: wearable_imports.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
