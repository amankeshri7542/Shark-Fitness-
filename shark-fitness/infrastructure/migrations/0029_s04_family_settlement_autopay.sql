CREATE TABLE `settlement_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`check_in_id` text NOT NULL,
	`member_id` text NOT NULL,
	`owing_branch_id` text NOT NULL,
	`owed_branch_id` text NOT NULL,
	`basis` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`currency` text DEFAULT 'INR' NOT NULL,
	`month` text NOT NULL,
	`visit_on` text NOT NULL,
	`entered_at` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `settlement_entries_check_in_uq` ON `settlement_entries` (`tenant_id`,`check_in_id`);--> statement-breakpoint
CREATE INDEX `settlement_entries_month_idx` ON `settlement_entries` (`tenant_id`,`month`,`owing_branch_id`,`owed_branch_id`);--> statement-breakpoint
CREATE TABLE `autopay_debits` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`mandate_id` text NOT NULL,
	`member_id` text NOT NULL,
	`membership_id` text NOT NULL,
	`due_on` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`currency` text DEFAULT 'INR' NOT NULL,
	`state` text NOT NULL,
	`notification_delivery_id` text,
	`notified_at` integer NOT NULL,
	`attempted_at` integer,
	`invoice_id` text,
	`new_membership_id` text,
	`payment_id` text,
	`provider_ref` text,
	`failure_code` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `autopay_debits_due_uq` ON `autopay_debits` (`tenant_id`,`mandate_id`,`due_on`);--> statement-breakpoint
CREATE INDEX `autopay_debits_state_idx` ON `autopay_debits` (`tenant_id`,`state`);--> statement-breakpoint
CREATE INDEX `autopay_debits_member_idx` ON `autopay_debits` (`tenant_id`,`member_id`);--> statement-breakpoint
CREATE TABLE `autopay_mandates` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`member_id` text NOT NULL,
	`provider` text NOT NULL,
	`provider_ref` text NOT NULL,
	`state` text NOT NULL,
	`max_amount_minor` integer NOT NULL,
	`currency` text DEFAULT 'INR' NOT NULL,
	`active_on` text,
	`created_by_id` text,
	`confirmed_at` integer,
	`cancelled_at` integer,
	`cancelled_by_id` text,
	`cancel_reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `autopay_mandates_member_idx` ON `autopay_mandates` (`tenant_id`,`member_id`,`state`);--> statement-breakpoint
CREATE UNIQUE INDEX `autopay_mandates_provider_ref_uq` ON `autopay_mandates` (`tenant_id`,`provider`,`provider_ref`);--> statement-breakpoint
ALTER TABLE `memberships` ADD `primary_membership_id` text;--> statement-breakpoint
CREATE INDEX `memberships_primary_idx` ON `memberships` (`tenant_id`,`primary_membership_id`);--> statement-breakpoint
ALTER TABLE `products` ADD `family` text DEFAULT '{"allowed":false,"maxMembers":1}' NOT NULL;--> statement-breakpoint
-- Hand-written below this line (the tables above are drizzle-kit generate output).
-- The settlement ledger is append-only, like credit_notes (0028): a correction is a new entry, never an edit.
CREATE TRIGGER settlement_entry_no_update BEFORE UPDATE ON settlement_entries BEGIN SELECT RAISE(ABORT, 'settlement entries are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER settlement_entry_no_delete BEFORE DELETE ON settlement_entries BEGIN SELECT RAISE(ABORT, 'settlement entries are immutable'); END;
--> statement-breakpoint
-- Tenant guards (ADR 0006) for the three new tables: pnpm -F @shark/api db:tenant-guards, filtered to them.
CREATE UNIQUE INDEX IF NOT EXISTS "autopay_debits_tenant_key_uq" ON "autopay_debits" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "autopay_debits_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "autopay_debits"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: autopay_debits.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "autopay_mandates_tenant_key_uq" ON "autopay_mandates" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "autopay_mandates_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "autopay_mandates"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: autopay_mandates.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "settlement_entries_tenant_key_uq" ON "settlement_entries" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "settlement_entries_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "settlement_entries"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: settlement_entries.tenant_id');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "autopay_debits_tenant_refs_insert"
BEFORE INSERT ON "autopay_debits"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_debits.mandate_id') WHERE NEW."mandate_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "autopay_mandates" p WHERE p."id" = NEW."mandate_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_debits.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_debits.membership_id') WHERE NEW."membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_debits.notification_delivery_id') WHERE NEW."notification_delivery_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "notification_deliveries" p WHERE p."id" = NEW."notification_delivery_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_debits.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_debits.new_membership_id') WHERE NEW."new_membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."new_membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_debits.payment_id') WHERE NEW."payment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "payments" p WHERE p."id" = NEW."payment_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "autopay_debits_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "mandate_id", "member_id", "membership_id", "notification_delivery_id", "invoice_id", "new_membership_id", "payment_id" ON "autopay_debits"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_debits.mandate_id') WHERE NEW."mandate_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "autopay_mandates" p WHERE p."id" = NEW."mandate_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_debits.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_debits.membership_id') WHERE NEW."membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_debits.notification_delivery_id') WHERE NEW."notification_delivery_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "notification_deliveries" p WHERE p."id" = NEW."notification_delivery_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_debits.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_debits.new_membership_id') WHERE NEW."new_membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."new_membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_debits.payment_id') WHERE NEW."payment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "payments" p WHERE p."id" = NEW."payment_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "autopay_mandates_tenant_refs_insert"
BEFORE INSERT ON "autopay_mandates"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_mandates.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_mandates.created_by_id') WHERE NEW."created_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_mandates.cancelled_by_id') WHERE NEW."cancelled_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."cancelled_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."cancelled_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "autopay_mandates_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "created_by_id", "cancelled_by_id" ON "autopay_mandates"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_mandates.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_mandates.created_by_id') WHERE NEW."created_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: autopay_mandates.cancelled_by_id') WHERE NEW."cancelled_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."cancelled_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."cancelled_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "settlement_entries_tenant_refs_insert"
BEFORE INSERT ON "settlement_entries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: settlement_entries.check_in_id') WHERE NEW."check_in_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "check_ins" p WHERE p."id" = NEW."check_in_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: settlement_entries.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: settlement_entries.owing_branch_id') WHERE NEW."owing_branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."owing_branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: settlement_entries.owed_branch_id') WHERE NEW."owed_branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."owed_branch_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "settlement_entries_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "check_in_id", "member_id", "owing_branch_id", "owed_branch_id" ON "settlement_entries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: settlement_entries.check_in_id') WHERE NEW."check_in_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "check_ins" p WHERE p."id" = NEW."check_in_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: settlement_entries.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: settlement_entries.owing_branch_id') WHERE NEW."owing_branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."owing_branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: settlement_entries.owed_branch_id') WHERE NEW."owed_branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."owed_branch_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
-- memberships gained primary_membership_id: its reference triggers are replaced with the registry's current ones.
DROP TRIGGER IF EXISTS "memberships_tenant_refs_insert";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "memberships_tenant_refs_update";
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "memberships_tenant_refs_insert"
BEFORE INSERT ON "memberships"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: memberships.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: memberships.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: memberships.previous_membership_id') WHERE NEW."previous_membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."previous_membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: memberships.primary_membership_id') WHERE NEW."primary_membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."primary_membership_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "memberships_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "product_id", "previous_membership_id", "primary_membership_id" ON "memberships"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: memberships.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: memberships.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: memberships.previous_membership_id') WHERE NEW."previous_membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."previous_membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: memberships.primary_membership_id') WHERE NEW."primary_membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."primary_membership_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
