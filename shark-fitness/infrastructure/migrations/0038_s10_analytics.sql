CREATE INDEX `lead_activities_stage_idx` ON `lead_activities` (`tenant_id`,`to_stage`,`at`);--> statement-breakpoint
CREATE INDEX `leads_branch_created_idx` ON `leads` (`branch_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `members_joined_idx` ON `members` (`tenant_id`,`joined_on`);--> statement-breakpoint
CREATE INDEX `membership_events_state_idx` ON `membership_events` (`tenant_id`,`to_state`,`effective_at`);--> statement-breakpoint
CREATE INDEX `memberships_tenant_created_idx` ON `memberships` (`tenant_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `appointments_branch_time_idx` ON `appointments` (`branch_id`,`starts_at`);--> statement-breakpoint
CREATE INDEX `invoices_branch_created_idx` ON `invoices` (`branch_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `payments_tenant_created_idx` ON `payments` (`tenant_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `refunds_tenant_created_idx` ON `refunds` (`tenant_id`,`created_at`);