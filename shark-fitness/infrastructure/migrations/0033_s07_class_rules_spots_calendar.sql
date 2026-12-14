CREATE TABLE `booking_blocks` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`branch_id` text NOT NULL,
	`member_id` text NOT NULL,
	`trigger_booking_id` text NOT NULL,
	`strikes` integer NOT NULL,
	`starts_at` integer NOT NULL,
	`ends_at` integer NOT NULL,
	`cleared_at` integer,
	`cleared_by_id` text,
	`cleared_reason` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `booking_blocks_trigger_uq` ON `booking_blocks` (`tenant_id`,`trigger_booking_id`);--> statement-breakpoint
CREATE INDEX `booking_blocks_member_idx` ON `booking_blocks` (`tenant_id`,`member_id`,`ends_at`);--> statement-breakpoint
CREATE TABLE `calendar_feeds` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`member_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`revoked_at` integer,
	`last_used_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_feeds_token_uq` ON `calendar_feeds` (`token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_feeds_live_uq` ON `calendar_feeds` (`tenant_id`,`member_id`) WHERE revoked_at is null;--> statement-breakpoint
CREATE TABLE `class_fees` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`branch_id` text NOT NULL,
	`member_id` text NOT NULL,
	`booking_id` text NOT NULL,
	`session_id` text NOT NULL,
	`kind` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`invoice_id` text,
	`state` text DEFAULT 'invoiced' NOT NULL,
	`waived_by_id` text,
	`waived_reason` text,
	`waived_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `class_fees_booking_uq` ON `class_fees` (`tenant_id`,`booking_id`,`kind`);--> statement-breakpoint
CREATE INDEX `class_fees_state_idx` ON `class_fees` (`tenant_id`,`state`,`created_at`);--> statement-breakpoint
ALTER TABLE `bookings` ADD `spot_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `bookings_live_spot_uq` ON `bookings` (`session_id`,`spot_id`) WHERE spot_id is not null and state in ('held', 'confirmed', 'attended');--> statement-breakpoint
ALTER TABLE `class_series` ADD `spot_layout` text;--> statement-breakpoint
ALTER TABLE `class_sessions` ADD `spot_layout` text;--> statement-breakpoint
ALTER TABLE `rooms` ADD `spot_layout` text;--> statement-breakpoint
ALTER TABLE `waitlist_entries` ADD `priority_tier` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Hand-written below this line (the statements above are drizzle-kit generate output).
-- Tenant guards (ADR 0006): pnpm -F @shark/api db:tenant-guards, filtered to the three new tables. bookings.spot_id
-- is a label inside the session's spot layout, not a reference (NOT_TENANT_REFERENCES), so its triggers are unchanged.
CREATE UNIQUE INDEX IF NOT EXISTS "booking_blocks_tenant_key_uq" ON "booking_blocks" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "booking_blocks_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "booking_blocks"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: booking_blocks.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "calendar_feeds_tenant_key_uq" ON "calendar_feeds" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "calendar_feeds_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "calendar_feeds"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: calendar_feeds.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "class_fees_tenant_key_uq" ON "class_fees" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "class_fees_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "class_fees"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: class_fees.tenant_id');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "booking_blocks_tenant_refs_insert"
BEFORE INSERT ON "booking_blocks"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: booking_blocks.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: booking_blocks.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: booking_blocks.trigger_booking_id') WHERE NEW."trigger_booking_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "bookings" p WHERE p."id" = NEW."trigger_booking_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: booking_blocks.cleared_by_id') WHERE NEW."cleared_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."cleared_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."cleared_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "booking_blocks_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "trigger_booking_id", "cleared_by_id" ON "booking_blocks"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: booking_blocks.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: booking_blocks.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: booking_blocks.trigger_booking_id') WHERE NEW."trigger_booking_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "bookings" p WHERE p."id" = NEW."trigger_booking_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: booking_blocks.cleared_by_id') WHERE NEW."cleared_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."cleared_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."cleared_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "calendar_feeds_tenant_refs_insert"
BEFORE INSERT ON "calendar_feeds"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: calendar_feeds.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "calendar_feeds_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id" ON "calendar_feeds"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: calendar_feeds.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "class_fees_tenant_refs_insert"
BEFORE INSERT ON "class_fees"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_fees.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_fees.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_fees.booking_id') WHERE NEW."booking_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "bookings" p WHERE p."id" = NEW."booking_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_fees.session_id') WHERE NEW."session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."session_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_fees.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_fees.waived_by_id') WHERE NEW."waived_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."waived_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."waived_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "class_fees_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "booking_id", "session_id", "invoice_id", "waived_by_id" ON "class_fees"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_fees.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_fees.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_fees.booking_id') WHERE NEW."booking_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "bookings" p WHERE p."id" = NEW."booking_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_fees.session_id') WHERE NEW."session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."session_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_fees.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_fees.waived_by_id') WHERE NEW."waived_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."waived_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."waived_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
