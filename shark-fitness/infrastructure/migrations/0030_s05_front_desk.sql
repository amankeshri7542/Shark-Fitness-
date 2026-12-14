CREATE TABLE `device_enrollments` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`device_id` text NOT NULL,
	`member_id` text NOT NULL,
	`device_user_id` text NOT NULL,
	`state` text NOT NULL,
	`last_pushed_at` integer,
	`created_by_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `device_enrollments_user_uq` ON `device_enrollments` (`tenant_id`,`device_id`,`device_user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `device_enrollments_member_uq` ON `device_enrollments` (`tenant_id`,`device_id`,`member_id`);--> statement-breakpoint
CREATE TABLE `device_punches` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`device_id` text NOT NULL,
	`branch_id` text NOT NULL,
	`device_user_id` text NOT NULL,
	`punched_at` integer NOT NULL,
	`received_at` integer NOT NULL,
	`member_id` text,
	`check_in_id` text,
	`outcome` text NOT NULL,
	`decision` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `device_punches_once_uq` ON `device_punches` (`tenant_id`,`device_id`,`device_user_id`,`punched_at`);--> statement-breakpoint
CREATE INDEX `device_punches_recent_idx` ON `device_punches` (`tenant_id`,`device_id`,`received_at`);--> statement-breakpoint
CREATE TABLE `devices` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`branch_id` text NOT NULL,
	`vendor` text NOT NULL,
	`name` text NOT NULL,
	`state` text DEFAULT 'active' NOT NULL,
	`key_hash` text NOT NULL,
	`key_hint` text NOT NULL,
	`key_rotated_at` integer NOT NULL,
	`last_seen_at` integer,
	`last_sync` text,
	`created_by_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `devices_branch_idx` ON `devices` (`tenant_id`,`branch_id`);--> statement-breakpoint
CREATE TABLE `guest_visits` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`branch_id` text NOT NULL,
	`host_member_id` text NOT NULL,
	`host_membership_id` text,
	`source_product_id` text,
	`guest_name` text NOT NULL,
	`guest_phone` text,
	`guest_phone_normalized` text,
	`visit_on` text NOT NULL,
	`month` text NOT NULL,
	`check_in_id` text NOT NULL,
	`waiver_recorded` integer DEFAULT false NOT NULL,
	`id_checked` integer DEFAULT false NOT NULL,
	`staff_id` text,
	`staff_name` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `guest_visits_host_month_idx` ON `guest_visits` (`tenant_id`,`host_member_id`,`month`);--> statement-breakpoint
CREATE INDEX `guest_visits_branch_day_idx` ON `guest_visits` (`tenant_id`,`branch_id`,`visit_on`);--> statement-breakpoint
CREATE TABLE `staff_clock_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`staff_id` text NOT NULL,
	`branch_id` text NOT NULL,
	`shift_id` text,
	`clock_in_at` integer NOT NULL,
	`clock_out_at` integer,
	`source` text NOT NULL,
	`note` text,
	`corrected_at` integer,
	`corrected_by_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `staff_clock_entries_staff_idx` ON `staff_clock_entries` (`tenant_id`,`staff_id`,`clock_in_at`);--> statement-breakpoint
CREATE INDEX `staff_clock_entries_branch_idx` ON `staff_clock_entries` (`tenant_id`,`branch_id`,`clock_in_at`);--> statement-breakpoint
-- Hand-written below this line (the tables above are drizzle-kit generate output).
-- One open clock entry per member of staff: a second clock-in cannot slip past the service check.
CREATE UNIQUE INDEX `staff_clock_entries_open_uq` ON `staff_clock_entries` (`tenant_id`,`staff_id`) WHERE `clock_out_at` IS NULL;
--> statement-breakpoint
-- Tenant guards (ADR 0006) for the five new tables: pnpm -F @shark/api db:tenant-guards, filtered to them.
CREATE UNIQUE INDEX IF NOT EXISTS "device_enrollments_tenant_key_uq" ON "device_enrollments" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "device_enrollments_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "device_enrollments"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: device_enrollments.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "device_punches_tenant_key_uq" ON "device_punches" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "device_punches_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "device_punches"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: device_punches.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "devices_tenant_key_uq" ON "devices" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "devices_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "devices"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: devices.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "guest_visits_tenant_key_uq" ON "guest_visits" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "guest_visits_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "guest_visits"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: guest_visits.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "staff_clock_entries_tenant_key_uq" ON "staff_clock_entries" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "staff_clock_entries_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "staff_clock_entries"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: staff_clock_entries.tenant_id');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "device_enrollments_tenant_refs_insert"
BEFORE INSERT ON "device_enrollments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: device_enrollments.device_id') WHERE NEW."device_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "devices" p WHERE p."id" = NEW."device_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: device_enrollments.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: device_enrollments.created_by_id') WHERE NEW."created_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "device_enrollments_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "device_id", "member_id", "created_by_id" ON "device_enrollments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: device_enrollments.device_id') WHERE NEW."device_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "devices" p WHERE p."id" = NEW."device_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: device_enrollments.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: device_enrollments.created_by_id') WHERE NEW."created_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "device_punches_tenant_refs_insert"
BEFORE INSERT ON "device_punches"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: device_punches.device_id') WHERE NEW."device_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "devices" p WHERE p."id" = NEW."device_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: device_punches.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: device_punches.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: device_punches.check_in_id') WHERE NEW."check_in_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "check_ins" p WHERE p."id" = NEW."check_in_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "device_punches_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "device_id", "branch_id", "member_id", "check_in_id" ON "device_punches"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: device_punches.device_id') WHERE NEW."device_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "devices" p WHERE p."id" = NEW."device_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: device_punches.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: device_punches.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: device_punches.check_in_id') WHERE NEW."check_in_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "check_ins" p WHERE p."id" = NEW."check_in_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "devices_tenant_refs_insert"
BEFORE INSERT ON "devices"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: devices.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: devices.created_by_id') WHERE NEW."created_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "devices_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "created_by_id" ON "devices"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: devices.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: devices.created_by_id') WHERE NEW."created_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "guest_visits_tenant_refs_insert"
BEFORE INSERT ON "guest_visits"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guest_visits.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guest_visits.host_member_id') WHERE NEW."host_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."host_member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guest_visits.host_membership_id') WHERE NEW."host_membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."host_membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guest_visits.source_product_id') WHERE NEW."source_product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."source_product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guest_visits.check_in_id') WHERE NEW."check_in_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "check_ins" p WHERE p."id" = NEW."check_in_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guest_visits.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "guest_visits_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "host_member_id", "host_membership_id", "source_product_id", "check_in_id", "staff_id" ON "guest_visits"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guest_visits.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guest_visits.host_member_id') WHERE NEW."host_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."host_member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guest_visits.host_membership_id') WHERE NEW."host_membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."host_membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guest_visits.source_product_id') WHERE NEW."source_product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."source_product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guest_visits.check_in_id') WHERE NEW."check_in_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "check_ins" p WHERE p."id" = NEW."check_in_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: guest_visits.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "staff_clock_entries_tenant_refs_insert"
BEFORE INSERT ON "staff_clock_entries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: staff_clock_entries.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: staff_clock_entries.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: staff_clock_entries.shift_id') WHERE NEW."shift_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "shifts" p WHERE p."id" = NEW."shift_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: staff_clock_entries.corrected_by_id') WHERE NEW."corrected_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."corrected_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."corrected_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "staff_clock_entries_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "staff_id", "branch_id", "shift_id", "corrected_by_id" ON "staff_clock_entries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: staff_clock_entries.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: staff_clock_entries.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: staff_clock_entries.shift_id') WHERE NEW."shift_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "shifts" p WHERE p."id" = NEW."shift_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: staff_clock_entries.corrected_by_id') WHERE NEW."corrected_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."corrected_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."corrected_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
