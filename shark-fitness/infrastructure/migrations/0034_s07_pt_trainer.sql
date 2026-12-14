CREATE TABLE `diet_plans` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`member_id` text NOT NULL,
	`trainer_id` text NOT NULL,
	`version` integer NOT NULL,
	`kcal` integer,
	`protein_g` integer,
	`carbs_g` integer,
	`fat_g` integer,
	`water_ml` integer,
	`meals` text NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`state` text DEFAULT 'active' NOT NULL,
	`created_by_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`ended_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `diet_plans_member_version_uq` ON `diet_plans` (`tenant_id`,`member_id`,`version`);--> statement-breakpoint
CREATE INDEX `diet_plans_member_idx` ON `diet_plans` (`tenant_id`,`member_id`,`state`);--> statement-breakpoint
CREATE TABLE `trainer_availability` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`branch_id` text NOT NULL,
	`trainer_id` text NOT NULL,
	`weekday` integer NOT NULL,
	`start_minute` integer NOT NULL,
	`end_minute` integer NOT NULL,
	`slot_minutes` integer NOT NULL,
	`state` text DEFAULT 'active' NOT NULL,
	`created_by_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `trainer_availability_trainer_idx` ON `trainer_availability` (`tenant_id`,`trainer_id`,`branch_id`,`state`);--> statement-breakpoint
CREATE TABLE `trainer_availability_exceptions` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`branch_id` text NOT NULL,
	`trainer_id` text NOT NULL,
	`on_date` text NOT NULL,
	`kind` text NOT NULL,
	`start_minute` integer,
	`end_minute` integer,
	`slot_minutes` integer,
	`reason` text,
	`state` text DEFAULT 'active' NOT NULL,
	`created_by_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `trainer_avail_exc_trainer_idx` ON `trainer_availability_exceptions` (`tenant_id`,`trainer_id`,`on_date`);--> statement-breakpoint
CREATE TABLE `trainer_notes` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`branch_id` text NOT NULL,
	`member_id` text NOT NULL,
	`author_staff_id` text NOT NULL,
	`body` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `trainer_notes_member_idx` ON `trainer_notes` (`tenant_id`,`member_id`,`created_at`);--> statement-breakpoint
DROP INDEX `measurements_uq`;--> statement-breakpoint
ALTER TABLE `measurements` ADD `recorded_by_staff_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `measurements_uq` ON `measurements` (`member_id`,`taken_on`,`source`);--> statement-breakpoint
ALTER TABLE `products` ADD `trainer_id` text;--> statement-breakpoint
ALTER TABLE `appointments` ADD `source` text DEFAULT 'log' NOT NULL;--> statement-breakpoint
ALTER TABLE `appointments` ADD `booked_by` text;--> statement-breakpoint
ALTER TABLE `appointments` ADD `booked_by_user_id` text;--> statement-breakpoint
ALTER TABLE `appointments` ADD `idempotency_key` text;--> statement-breakpoint
ALTER TABLE `appointments` ADD `credit_state` text;--> statement-breakpoint
ALTER TABLE `appointments` ADD `booking_note` text;--> statement-breakpoint
ALTER TABLE `appointments` ADD `cancelled_at` integer;--> statement-breakpoint
ALTER TABLE `appointments` ADD `cancelled_by_user_id` text;--> statement-breakpoint
ALTER TABLE `appointments` ADD `cancel_reason` text;--> statement-breakpoint
ALTER TABLE `appointments` ADD `completed_at` integer;--> statement-breakpoint
ALTER TABLE `appointments` ADD `completed_by_user_id` text;--> statement-breakpoint
ALTER TABLE `appointments` ADD `updated_at` integer;--> statement-breakpoint
CREATE INDEX `appointments_member_idx` ON `appointments` (`tenant_id`,`member_id`,`starts_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `appointments_idem_uq` ON `appointments` (`tenant_id`,`idempotency_key`);--> statement-breakpoint
ALTER TABLE `credit_packs` ADD `trainer_id` text;--> statement-breakpoint
-- Hand-written below this line (the statements above are drizzle-kit generate output).
-- Tenant guards (ADR 0006): pnpm -F @shark/api db:tenant-guards, filtered to the four new tables and the four
-- tables that gained reference columns (their reference triggers are recreated to include them; `products` had
-- none before).
CREATE UNIQUE INDEX IF NOT EXISTS "diet_plans_tenant_key_uq" ON "diet_plans" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "diet_plans_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "diet_plans"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: diet_plans.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "trainer_availability_tenant_key_uq" ON "trainer_availability" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "trainer_availability_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "trainer_availability"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: trainer_availability.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "trainer_availability_exceptions_tenant_key_uq" ON "trainer_availability_exceptions" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "trainer_availability_exceptions_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "trainer_availability_exceptions"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: trainer_availability_exceptions.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "trainer_notes_tenant_key_uq" ON "trainer_notes" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "trainer_notes_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "trainer_notes"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: trainer_notes.tenant_id');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "appointments_tenant_refs_insert";
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "appointments_tenant_refs_insert"
BEFORE INSERT ON "appointments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.booked_by_user_id') WHERE NEW."booked_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."booked_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.cancelled_by_user_id') WHERE NEW."cancelled_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."cancelled_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.completed_by_user_id') WHERE NEW."completed_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."completed_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "appointments_tenant_refs_update";
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "appointments_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "trainer_id", "booked_by_user_id", "cancelled_by_user_id", "completed_by_user_id" ON "appointments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.booked_by_user_id') WHERE NEW."booked_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."booked_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.cancelled_by_user_id') WHERE NEW."cancelled_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."cancelled_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.completed_by_user_id') WHERE NEW."completed_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."completed_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "credit_packs_tenant_refs_insert";
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "credit_packs_tenant_refs_insert"
BEFORE INSERT ON "credit_packs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "credit_packs_tenant_refs_update";
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "credit_packs_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "product_id", "invoice_id", "trainer_id" ON "credit_packs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "diet_plans_tenant_refs_insert"
BEFORE INSERT ON "diet_plans"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: diet_plans.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: diet_plans.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: diet_plans.created_by_id') WHERE NEW."created_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "diet_plans_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "trainer_id", "created_by_id" ON "diet_plans"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: diet_plans.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: diet_plans.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: diet_plans.created_by_id') WHERE NEW."created_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "measurements_tenant_refs_insert";
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "measurements_tenant_refs_insert"
BEFORE INSERT ON "measurements"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: measurements.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: measurements.recorded_by_staff_id') WHERE NEW."recorded_by_staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."recorded_by_staff_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "measurements_tenant_refs_update";
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "measurements_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "recorded_by_staff_id" ON "measurements"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: measurements.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: measurements.recorded_by_staff_id') WHERE NEW."recorded_by_staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."recorded_by_staff_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "products_tenant_refs_insert";
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "products_tenant_refs_insert"
BEFORE INSERT ON "products"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: products.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "products_tenant_refs_update";
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "products_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "trainer_id" ON "products"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: products.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "trainer_availability_tenant_refs_insert"
BEFORE INSERT ON "trainer_availability"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_availability.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_availability.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_availability.created_by_id') WHERE NEW."created_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "trainer_availability_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "trainer_id", "created_by_id" ON "trainer_availability"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_availability.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_availability.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_availability.created_by_id') WHERE NEW."created_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "trainer_availability_exceptions_tenant_refs_insert"
BEFORE INSERT ON "trainer_availability_exceptions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_availability_exceptions.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_availability_exceptions.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_availability_exceptions.created_by_id') WHERE NEW."created_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "trainer_availability_exceptions_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "trainer_id", "created_by_id" ON "trainer_availability_exceptions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_availability_exceptions.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_availability_exceptions.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_availability_exceptions.created_by_id') WHERE NEW."created_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "trainer_notes_tenant_refs_insert"
BEFORE INSERT ON "trainer_notes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_notes.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_notes.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_notes.author_staff_id') WHERE NEW."author_staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."author_staff_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "trainer_notes_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "author_staff_id" ON "trainer_notes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_notes.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_notes.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: trainer_notes.author_staff_id') WHERE NEW."author_staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."author_staff_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
-- S07: a trainer cannot be double-booked. A PT booking made ahead (`source = 'booking'`) that is booked,
-- attended or a no-show holds its trainer's time; another such booking for the same trainer may not overlap it.
-- Checked here, inside the inserting transaction, so two requests for the same slot cannot both succeed whatever
-- the service checked first. Sessions logged after the fact (`source = 'log'`) are records, not holds.
CREATE TRIGGER IF NOT EXISTS "appointments_pt_no_double_booking_insert"
BEFORE INSERT ON "appointments"
WHEN NEW."source" = 'booking' AND NEW."state" IN ('booked', 'attended', 'no_show')
BEGIN
  SELECT RAISE(ABORT, 'PT_TRAINER_DOUBLE_BOOKED')
  WHERE EXISTS (
    SELECT 1 FROM "appointments" a
    WHERE a."tenant_id" = NEW."tenant_id" AND a."trainer_id" = NEW."trainer_id" AND a."source" = 'booking'
      AND a."state" IN ('booked', 'attended', 'no_show')
      AND a."starts_at" < NEW."ends_at" AND a."ends_at" > NEW."starts_at"
  );
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "appointments_pt_no_double_booking_update"
BEFORE UPDATE OF "trainer_id", "starts_at", "ends_at", "state", "source" ON "appointments"
WHEN NEW."source" = 'booking' AND NEW."state" IN ('booked', 'attended', 'no_show')
BEGIN
  SELECT RAISE(ABORT, 'PT_TRAINER_DOUBLE_BOOKED')
  WHERE EXISTS (
    SELECT 1 FROM "appointments" a
    WHERE a."id" <> NEW."id" AND a."tenant_id" = NEW."tenant_id" AND a."trainer_id" = NEW."trainer_id"
      AND a."source" = 'booking' AND a."state" IN ('booked', 'attended', 'no_show')
      AND a."starts_at" < NEW."ends_at" AND a."ends_at" > NEW."starts_at"
  );
END;
