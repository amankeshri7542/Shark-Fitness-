CREATE TABLE `campaigns` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`name` text NOT NULL,
	`code` text NOT NULL,
	`channel` text NOT NULL,
	`purpose` text NOT NULL,
	`template_id` text NOT NULL,
	`title` text NOT NULL,
	`audience_kind` text NOT NULL,
	`audience` text NOT NULL,
	`branch_ids` text NOT NULL,
	`state` text DEFAULT 'draft' NOT NULL,
	`scheduled_at` integer,
	`recipient_count` integer DEFAULT 0 NOT NULL,
	`excluded_count` integer DEFAULT 0 NOT NULL,
	`estimated_cost_minor` integer DEFAULT 0 NOT NULL,
	`approval_required` integer DEFAULT false NOT NULL,
	`approved_recipients` integer,
	`approved_by_user_id` text,
	`approved_at` integer,
	`last_dry_run_at` integer,
	`sent_at` integer,
	`cancelled_at` integer,
	`created_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `campaigns_code_uq` ON `campaigns` (`tenant_id`,`code`);--> statement-breakpoint
CREATE INDEX `campaigns_tenant_idx` ON `campaigns` (`tenant_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `message_templates` ADD `dlt_entity_id` text;--> statement-breakpoint
ALTER TABLE `message_templates` ADD `dlt_template_id` text;--> statement-breakpoint
ALTER TABLE `message_templates` ADD `sender_id` text;--> statement-breakpoint
ALTER TABLE `message_templates` ADD `dlt_approval_state` text DEFAULT 'draft' NOT NULL;--> statement-breakpoint
ALTER TABLE `notification_deliveries` ADD `lead_id` text;--> statement-breakpoint
CREATE INDEX `notification_deliveries_lead_idx` ON `notification_deliveries` (`tenant_id`,`lead_id`);--> statement-breakpoint
-- S06 tenant guards: the new campaigns table, and notification_deliveries gained lead_id, so its
-- reference triggers are replaced with the registry's current ones.
DROP TRIGGER IF EXISTS "notification_deliveries_tenant_refs_insert";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "notification_deliveries_tenant_refs_update";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "campaigns_tenant_key_uq" ON "campaigns" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "campaigns_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "campaigns"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: campaigns.tenant_id');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "campaigns_tenant_refs_insert"
BEFORE INSERT ON "campaigns"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: campaigns.template_id') WHERE NEW."template_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "message_templates" p WHERE p."id" = NEW."template_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: campaigns.approved_by_user_id') WHERE NEW."approved_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."approved_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: campaigns.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "campaigns_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "template_id", "approved_by_user_id", "created_by_user_id" ON "campaigns"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: campaigns.template_id') WHERE NEW."template_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "message_templates" p WHERE p."id" = NEW."template_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: campaigns.approved_by_user_id') WHERE NEW."approved_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."approved_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: campaigns.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "notification_deliveries_tenant_refs_insert"
BEFORE INSERT ON "notification_deliveries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.notification_id') WHERE NEW."notification_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "notifications" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.lead_id') WHERE NEW."lead_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."lead_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "notification_deliveries_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "user_id", "member_id", "notification_id", "lead_id" ON "notification_deliveries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.notification_id') WHERE NEW."notification_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "notifications" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.lead_id') WHERE NEW."lead_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."lead_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
