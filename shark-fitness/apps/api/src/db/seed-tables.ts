import type Database from 'better-sqlite3';

/** All application tables, ordered child-first for a deterministic reseed. */
export const SEED_WIPE_TABLES = [
  // S11 personal data: grants name a request, an artifact and a user; acceptances name a notice.
  'privacy_download_grants', 'notice_acceptances', 'privacy_notices', 'consent_events', 'guardian_consents', 'health_notes',
  'privacy_incidents', 'retention_runs', 'privacy_settings',
  // S10 franchise: royalty rules and franchisees name a branch and the users who set them.
  'royalty_rules', 'branch_franchisees',
  // S09 data exchange: conflicts, records and runs name a sync connection; all of them name members, staff or branches.
  'sync_conflicts', 'sync_records', 'sync_runs', 'sync_connections', 'data_import_runs', 'data_import_mappings', 'schedule_feeds',
  'notification_deliveries', 'campaigns', 'broadcasts', 'tasks', 'conversation_notes', 'message_attachments',
  'community_mutes', 'community_bans',
  'webhook_attempts', 'webhook_deliveries', 'webhook_endpoints', 'mfa_recovery_codes', 'user_mfa',
  // S09: API keys name a branch and the users who made and revoked them.
  'api_keys',
  'account_recoveries', 'payment_receipts', 'invoice_tax_documents',
  'membership_changes', 'membership_pauses', 'credit_notes',
  'settlement_entries', 'autopay_debits', 'autopay_mandates',
  'renewal_contacts',
  'guest_visits', 'device_punches', 'device_enrollments', 'devices', 'staff_clock_entries',
  'media_progress', 'media_assets', 'live_sessions', 'usage_meters',
  'ticket_events', 'interventions', 'feedback',
  'messages', 'conversations', 'tickets',
  // S08: announcement reads name gym posts; votes name options and polls; high-fives name PRs.
  'announcement_reads', 'poll_votes', 'poll_options', 'polls', 'pr_high_fives', 'wearable_imports',
  'notification_preferences',
  'reactions', 'comments', 'content_reports', 'blocks', 'posts',
  'challenge_invitations', 'challenge_participants', 'challenges', 'referrals', 'member_achievements', 'achievements',
  'streaks', 'xp_ledger',
  'weekly_check_ins', 'nutrition_targets', 'daily_metrics', 'habit_logs', 'habits',
  'media_objects', 'progress_photos', 'assessments', 'goals', 'measurements',
  'adaptive_decisions', 'personal_records', 'workout_sets', 'workouts',
  'assignment_overrides', 'assignments', 'program_items', 'program_days', 'programs', 'exercises',
  'facility_tasks', 'work_orders', 'equipment',
  'pos_payments', 'pos_order_lines', 'pos_orders',
  'stock_transfer_lines', 'stock_transfers',
  'stock_ledger', 'retail_products', 'retail_product_groups', 'suppliers',
  // S07: class fees and booking blocks name bookings; a calendar feed names a member.
  'class_fees', 'booking_blocks', 'calendar_feeds',
  'trainer_notes', 'diet_plans', 'trainer_availability_exceptions', 'trainer_availability',
  'appointments', 'waitlist_entries', 'bookings', 'class_sessions', 'class_series', 'rooms', 'class_types',
  'used_access_windows', 'check_ins', 'access_tokens',
  'payment_reconciliation_exceptions', 'payment_intents',
  'dunning_attempts', 'provider_events', 'refunds', 'payments', 'invoice_lines', 'invoices',
  'commission_lines', 'commission_rates', 'staff_unavailability', 'shifts', 'staff', 'lead_consents', 'lead_activities', 'leads',
  'credit_packs', 'credits', 'membership_events', 'memberships', 'products',
  'member_branches', 'members',
  'push_deliveries', 'push_subscriptions',
  'automation_runs', 'automation_deliveries', 'metric_rollups', 'automations', 'message_templates', 'notifications',
  'privacy_artifacts', 'privacy_requests', 'legal_holds',
  'job_runs', 'idempotency_keys', 'outbox_events', 'audit_log', 'consents', 'otp_challenges', 'sessions', 'users',
  'tenant_module_licences', 'branches', 'regions', 'tenants',
] as const;

interface StoredTrigger {
  name: string;
  tableName: string;
  sql: string;
}

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

/**
 * Clear demo data without weakening append-only guarantees after the reset.
 *
 * SQLite has no per-session "disable trigger" switch. The audit, XP, ticket,
 * and stock ledgers therefore have to have their application-owned triggers
 * removed for the destructive wipe and restored from sqlite_master in the
 * same schema transaction. A failed delete rolls the trigger drops back too;
 * swallowing that failure would leave a reseed that looked successful while
 * retaining orphaned history.
 */
export function wipeSeedTables(
  connection: Database.Database,
  tables: readonly string[] = SEED_WIPE_TABLES,
): void {
  const tableSet = new Set(tables);
  const triggers = (
    connection
      .prepare("select name, tbl_name as tableName, sql from sqlite_master where type = 'trigger' and sql is not null")
      .all() as StoredTrigger[]
  ).filter((trigger) => tableSet.has(trigger.tableName));
  const foreignKeysWereEnabled = Number(connection.pragma('foreign_keys', { simple: true })) === 1;

  connection.pragma('foreign_keys = OFF');
  try {
    connection.transaction(() => {
      for (const trigger of triggers) connection.exec(`DROP TRIGGER ${quoteIdentifier(trigger.name)}`);
      for (const table of tables) connection.exec(`DELETE FROM ${quoteIdentifier(table)}`);
      for (const trigger of triggers) connection.exec(trigger.sql);
    })();
  } finally {
    connection.pragma(`foreign_keys = ${foreignKeysWereEnabled ? 'ON' : 'OFF'}`);
  }
}
