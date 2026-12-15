CREATE TABLE `branch_franchisees` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`branch_id` text NOT NULL,
	`legal_name` text NOT NULL,
	`gstin` text,
	`contact_name` text NOT NULL,
	`contact_phone` text,
	`contact_email` text,
	`created_by_user_id` text NOT NULL,
	`updated_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `branch_franchisees_branch_uq` ON `branch_franchisees` (`tenant_id`,`branch_id`);--> statement-breakpoint
CREATE TABLE `royalty_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`branch_id` text NOT NULL,
	`effective_from` text NOT NULL,
	`effective_to` text,
	`basis` text,
	`category_rates_bp` text NOT NULL,
	`flat_fee_minor` integer,
	`minimum_minor` integer,
	`gst_rate_bp` integer,
	`note` text,
	`closed_by_rule_id` text,
	`withdrawn_at` integer,
	`withdrawn_by_user_id` text,
	`created_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `royalty_rules_branch_idx` ON `royalty_rules` (`tenant_id`,`branch_id`,`effective_from`);--> statement-breakpoint
ALTER TABLE `branches` ADD `ownership_type` text DEFAULT 'company_owned' NOT NULL;--> statement-breakpoint
-- Hand-written below this line (the statements above are drizzle-kit generate output).
-- The tenant guards for the two new tables are at the end of this file (see the note there).
-- Royalty rules are a history (S10). A rule's terms and start never change once written: a change is a new rule,
-- which closes the one before it. Only the end date (set once; cleared again only when the rule that closed it is
-- withdrawn), the closing rule, the withdrawal of a rule that has not started and updated_at may move, and no rule
-- is ever deleted.
CREATE TRIGGER IF NOT EXISTS "royalty_rules_terms_immutable"
BEFORE UPDATE OF "branch_id", "effective_from", "basis", "category_rates_bp", "flat_fee_minor", "minimum_minor", "gst_rate_bp", "created_by_user_id", "created_at" ON "royalty_rules"
BEGIN
  SELECT RAISE(ABORT, 'ROYALTY_RULE_IMMUTABLE: a royalty rule''s terms do not change; add a new rule');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "royalty_rules_end_once"
BEFORE UPDATE OF "effective_to" ON "royalty_rules"
WHEN OLD."effective_to" IS NOT NULL AND NEW."effective_to" IS NOT OLD."effective_to"
  -- The one way back: withdrawing the rule that closed this one reopens it.
  AND NOT (NEW."effective_to" IS NULL AND OLD."closed_by_rule_id" IS NOT NULL AND NEW."closed_by_rule_id" IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'ROYALTY_RULE_IMMUTABLE: a royalty rule''s end date is set once');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "royalty_rules_no_delete"
BEFORE DELETE ON "royalty_rules"
BEGIN
  SELECT RAISE(ABORT, 'ROYALTY_RULE_IMMUTABLE: royalty rules are never deleted; withdraw or end one');
END;
--> statement-breakpoint
-- Two live rules of one branch may not share a day (dates are YYYY-MM-DD text, so they compare as text).
CREATE TRIGGER IF NOT EXISTS "royalty_rules_no_overlap_insert"
BEFORE INSERT ON "royalty_rules"
WHEN NEW."withdrawn_at" IS NULL AND EXISTS (
  SELECT 1 FROM "royalty_rules" AS other
  WHERE other."tenant_id" = NEW."tenant_id" AND other."branch_id" = NEW."branch_id" AND other."withdrawn_at" IS NULL
    AND other."effective_from" <= coalesce(NEW."effective_to", '9999-12-31')
    AND NEW."effective_from" <= coalesce(other."effective_to", '9999-12-31')
)
BEGIN
  SELECT RAISE(ABORT, 'ROYALTY_RULE_OVERLAP: two royalty rules of one branch may not cover the same day');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "royalty_rules_no_overlap_update"
BEFORE UPDATE OF "effective_to", "withdrawn_at" ON "royalty_rules"
WHEN NEW."withdrawn_at" IS NULL AND EXISTS (
  SELECT 1 FROM "royalty_rules" AS other
  WHERE other."tenant_id" = NEW."tenant_id" AND other."branch_id" = NEW."branch_id" AND other."withdrawn_at" IS NULL
    AND other."id" <> NEW."id"
    AND other."effective_from" <= coalesce(NEW."effective_to", '9999-12-31')
    AND NEW."effective_from" <= coalesce(other."effective_to", '9999-12-31')
)
BEGIN
  SELECT RAISE(ABORT, 'ROYALTY_RULE_OVERLAP: two royalty rules of one branch may not cover the same day');
END;
--> statement-breakpoint
-- An end date never falls before the start.
CREATE TRIGGER IF NOT EXISTS "royalty_rules_dates_in_order"
BEFORE INSERT ON "royalty_rules"
WHEN NEW."effective_to" IS NOT NULL AND NEW."effective_to" < NEW."effective_from"
BEGIN
  SELECT RAISE(ABORT, 'ROYALTY_RULE_DATES: a royalty rule ends before it starts');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "royalty_rules_dates_in_order_update"
BEFORE UPDATE OF "effective_to" ON "royalty_rules"
WHEN NEW."effective_to" IS NOT NULL AND NEW."effective_to" < NEW."effective_from"
BEGIN
  SELECT RAISE(ABORT, 'ROYALTY_RULE_DATES: a royalty rule ends before it starts');
END;
--> statement-breakpoint
-- Tenant guards (ADR 0006): pnpm -F @shark/api db:tenant-guards, filtered to the two new tables. The new
-- branches.ownership_type column is a value, not a reference, so the branch triggers are unchanged.
-- They are created last on purpose: SQLite fires the most recently created BEFORE trigger first, so a cross-gym
-- reference is refused as TENANT_MISMATCH before any royalty-rule trigger (immutable terms, overlap) answers.
CREATE UNIQUE INDEX IF NOT EXISTS "branch_franchisees_tenant_key_uq" ON "branch_franchisees" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "branch_franchisees_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "branch_franchisees"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: branch_franchisees.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "royalty_rules_tenant_key_uq" ON "royalty_rules" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "royalty_rules_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "royalty_rules"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: royalty_rules.tenant_id');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "branch_franchisees_tenant_refs_insert"
BEFORE INSERT ON "branch_franchisees"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: branch_franchisees.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: branch_franchisees.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: branch_franchisees.updated_by_user_id') WHERE NEW."updated_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."updated_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "branch_franchisees_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "created_by_user_id", "updated_by_user_id" ON "branch_franchisees"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: branch_franchisees.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: branch_franchisees.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: branch_franchisees.updated_by_user_id') WHERE NEW."updated_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."updated_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "royalty_rules_tenant_refs_insert"
BEFORE INSERT ON "royalty_rules"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: royalty_rules.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: royalty_rules.closed_by_rule_id') WHERE NEW."closed_by_rule_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "royalty_rules" p WHERE p."id" = NEW."closed_by_rule_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: royalty_rules.withdrawn_by_user_id') WHERE NEW."withdrawn_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."withdrawn_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: royalty_rules.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "royalty_rules_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "closed_by_rule_id", "withdrawn_by_user_id", "created_by_user_id" ON "royalty_rules"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: royalty_rules.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: royalty_rules.closed_by_rule_id') WHERE NEW."closed_by_rule_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "royalty_rules" p WHERE p."id" = NEW."closed_by_rule_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: royalty_rules.withdrawn_by_user_id') WHERE NEW."withdrawn_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."withdrawn_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: royalty_rules.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
