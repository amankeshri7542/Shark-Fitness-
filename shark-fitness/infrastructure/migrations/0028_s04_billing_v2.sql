CREATE TABLE `membership_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`kind` text NOT NULL,
	`membership_id` text NOT NULL,
	`member_id` text NOT NULL,
	`from_branch_id` text,
	`to_branch_id` text,
	`from_product_id` text,
	`to_product_id` text,
	`to_member_id` text,
	`new_membership_id` text,
	`invoice_id` text,
	`credit_note_id` text,
	`charge_minor` integer DEFAULT 0 NOT NULL,
	`credit_minor` integer DEFAULT 0 NOT NULL,
	`fee_minor` integer DEFAULT 0 NOT NULL,
	`days_remaining` integer DEFAULT 0 NOT NULL,
	`effective_on` text NOT NULL,
	`reason` text NOT NULL,
	`source` text NOT NULL,
	`actor_id` text,
	`actor_name` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `membership_changes_membership_idx` ON `membership_changes` (`tenant_id`,`membership_id`,`kind`,`effective_on`);--> statement-breakpoint
CREATE INDEX `membership_changes_member_idx` ON `membership_changes` (`tenant_id`,`member_id`);--> statement-breakpoint
CREATE TABLE `membership_pauses` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`membership_id` text NOT NULL,
	`member_id` text NOT NULL,
	`state` text NOT NULL,
	`start_on` text NOT NULL,
	`paused_from` text NOT NULL,
	`resumes_on` text NOT NULL,
	`days` integer NOT NULL,
	`days_used` integer,
	`extended_days` integer DEFAULT 0 NOT NULL,
	`effective_at` integer NOT NULL,
	`override` integer DEFAULT false NOT NULL,
	`override_reason` text,
	`reason` text,
	`source` text NOT NULL,
	`actor_id` text,
	`actor_name` text NOT NULL,
	`started_at` integer,
	`ended_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `membership_pauses_membership_idx` ON `membership_pauses` (`tenant_id`,`membership_id`,`state`);--> statement-breakpoint
CREATE INDEX `membership_pauses_due_idx` ON `membership_pauses` (`tenant_id`,`state`,`effective_at`);--> statement-breakpoint
CREATE TABLE `credit_notes` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`branch_id` text NOT NULL,
	`member_id` text NOT NULL,
	`invoice_id` text NOT NULL,
	`membership_id` text,
	`number` text NOT NULL,
	`kind` text NOT NULL,
	`issued_on` text NOT NULL,
	`currency` text DEFAULT 'INR' NOT NULL,
	`taxable_minor` integer NOT NULL,
	`tax_rate_bp` integer NOT NULL,
	`tax_minor` integer NOT NULL,
	`total_minor` integer NOT NULL,
	`reason` text NOT NULL,
	`document` text NOT NULL,
	`issued_by_id` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `credit_notes_number_uq` ON `credit_notes` (`tenant_id`,`number`);--> statement-breakpoint
CREATE INDEX `credit_notes_member_idx` ON `credit_notes` (`tenant_id`,`member_id`);--> statement-breakpoint
CREATE INDEX `credit_notes_invoice_idx` ON `credit_notes` (`tenant_id`,`invoice_id`);--> statement-breakpoint
ALTER TABLE `products` ADD `transfer` text DEFAULT '{"branch":{"allowed":false,"maxPerTerm":0,"minGapDays":0,"feeMinor":0},"person":{"allowed":false,"feeMinor":0}}' NOT NULL;--> statement-breakpoint
ALTER TABLE `products` ADD `plan_change` text DEFAULT '{"upgradeAllowed":false,"downgradeAllowed":false}' NOT NULL;--> statement-breakpoint
-- GST credit notes are frozen at issue, like invoice_tax_documents (0017): corrections are a new note, never an edit.
CREATE TRIGGER credit_note_no_update BEFORE UPDATE ON credit_notes BEGIN SELECT RAISE(ABORT, 'credit notes are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER credit_note_no_delete BEFORE DELETE ON credit_notes BEGIN SELECT RAISE(ABORT, 'credit notes are immutable'); END;
--> statement-breakpoint
-- Tenant guards (ADR 0006) for the three new tables: pnpm -F @shark/api db:tenant-guards, filtered to them.
CREATE UNIQUE INDEX IF NOT EXISTS "credit_notes_tenant_key_uq" ON "credit_notes" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "credit_notes_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "credit_notes"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: credit_notes.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "membership_changes_tenant_key_uq" ON "membership_changes" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "membership_changes_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "membership_changes"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: membership_changes.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "membership_pauses_tenant_key_uq" ON "membership_pauses" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "membership_pauses_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "membership_pauses"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: membership_pauses.tenant_id');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "credit_notes_tenant_refs_insert"
BEFORE INSERT ON "credit_notes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_notes.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_notes.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_notes.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_notes.membership_id') WHERE NEW."membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_notes.issued_by_id') WHERE NEW."issued_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."issued_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."issued_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "credit_notes_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "invoice_id", "membership_id", "issued_by_id" ON "credit_notes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_notes.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_notes.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_notes.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_notes.membership_id') WHERE NEW."membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_notes.issued_by_id') WHERE NEW."issued_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."issued_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."issued_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "membership_changes_tenant_refs_insert"
BEFORE INSERT ON "membership_changes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.membership_id') WHERE NEW."membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.from_branch_id') WHERE NEW."from_branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."from_branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.to_branch_id') WHERE NEW."to_branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."to_branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.from_product_id') WHERE NEW."from_product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."from_product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.to_product_id') WHERE NEW."to_product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."to_product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.to_member_id') WHERE NEW."to_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."to_member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.new_membership_id') WHERE NEW."new_membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."new_membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.credit_note_id') WHERE NEW."credit_note_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "credit_notes" p WHERE p."id" = NEW."credit_note_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.actor_id') WHERE NEW."actor_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "membership_changes_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "membership_id", "member_id", "from_branch_id", "to_branch_id", "from_product_id", "to_product_id", "to_member_id", "new_membership_id", "invoice_id", "credit_note_id", "actor_id" ON "membership_changes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.membership_id') WHERE NEW."membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.from_branch_id') WHERE NEW."from_branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."from_branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.to_branch_id') WHERE NEW."to_branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."to_branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.from_product_id') WHERE NEW."from_product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."from_product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.to_product_id') WHERE NEW."to_product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."to_product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.to_member_id') WHERE NEW."to_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."to_member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.new_membership_id') WHERE NEW."new_membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."new_membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.credit_note_id') WHERE NEW."credit_note_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "credit_notes" p WHERE p."id" = NEW."credit_note_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_changes.actor_id') WHERE NEW."actor_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "membership_pauses_tenant_refs_insert"
BEFORE INSERT ON "membership_pauses"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_pauses.membership_id') WHERE NEW."membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_pauses.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_pauses.actor_id') WHERE NEW."actor_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "membership_pauses_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "membership_id", "member_id", "actor_id" ON "membership_pauses"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_pauses.membership_id') WHERE NEW."membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_pauses.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_pauses.actor_id') WHERE NEW."actor_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
