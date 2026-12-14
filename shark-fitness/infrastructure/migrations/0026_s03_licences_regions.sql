CREATE TABLE `regions` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`name` text NOT NULL,
	`deleted_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `regions_tenant_idx` ON `regions` (`tenant_id`);--> statement-breakpoint
CREATE TABLE `tenant_module_licences` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`module` text NOT NULL,
	`status` text NOT NULL,
	`trial_ends_at` integer,
	`expires_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tenant_module_licences_tenant_module_uq` ON `tenant_module_licences` (`tenant_id`,`module`);--> statement-breakpoint
ALTER TABLE `branches` ADD `region_id` text;--> statement-breakpoint
ALTER TABLE `staff` ADD `region_ids` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
-- Gyms that exist before licences keep every module they already use: one open-ended
-- active licence per sellable module (PRD-v3 §4). New gyms get only what the platform
-- admin grants when creating them.
INSERT OR IGNORE INTO `tenant_module_licences` (`id`, `tenant_id`, `module`, `status`, `trial_ends_at`, `expires_at`, `created_at`, `updated_at`)
SELECT 'lic_' || t.`id` || '_' || m.`module`, t.`id`, m.`module`, 'active', NULL, NULL,
       CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM `tenants` t
CROSS JOIN (
  SELECT 'billing' AS `module` UNION ALL SELECT 'access' UNION ALL SELECT 'crm' UNION ALL SELECT 'classes'
  UNION ALL SELECT 'pt' UNION ALL SELECT 'training' UNION ALL SELECT 'engagement' UNION ALL SELECT 'messaging'
  UNION ALL SELECT 'store' UNION ALL SELECT 'facility' UNION ALL SELECT 'reports' UNION ALL SELECT 'integrations'
  UNION ALL SELECT 'website' UNION ALL SELECT 'member_app'
) m
WHERE t.`kind` = 'customer';
