CREATE TABLE `consent_events` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`purpose` text NOT NULL,
	`granted` integer NOT NULL,
	`consent_version` text NOT NULL,
	`notice_version` integer,
	`channel` text NOT NULL,
	`actor_user_id` text,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `consent_events_user_idx` ON `consent_events` (`tenant_id`,`user_id`,`at`);--> statement-breakpoint
CREATE TABLE `guardian_consents` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`member_id` text NOT NULL,
	`guardian_name` text NOT NULL,
	`relationship` text NOT NULL,
	`contact` text,
	`verification_method` text NOT NULL,
	`verification_note` text NOT NULL,
	`state` text DEFAULT 'active' NOT NULL,
	`recorded_by_user_id` text NOT NULL,
	`recorded_at` integer NOT NULL,
	`withdrawn_at` integer,
	`withdrawn_by_user_id` text
);
--> statement-breakpoint
CREATE INDEX `guardian_consents_member_idx` ON `guardian_consents` (`tenant_id`,`member_id`,`state`);--> statement-breakpoint
CREATE TABLE `health_notes` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`member_id` text NOT NULL,
	`kind` text NOT NULL,
	`body_ciphertext` text NOT NULL,
	`author` text NOT NULL,
	`created_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX `health_notes_member_idx` ON `health_notes` (`tenant_id`,`member_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `notice_acceptances` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`notice_id` text NOT NULL,
	`version` integer NOT NULL,
	`channel` text NOT NULL,
	`accepted_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notice_acceptances_user_version_uq` ON `notice_acceptances` (`tenant_id`,`user_id`,`version`);--> statement-breakpoint
CREATE INDEX `notice_acceptances_user_idx` ON `notice_acceptances` (`tenant_id`,`user_id`,`accepted_at`);--> statement-breakpoint
CREATE TABLE `privacy_download_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`request_id` text NOT NULL,
	`artifact_id` text NOT NULL,
	`user_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `privacy_download_grants_request_idx` ON `privacy_download_grants` (`tenant_id`,`request_id`);--> statement-breakpoint
CREATE TABLE `privacy_incidents` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`detected_at` integer NOT NULL,
	`contained_at` integer,
	`board_notified_at` integer,
	`people_notified_at` integer,
	`closed_at` integer,
	`affected_count` integer,
	`data_categories` text NOT NULL,
	`log` text NOT NULL,
	`created_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `privacy_incidents_tenant_idx` ON `privacy_incidents` (`tenant_id`,`state`);--> statement-breakpoint
CREATE TABLE `privacy_notices` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`version` integer NOT NULL,
	`state` text DEFAULT 'draft' NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`title_hi` text,
	`body_hi` text,
	`published_at` integer,
	`published_by_user_id` text,
	`retired_at` integer,
	`created_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `privacy_notices_version_uq` ON `privacy_notices` (`tenant_id`,`version`);--> statement-breakpoint
CREATE TABLE `privacy_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`sla_days` text NOT NULL,
	`retention_days` text NOT NULL,
	`download_link_minutes` integer,
	`updated_by_user_id` text,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `privacy_settings_tenant_uq` ON `privacy_settings` (`tenant_id`);--> statement-breakpoint
CREATE TABLE `retention_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`mode` text NOT NULL,
	`result` text NOT NULL,
	`run_by_user_id` text,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `retention_runs_tenant_idx` ON `retention_runs` (`tenant_id`,`at`);--> statement-breakpoint
ALTER TABLE `consents` ADD `channel` text;--> statement-breakpoint
ALTER TABLE `consents` ADD `notice_version` integer;--> statement-breakpoint
ALTER TABLE `privacy_requests` ADD `nominee_name` text;--> statement-breakpoint
ALTER TABLE `privacy_requests` ADD `nominee_contact` text;--> statement-breakpoint
ALTER TABLE `privacy_requests` ADD `nominee_relationship` text;--> statement-breakpoint
ALTER TABLE `privacy_requests` ADD `identity_verified_at` integer;--> statement-breakpoint
ALTER TABLE `privacy_requests` ADD `identity_method` text;--> statement-breakpoint
ALTER TABLE `privacy_requests` ADD `identity_note` text;--> statement-breakpoint
ALTER TABLE `members` ADD `minor_flag` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- Hand-written below this line (the statements above are drizzle-kit generate output).
-- The consent ledger is append-only: a consent changes by adding an event, never by editing or deleting one.
CREATE TRIGGER IF NOT EXISTS "consent_events_no_update"
BEFORE UPDATE ON "consent_events"
BEGIN
  SELECT RAISE(ABORT, 'consent events are append-only');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "consent_events_no_delete"
BEFORE DELETE ON "consent_events"
BEGIN
  SELECT RAISE(ABORT, 'consent events are append-only');
END;
--> statement-breakpoint
-- A published privacy notice is what people accepted: its text and number never change afterwards (a change is a
-- new version), and it is never deleted. A draft may be edited or deleted.
CREATE TRIGGER IF NOT EXISTS "privacy_notices_published_frozen"
BEFORE UPDATE OF "version", "title", "body", "title_hi", "body_hi" ON "privacy_notices"
WHEN OLD."state" <> 'draft'
BEGIN
  SELECT RAISE(ABORT, 'a published privacy notice cannot be edited');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_notices_no_delete"
BEFORE DELETE ON "privacy_notices"
WHEN OLD."state" <> 'draft'
BEGIN
  SELECT RAISE(ABORT, 'a published privacy notice cannot be deleted');
END;
--> statement-breakpoint
-- Tenant guards (ADR 0006): pnpm -F @shark/api db:tenant-guards, filtered to the nine new tables. The new columns on
-- consents, privacy_requests and members are values, not references, so their triggers are unchanged.
-- They are created last on purpose: SQLite fires the most recently created BEFORE trigger first, so a cross-gym
-- reference is refused as TENANT_MISMATCH before any trigger above answers.
CREATE UNIQUE INDEX IF NOT EXISTS "consent_events_tenant_key_uq" ON "consent_events" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "consent_events_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "consent_events"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: consent_events.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "guardian_consents_tenant_key_uq" ON "guardian_consents" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "guardian_consents_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "guardian_consents"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: guardian_consents.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "health_notes_tenant_key_uq" ON "health_notes" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "health_notes_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "health_notes"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: health_notes.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "notice_acceptances_tenant_key_uq" ON "notice_acceptances" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "notice_acceptances_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "notice_acceptances"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: notice_acceptances.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "privacy_download_grants_tenant_key_uq" ON "privacy_download_grants" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_download_grants_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "privacy_download_grants"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: privacy_download_grants.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "privacy_incidents_tenant_key_uq" ON "privacy_incidents" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_incidents_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "privacy_incidents"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: privacy_incidents.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "privacy_notices_tenant_key_uq" ON "privacy_notices" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_notices_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "privacy_notices"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: privacy_notices.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "privacy_settings_tenant_key_uq" ON "privacy_settings" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_settings_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "privacy_settings"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: privacy_settings.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "retention_runs_tenant_key_uq" ON "retention_runs" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "retention_runs_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "retention_runs"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: retention_runs.tenant_id');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "consent_events_tenant_refs_insert"
BEFORE INSERT ON "consent_events"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: consent_events.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: consent_events.actor_user_id') WHERE NEW."actor_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "consent_events_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "user_id", "actor_user_id" ON "consent_events"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: consent_events.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: consent_events.actor_user_id') WHERE NEW."actor_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "guardian_consents_tenant_refs_insert"
BEFORE INSERT ON "guardian_consents"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guardian_consents.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guardian_consents.recorded_by_user_id') WHERE NEW."recorded_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."recorded_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guardian_consents.withdrawn_by_user_id') WHERE NEW."withdrawn_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."withdrawn_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "guardian_consents_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "recorded_by_user_id", "withdrawn_by_user_id" ON "guardian_consents"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guardian_consents.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guardian_consents.recorded_by_user_id') WHERE NEW."recorded_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."recorded_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guardian_consents.withdrawn_by_user_id') WHERE NEW."withdrawn_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."withdrawn_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "health_notes_tenant_refs_insert"
BEFORE INSERT ON "health_notes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: health_notes.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: health_notes.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "health_notes_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "created_by_user_id" ON "health_notes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: health_notes.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: health_notes.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "notice_acceptances_tenant_refs_insert"
BEFORE INSERT ON "notice_acceptances"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notice_acceptances.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notice_acceptances.notice_id') WHERE NEW."notice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "privacy_notices" p WHERE p."id" = NEW."notice_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "notice_acceptances_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "user_id", "notice_id" ON "notice_acceptances"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notice_acceptances.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notice_acceptances.notice_id') WHERE NEW."notice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "privacy_notices" p WHERE p."id" = NEW."notice_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_download_grants_tenant_refs_insert"
BEFORE INSERT ON "privacy_download_grants"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_download_grants.request_id') WHERE NEW."request_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "privacy_requests" p WHERE p."id" = NEW."request_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_download_grants.artifact_id') WHERE NEW."artifact_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "privacy_artifacts" p WHERE p."id" = NEW."artifact_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_download_grants.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_download_grants_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "request_id", "artifact_id", "user_id" ON "privacy_download_grants"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_download_grants.request_id') WHERE NEW."request_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "privacy_requests" p WHERE p."id" = NEW."request_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_download_grants.artifact_id') WHERE NEW."artifact_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "privacy_artifacts" p WHERE p."id" = NEW."artifact_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_download_grants.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_incidents_tenant_refs_insert"
BEFORE INSERT ON "privacy_incidents"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_incidents.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_incidents_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "created_by_user_id" ON "privacy_incidents"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_incidents.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_notices_tenant_refs_insert"
BEFORE INSERT ON "privacy_notices"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_notices.published_by_user_id') WHERE NEW."published_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."published_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_notices.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_notices_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "published_by_user_id", "created_by_user_id" ON "privacy_notices"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_notices.published_by_user_id') WHERE NEW."published_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."published_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_notices.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_settings_tenant_refs_insert"
BEFORE INSERT ON "privacy_settings"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_settings.updated_by_user_id') WHERE NEW."updated_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."updated_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_settings_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "updated_by_user_id" ON "privacy_settings"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_settings.updated_by_user_id') WHERE NEW."updated_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."updated_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "retention_runs_tenant_refs_insert"
BEFORE INSERT ON "retention_runs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: retention_runs.run_by_user_id') WHERE NEW."run_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."run_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "retention_runs_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "run_by_user_id" ON "retention_runs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: retention_runs.run_by_user_id') WHERE NEW."run_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."run_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
