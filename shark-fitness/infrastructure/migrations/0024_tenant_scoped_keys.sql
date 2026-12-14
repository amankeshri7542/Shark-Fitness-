DROP INDEX `exercises_slug_uq`;--> statement-breakpoint
CREATE UNIQUE INDEX `exercises_shared_slug_uq` ON `exercises` (`slug`) WHERE tenant_id is null;--> statement-breakpoint
CREATE UNIQUE INDEX `exercises_tenant_slug_uq` ON `exercises` (`tenant_id`,`slug`) WHERE tenant_id is not null;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_idempotency_keys` (
	`key` text NOT NULL,
	`tenant_id` text NOT NULL,
	`route` text NOT NULL,
	`request_hash` text NOT NULL,
	`response_body` text,
	`status_code` integer DEFAULT 200 NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`tenant_id`, `key`)
);
--> statement-breakpoint
INSERT INTO `__new_idempotency_keys`("key", "tenant_id", "route", "request_hash", "response_body", "status_code", "created_at") SELECT "key", "tenant_id", "route", "request_hash", "response_body", "status_code", "created_at" FROM `idempotency_keys`;--> statement-breakpoint
DROP TABLE `idempotency_keys`;--> statement-breakpoint
ALTER TABLE `__new_idempotency_keys` RENAME TO `idempotency_keys`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `idempotency_created_idx` ON `idempotency_keys` (`created_at`);