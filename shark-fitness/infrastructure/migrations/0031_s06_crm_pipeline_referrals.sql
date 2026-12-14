CREATE TABLE `renewal_contacts` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`branch_id` text NOT NULL,
	`member_id` text NOT NULL,
	`membership_id` text,
	`outcome` text NOT NULL,
	`note` text,
	`follow_up_at` integer,
	`actor_id` text,
	`actor_name` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `renewal_contacts_member_idx` ON `renewal_contacts` (`tenant_id`,`member_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `leads` ADD `member_id` text;--> statement-breakpoint
CREATE INDEX `leads_member_idx` ON `leads` (`tenant_id`,`member_id`);--> statement-breakpoint
CREATE INDEX `leads_converted_idx` ON `leads` (`tenant_id`,`converted_member_id`);--> statement-breakpoint
ALTER TABLE `members` ADD `source_lead_id` text;--> statement-breakpoint
ALTER TABLE `members` ADD `referral_code` text;--> statement-breakpoint
CREATE UNIQUE INDEX `members_referral_code_uq` ON `members` (`tenant_id`,`referral_code`);--> statement-breakpoint
CREATE INDEX `members_source_lead_idx` ON `members` (`tenant_id`,`source_lead_id`);--> statement-breakpoint
ALTER TABLE `referrals` ADD `lead_id` text;--> statement-breakpoint
ALTER TABLE `referrals` ADD `referred_member_id` text;--> statement-breakpoint
ALTER TABLE `referrals` ADD `decided_by_id` text;--> statement-breakpoint
ALTER TABLE `referrals` ADD `decided_at` integer;--> statement-breakpoint
ALTER TABLE `referrals` ADD `rejected_reason` text;--> statement-breakpoint
ALTER TABLE `referrals` ADD `reward_kind` text;--> statement-breakpoint
ALTER TABLE `referrals` ADD `reward_units` integer;--> statement-breakpoint
ALTER TABLE `referrals` ADD `reward_credit_id` text;--> statement-breakpoint
ALTER TABLE `referrals` ADD `updated_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `referrals_lead_uq` ON `referrals` (`tenant_id`,`lead_id`);--> statement-breakpoint
CREATE INDEX `referrals_state_idx` ON `referrals` (`tenant_id`,`state`,`created_at`);--> statement-breakpoint
-- Hand-written below this line (the statements above are drizzle-kit generate output).
-- Where an existing member came from: the earliest lead converted into them that was captured before they
-- joined. A won lead written later (a member who sent the website form again) is not where they came from.
UPDATE `members` SET `source_lead_id` = (
  SELECT l.`id` FROM `leads` l
  WHERE l.`tenant_id` = `members`.`tenant_id` AND l.`converted_member_id` = `members`.`id` AND l.`created_at` <= `members`.`created_at`
  ORDER BY l.`created_at`, l.`id` LIMIT 1
) WHERE `source_lead_id` IS NULL;
--> statement-breakpoint
-- Tenant guards (ADR 0006): pnpm -F @shark/api db:tenant-guards, filtered to the new table and the three
-- tables that gained reference columns (their reference triggers are recreated to include them).
CREATE UNIQUE INDEX IF NOT EXISTS "renewal_contacts_tenant_key_uq" ON "renewal_contacts" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "renewal_contacts_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "renewal_contacts"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: renewal_contacts.tenant_id');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "leads_tenant_refs_insert";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "leads_tenant_refs_update";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "members_tenant_refs_insert";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "members_tenant_refs_update";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "referrals_tenant_refs_insert";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "referrals_tenant_refs_update";
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "leads_tenant_refs_insert"
BEFORE INSERT ON "leads"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.owner_id') WHERE NEW."owner_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."owner_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."owner_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.converted_member_id') WHERE NEW."converted_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."converted_member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.duplicate_of_id') WHERE NEW."duplicate_of_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."duplicate_of_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.interested_product_id') WHERE NEW."interested_product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."interested_product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.trial_session_id') WHERE NEW."trial_session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."trial_session_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.trial_confirmed_session_id') WHERE NEW."trial_confirmed_session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."trial_confirmed_session_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "leads_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "owner_id", "converted_member_id", "duplicate_of_id", "member_id", "interested_product_id", "trial_session_id", "trial_confirmed_session_id" ON "leads"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.owner_id') WHERE NEW."owner_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."owner_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."owner_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.converted_member_id') WHERE NEW."converted_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."converted_member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.duplicate_of_id') WHERE NEW."duplicate_of_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."duplicate_of_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.interested_product_id') WHERE NEW."interested_product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."interested_product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.trial_session_id') WHERE NEW."trial_session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."trial_session_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.trial_confirmed_session_id') WHERE NEW."trial_confirmed_session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."trial_confirmed_session_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "members_tenant_refs_insert"
BEFORE INSERT ON "members"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.home_branch_id') WHERE NEW."home_branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."home_branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.guardian_id') WHERE NEW."guardian_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."guardian_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.merged_into_id') WHERE NEW."merged_into_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."merged_into_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.source_lead_id') WHERE NEW."source_lead_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."source_lead_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "members_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "user_id", "home_branch_id", "trainer_id", "guardian_id", "merged_into_id", "source_lead_id" ON "members"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.home_branch_id') WHERE NEW."home_branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."home_branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.guardian_id') WHERE NEW."guardian_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."guardian_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.merged_into_id') WHERE NEW."merged_into_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."merged_into_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.source_lead_id') WHERE NEW."source_lead_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."source_lead_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "referrals_tenant_refs_insert"
BEFORE INSERT ON "referrals"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: referrals.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: referrals.lead_id') WHERE NEW."lead_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."lead_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: referrals.referred_member_id') WHERE NEW."referred_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."referred_member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: referrals.decided_by_id') WHERE NEW."decided_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."decided_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."decided_by_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: referrals.reward_credit_id') WHERE NEW."reward_credit_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "credits" p WHERE p."id" = NEW."reward_credit_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "referrals_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "lead_id", "referred_member_id", "decided_by_id", "reward_credit_id" ON "referrals"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: referrals.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: referrals.lead_id') WHERE NEW."lead_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."lead_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: referrals.referred_member_id') WHERE NEW."referred_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."referred_member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: referrals.decided_by_id') WHERE NEW."decided_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."decided_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."decided_by_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: referrals.reward_credit_id') WHERE NEW."reward_credit_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "credits" p WHERE p."id" = NEW."reward_credit_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "renewal_contacts_tenant_refs_insert"
BEFORE INSERT ON "renewal_contacts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: renewal_contacts.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: renewal_contacts.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: renewal_contacts.membership_id') WHERE NEW."membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: renewal_contacts.actor_id') WHERE NEW."actor_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "renewal_contacts_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "membership_id", "actor_id" ON "renewal_contacts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: renewal_contacts.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: renewal_contacts.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: renewal_contacts.membership_id') WHERE NEW."membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: renewal_contacts.actor_id') WHERE NEW."actor_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
