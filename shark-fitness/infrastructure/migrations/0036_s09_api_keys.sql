CREATE TABLE `api_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`name` text NOT NULL,
	`prefix` text NOT NULL,
	`secret_hash` text NOT NULL,
	`previous_secret_hash` text,
	`previous_expires_at` integer,
	`scopes` text NOT NULL,
	`branch_id` text,
	`created_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`last_used_at` integer,
	`last_used_ip` text,
	`expires_at` integer,
	`revoked_at` integer,
	`revoked_by_user_id` text
);
--> statement-breakpoint
CREATE INDEX `api_keys_tenant_idx` ON `api_keys` (`tenant_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_secret_hash_uq` ON `api_keys` (`secret_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_previous_secret_hash_uq` ON `api_keys` (`previous_secret_hash`) WHERE previous_secret_hash is not null;--> statement-breakpoint
-- Hand-written below this line (the statements above are drizzle-kit generate output).
-- Tenant guards (ADR 0006): pnpm -F @shark/api db:tenant-guards, filtered to the new api_keys table.
CREATE UNIQUE INDEX IF NOT EXISTS "api_keys_tenant_key_uq" ON "api_keys" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "api_keys_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "api_keys"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: api_keys.tenant_id');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "api_keys_tenant_refs_insert"
BEFORE INSERT ON "api_keys"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: api_keys.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: api_keys.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: api_keys.revoked_by_user_id') WHERE NEW."revoked_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."revoked_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "api_keys_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "created_by_user_id", "revoked_by_user_id" ON "api_keys"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: api_keys.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: api_keys.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: api_keys.revoked_by_user_id') WHERE NEW."revoked_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."revoked_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
