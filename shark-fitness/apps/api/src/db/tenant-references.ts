/**
 * Every column that points at another gym-owned row, and the table(s) it
 * points at (ADR 0006).
 *
 * SQLite cannot add a foreign key without rebuilding the table, and the schema
 * has none, so a row could point at another gym's member, invoice or class and
 * only service code stood in the way. This registry is the source the
 * cross-tenant reference triggers are generated from (`tenant-guards.ts`): a
 * child row may not name a parent row that belongs to another tenant. It is the
 * isolation half of a composite foreign key `(tenant_id, parent_id)`; existence
 * (a dangling id) is not checked, as before, and belongs to the Postgres move.
 *
 * A parent given as a list is a column that may hold an id of any of those
 * tables (a person recorded as a user or as a member of staff, a polymorphic
 * subject with a known set of kinds). Ids are globally unique, so checking each
 * candidate is exact.
 *
 * `tenant-guards.integration.test.ts` fails when a `*_id` column of a
 * tenant-owned table is neither here nor in `NOT_TENANT_REFERENCES`, so a new
 * column has to be classified when it is added.
 */

type Parents = string | readonly string[];

const PEOPLE = ['users', 'staff'] as const;
const NOTIFICATION = ['notifications', 'notification_deliveries'] as const;
const PAYMENT = ['payments', 'pos_payments'] as const;

export const TENANT_REFERENCES: Readonly<Record<string, Readonly<Record<string, Parents>>>> = {
  access_tokens: { member_id: 'members' },
  account_recoveries: { user_id: 'users', issued_by_user_id: 'users' },
  adaptive_decisions: { member_id: 'members', assignment_id: 'assignments', program_item_id: 'program_items', reviewed_by_id: PEOPLE },
  appointments: { branch_id: 'branches', member_id: 'members', trainer_id: 'staff' },
  assessments: { member_id: 'members', trainer_id: 'staff' },
  assignment_overrides: { assignment_id: 'assignments', program_item_id: 'program_items', substitute_exercise_id: 'exercises' },
  assignments: { member_id: 'members', program_id: 'programs', trainer_id: 'staff' },
  audit_log: { branch_id: 'branches', actor_id: PEOPLE },
  automation_deliveries: {
    automation_id: 'automations',
    branch_id: 'branches',
    member_id: 'members',
    user_id: 'users',
    notification_id: NOTIFICATION,
    actor_user_id: 'users',
  },
  automation_runs: {
    automation_id: 'automations',
    branch_id: 'branches',
    member_id: 'members',
    user_id: 'users',
    delivery_id: 'automation_deliveries',
    notification_id: NOTIFICATION,
  },
  blocks: { member_id: 'members', blocked_member_id: 'members' },
  autopay_debits: {
    mandate_id: 'autopay_mandates',
    member_id: 'members',
    membership_id: 'memberships',
    notification_delivery_id: 'notification_deliveries',
    invoice_id: 'invoices',
    new_membership_id: 'memberships',
    payment_id: 'payments',
  },
  autopay_mandates: { member_id: 'members', created_by_id: PEOPLE, cancelled_by_id: PEOPLE },
  bookings: { session_id: 'class_sessions', member_id: 'members' },
  branches: { region_id: 'regions' },
  broadcasts: { approved_by_user_id: 'users', created_by_user_id: 'users' },
  challenge_invitations: { challenge_id: 'challenges', member_id: 'members', invited_by_user_id: 'users' },
  challenge_participants: { challenge_id: 'challenges', member_id: 'members' },
  challenges: { branch_id: 'branches' },
  check_ins: { branch_id: 'branches', member_id: 'members', override_by_id: PEOPLE },
  class_series: {
    branch_id: 'branches',
    class_type_id: 'class_types',
    room_id: 'rooms',
    trainer_id: 'staff',
    supersedes_series_id: 'class_series',
    superseded_by_series_id: 'class_series',
  },
  class_sessions: { branch_id: 'branches', class_type_id: 'class_types', room_id: 'rooms', trainer_id: 'staff', series_id: 'class_series' },
  comments: { post_id: 'posts', member_id: 'members', moderated_by_user_id: 'users' },
  commission_lines: {
    staff_id: 'staff',
    branch_id: 'branches',
    correction_of_line_id: 'commission_lines',
    approved_by_user_id: 'users',
    paid_by_user_id: 'users',
  },
  community_bans: { member_id: 'members', banned_by_user_id: 'users', lifted_by_user_id: 'users' },
  community_mutes: { member_id: 'members', muted_member_id: 'members' },
  consents: { user_id: 'users' },
  content_reports: { target_id: ['posts', 'comments'], reporter_id: 'members', resolved_by_id: PEOPLE },
  conversation_notes: { conversation_id: 'conversations', author_user_id: 'users' },
  conversations: { member_id: 'members', staff_id: 'staff', ticket_id: 'tickets', branch_id: 'branches', assigned_staff_id: 'staff' },
  credit_notes: { branch_id: 'branches', member_id: 'members', invoice_id: 'invoices', membership_id: 'memberships', issued_by_id: PEOPLE },
  credit_packs: { branch_id: 'branches', member_id: 'members', product_id: 'products', invoice_id: 'invoices' },
  credits: { member_id: 'members', lot_id: 'credits', pack_id: 'credit_packs' },
  daily_metrics: { member_id: 'members' },
  dunning_attempts: { invoice_id: 'invoices', notification_id: NOTIFICATION },
  equipment: { branch_id: 'branches', linked_exercise_id: 'exercises' },
  facility_tasks: { branch_id: 'branches', assignee_id: PEOPLE },
  feedback: { branch_id: 'branches', member_id: 'members', subject_id: ['class_sessions', 'staff', 'memberships', 'branches'], ticket_id: 'tickets' },
  goals: { member_id: 'members', coach_id: 'staff', ref_exercise_id: 'exercises' },
  habit_logs: { habit_id: 'habits', member_id: 'members' },
  habits: { member_id: 'members', assigned_by_staff_id: 'staff' },
  interventions: { branch_id: 'branches', member_id: 'members', ticket_id: 'tickets', assignee_id: PEOPLE },
  invoice_lines: { invoice_id: 'invoices', product_id: ['products', 'retail_products'] },
  invoice_tax_documents: { invoice_id: 'invoices' },
  invoices: { branch_id: 'branches', member_id: 'members' },
  lead_activities: { lead_id: 'leads', actor_id: PEOPLE },
  lead_consents: { lead_id: 'leads' },
  leads: {
    branch_id: 'branches',
    owner_id: PEOPLE,
    converted_member_id: 'members',
    duplicate_of_id: 'leads',
    interested_product_id: 'products',
    trial_session_id: 'class_sessions',
    trial_confirmed_session_id: 'class_sessions',
  },
  legal_holds: { subject_user_id: 'users', subject_member_id: 'members', placed_by_user_id: 'users', released_by_user_id: 'users' },
  live_sessions: { class_session_id: 'class_sessions' },
  measurements: { member_id: 'members' },
  media_objects: { owner_member_id: 'members' },
  media_progress: { member_id: 'members', asset_id: 'media_assets' },
  member_achievements: { member_id: 'members' },
  member_branches: { member_id: 'members', branch_id: 'branches' },
  members: { user_id: 'users', home_branch_id: 'branches', trainer_id: 'staff', guardian_id: 'members', merged_into_id: 'members' },
  membership_changes: {
    membership_id: 'memberships',
    member_id: 'members',
    from_branch_id: 'branches',
    to_branch_id: 'branches',
    from_product_id: 'products',
    to_product_id: 'products',
    to_member_id: 'members',
    new_membership_id: 'memberships',
    invoice_id: 'invoices',
    credit_note_id: 'credit_notes',
    actor_id: PEOPLE,
  },
  membership_events: { membership_id: 'memberships', actor_id: PEOPLE },
  membership_pauses: { membership_id: 'memberships', member_id: 'members', actor_id: PEOPLE },
  memberships: { member_id: 'members', product_id: 'products', previous_membership_id: 'memberships', primary_membership_id: 'memberships' },
  message_attachments: { conversation_id: 'conversations', message_id: 'messages', uploader_user_id: 'users' },
  messages: { conversation_id: 'conversations', sender_user_id: 'users' },
  metric_rollups: { branch_id: 'branches' },
  mfa_recovery_codes: { user_id: 'users' },
  notification_deliveries: { branch_id: 'branches', user_id: 'users', member_id: 'members', notification_id: 'notifications' },
  notifications: { user_id: 'users' },
  nutrition_targets: { member_id: 'members', set_by_id: PEOPLE },
  outbox_events: { branch_id: 'branches' },
  payment_intents: { branch_id: 'branches', member_id: 'members', invoice_id: 'invoices', payment_id: 'payments', created_by_id: 'users' },
  payment_receipts: { payment_id: PAYMENT },
  payment_reconciliation_exceptions: { branch_id: 'branches', invoice_id: 'invoices', intent_id: 'payment_intents', resolved_by_id: 'users' },
  payments: { branch_id: 'branches', invoice_id: 'invoices', member_id: 'members', recorded_by_id: PEOPLE },
  personal_records: { member_id: 'members', exercise_id: 'exercises', workout_set_id: 'workout_sets' },
  pos_order_lines: { order_id: 'pos_orders', product_id: 'retail_products' },
  pos_orders: { branch_id: 'branches', member_id: 'members', return_of_order_id: 'pos_orders', staff_id: 'staff', invoice_id: 'invoices' },
  pos_payments: { order_id: 'pos_orders' },
  posts: { branch_id: 'branches', member_id: 'members', staff_id: 'staff', moderated_by_user_id: 'users' },
  privacy_artifacts: { request_id: 'privacy_requests', generated_by_user_id: 'users' },
  privacy_requests: {
    subject_user_id: 'users',
    subject_member_id: 'members',
    requested_by_user_id: 'users',
    reviewed_by_user_id: 'users',
    completed_by_user_id: 'users',
    artifact_id: 'privacy_artifacts',
  },
  program_days: { program_id: 'programs' },
  program_items: { program_day_id: 'program_days', exercise_id: 'exercises' },
  programs: { author_id: PEOPLE },
  progress_photos: { member_id: 'members', media_id: 'media_objects' },
  provider_events: { intent_id: 'payment_intents' },
  push_deliveries: { user_id: 'users', branch_id: 'branches', notification_id: 'notifications' },
  push_subscriptions: { user_id: 'users', session_id: 'sessions' },
  reactions: { post_id: 'posts', member_id: 'members' },
  referrals: { member_id: 'members' },
  refunds: { payment_id: PAYMENT },
  retail_product_groups: { supplier_id: 'suppliers' },
  retail_products: { group_id: 'retail_product_groups', supplier_id: 'suppliers' },
  rooms: { branch_id: 'branches' },
  sessions: { user_id: 'users', impersonator_id: 'users' },
  settlement_entries: { check_in_id: 'check_ins', member_id: 'members', owing_branch_id: 'branches', owed_branch_id: 'branches' },
  shifts: { branch_id: 'branches', staff_id: 'staff', covered_by_staff_id: 'staff' },
  staff: { user_id: 'users' },
  staff_unavailability: { staff_id: 'staff', created_by_user_id: 'users' },
  stock_ledger: { branch_id: 'branches', product_id: 'retail_products', ref_id: ['pos_orders', 'stock_transfers'] },
  stock_transfer_lines: { transfer_id: 'stock_transfers', product_id: 'retail_products' },
  stock_transfers: { from_branch_id: 'branches', to_branch_id: 'branches' },
  streaks: { member_id: 'members' },
  tasks: {
    branch_id: 'branches',
    member_id: 'members',
    lead_id: 'leads',
    assignee_staff_id: 'staff',
    created_by_user_id: 'users',
    completed_by_user_id: 'users',
  },
  ticket_events: { ticket_id: 'tickets', actor_id: PEOPLE, message_id: 'messages' },
  tickets: { branch_id: 'branches', member_id: 'members', assignee_id: PEOPLE },
  used_access_windows: { member_id: 'members' },
  user_mfa: { user_id: 'users' },
  waitlist_entries: { session_id: 'class_sessions', member_id: 'members' },
  webhook_attempts: { delivery_id: 'webhook_deliveries', endpoint_id: 'webhook_endpoints' },
  webhook_deliveries: { endpoint_id: 'webhook_endpoints', event_id: 'outbox_events' },
  webhook_endpoints: { created_by_user_id: 'users' },
  weekly_check_ins: { member_id: 'members' },
  work_orders: { branch_id: 'branches', equipment_id: 'equipment', reported_by_id: PEOPLE, assignee_id: PEOPLE, duplicate_of_id: 'work_orders' },
  workout_sets: { workout_id: 'workouts', member_id: 'members', exercise_id: 'exercises' },
  workouts: { branch_id: 'branches', member_id: 'members', assignment_id: 'assignments', program_day_id: 'program_days' },
  xp_ledger: { member_id: 'members' },
};

/**
 * Columns where a platform operator (a user of the platform's own tenant) is a
 * legitimate value inside a gym's row: support sessions, and platform actions
 * recorded in the gym's own audit log. Another *customer* gym's user is still
 * refused.
 */
export const PLATFORM_ACTOR_COLUMNS: ReadonlySet<string> = new Set(['audit_log.actor_id', 'sessions.impersonator_id']);

/** `*_id` columns of tenant-owned tables that do not point at a gym-owned row, and why. */
export const NOT_TENANT_REFERENCES: Readonly<Record<string, string>> = {
  'audit_log.entity_id': 'polymorphic over every entity type; append-only rows written by the server about the actor’s own gym',
  'audit_log.request_id': 'request correlation id, not a row',
  'lead_consents.request_id': 'request correlation id, not a row',
  'challenge_participants.team_id': 'a team label inside one challenge, not a row',
  'commission_lines.ref_id': 'polymorphic source transaction (ref_type), checked by the commission service',
  'credits.ref_id': 'polymorphic source (ref_type)',
  'invoices.ref_id': 'polymorphic source (ref_type)',
  'posts.ref_id': 'polymorphic source (ref_type)',
  'xp_ledger.ref_id': 'polymorphic source (ref_type)',
  'tasks.source_id': 'polymorphic source (source_type)',
  'notification_deliveries.source_id': 'polymorphic source (source_type)',
  'notification_deliveries.provider_message_id': 'external provider id',
  'payment_intents.provider_order_id': 'external provider id',
  'payment_intents.provider_payment_id': 'external provider id',
  'payment_intents.provider_link_id': 'external provider id',
  'payment_reconciliation_exceptions.provider_payment_id': 'external provider id',
  'payment_reconciliation_exceptions.provider_refund_id': 'external provider id',
  'provider_events.provider_event_id': 'external provider id',
  'refunds.provider_refund_id': 'external provider id',
  'habit_logs.client_id': 'offline client idempotency id',
  'messages.client_id': 'offline client idempotency id',
  'workout_sets.client_id': 'offline client idempotency id',
  'workouts.client_id': 'offline client idempotency id',
  'member_achievements.achievement_id': 'achievements is a global catalogue with no tenant',
  'members.corporate_sponsor_id': 'no corporate-account table exists yet; nothing writes it',
};
