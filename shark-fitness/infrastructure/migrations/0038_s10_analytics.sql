CREATE INDEX `lead_activities_stage_idx` ON `lead_activities` (`tenant_id`,`to_stage`,`at`);--> statement-breakpoint
CREATE INDEX `lead_activities_tenant_lead_idx` ON `lead_activities` (`tenant_id`,`lead_id`);--> statement-breakpoint
CREATE INDEX `leads_branch_created_idx` ON `leads` (`tenant_id`,`branch_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `members_joined_idx` ON `members` (`tenant_id`,`joined_on`);--> statement-breakpoint
CREATE INDEX `membership_events_state_idx` ON `membership_events` (`tenant_id`,`to_state`,`effective_at`);--> statement-breakpoint
CREATE INDEX `memberships_tenant_created_idx` ON `memberships` (`tenant_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `memberships_tenant_member_idx` ON `memberships` (`tenant_id`,`member_id`,`state`,`started_on`,`ends_on`,`cancel_effective_on`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `appointments_branch_time_idx` ON `appointments` (`tenant_id`,`branch_id`,`starts_at`);--> statement-breakpoint
CREATE INDEX `bookings_tenant_session_idx` ON `bookings` (`tenant_id`,`session_id`,`state`);--> statement-breakpoint
CREATE INDEX `check_ins_tenant_branch_time_idx` ON `check_ins` (`tenant_id`,`branch_id`,`entered_at`,`decision`,`member_id`);--> statement-breakpoint
CREATE INDEX `check_ins_override_idx` ON `check_ins` (`tenant_id`,`branch_id`,`entered_at`) WHERE override_by_id is not null;--> statement-breakpoint
CREATE INDEX `class_sessions_tenant_branch_time_idx` ON `class_sessions` (`tenant_id`,`branch_id`,`starts_at`);--> statement-breakpoint
CREATE INDEX `credit_notes_tenant_branch_issued_idx` ON `credit_notes` (`tenant_id`,`branch_id`,`issued_on`);--> statement-breakpoint
CREATE INDEX `invoice_lines_tenant_invoice_idx` ON `invoice_lines` (`tenant_id`,`invoice_id`);--> statement-breakpoint
CREATE INDEX `invoices_branch_created_idx` ON `invoices` (`tenant_id`,`branch_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `invoices_unpaid_idx` ON `invoices` (`tenant_id`,`branch_id`,`due_on`) WHERE voided = 0 and total_minor > paid_minor;--> statement-breakpoint
CREATE INDEX `payments_tenant_created_idx` ON `payments` (`tenant_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `pos_order_lines_tenant_order_idx` ON `pos_order_lines` (`tenant_id`,`order_id`);--> statement-breakpoint
CREATE INDEX `pos_orders_tenant_branch_created_idx` ON `pos_orders` (`tenant_id`,`branch_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `refunds_tenant_created_idx` ON `refunds` (`tenant_id`,`created_at`);