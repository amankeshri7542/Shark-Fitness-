import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { DeviceSyncSummary } from '@shark/contracts';

/* ============================================================================
   Front desk (S05, PRD-v3 §6): door and biometric devices behind an adapter
   (ADR 0008), guest visits, and staff clock entries. Migration 0030.
   ========================================================================= */

/**
 * A door or biometric device installed at one branch. Only mock vendors exist
 * (`mock_essl`, `mock_zkteco`); a real vendor is the owner's decision (PRD-v3
 * §13.6). The device's intake key is stored as a SHA-256 hash and shown once;
 * `key_hint` keeps its last four characters so staff can tell keys apart.
 */
export const devices = sqliteTable(
  'devices',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    branchId: text('branch_id').notNull(),
    /** mock_essl | mock_zkteco */
    vendor: text('vendor').notNull(),
    name: text('name').notNull(),
    /** active | disabled */
    state: text('state').notNull().default('active'),
    keyHash: text('key_hash').notNull(),
    keyHint: text('key_hint').notNull(),
    keyRotatedAt: integer('key_rotated_at').notNull(),
    lastSeenAt: integer('last_seen_at'),
    lastSync: text('last_sync', { mode: 'json' }).$type<DeviceSyncSummary | null>(),
    createdById: text('created_by_id'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ byBranch: index('devices_branch_idx').on(t.tenantId, t.branchId) }),
);

/**
 * A member's user number on one device. `pending_push` and `pending_removal`
 * wait for the next sync; `removed` rows stay so a punch from an old number
 * can still be explained.
 */
export const deviceEnrollments = sqliteTable(
  'device_enrollments',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    deviceId: text('device_id').notNull(),
    memberId: text('member_id').notNull(),
    deviceUserId: text('device_user_id').notNull(),
    /** pending_push | enrolled | pending_removal | removed */
    state: text('state').notNull(),
    lastPushedAt: integer('last_pushed_at'),
    createdById: text('created_by_id'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    oneNumberEach: uniqueIndex('device_enrollments_user_uq').on(t.tenantId, t.deviceId, t.deviceUserId),
    oneRowPerMember: uniqueIndex('device_enrollments_member_uq').on(t.tenantId, t.deviceId, t.memberId),
  }),
);

/**
 * Every punch a device reported, once. The unique key (device, device user,
 * the device's own timestamp) makes a replayed batch idempotent: the second
 * copy writes nothing and answers what the first one decided.
 */
export const devicePunches = sqliteTable(
  'device_punches',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    deviceId: text('device_id').notNull(),
    branchId: text('branch_id').notNull(),
    deviceUserId: text('device_user_id').notNull(),
    punchedAt: integer('punched_at').notNull(),
    receivedAt: integer('received_at').notNull(),
    memberId: text('member_id'),
    checkInId: text('check_in_id'),
    /** admitted | already_inside | denied | unknown_user */
    outcome: text('outcome').notNull(),
    decision: text('decision'),
  },
  (t) => ({
    once: uniqueIndex('device_punches_once_uq').on(t.tenantId, t.deviceId, t.deviceUserId, t.punchedAt),
    recent: index('device_punches_recent_idx').on(t.tenantId, t.deviceId, t.receivedAt),
  }),
);

/**
 * A guest admitted with a host member (S05). The guest's own visit is a
 * `check_ins` row with no member and method `guest`, so occupancy counts
 * them. `month` is the visited branch's local month, the allowance's period.
 */
export const guestVisits = sqliteTable(
  'guest_visits',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    branchId: text('branch_id').notNull(),
    hostMemberId: text('host_member_id').notNull(),
    hostMembershipId: text('host_membership_id'),
    /** The plan the allowance came from (the host membership's product). */
    sourceProductId: text('source_product_id'),
    guestName: text('guest_name').notNull(),
    guestPhone: text('guest_phone'),
    guestPhoneNormalized: text('guest_phone_normalized'),
    visitOn: text('visit_on').notNull(),
    month: text('month').notNull(),
    checkInId: text('check_in_id').notNull(),
    waiverRecorded: integer('waiver_recorded', { mode: 'boolean' }).notNull().default(false),
    idChecked: integer('id_checked', { mode: 'boolean' }).notNull().default(false),
    staffId: text('staff_id'),
    staffName: text('staff_name').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => ({
    byHostMonth: index('guest_visits_host_month_idx').on(t.tenantId, t.hostMemberId, t.month),
    byBranchDay: index('guest_visits_branch_day_idx').on(t.tenantId, t.branchId, t.visitOn),
  }),
);

/**
 * A member of staff's time at a branch (S05). One open entry per person at a
 * time (partial unique index in migration 0030). A manager's correction keeps
 * the original times in the audit log and sets `corrected_at`.
 */
export const staffClockEntries = sqliteTable(
  'staff_clock_entries',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    staffId: text('staff_id').notNull(),
    branchId: text('branch_id').notNull(),
    shiftId: text('shift_id'),
    clockInAt: integer('clock_in_at').notNull(),
    clockOutAt: integer('clock_out_at'),
    /** self | manager */
    source: text('source').notNull(),
    note: text('note'),
    correctedAt: integer('corrected_at'),
    correctedById: text('corrected_by_id'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({
    byStaff: index('staff_clock_entries_staff_idx').on(t.tenantId, t.staffId, t.clockInAt),
    byBranch: index('staff_clock_entries_branch_idx').on(t.tenantId, t.branchId, t.clockInAt),
  }),
);
