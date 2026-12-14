CREATE UNIQUE INDEX IF NOT EXISTS "access_tokens_tenant_key_uq" ON "access_tokens" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "access_tokens_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "access_tokens"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: access_tokens.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "account_recoveries_tenant_key_uq" ON "account_recoveries" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "account_recoveries_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "account_recoveries"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: account_recoveries.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "adaptive_decisions_tenant_key_uq" ON "adaptive_decisions" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "adaptive_decisions_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "adaptive_decisions"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: adaptive_decisions.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "appointments_tenant_key_uq" ON "appointments" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "appointments_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "appointments"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: appointments.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "assessments_tenant_key_uq" ON "assessments" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "assessments_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "assessments"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: assessments.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "assignment_overrides_tenant_key_uq" ON "assignment_overrides" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "assignment_overrides_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "assignment_overrides"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: assignment_overrides.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "assignments_tenant_key_uq" ON "assignments" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "assignments_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "assignments"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: assignments.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "audit_log_tenant_key_uq" ON "audit_log" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "audit_log_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "audit_log"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: audit_log.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "automation_deliveries_tenant_key_uq" ON "automation_deliveries" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "automation_deliveries_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "automation_deliveries"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: automation_deliveries.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "automation_runs_tenant_key_uq" ON "automation_runs" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "automation_runs_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "automation_runs"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: automation_runs.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "automations_tenant_key_uq" ON "automations" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "automations_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "automations"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: automations.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "blocks_tenant_key_uq" ON "blocks" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "blocks_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "blocks"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: blocks.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bookings_tenant_key_uq" ON "bookings" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "bookings_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "bookings"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: bookings.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "branches_tenant_key_uq" ON "branches" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "branches_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "branches"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: branches.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "broadcasts_tenant_key_uq" ON "broadcasts" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "broadcasts_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "broadcasts"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: broadcasts.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "challenge_invitations_tenant_key_uq" ON "challenge_invitations" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "challenge_invitations_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "challenge_invitations"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: challenge_invitations.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "challenge_participants_tenant_key_uq" ON "challenge_participants" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "challenge_participants_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "challenge_participants"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: challenge_participants.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "challenges_tenant_key_uq" ON "challenges" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "challenges_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "challenges"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: challenges.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "check_ins_tenant_key_uq" ON "check_ins" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "check_ins_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "check_ins"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: check_ins.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "class_series_tenant_key_uq" ON "class_series" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "class_series_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "class_series"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: class_series.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "class_sessions_tenant_key_uq" ON "class_sessions" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "class_sessions_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "class_sessions"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: class_sessions.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "class_types_tenant_key_uq" ON "class_types" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "class_types_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "class_types"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: class_types.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "comments_tenant_key_uq" ON "comments" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "comments_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "comments"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: comments.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "commission_lines_tenant_key_uq" ON "commission_lines" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "commission_lines_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "commission_lines"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: commission_lines.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "commission_rates_tenant_key_uq" ON "commission_rates" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "commission_rates_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "commission_rates"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: commission_rates.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "community_bans_tenant_key_uq" ON "community_bans" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "community_bans_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "community_bans"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: community_bans.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "community_mutes_tenant_key_uq" ON "community_mutes" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "community_mutes_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "community_mutes"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: community_mutes.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "consents_tenant_key_uq" ON "consents" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "consents_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "consents"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: consents.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "content_reports_tenant_key_uq" ON "content_reports" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "content_reports_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "content_reports"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: content_reports.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "conversation_notes_tenant_key_uq" ON "conversation_notes" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "conversation_notes_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "conversation_notes"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: conversation_notes.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "conversations_tenant_key_uq" ON "conversations" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "conversations_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "conversations"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: conversations.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "credit_packs_tenant_key_uq" ON "credit_packs" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "credit_packs_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "credit_packs"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: credit_packs.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "credits_tenant_key_uq" ON "credits" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "credits_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "credits"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: credits.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "daily_metrics_tenant_key_uq" ON "daily_metrics" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "daily_metrics_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "daily_metrics"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: daily_metrics.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "dunning_attempts_tenant_key_uq" ON "dunning_attempts" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "dunning_attempts_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "dunning_attempts"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: dunning_attempts.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "equipment_tenant_key_uq" ON "equipment" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "equipment_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "equipment"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: equipment.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "exercises_tenant_key_uq" ON "exercises" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "exercises_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "exercises"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: exercises.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "facility_tasks_tenant_key_uq" ON "facility_tasks" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "facility_tasks_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "facility_tasks"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: facility_tasks.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "feedback_tenant_key_uq" ON "feedback" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "feedback_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "feedback"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: feedback.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "goals_tenant_key_uq" ON "goals" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "goals_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "goals"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: goals.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "habit_logs_tenant_key_uq" ON "habit_logs" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "habit_logs_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "habit_logs"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: habit_logs.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "habits_tenant_key_uq" ON "habits" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "habits_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "habits"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: habits.tenant_id');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "idempotency_keys_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "idempotency_keys"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: idempotency_keys.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "interventions_tenant_key_uq" ON "interventions" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "interventions_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "interventions"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: interventions.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "invoice_lines_tenant_key_uq" ON "invoice_lines" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "invoice_lines_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "invoice_lines"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: invoice_lines.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "invoice_tax_documents_tenant_key_uq" ON "invoice_tax_documents" ("tenant_id", "invoice_id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "invoice_tax_documents_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "invoice_tax_documents"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: invoice_tax_documents.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "invoices_tenant_key_uq" ON "invoices" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "invoices_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "invoices"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: invoices.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lead_activities_tenant_key_uq" ON "lead_activities" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "lead_activities_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "lead_activities"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: lead_activities.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lead_consents_tenant_key_uq" ON "lead_consents" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "lead_consents_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "lead_consents"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: lead_consents.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "leads_tenant_key_uq" ON "leads" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "leads_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "leads"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: leads.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "legal_holds_tenant_key_uq" ON "legal_holds" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "legal_holds_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "legal_holds"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: legal_holds.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "live_sessions_tenant_key_uq" ON "live_sessions" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "live_sessions_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "live_sessions"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: live_sessions.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "measurements_tenant_key_uq" ON "measurements" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "measurements_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "measurements"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: measurements.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "media_assets_tenant_key_uq" ON "media_assets" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "media_assets_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "media_assets"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: media_assets.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "media_objects_tenant_key_uq" ON "media_objects" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "media_objects_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "media_objects"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: media_objects.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "media_progress_tenant_key_uq" ON "media_progress" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "media_progress_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "media_progress"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: media_progress.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "member_achievements_tenant_key_uq" ON "member_achievements" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "member_achievements_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "member_achievements"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: member_achievements.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "member_branches_tenant_key_uq" ON "member_branches" ("tenant_id", "member_id", "branch_id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "member_branches_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "member_branches"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: member_branches.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "members_tenant_key_uq" ON "members" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "members_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "members"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: members.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "membership_events_tenant_key_uq" ON "membership_events" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "membership_events_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "membership_events"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: membership_events.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "memberships_tenant_key_uq" ON "memberships" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "memberships_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "memberships"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: memberships.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "message_attachments_tenant_key_uq" ON "message_attachments" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "message_attachments_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "message_attachments"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: message_attachments.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "message_templates_tenant_key_uq" ON "message_templates" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "message_templates_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "message_templates"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: message_templates.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "messages_tenant_key_uq" ON "messages" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "messages_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "messages"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: messages.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "metric_rollups_tenant_key_uq" ON "metric_rollups" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "metric_rollups_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "metric_rollups"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: metric_rollups.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mfa_recovery_codes_tenant_key_uq" ON "mfa_recovery_codes" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "mfa_recovery_codes_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "mfa_recovery_codes"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: mfa_recovery_codes.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "notification_deliveries_tenant_key_uq" ON "notification_deliveries" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "notification_deliveries_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "notification_deliveries"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: notification_deliveries.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "notifications_tenant_key_uq" ON "notifications" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "notifications_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "notifications"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: notifications.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "nutrition_targets_tenant_key_uq" ON "nutrition_targets" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "nutrition_targets_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "nutrition_targets"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: nutrition_targets.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "otp_challenges_tenant_key_uq" ON "otp_challenges" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "otp_challenges_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "otp_challenges"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: otp_challenges.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "outbox_events_tenant_key_uq" ON "outbox_events" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "outbox_events_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "outbox_events"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: outbox_events.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payment_intents_tenant_key_uq" ON "payment_intents" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "payment_intents_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "payment_intents"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: payment_intents.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payment_receipts_tenant_key_uq" ON "payment_receipts" ("tenant_id", "payment_id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "payment_receipts_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "payment_receipts"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: payment_receipts.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payment_reconciliation_exceptions_tenant_key_uq" ON "payment_reconciliation_exceptions" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "payment_reconciliation_exceptions_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "payment_reconciliation_exceptions"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: payment_reconciliation_exceptions.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payments_tenant_key_uq" ON "payments" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "payments_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "payments"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: payments.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "personal_records_tenant_key_uq" ON "personal_records" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "personal_records_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "personal_records"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: personal_records.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "pos_order_lines_tenant_key_uq" ON "pos_order_lines" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "pos_order_lines_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "pos_order_lines"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: pos_order_lines.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "pos_orders_tenant_key_uq" ON "pos_orders" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "pos_orders_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "pos_orders"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: pos_orders.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "pos_payments_tenant_key_uq" ON "pos_payments" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "pos_payments_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "pos_payments"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: pos_payments.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "posts_tenant_key_uq" ON "posts" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "posts_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "posts"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: posts.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "privacy_artifacts_tenant_key_uq" ON "privacy_artifacts" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_artifacts_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "privacy_artifacts"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: privacy_artifacts.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "privacy_requests_tenant_key_uq" ON "privacy_requests" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_requests_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "privacy_requests"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: privacy_requests.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "products_tenant_key_uq" ON "products" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "products_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "products"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: products.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "program_days_tenant_key_uq" ON "program_days" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "program_days_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "program_days"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: program_days.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "program_items_tenant_key_uq" ON "program_items" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "program_items_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "program_items"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: program_items.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "programs_tenant_key_uq" ON "programs" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "programs_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "programs"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: programs.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "progress_photos_tenant_key_uq" ON "progress_photos" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "progress_photos_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "progress_photos"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: progress_photos.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "provider_events_tenant_key_uq" ON "provider_events" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "provider_events_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "provider_events"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: provider_events.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "push_deliveries_tenant_key_uq" ON "push_deliveries" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "push_deliveries_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "push_deliveries"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: push_deliveries.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "push_subscriptions_tenant_key_uq" ON "push_subscriptions" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "push_subscriptions_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "push_subscriptions"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: push_subscriptions.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "reactions_tenant_key_uq" ON "reactions" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "reactions_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "reactions"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: reactions.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "referrals_tenant_key_uq" ON "referrals" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "referrals_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "referrals"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: referrals.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "refunds_tenant_key_uq" ON "refunds" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "refunds_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "refunds"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: refunds.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "regions_tenant_key_uq" ON "regions" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "regions_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "regions"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: regions.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "retail_product_groups_tenant_key_uq" ON "retail_product_groups" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "retail_product_groups_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "retail_product_groups"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: retail_product_groups.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "retail_products_tenant_key_uq" ON "retail_products" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "retail_products_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "retail_products"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: retail_products.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rooms_tenant_key_uq" ON "rooms" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "rooms_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "rooms"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: rooms.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sessions_tenant_key_uq" ON "sessions" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "sessions_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "sessions"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: sessions.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "shifts_tenant_key_uq" ON "shifts" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "shifts_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "shifts"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: shifts.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "staff_tenant_key_uq" ON "staff" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "staff_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "staff"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: staff.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "staff_unavailability_tenant_key_uq" ON "staff_unavailability" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "staff_unavailability_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "staff_unavailability"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: staff_unavailability.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "stock_ledger_tenant_key_uq" ON "stock_ledger" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "stock_ledger_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "stock_ledger"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: stock_ledger.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "stock_transfer_lines_tenant_key_uq" ON "stock_transfer_lines" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "stock_transfer_lines_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "stock_transfer_lines"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: stock_transfer_lines.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "stock_transfers_tenant_key_uq" ON "stock_transfers" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "stock_transfers_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "stock_transfers"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: stock_transfers.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "streaks_tenant_key_uq" ON "streaks" ("tenant_id", "member_id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "streaks_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "streaks"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: streaks.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "suppliers_tenant_key_uq" ON "suppliers" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "suppliers_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "suppliers"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: suppliers.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tasks_tenant_key_uq" ON "tasks" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "tasks_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "tasks"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: tasks.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tenant_module_licences_tenant_key_uq" ON "tenant_module_licences" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "tenant_module_licences_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "tenant_module_licences"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: tenant_module_licences.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ticket_events_tenant_key_uq" ON "ticket_events" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "ticket_events_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "ticket_events"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: ticket_events.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tickets_tenant_key_uq" ON "tickets" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "tickets_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "tickets"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: tickets.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "usage_meters_tenant_key_uq" ON "usage_meters" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "usage_meters_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "usage_meters"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: usage_meters.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "used_access_windows_tenant_key_uq" ON "used_access_windows" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "used_access_windows_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "used_access_windows"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: used_access_windows.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "user_mfa_tenant_key_uq" ON "user_mfa" ("tenant_id", "user_id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "user_mfa_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "user_mfa"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: user_mfa.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "users_tenant_key_uq" ON "users" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "users_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "users"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: users.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "waitlist_entries_tenant_key_uq" ON "waitlist_entries" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "waitlist_entries_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "waitlist_entries"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: waitlist_entries.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "webhook_attempts_tenant_key_uq" ON "webhook_attempts" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "webhook_attempts_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "webhook_attempts"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: webhook_attempts.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "webhook_deliveries_tenant_key_uq" ON "webhook_deliveries" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "webhook_deliveries_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "webhook_deliveries"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: webhook_deliveries.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "webhook_endpoints_tenant_key_uq" ON "webhook_endpoints" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "webhook_endpoints_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "webhook_endpoints"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: webhook_endpoints.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "weekly_check_ins_tenant_key_uq" ON "weekly_check_ins" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "weekly_check_ins_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "weekly_check_ins"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: weekly_check_ins.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "work_orders_tenant_key_uq" ON "work_orders" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "work_orders_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "work_orders"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: work_orders.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "workout_sets_tenant_key_uq" ON "workout_sets" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "workout_sets_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "workout_sets"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: workout_sets.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "workouts_tenant_key_uq" ON "workouts" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "workouts_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "workouts"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: workouts.tenant_id');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "xp_ledger_tenant_key_uq" ON "xp_ledger" ("tenant_id", "id");
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "xp_ledger_tenant_immutable"
BEFORE UPDATE OF "tenant_id" ON "xp_ledger"
WHEN NEW."tenant_id" IS NOT OLD."tenant_id"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: xp_ledger.tenant_id');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "access_tokens_tenant_refs_insert"
BEFORE INSERT ON "access_tokens"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: access_tokens.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "access_tokens_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id" ON "access_tokens"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: access_tokens.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "account_recoveries_tenant_refs_insert"
BEFORE INSERT ON "account_recoveries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: account_recoveries.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: account_recoveries.issued_by_user_id') WHERE NEW."issued_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."issued_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "account_recoveries_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "user_id", "issued_by_user_id" ON "account_recoveries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: account_recoveries.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: account_recoveries.issued_by_user_id') WHERE NEW."issued_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."issued_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "adaptive_decisions_tenant_refs_insert"
BEFORE INSERT ON "adaptive_decisions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: adaptive_decisions.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: adaptive_decisions.assignment_id') WHERE NEW."assignment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "assignments" p WHERE p."id" = NEW."assignment_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: adaptive_decisions.program_item_id') WHERE NEW."program_item_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "program_items" p WHERE p."id" = NEW."program_item_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: adaptive_decisions.reviewed_by_id') WHERE NEW."reviewed_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."reviewed_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."reviewed_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "adaptive_decisions_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "assignment_id", "program_item_id", "reviewed_by_id" ON "adaptive_decisions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: adaptive_decisions.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: adaptive_decisions.assignment_id') WHERE NEW."assignment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "assignments" p WHERE p."id" = NEW."assignment_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: adaptive_decisions.program_item_id') WHERE NEW."program_item_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "program_items" p WHERE p."id" = NEW."program_item_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: adaptive_decisions.reviewed_by_id') WHERE NEW."reviewed_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."reviewed_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."reviewed_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "appointments_tenant_refs_insert"
BEFORE INSERT ON "appointments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "appointments_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "trainer_id" ON "appointments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: appointments.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "assessments_tenant_refs_insert"
BEFORE INSERT ON "assessments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assessments.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assessments.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "assessments_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "trainer_id" ON "assessments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assessments.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assessments.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "assignment_overrides_tenant_refs_insert"
BEFORE INSERT ON "assignment_overrides"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assignment_overrides.assignment_id') WHERE NEW."assignment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "assignments" p WHERE p."id" = NEW."assignment_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assignment_overrides.program_item_id') WHERE NEW."program_item_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "program_items" p WHERE p."id" = NEW."program_item_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assignment_overrides.substitute_exercise_id') WHERE NEW."substitute_exercise_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "exercises" p WHERE p."id" = NEW."substitute_exercise_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "assignment_overrides_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "assignment_id", "program_item_id", "substitute_exercise_id" ON "assignment_overrides"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assignment_overrides.assignment_id') WHERE NEW."assignment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "assignments" p WHERE p."id" = NEW."assignment_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assignment_overrides.program_item_id') WHERE NEW."program_item_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "program_items" p WHERE p."id" = NEW."program_item_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assignment_overrides.substitute_exercise_id') WHERE NEW."substitute_exercise_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "exercises" p WHERE p."id" = NEW."substitute_exercise_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "assignments_tenant_refs_insert"
BEFORE INSERT ON "assignments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assignments.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assignments.program_id') WHERE NEW."program_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "programs" p WHERE p."id" = NEW."program_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assignments.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "assignments_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "program_id", "trainer_id" ON "assignments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assignments.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assignments.program_id') WHERE NEW."program_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "programs" p WHERE p."id" = NEW."program_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: assignments.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "audit_log_tenant_refs_insert"
BEFORE INSERT ON "audit_log"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: audit_log.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: audit_log.actor_id') WHERE NEW."actor_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id" AND p."tenant_id" NOT IN (SELECT "id" FROM "tenants" WHERE "kind" = 'platform')) OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id" AND p."tenant_id" NOT IN (SELECT "id" FROM "tenants" WHERE "kind" = 'platform')));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "audit_log_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "actor_id" ON "audit_log"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: audit_log.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: audit_log.actor_id') WHERE NEW."actor_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id" AND p."tenant_id" NOT IN (SELECT "id" FROM "tenants" WHERE "kind" = 'platform')) OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id" AND p."tenant_id" NOT IN (SELECT "id" FROM "tenants" WHERE "kind" = 'platform')));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "automation_deliveries_tenant_refs_insert"
BEFORE INSERT ON "automation_deliveries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_deliveries.automation_id') WHERE NEW."automation_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "automations" p WHERE p."id" = NEW."automation_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_deliveries.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_deliveries.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_deliveries.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_deliveries.notification_id') WHERE NEW."notification_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "notifications" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "notification_deliveries" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_deliveries.actor_user_id') WHERE NEW."actor_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "automation_deliveries_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "automation_id", "branch_id", "member_id", "user_id", "notification_id", "actor_user_id" ON "automation_deliveries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_deliveries.automation_id') WHERE NEW."automation_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "automations" p WHERE p."id" = NEW."automation_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_deliveries.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_deliveries.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_deliveries.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_deliveries.notification_id') WHERE NEW."notification_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "notifications" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "notification_deliveries" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_deliveries.actor_user_id') WHERE NEW."actor_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "automation_runs_tenant_refs_insert"
BEFORE INSERT ON "automation_runs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_runs.automation_id') WHERE NEW."automation_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "automations" p WHERE p."id" = NEW."automation_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_runs.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_runs.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_runs.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_runs.delivery_id') WHERE NEW."delivery_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "automation_deliveries" p WHERE p."id" = NEW."delivery_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_runs.notification_id') WHERE NEW."notification_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "notifications" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "notification_deliveries" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "automation_runs_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "automation_id", "branch_id", "member_id", "user_id", "delivery_id", "notification_id" ON "automation_runs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_runs.automation_id') WHERE NEW."automation_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "automations" p WHERE p."id" = NEW."automation_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_runs.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_runs.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_runs.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_runs.delivery_id') WHERE NEW."delivery_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "automation_deliveries" p WHERE p."id" = NEW."delivery_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: automation_runs.notification_id') WHERE NEW."notification_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "notifications" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "notification_deliveries" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "blocks_tenant_refs_insert"
BEFORE INSERT ON "blocks"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: blocks.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: blocks.blocked_member_id') WHERE NEW."blocked_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."blocked_member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "blocks_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "blocked_member_id" ON "blocks"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: blocks.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: blocks.blocked_member_id') WHERE NEW."blocked_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."blocked_member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "bookings_tenant_refs_insert"
BEFORE INSERT ON "bookings"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: bookings.session_id') WHERE NEW."session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."session_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: bookings.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "bookings_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "session_id", "member_id" ON "bookings"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: bookings.session_id') WHERE NEW."session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."session_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: bookings.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "branches_tenant_refs_insert"
BEFORE INSERT ON "branches"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: branches.region_id') WHERE NEW."region_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "regions" p WHERE p."id" = NEW."region_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "branches_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "region_id" ON "branches"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: branches.region_id') WHERE NEW."region_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "regions" p WHERE p."id" = NEW."region_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "broadcasts_tenant_refs_insert"
BEFORE INSERT ON "broadcasts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: broadcasts.approved_by_user_id') WHERE NEW."approved_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."approved_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: broadcasts.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "broadcasts_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "approved_by_user_id", "created_by_user_id" ON "broadcasts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: broadcasts.approved_by_user_id') WHERE NEW."approved_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."approved_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: broadcasts.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "challenge_invitations_tenant_refs_insert"
BEFORE INSERT ON "challenge_invitations"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: challenge_invitations.challenge_id') WHERE NEW."challenge_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "challenges" p WHERE p."id" = NEW."challenge_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: challenge_invitations.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: challenge_invitations.invited_by_user_id') WHERE NEW."invited_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."invited_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "challenge_invitations_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "challenge_id", "member_id", "invited_by_user_id" ON "challenge_invitations"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: challenge_invitations.challenge_id') WHERE NEW."challenge_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "challenges" p WHERE p."id" = NEW."challenge_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: challenge_invitations.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: challenge_invitations.invited_by_user_id') WHERE NEW."invited_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."invited_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "challenge_participants_tenant_refs_insert"
BEFORE INSERT ON "challenge_participants"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: challenge_participants.challenge_id') WHERE NEW."challenge_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "challenges" p WHERE p."id" = NEW."challenge_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: challenge_participants.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "challenge_participants_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "challenge_id", "member_id" ON "challenge_participants"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: challenge_participants.challenge_id') WHERE NEW."challenge_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "challenges" p WHERE p."id" = NEW."challenge_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: challenge_participants.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "challenges_tenant_refs_insert"
BEFORE INSERT ON "challenges"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: challenges.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "challenges_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id" ON "challenges"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: challenges.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "check_ins_tenant_refs_insert"
BEFORE INSERT ON "check_ins"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: check_ins.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: check_ins.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: check_ins.override_by_id') WHERE NEW."override_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."override_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."override_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "check_ins_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "override_by_id" ON "check_ins"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: check_ins.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: check_ins.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: check_ins.override_by_id') WHERE NEW."override_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."override_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."override_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "class_series_tenant_refs_insert"
BEFORE INSERT ON "class_series"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_series.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_series.class_type_id') WHERE NEW."class_type_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_types" p WHERE p."id" = NEW."class_type_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_series.room_id') WHERE NEW."room_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "rooms" p WHERE p."id" = NEW."room_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_series.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_series.supersedes_series_id') WHERE NEW."supersedes_series_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_series" p WHERE p."id" = NEW."supersedes_series_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_series.superseded_by_series_id') WHERE NEW."superseded_by_series_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_series" p WHERE p."id" = NEW."superseded_by_series_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "class_series_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "class_type_id", "room_id", "trainer_id", "supersedes_series_id", "superseded_by_series_id" ON "class_series"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_series.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_series.class_type_id') WHERE NEW."class_type_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_types" p WHERE p."id" = NEW."class_type_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_series.room_id') WHERE NEW."room_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "rooms" p WHERE p."id" = NEW."room_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_series.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_series.supersedes_series_id') WHERE NEW."supersedes_series_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_series" p WHERE p."id" = NEW."supersedes_series_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_series.superseded_by_series_id') WHERE NEW."superseded_by_series_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_series" p WHERE p."id" = NEW."superseded_by_series_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "class_sessions_tenant_refs_insert"
BEFORE INSERT ON "class_sessions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_sessions.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_sessions.class_type_id') WHERE NEW."class_type_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_types" p WHERE p."id" = NEW."class_type_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_sessions.room_id') WHERE NEW."room_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "rooms" p WHERE p."id" = NEW."room_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_sessions.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_sessions.series_id') WHERE NEW."series_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_series" p WHERE p."id" = NEW."series_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "class_sessions_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "class_type_id", "room_id", "trainer_id", "series_id" ON "class_sessions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_sessions.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_sessions.class_type_id') WHERE NEW."class_type_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_types" p WHERE p."id" = NEW."class_type_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_sessions.room_id') WHERE NEW."room_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "rooms" p WHERE p."id" = NEW."room_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_sessions.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: class_sessions.series_id') WHERE NEW."series_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_series" p WHERE p."id" = NEW."series_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "comments_tenant_refs_insert"
BEFORE INSERT ON "comments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: comments.post_id') WHERE NEW."post_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "posts" p WHERE p."id" = NEW."post_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: comments.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: comments.moderated_by_user_id') WHERE NEW."moderated_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."moderated_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "comments_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "post_id", "member_id", "moderated_by_user_id" ON "comments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: comments.post_id') WHERE NEW."post_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "posts" p WHERE p."id" = NEW."post_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: comments.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: comments.moderated_by_user_id') WHERE NEW."moderated_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."moderated_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "commission_lines_tenant_refs_insert"
BEFORE INSERT ON "commission_lines"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: commission_lines.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: commission_lines.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: commission_lines.correction_of_line_id') WHERE NEW."correction_of_line_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "commission_lines" p WHERE p."id" = NEW."correction_of_line_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: commission_lines.approved_by_user_id') WHERE NEW."approved_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."approved_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: commission_lines.paid_by_user_id') WHERE NEW."paid_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."paid_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "commission_lines_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "staff_id", "branch_id", "correction_of_line_id", "approved_by_user_id", "paid_by_user_id" ON "commission_lines"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: commission_lines.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: commission_lines.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: commission_lines.correction_of_line_id') WHERE NEW."correction_of_line_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "commission_lines" p WHERE p."id" = NEW."correction_of_line_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: commission_lines.approved_by_user_id') WHERE NEW."approved_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."approved_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: commission_lines.paid_by_user_id') WHERE NEW."paid_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."paid_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "community_bans_tenant_refs_insert"
BEFORE INSERT ON "community_bans"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: community_bans.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: community_bans.banned_by_user_id') WHERE NEW."banned_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."banned_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: community_bans.lifted_by_user_id') WHERE NEW."lifted_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."lifted_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "community_bans_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "banned_by_user_id", "lifted_by_user_id" ON "community_bans"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: community_bans.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: community_bans.banned_by_user_id') WHERE NEW."banned_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."banned_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: community_bans.lifted_by_user_id') WHERE NEW."lifted_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."lifted_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "community_mutes_tenant_refs_insert"
BEFORE INSERT ON "community_mutes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: community_mutes.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: community_mutes.muted_member_id') WHERE NEW."muted_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."muted_member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "community_mutes_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "muted_member_id" ON "community_mutes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: community_mutes.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: community_mutes.muted_member_id') WHERE NEW."muted_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."muted_member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "consents_tenant_refs_insert"
BEFORE INSERT ON "consents"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: consents.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "consents_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "user_id" ON "consents"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: consents.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "content_reports_tenant_refs_insert"
BEFORE INSERT ON "content_reports"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: content_reports.target_id') WHERE NEW."target_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "posts" p WHERE p."id" = NEW."target_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "comments" p WHERE p."id" = NEW."target_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: content_reports.reporter_id') WHERE NEW."reporter_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."reporter_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: content_reports.resolved_by_id') WHERE NEW."resolved_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."resolved_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."resolved_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "content_reports_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "target_id", "reporter_id", "resolved_by_id" ON "content_reports"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: content_reports.target_id') WHERE NEW."target_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "posts" p WHERE p."id" = NEW."target_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "comments" p WHERE p."id" = NEW."target_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: content_reports.reporter_id') WHERE NEW."reporter_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."reporter_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: content_reports.resolved_by_id') WHERE NEW."resolved_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."resolved_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."resolved_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "conversation_notes_tenant_refs_insert"
BEFORE INSERT ON "conversation_notes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: conversation_notes.conversation_id') WHERE NEW."conversation_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "conversations" p WHERE p."id" = NEW."conversation_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: conversation_notes.author_user_id') WHERE NEW."author_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."author_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "conversation_notes_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "conversation_id", "author_user_id" ON "conversation_notes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: conversation_notes.conversation_id') WHERE NEW."conversation_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "conversations" p WHERE p."id" = NEW."conversation_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: conversation_notes.author_user_id') WHERE NEW."author_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."author_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "conversations_tenant_refs_insert"
BEFORE INSERT ON "conversations"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: conversations.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: conversations.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: conversations.ticket_id') WHERE NEW."ticket_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "tickets" p WHERE p."id" = NEW."ticket_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: conversations.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: conversations.assigned_staff_id') WHERE NEW."assigned_staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."assigned_staff_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "conversations_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "staff_id", "ticket_id", "branch_id", "assigned_staff_id" ON "conversations"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: conversations.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: conversations.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: conversations.ticket_id') WHERE NEW."ticket_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "tickets" p WHERE p."id" = NEW."ticket_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: conversations.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: conversations.assigned_staff_id') WHERE NEW."assigned_staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."assigned_staff_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "credit_packs_tenant_refs_insert"
BEFORE INSERT ON "credit_packs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "credit_packs_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "product_id", "invoice_id" ON "credit_packs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credit_packs.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "credits_tenant_refs_insert"
BEFORE INSERT ON "credits"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credits.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credits.lot_id') WHERE NEW."lot_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "credits" p WHERE p."id" = NEW."lot_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credits.pack_id') WHERE NEW."pack_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "credit_packs" p WHERE p."id" = NEW."pack_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "credits_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "lot_id", "pack_id" ON "credits"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credits.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credits.lot_id') WHERE NEW."lot_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "credits" p WHERE p."id" = NEW."lot_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: credits.pack_id') WHERE NEW."pack_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "credit_packs" p WHERE p."id" = NEW."pack_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "daily_metrics_tenant_refs_insert"
BEFORE INSERT ON "daily_metrics"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: daily_metrics.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "daily_metrics_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id" ON "daily_metrics"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: daily_metrics.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "dunning_attempts_tenant_refs_insert"
BEFORE INSERT ON "dunning_attempts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: dunning_attempts.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: dunning_attempts.notification_id') WHERE NEW."notification_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "notifications" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "notification_deliveries" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "dunning_attempts_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "invoice_id", "notification_id" ON "dunning_attempts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: dunning_attempts.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: dunning_attempts.notification_id') WHERE NEW."notification_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "notifications" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "notification_deliveries" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "equipment_tenant_refs_insert"
BEFORE INSERT ON "equipment"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: equipment.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: equipment.linked_exercise_id') WHERE NEW."linked_exercise_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "exercises" p WHERE p."id" = NEW."linked_exercise_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "equipment_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "linked_exercise_id" ON "equipment"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: equipment.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: equipment.linked_exercise_id') WHERE NEW."linked_exercise_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "exercises" p WHERE p."id" = NEW."linked_exercise_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "facility_tasks_tenant_refs_insert"
BEFORE INSERT ON "facility_tasks"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: facility_tasks.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: facility_tasks.assignee_id') WHERE NEW."assignee_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "facility_tasks_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "assignee_id" ON "facility_tasks"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: facility_tasks.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: facility_tasks.assignee_id') WHERE NEW."assignee_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "feedback_tenant_refs_insert"
BEFORE INSERT ON "feedback"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: feedback.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: feedback.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: feedback.subject_id') WHERE NEW."subject_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."subject_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."subject_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."subject_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."subject_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: feedback.ticket_id') WHERE NEW."ticket_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "tickets" p WHERE p."id" = NEW."ticket_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "feedback_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "subject_id", "ticket_id" ON "feedback"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: feedback.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: feedback.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: feedback.subject_id') WHERE NEW."subject_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."subject_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."subject_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."subject_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."subject_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: feedback.ticket_id') WHERE NEW."ticket_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "tickets" p WHERE p."id" = NEW."ticket_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "goals_tenant_refs_insert"
BEFORE INSERT ON "goals"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: goals.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: goals.coach_id') WHERE NEW."coach_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."coach_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: goals.ref_exercise_id') WHERE NEW."ref_exercise_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "exercises" p WHERE p."id" = NEW."ref_exercise_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "goals_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "coach_id", "ref_exercise_id" ON "goals"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: goals.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: goals.coach_id') WHERE NEW."coach_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."coach_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: goals.ref_exercise_id') WHERE NEW."ref_exercise_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "exercises" p WHERE p."id" = NEW."ref_exercise_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "habit_logs_tenant_refs_insert"
BEFORE INSERT ON "habit_logs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: habit_logs.habit_id') WHERE NEW."habit_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "habits" p WHERE p."id" = NEW."habit_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: habit_logs.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "habit_logs_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "habit_id", "member_id" ON "habit_logs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: habit_logs.habit_id') WHERE NEW."habit_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "habits" p WHERE p."id" = NEW."habit_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: habit_logs.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "habits_tenant_refs_insert"
BEFORE INSERT ON "habits"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: habits.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: habits.assigned_by_staff_id') WHERE NEW."assigned_by_staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."assigned_by_staff_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "habits_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "assigned_by_staff_id" ON "habits"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: habits.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: habits.assigned_by_staff_id') WHERE NEW."assigned_by_staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."assigned_by_staff_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "interventions_tenant_refs_insert"
BEFORE INSERT ON "interventions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: interventions.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: interventions.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: interventions.ticket_id') WHERE NEW."ticket_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "tickets" p WHERE p."id" = NEW."ticket_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: interventions.assignee_id') WHERE NEW."assignee_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "interventions_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "ticket_id", "assignee_id" ON "interventions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: interventions.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: interventions.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: interventions.ticket_id') WHERE NEW."ticket_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "tickets" p WHERE p."id" = NEW."ticket_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: interventions.assignee_id') WHERE NEW."assignee_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "invoice_lines_tenant_refs_insert"
BEFORE INSERT ON "invoice_lines"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: invoice_lines.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: invoice_lines.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "retail_products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "invoice_lines_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "invoice_id", "product_id" ON "invoice_lines"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: invoice_lines.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: invoice_lines.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "retail_products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "invoice_tax_documents_tenant_refs_insert"
BEFORE INSERT ON "invoice_tax_documents"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: invoice_tax_documents.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "invoice_tax_documents_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "invoice_id" ON "invoice_tax_documents"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: invoice_tax_documents.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "invoices_tenant_refs_insert"
BEFORE INSERT ON "invoices"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: invoices.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: invoices.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "invoices_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id" ON "invoices"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: invoices.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: invoices.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "lead_activities_tenant_refs_insert"
BEFORE INSERT ON "lead_activities"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: lead_activities.lead_id') WHERE NEW."lead_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."lead_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: lead_activities.actor_id') WHERE NEW."actor_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "lead_activities_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "lead_id", "actor_id" ON "lead_activities"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: lead_activities.lead_id') WHERE NEW."lead_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."lead_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: lead_activities.actor_id') WHERE NEW."actor_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "lead_consents_tenant_refs_insert"
BEFORE INSERT ON "lead_consents"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: lead_consents.lead_id') WHERE NEW."lead_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."lead_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "lead_consents_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "lead_id" ON "lead_consents"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: lead_consents.lead_id') WHERE NEW."lead_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."lead_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "leads_tenant_refs_insert"
BEFORE INSERT ON "leads"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.owner_id') WHERE NEW."owner_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."owner_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."owner_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.converted_member_id') WHERE NEW."converted_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."converted_member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.duplicate_of_id') WHERE NEW."duplicate_of_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."duplicate_of_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.interested_product_id') WHERE NEW."interested_product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."interested_product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.trial_session_id') WHERE NEW."trial_session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."trial_session_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.trial_confirmed_session_id') WHERE NEW."trial_confirmed_session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."trial_confirmed_session_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "leads_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "owner_id", "converted_member_id", "duplicate_of_id", "interested_product_id", "trial_session_id", "trial_confirmed_session_id" ON "leads"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.owner_id') WHERE NEW."owner_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."owner_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."owner_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.converted_member_id') WHERE NEW."converted_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."converted_member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.duplicate_of_id') WHERE NEW."duplicate_of_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."duplicate_of_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.interested_product_id') WHERE NEW."interested_product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."interested_product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.trial_session_id') WHERE NEW."trial_session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."trial_session_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: leads.trial_confirmed_session_id') WHERE NEW."trial_confirmed_session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."trial_confirmed_session_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "legal_holds_tenant_refs_insert"
BEFORE INSERT ON "legal_holds"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: legal_holds.subject_user_id') WHERE NEW."subject_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."subject_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: legal_holds.subject_member_id') WHERE NEW."subject_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."subject_member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: legal_holds.placed_by_user_id') WHERE NEW."placed_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."placed_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: legal_holds.released_by_user_id') WHERE NEW."released_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."released_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "legal_holds_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "subject_user_id", "subject_member_id", "placed_by_user_id", "released_by_user_id" ON "legal_holds"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: legal_holds.subject_user_id') WHERE NEW."subject_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."subject_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: legal_holds.subject_member_id') WHERE NEW."subject_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."subject_member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: legal_holds.placed_by_user_id') WHERE NEW."placed_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."placed_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: legal_holds.released_by_user_id') WHERE NEW."released_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."released_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "live_sessions_tenant_refs_insert"
BEFORE INSERT ON "live_sessions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: live_sessions.class_session_id') WHERE NEW."class_session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."class_session_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "live_sessions_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "class_session_id" ON "live_sessions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: live_sessions.class_session_id') WHERE NEW."class_session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."class_session_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "measurements_tenant_refs_insert"
BEFORE INSERT ON "measurements"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: measurements.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "measurements_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id" ON "measurements"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: measurements.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "media_objects_tenant_refs_insert"
BEFORE INSERT ON "media_objects"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: media_objects.owner_member_id') WHERE NEW."owner_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."owner_member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "media_objects_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "owner_member_id" ON "media_objects"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: media_objects.owner_member_id') WHERE NEW."owner_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."owner_member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "media_progress_tenant_refs_insert"
BEFORE INSERT ON "media_progress"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: media_progress.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: media_progress.asset_id') WHERE NEW."asset_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "media_assets" p WHERE p."id" = NEW."asset_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "media_progress_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "asset_id" ON "media_progress"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: media_progress.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: media_progress.asset_id') WHERE NEW."asset_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "media_assets" p WHERE p."id" = NEW."asset_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "member_achievements_tenant_refs_insert"
BEFORE INSERT ON "member_achievements"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: member_achievements.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "member_achievements_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id" ON "member_achievements"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: member_achievements.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "member_branches_tenant_refs_insert"
BEFORE INSERT ON "member_branches"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: member_branches.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: member_branches.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "member_branches_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "branch_id" ON "member_branches"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: member_branches.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: member_branches.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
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
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "members_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "user_id", "home_branch_id", "trainer_id", "guardian_id", "merged_into_id" ON "members"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.home_branch_id') WHERE NEW."home_branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."home_branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.trainer_id') WHERE NEW."trainer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."trainer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.guardian_id') WHERE NEW."guardian_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."guardian_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: members.merged_into_id') WHERE NEW."merged_into_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."merged_into_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "membership_events_tenant_refs_insert"
BEFORE INSERT ON "membership_events"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_events.membership_id') WHERE NEW."membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_events.actor_id') WHERE NEW."actor_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "membership_events_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "membership_id", "actor_id" ON "membership_events"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_events.membership_id') WHERE NEW."membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."membership_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: membership_events.actor_id') WHERE NEW."actor_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "memberships_tenant_refs_insert"
BEFORE INSERT ON "memberships"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: memberships.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: memberships.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: memberships.previous_membership_id') WHERE NEW."previous_membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."previous_membership_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "memberships_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "product_id", "previous_membership_id" ON "memberships"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: memberships.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: memberships.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: memberships.previous_membership_id') WHERE NEW."previous_membership_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "memberships" p WHERE p."id" = NEW."previous_membership_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "message_attachments_tenant_refs_insert"
BEFORE INSERT ON "message_attachments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: message_attachments.conversation_id') WHERE NEW."conversation_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "conversations" p WHERE p."id" = NEW."conversation_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: message_attachments.message_id') WHERE NEW."message_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "messages" p WHERE p."id" = NEW."message_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: message_attachments.uploader_user_id') WHERE NEW."uploader_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."uploader_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "message_attachments_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "conversation_id", "message_id", "uploader_user_id" ON "message_attachments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: message_attachments.conversation_id') WHERE NEW."conversation_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "conversations" p WHERE p."id" = NEW."conversation_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: message_attachments.message_id') WHERE NEW."message_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "messages" p WHERE p."id" = NEW."message_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: message_attachments.uploader_user_id') WHERE NEW."uploader_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."uploader_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "messages_tenant_refs_insert"
BEFORE INSERT ON "messages"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: messages.conversation_id') WHERE NEW."conversation_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "conversations" p WHERE p."id" = NEW."conversation_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: messages.sender_user_id') WHERE NEW."sender_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."sender_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "messages_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "conversation_id", "sender_user_id" ON "messages"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: messages.conversation_id') WHERE NEW."conversation_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "conversations" p WHERE p."id" = NEW."conversation_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: messages.sender_user_id') WHERE NEW."sender_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."sender_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "metric_rollups_tenant_refs_insert"
BEFORE INSERT ON "metric_rollups"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: metric_rollups.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "metric_rollups_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id" ON "metric_rollups"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: metric_rollups.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "mfa_recovery_codes_tenant_refs_insert"
BEFORE INSERT ON "mfa_recovery_codes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: mfa_recovery_codes.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "mfa_recovery_codes_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "user_id" ON "mfa_recovery_codes"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: mfa_recovery_codes.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "notification_deliveries_tenant_refs_insert"
BEFORE INSERT ON "notification_deliveries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.notification_id') WHERE NEW."notification_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "notifications" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "notification_deliveries_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "user_id", "member_id", "notification_id" ON "notification_deliveries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notification_deliveries.notification_id') WHERE NEW."notification_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "notifications" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "notifications_tenant_refs_insert"
BEFORE INSERT ON "notifications"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notifications.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "notifications_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "user_id" ON "notifications"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: notifications.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "nutrition_targets_tenant_refs_insert"
BEFORE INSERT ON "nutrition_targets"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: nutrition_targets.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: nutrition_targets.set_by_id') WHERE NEW."set_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."set_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."set_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "nutrition_targets_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "set_by_id" ON "nutrition_targets"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: nutrition_targets.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: nutrition_targets.set_by_id') WHERE NEW."set_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."set_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."set_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "outbox_events_tenant_refs_insert"
BEFORE INSERT ON "outbox_events"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: outbox_events.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "outbox_events_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id" ON "outbox_events"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: outbox_events.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "payment_intents_tenant_refs_insert"
BEFORE INSERT ON "payment_intents"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_intents.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_intents.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_intents.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_intents.payment_id') WHERE NEW."payment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "payments" p WHERE p."id" = NEW."payment_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_intents.created_by_id') WHERE NEW."created_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "payment_intents_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "invoice_id", "payment_id", "created_by_id" ON "payment_intents"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_intents.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_intents.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_intents.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_intents.payment_id') WHERE NEW."payment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "payments" p WHERE p."id" = NEW."payment_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_intents.created_by_id') WHERE NEW."created_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "payment_receipts_tenant_refs_insert"
BEFORE INSERT ON "payment_receipts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_receipts.payment_id') WHERE NEW."payment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "payments" p WHERE p."id" = NEW."payment_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "pos_payments" p WHERE p."id" = NEW."payment_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "payment_receipts_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "payment_id" ON "payment_receipts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_receipts.payment_id') WHERE NEW."payment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "payments" p WHERE p."id" = NEW."payment_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "pos_payments" p WHERE p."id" = NEW."payment_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "payment_reconciliation_exceptions_tenant_refs_insert"
BEFORE INSERT ON "payment_reconciliation_exceptions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_reconciliation_exceptions.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_reconciliation_exceptions.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_reconciliation_exceptions.intent_id') WHERE NEW."intent_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "payment_intents" p WHERE p."id" = NEW."intent_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_reconciliation_exceptions.resolved_by_id') WHERE NEW."resolved_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."resolved_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "payment_reconciliation_exceptions_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "invoice_id", "intent_id", "resolved_by_id" ON "payment_reconciliation_exceptions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_reconciliation_exceptions.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_reconciliation_exceptions.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_reconciliation_exceptions.intent_id') WHERE NEW."intent_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "payment_intents" p WHERE p."id" = NEW."intent_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payment_reconciliation_exceptions.resolved_by_id') WHERE NEW."resolved_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."resolved_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "payments_tenant_refs_insert"
BEFORE INSERT ON "payments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payments.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payments.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payments.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payments.recorded_by_id') WHERE NEW."recorded_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."recorded_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."recorded_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "payments_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "invoice_id", "member_id", "recorded_by_id" ON "payments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payments.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payments.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payments.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: payments.recorded_by_id') WHERE NEW."recorded_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."recorded_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."recorded_by_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "personal_records_tenant_refs_insert"
BEFORE INSERT ON "personal_records"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: personal_records.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: personal_records.exercise_id') WHERE NEW."exercise_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "exercises" p WHERE p."id" = NEW."exercise_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: personal_records.workout_set_id') WHERE NEW."workout_set_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "workout_sets" p WHERE p."id" = NEW."workout_set_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "personal_records_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "exercise_id", "workout_set_id" ON "personal_records"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: personal_records.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: personal_records.exercise_id') WHERE NEW."exercise_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "exercises" p WHERE p."id" = NEW."exercise_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: personal_records.workout_set_id') WHERE NEW."workout_set_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "workout_sets" p WHERE p."id" = NEW."workout_set_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "pos_order_lines_tenant_refs_insert"
BEFORE INSERT ON "pos_order_lines"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_order_lines.order_id') WHERE NEW."order_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "pos_orders" p WHERE p."id" = NEW."order_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_order_lines.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "retail_products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "pos_order_lines_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "order_id", "product_id" ON "pos_order_lines"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_order_lines.order_id') WHERE NEW."order_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "pos_orders" p WHERE p."id" = NEW."order_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_order_lines.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "retail_products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "pos_orders_tenant_refs_insert"
BEFORE INSERT ON "pos_orders"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_orders.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_orders.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_orders.return_of_order_id') WHERE NEW."return_of_order_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "pos_orders" p WHERE p."id" = NEW."return_of_order_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_orders.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_orders.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "pos_orders_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "return_of_order_id", "staff_id", "invoice_id" ON "pos_orders"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_orders.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_orders.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_orders.return_of_order_id') WHERE NEW."return_of_order_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "pos_orders" p WHERE p."id" = NEW."return_of_order_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_orders.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_orders.invoice_id') WHERE NEW."invoice_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "invoices" p WHERE p."id" = NEW."invoice_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "pos_payments_tenant_refs_insert"
BEFORE INSERT ON "pos_payments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_payments.order_id') WHERE NEW."order_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "pos_orders" p WHERE p."id" = NEW."order_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "pos_payments_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "order_id" ON "pos_payments"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: pos_payments.order_id') WHERE NEW."order_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "pos_orders" p WHERE p."id" = NEW."order_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "posts_tenant_refs_insert"
BEFORE INSERT ON "posts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: posts.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: posts.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: posts.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: posts.moderated_by_user_id') WHERE NEW."moderated_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."moderated_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "posts_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "staff_id", "moderated_by_user_id" ON "posts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: posts.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: posts.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: posts.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: posts.moderated_by_user_id') WHERE NEW."moderated_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."moderated_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_artifacts_tenant_refs_insert"
BEFORE INSERT ON "privacy_artifacts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_artifacts.request_id') WHERE NEW."request_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "privacy_requests" p WHERE p."id" = NEW."request_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_artifacts.generated_by_user_id') WHERE NEW."generated_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."generated_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_artifacts_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "request_id", "generated_by_user_id" ON "privacy_artifacts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_artifacts.request_id') WHERE NEW."request_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "privacy_requests" p WHERE p."id" = NEW."request_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_artifacts.generated_by_user_id') WHERE NEW."generated_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."generated_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_requests_tenant_refs_insert"
BEFORE INSERT ON "privacy_requests"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_requests.subject_user_id') WHERE NEW."subject_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."subject_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_requests.subject_member_id') WHERE NEW."subject_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."subject_member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_requests.requested_by_user_id') WHERE NEW."requested_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."requested_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_requests.reviewed_by_user_id') WHERE NEW."reviewed_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."reviewed_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_requests.completed_by_user_id') WHERE NEW."completed_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."completed_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_requests.artifact_id') WHERE NEW."artifact_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "privacy_artifacts" p WHERE p."id" = NEW."artifact_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "privacy_requests_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "subject_user_id", "subject_member_id", "requested_by_user_id", "reviewed_by_user_id", "completed_by_user_id", "artifact_id" ON "privacy_requests"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_requests.subject_user_id') WHERE NEW."subject_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."subject_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_requests.subject_member_id') WHERE NEW."subject_member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."subject_member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_requests.requested_by_user_id') WHERE NEW."requested_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."requested_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_requests.reviewed_by_user_id') WHERE NEW."reviewed_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."reviewed_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_requests.completed_by_user_id') WHERE NEW."completed_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."completed_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: privacy_requests.artifact_id') WHERE NEW."artifact_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "privacy_artifacts" p WHERE p."id" = NEW."artifact_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "program_days_tenant_refs_insert"
BEFORE INSERT ON "program_days"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: program_days.program_id') WHERE NEW."program_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "programs" p WHERE p."id" = NEW."program_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "program_days_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "program_id" ON "program_days"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: program_days.program_id') WHERE NEW."program_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "programs" p WHERE p."id" = NEW."program_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "program_items_tenant_refs_insert"
BEFORE INSERT ON "program_items"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: program_items.program_day_id') WHERE NEW."program_day_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "program_days" p WHERE p."id" = NEW."program_day_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: program_items.exercise_id') WHERE NEW."exercise_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "exercises" p WHERE p."id" = NEW."exercise_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "program_items_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "program_day_id", "exercise_id" ON "program_items"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: program_items.program_day_id') WHERE NEW."program_day_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "program_days" p WHERE p."id" = NEW."program_day_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: program_items.exercise_id') WHERE NEW."exercise_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "exercises" p WHERE p."id" = NEW."exercise_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "programs_tenant_refs_insert"
BEFORE INSERT ON "programs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: programs.author_id') WHERE NEW."author_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."author_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."author_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "programs_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "author_id" ON "programs"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: programs.author_id') WHERE NEW."author_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."author_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."author_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "progress_photos_tenant_refs_insert"
BEFORE INSERT ON "progress_photos"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: progress_photos.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: progress_photos.media_id') WHERE NEW."media_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "media_objects" p WHERE p."id" = NEW."media_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "progress_photos_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id", "media_id" ON "progress_photos"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: progress_photos.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: progress_photos.media_id') WHERE NEW."media_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "media_objects" p WHERE p."id" = NEW."media_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "provider_events_tenant_refs_insert"
BEFORE INSERT ON "provider_events"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: provider_events.intent_id') WHERE NEW."intent_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "payment_intents" p WHERE p."id" = NEW."intent_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "provider_events_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "intent_id" ON "provider_events"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: provider_events.intent_id') WHERE NEW."intent_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "payment_intents" p WHERE p."id" = NEW."intent_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "push_deliveries_tenant_refs_insert"
BEFORE INSERT ON "push_deliveries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: push_deliveries.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: push_deliveries.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: push_deliveries.notification_id') WHERE NEW."notification_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "notifications" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "push_deliveries_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "user_id", "branch_id", "notification_id" ON "push_deliveries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: push_deliveries.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: push_deliveries.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: push_deliveries.notification_id') WHERE NEW."notification_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "notifications" p WHERE p."id" = NEW."notification_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "push_subscriptions_tenant_refs_insert"
BEFORE INSERT ON "push_subscriptions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: push_subscriptions.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: push_subscriptions.session_id') WHERE NEW."session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "sessions" p WHERE p."id" = NEW."session_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "push_subscriptions_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "user_id", "session_id" ON "push_subscriptions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: push_subscriptions.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: push_subscriptions.session_id') WHERE NEW."session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "sessions" p WHERE p."id" = NEW."session_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "reactions_tenant_refs_insert"
BEFORE INSERT ON "reactions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: reactions.post_id') WHERE NEW."post_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "posts" p WHERE p."id" = NEW."post_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: reactions.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "reactions_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "post_id", "member_id" ON "reactions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: reactions.post_id') WHERE NEW."post_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "posts" p WHERE p."id" = NEW."post_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: reactions.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "referrals_tenant_refs_insert"
BEFORE INSERT ON "referrals"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: referrals.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "referrals_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id" ON "referrals"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: referrals.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "refunds_tenant_refs_insert"
BEFORE INSERT ON "refunds"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: refunds.payment_id') WHERE NEW."payment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "payments" p WHERE p."id" = NEW."payment_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "pos_payments" p WHERE p."id" = NEW."payment_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "refunds_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "payment_id" ON "refunds"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: refunds.payment_id') WHERE NEW."payment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "payments" p WHERE p."id" = NEW."payment_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "pos_payments" p WHERE p."id" = NEW."payment_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "retail_product_groups_tenant_refs_insert"
BEFORE INSERT ON "retail_product_groups"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: retail_product_groups.supplier_id') WHERE NEW."supplier_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "suppliers" p WHERE p."id" = NEW."supplier_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "retail_product_groups_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "supplier_id" ON "retail_product_groups"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: retail_product_groups.supplier_id') WHERE NEW."supplier_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "suppliers" p WHERE p."id" = NEW."supplier_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "retail_products_tenant_refs_insert"
BEFORE INSERT ON "retail_products"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: retail_products.group_id') WHERE NEW."group_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "retail_product_groups" p WHERE p."id" = NEW."group_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: retail_products.supplier_id') WHERE NEW."supplier_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "suppliers" p WHERE p."id" = NEW."supplier_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "retail_products_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "group_id", "supplier_id" ON "retail_products"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: retail_products.group_id') WHERE NEW."group_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "retail_product_groups" p WHERE p."id" = NEW."group_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: retail_products.supplier_id') WHERE NEW."supplier_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "suppliers" p WHERE p."id" = NEW."supplier_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "rooms_tenant_refs_insert"
BEFORE INSERT ON "rooms"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: rooms.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "rooms_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id" ON "rooms"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: rooms.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "sessions_tenant_refs_insert"
BEFORE INSERT ON "sessions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sessions.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sessions.impersonator_id') WHERE NEW."impersonator_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."impersonator_id" AND p."tenant_id" <> NEW."tenant_id" AND p."tenant_id" NOT IN (SELECT "id" FROM "tenants" WHERE "kind" = 'platform')));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "sessions_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "user_id", "impersonator_id" ON "sessions"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sessions.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: sessions.impersonator_id') WHERE NEW."impersonator_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."impersonator_id" AND p."tenant_id" <> NEW."tenant_id" AND p."tenant_id" NOT IN (SELECT "id" FROM "tenants" WHERE "kind" = 'platform')));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "shifts_tenant_refs_insert"
BEFORE INSERT ON "shifts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: shifts.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: shifts.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: shifts.covered_by_staff_id') WHERE NEW."covered_by_staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."covered_by_staff_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "shifts_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "staff_id", "covered_by_staff_id" ON "shifts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: shifts.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: shifts.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: shifts.covered_by_staff_id') WHERE NEW."covered_by_staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."covered_by_staff_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "staff_tenant_refs_insert"
BEFORE INSERT ON "staff"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: staff.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "staff_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "user_id" ON "staff"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: staff.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "staff_unavailability_tenant_refs_insert"
BEFORE INSERT ON "staff_unavailability"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: staff_unavailability.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: staff_unavailability.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "staff_unavailability_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "staff_id", "created_by_user_id" ON "staff_unavailability"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: staff_unavailability.staff_id') WHERE NEW."staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: staff_unavailability.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "stock_ledger_tenant_refs_insert"
BEFORE INSERT ON "stock_ledger"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: stock_ledger.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: stock_ledger.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "retail_products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: stock_ledger.ref_id') WHERE NEW."ref_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "pos_orders" p WHERE p."id" = NEW."ref_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "stock_transfers" p WHERE p."id" = NEW."ref_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "stock_ledger_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "product_id", "ref_id" ON "stock_ledger"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: stock_ledger.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: stock_ledger.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "retail_products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: stock_ledger.ref_id') WHERE NEW."ref_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "pos_orders" p WHERE p."id" = NEW."ref_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "stock_transfers" p WHERE p."id" = NEW."ref_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "stock_transfer_lines_tenant_refs_insert"
BEFORE INSERT ON "stock_transfer_lines"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: stock_transfer_lines.transfer_id') WHERE NEW."transfer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "stock_transfers" p WHERE p."id" = NEW."transfer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: stock_transfer_lines.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "retail_products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "stock_transfer_lines_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "transfer_id", "product_id" ON "stock_transfer_lines"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: stock_transfer_lines.transfer_id') WHERE NEW."transfer_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "stock_transfers" p WHERE p."id" = NEW."transfer_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: stock_transfer_lines.product_id') WHERE NEW."product_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "retail_products" p WHERE p."id" = NEW."product_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "stock_transfers_tenant_refs_insert"
BEFORE INSERT ON "stock_transfers"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: stock_transfers.from_branch_id') WHERE NEW."from_branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."from_branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: stock_transfers.to_branch_id') WHERE NEW."to_branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."to_branch_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "stock_transfers_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "from_branch_id", "to_branch_id" ON "stock_transfers"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: stock_transfers.from_branch_id') WHERE NEW."from_branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."from_branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: stock_transfers.to_branch_id') WHERE NEW."to_branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."to_branch_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "streaks_tenant_refs_insert"
BEFORE INSERT ON "streaks"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: streaks.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "streaks_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id" ON "streaks"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: streaks.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "tasks_tenant_refs_insert"
BEFORE INSERT ON "tasks"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tasks.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tasks.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tasks.lead_id') WHERE NEW."lead_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."lead_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tasks.assignee_staff_id') WHERE NEW."assignee_staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."assignee_staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tasks.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tasks.completed_by_user_id') WHERE NEW."completed_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."completed_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "tasks_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "lead_id", "assignee_staff_id", "created_by_user_id", "completed_by_user_id" ON "tasks"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tasks.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tasks.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tasks.lead_id') WHERE NEW."lead_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "leads" p WHERE p."id" = NEW."lead_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tasks.assignee_staff_id') WHERE NEW."assignee_staff_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."assignee_staff_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tasks.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tasks.completed_by_user_id') WHERE NEW."completed_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."completed_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "ticket_events_tenant_refs_insert"
BEFORE INSERT ON "ticket_events"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: ticket_events.ticket_id') WHERE NEW."ticket_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "tickets" p WHERE p."id" = NEW."ticket_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: ticket_events.actor_id') WHERE NEW."actor_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: ticket_events.message_id') WHERE NEW."message_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "messages" p WHERE p."id" = NEW."message_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "ticket_events_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "ticket_id", "actor_id", "message_id" ON "ticket_events"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: ticket_events.ticket_id') WHERE NEW."ticket_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "tickets" p WHERE p."id" = NEW."ticket_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: ticket_events.actor_id') WHERE NEW."actor_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."actor_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: ticket_events.message_id') WHERE NEW."message_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "messages" p WHERE p."id" = NEW."message_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "tickets_tenant_refs_insert"
BEFORE INSERT ON "tickets"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tickets.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tickets.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tickets.assignee_id') WHERE NEW."assignee_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "tickets_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "assignee_id" ON "tickets"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tickets.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tickets.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: tickets.assignee_id') WHERE NEW."assignee_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "used_access_windows_tenant_refs_insert"
BEFORE INSERT ON "used_access_windows"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: used_access_windows.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "used_access_windows_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id" ON "used_access_windows"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: used_access_windows.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "user_mfa_tenant_refs_insert"
BEFORE INSERT ON "user_mfa"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: user_mfa.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "user_mfa_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "user_id" ON "user_mfa"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: user_mfa.user_id') WHERE NEW."user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "waitlist_entries_tenant_refs_insert"
BEFORE INSERT ON "waitlist_entries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: waitlist_entries.session_id') WHERE NEW."session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."session_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: waitlist_entries.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "waitlist_entries_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "session_id", "member_id" ON "waitlist_entries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: waitlist_entries.session_id') WHERE NEW."session_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "class_sessions" p WHERE p."id" = NEW."session_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: waitlist_entries.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "webhook_attempts_tenant_refs_insert"
BEFORE INSERT ON "webhook_attempts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: webhook_attempts.delivery_id') WHERE NEW."delivery_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "webhook_deliveries" p WHERE p."id" = NEW."delivery_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: webhook_attempts.endpoint_id') WHERE NEW."endpoint_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "webhook_endpoints" p WHERE p."id" = NEW."endpoint_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "webhook_attempts_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "delivery_id", "endpoint_id" ON "webhook_attempts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: webhook_attempts.delivery_id') WHERE NEW."delivery_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "webhook_deliveries" p WHERE p."id" = NEW."delivery_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: webhook_attempts.endpoint_id') WHERE NEW."endpoint_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "webhook_endpoints" p WHERE p."id" = NEW."endpoint_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "webhook_deliveries_tenant_refs_insert"
BEFORE INSERT ON "webhook_deliveries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: webhook_deliveries.endpoint_id') WHERE NEW."endpoint_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "webhook_endpoints" p WHERE p."id" = NEW."endpoint_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: webhook_deliveries.event_id') WHERE NEW."event_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "outbox_events" p WHERE p."id" = NEW."event_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "webhook_deliveries_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "endpoint_id", "event_id" ON "webhook_deliveries"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: webhook_deliveries.endpoint_id') WHERE NEW."endpoint_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "webhook_endpoints" p WHERE p."id" = NEW."endpoint_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: webhook_deliveries.event_id') WHERE NEW."event_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "outbox_events" p WHERE p."id" = NEW."event_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "webhook_endpoints_tenant_refs_insert"
BEFORE INSERT ON "webhook_endpoints"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: webhook_endpoints.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "webhook_endpoints_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "created_by_user_id" ON "webhook_endpoints"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: webhook_endpoints.created_by_user_id') WHERE NEW."created_by_user_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."created_by_user_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "weekly_check_ins_tenant_refs_insert"
BEFORE INSERT ON "weekly_check_ins"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: weekly_check_ins.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "weekly_check_ins_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id" ON "weekly_check_ins"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: weekly_check_ins.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "work_orders_tenant_refs_insert"
BEFORE INSERT ON "work_orders"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: work_orders.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: work_orders.equipment_id') WHERE NEW."equipment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "equipment" p WHERE p."id" = NEW."equipment_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: work_orders.reported_by_id') WHERE NEW."reported_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."reported_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."reported_by_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: work_orders.assignee_id') WHERE NEW."assignee_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: work_orders.duplicate_of_id') WHERE NEW."duplicate_of_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "work_orders" p WHERE p."id" = NEW."duplicate_of_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "work_orders_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "equipment_id", "reported_by_id", "assignee_id", "duplicate_of_id" ON "work_orders"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: work_orders.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: work_orders.equipment_id') WHERE NEW."equipment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "equipment" p WHERE p."id" = NEW."equipment_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: work_orders.reported_by_id') WHERE NEW."reported_by_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."reported_by_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."reported_by_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: work_orders.assignee_id') WHERE NEW."assignee_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "users" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id") OR EXISTS (SELECT 1 FROM "staff" p WHERE p."id" = NEW."assignee_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: work_orders.duplicate_of_id') WHERE NEW."duplicate_of_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "work_orders" p WHERE p."id" = NEW."duplicate_of_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "workout_sets_tenant_refs_insert"
BEFORE INSERT ON "workout_sets"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: workout_sets.workout_id') WHERE NEW."workout_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "workouts" p WHERE p."id" = NEW."workout_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: workout_sets.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: workout_sets.exercise_id') WHERE NEW."exercise_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "exercises" p WHERE p."id" = NEW."exercise_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "workout_sets_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "workout_id", "member_id", "exercise_id" ON "workout_sets"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: workout_sets.workout_id') WHERE NEW."workout_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "workouts" p WHERE p."id" = NEW."workout_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: workout_sets.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: workout_sets.exercise_id') WHERE NEW."exercise_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "exercises" p WHERE p."id" = NEW."exercise_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "workouts_tenant_refs_insert"
BEFORE INSERT ON "workouts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: workouts.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: workouts.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: workouts.assignment_id') WHERE NEW."assignment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "assignments" p WHERE p."id" = NEW."assignment_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: workouts.program_day_id') WHERE NEW."program_day_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "program_days" p WHERE p."id" = NEW."program_day_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "workouts_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "branch_id", "member_id", "assignment_id", "program_day_id" ON "workouts"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: workouts.branch_id') WHERE NEW."branch_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "branches" p WHERE p."id" = NEW."branch_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: workouts.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: workouts.assignment_id') WHERE NEW."assignment_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "assignments" p WHERE p."id" = NEW."assignment_id" AND p."tenant_id" <> NEW."tenant_id"));
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: workouts.program_day_id') WHERE NEW."program_day_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "program_days" p WHERE p."id" = NEW."program_day_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "xp_ledger_tenant_refs_insert"
BEFORE INSERT ON "xp_ledger"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: xp_ledger.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS "xp_ledger_tenant_refs_update"
BEFORE UPDATE OF "tenant_id", "member_id" ON "xp_ledger"
BEGIN
  SELECT RAISE(ABORT, 'TENANT_MISMATCH: xp_ledger.member_id') WHERE NEW."member_id" IS NOT NULL AND (EXISTS (SELECT 1 FROM "members" p WHERE p."id" = NEW."member_id" AND p."tenant_id" <> NEW."tenant_id"));
END;
