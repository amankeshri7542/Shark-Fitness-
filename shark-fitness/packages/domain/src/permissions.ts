import type { Role } from '@shark/contracts';

/**
 * Permissions — Engineering PRD §"Authorization sequence".
 *
 * Coarse role → permission mapping. Every check also runs a tenant and branch
 * scope test in the repository layer; this table alone never grants access to
 * a record, it only says which verbs a role may attempt.
 */

export const PERMISSIONS = [
  'dashboard.view',
  'member.view',
  'member.edit',
  'member.merge',
  'member.delete',
  'member.notes.private',
  'membership.manage',
  /** Lift a plan's pause limits (minimum, maximum, balance) for one member,
   *  with a reason and an override audit entry (S04). Owner only by default. */
  'membership.override',
  'product.manage',
  'billing.view',
  'billing.record_payment',
  'billing.refund',
  'billing.write_off',
  'attendance.view',
  'attendance.checkin',
  'attendance.override',
  /** Unlock a self-scan kiosk on a device for one branch (S05). The device
   *  then holds a kiosk credential that can only record check-ins; it is not
   *  a staff session. Managers and the owner; reception does not. */
  'attendance.kiosk',
  'schedule.view',
  'schedule.manage',
  'booking.manage_others',
  /** Lift a member's booking pause and waive a late cancellation fee, each
   *  with a reason (S07 class rules). Managers and the owner. */
  'booking.rules_override',
  'staff.view',
  'staff.manage',
  /** Clock yourself in and out at your branch (S05). Every staff role. */
  'staff.clock',
  /** See who is clocked in against the rota, and correct a clock entry with a
   *  reason (S05). Managers. */
  'staff.attendance.manage',
  'staff.commission',
  /** Separated from viewing on purpose: whoever calculates and reads a
   *  commission run must not also be the person who signs it off. Owner and
   *  platform admin hold it; a regional manager who can see the figures
   *  deliberately cannot approve or pay them. */
  'staff.commission.approve',
  /** Read your own commission lines and nothing else (S07). Trainers. */
  'staff.commission.own',
  /** Book, cancel and complete PT sessions, and set trainers' availability
   *  (S07). A trainer holds it for their own sessions and availability only;
   *  the service scopes that. */
  'pt.manage',
  'training.view',
  'training.assign',
  'training.program.manage',
  'training.notes.private',
  'lead.view',
  'lead.manage',
  /** Give a lead to someone else, or take it from them (S06 follow-up pool).
   *  Claiming an unowned lead for yourself needs only `lead.manage`. Managers. */
  'lead.assign',
  /** Approve or reject a converted referral, which issues the gym's reward as
   *  credits on the referrer's ledger (S06). Owner and managers. */
  'referral.approve',
  'community.moderate',
  /** Post gym announcements and polls, and read their read counts and results
   *  (S08). Managers and the owner. */
  'community.announce',
  'support.manage',
  /** Read and reply to member conversations: the coach's own threads, the
   *  branch desk's threads for front-of-house and managers (P07). */
  'inbox.view',
  /** See the task queue and work your own tasks. */
  'task.view',
  /** Create tasks for others, reassign and cancel any task in scope. */
  'task.manage',
  /** Compose, preview and send a one-off broadcast (PF-COMM-006). */
  'broadcast.send',
  /** Release a broadcast above the gym's approval threshold. Owner only. */
  'broadcast.approve',
  'inventory.view',
  'inventory.manage',
  'facility.view',
  'facility.manage',
  'report.view',
  'report.financial',
  'report.export',
  'automation.manage',
  /** Import members, memberships and visits from a CSV, and save column
   *  mappings (S09). It can create and change many records at once, so only
   *  the owner holds it by default, and committing needs a step-up. */
  'data.import',
  /** Export members, memberships and visits with their external ids, for a
   *  migration or a round trip (S09). The whole gym's contact list leaves the
   *  building, so owner only by default, behind a step-up. */
  'data.export',
  /** Connect other gym software through a sync adapter, run a sync and
   *  resolve its conflicts (S09). Owner only by default. */
  'data.sync',
  /** Export the GST sales register (invoices, credit notes, payments and
   *  refunds) for the gym's accounts (S09). The owner and the accountant. The
   *  ledger names it uses are owner settings (`settings.manage`). */
  'accounting.export',
  /** Mark a branch company-owned or franchised, keep its franchisee's
   *  details, and set its royalty rules (S10). Owner only by default: it
   *  decides what a franchisee owes. Every change also needs a step-up. */
  'franchise.manage',
  /** See and export the royalty statement of every franchised branch in the
   *  staff member's branches (S10). The owner and the accountant. */
  'royalty.view',
  /** See, read-only, the royalty statement of a franchised branch the staff
   *  member manages (S10): a franchisee's manager sees what their branch owes
   *  and how it was worked out. No export and no other branch. */
  'royalty.statement.own',
  'settings.manage',
  /** Read a member's health data on a staff screen: measurements, health notes
   *  (S11). The owner, and a trainer for their own clients only (the services
   *  check the assignment). Every read is written to the audit log. */
  'member.health.view',
  /** Keep the gym's record of a personal-data breach (S11): owner only. */
  'privacy.incident.manage',
  /** Make, rotate and revoke the gym's API keys for the public REST API (S09).
   *  Owner only by default: a key reads member data from outside the building,
   *  so it is the owner's call, the way webhook secrets are. A regional manager
   *  does not hold it; the owner can still hand a key to whoever runs the
   *  integration. Creating and rotating also need a step-up. */
  'integrations.manage',
  'audit.view',
  'platform.admin',
  'platform.impersonate',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ALL = [...PERMISSIONS] as Permission[];

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  platform_admin: ALL,
  platform_support: ['dashboard.view', 'member.view', 'report.view', 'audit.view', 'platform.impersonate'],
  owner: ALL.filter((p) => p !== 'platform.admin' && p !== 'platform.impersonate'),
  regional_manager: [
    'dashboard.view',
    'member.view', 'member.edit', 'member.merge', 'member.notes.private',
    'membership.manage', 'product.manage',
    'billing.view', 'billing.record_payment', 'billing.refund',
    'attendance.view', 'attendance.checkin', 'attendance.override', 'attendance.kiosk',
    'schedule.view', 'schedule.manage', 'booking.manage_others', 'booking.rules_override',
    'staff.view', 'staff.manage', 'staff.commission', 'staff.clock', 'staff.attendance.manage',
    'training.view', 'training.assign', 'training.program.manage', 'training.notes.private',
    'pt.manage',
    'lead.view', 'lead.manage', 'lead.assign', 'referral.approve',
    'community.moderate', 'community.announce', 'support.manage',
    'inbox.view', 'task.view', 'task.manage', 'broadcast.send',
    'inventory.view', 'inventory.manage',
    'facility.view', 'facility.manage',
    'report.view', 'report.financial', 'report.export',
    'automation.manage', 'audit.view',
  ],
  branch_manager: [
    'dashboard.view',
    'member.view', 'member.edit', 'member.notes.private',
    'membership.manage',
    'billing.view', 'billing.record_payment',
    'attendance.view', 'attendance.checkin', 'attendance.override', 'attendance.kiosk',
    'schedule.view', 'schedule.manage', 'booking.manage_others', 'booking.rules_override',
    'staff.view', 'staff.clock', 'staff.attendance.manage',
    'training.view', 'training.assign', 'training.notes.private',
    'pt.manage',
    'lead.view', 'lead.manage', 'lead.assign', 'referral.approve',
    'community.moderate', 'community.announce', 'support.manage',
    'inbox.view', 'task.view', 'task.manage', 'broadcast.send',
    'inventory.view', 'inventory.manage',
    'facility.view', 'facility.manage',
    'report.view', 'report.export',
    'royalty.statement.own',
  ],
  reception: [
    'dashboard.view',
    'member.view', 'member.edit',
    'membership.manage',
    'billing.view', 'billing.record_payment',
    'attendance.view', 'attendance.checkin',
    'schedule.view', 'booking.manage_others',
    'staff.clock',
    'pt.manage',
    'lead.view', 'lead.manage',
    'inventory.view',
    'support.manage',
    'inbox.view', 'task.view', 'task.manage',
  ],
  // Trainers see their assigned members only. The scope test in the repository
  // enforces that; this list only says which verbs they may attempt at all.
  trainer: [
    'dashboard.view',
    'member.view',
    'attendance.view',
    'schedule.view',
    'staff.clock', 'staff.commission.own',
    'pt.manage',
    'training.view', 'training.assign', 'training.program.manage', 'training.notes.private',
    'member.health.view',
    'facility.view',
    'inbox.view', 'task.view',
  ],
  accountant: [
    'dashboard.view',
    'member.view',
    'billing.view', 'billing.record_payment', 'billing.refund', 'billing.write_off',
    'report.view', 'report.financial', 'report.export',
    'accounting.export',
    'royalty.view',
    'inventory.view',
    'audit.view',
    'task.view',
    'staff.clock',
  ],
  member: [],
};

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function permissionsFor(role: Role): Permission[] {
  return ROLE_PERMISSIONS[role];
}

/** Navigation is permission-aware — reception should not see sixteen modules
 *  when they need five (Design PRD §3.1). */
export interface NavModule {
  key: string;
  label: string;
  to: string;
  permission: Permission;
  /** Shown only to these roles, whatever else their permissions open (S07:
   *  the trainer's Today is a trainer's own day, not a manager's module). */
  onlyRoles?: Role[];
  /** Also shown to a role holding any of these (S09: Data has one tab per
   *  permission, and the accountant opens it for the accounting export). */
  orPermissions?: Permission[];
}

export const ADMIN_NAV: NavModule[] = [
  { key: 'home', label: 'Command', to: '/', permission: 'dashboard.view' },
  // S07: the trainer's own day (classes and PT), clients and commission.
  { key: 'trainer', label: 'Today', to: '/trainer', permission: 'staff.commission.own', onlyRoles: ['trainer'] },
  { key: 'tasks', label: 'Tasks', to: '/tasks', permission: 'task.view' },
  { key: 'inbox', label: 'Inbox', to: '/inbox', permission: 'inbox.view' },
  { key: 'leads', label: 'Leads', to: '/leads', permission: 'lead.view' },
  { key: 'renewals', label: 'Renewals', to: '/renewals', permission: 'lead.view' },
  { key: 'referrals', label: 'Referrals', to: '/referrals', permission: 'lead.view' },
  { key: 'members', label: 'Members', to: '/members', permission: 'member.view' },
  { key: 'memberships', label: 'Plans', to: '/plans', permission: 'product.manage' },
  { key: 'billing', label: 'Billing', to: '/billing', permission: 'billing.view' },
  { key: 'attendance', label: 'Floor', to: '/floor', permission: 'attendance.view' },
  { key: 'schedule', label: 'Schedule', to: '/schedule', permission: 'schedule.view' },
  { key: 'training', label: 'Training', to: '/training', permission: 'training.view' },
  // S07 (K-67): PT at the desk: book for a member, trainer availability.
  { key: 'pt', label: 'PT', to: '/pt', permission: 'pt.manage' },
  { key: 'coaching', label: 'Nutrition & Habits', to: '/coaching', permission: 'training.assign' },
  { key: 'community', label: 'Community', to: '/community', permission: 'community.moderate' },
  { key: 'staff', label: 'Staff', to: '/staff', permission: 'staff.view' },
  { key: 'store', label: 'Store', to: '/store', permission: 'inventory.view' },
  { key: 'equipment', label: 'Equipment', to: '/equipment', permission: 'facility.view' },
  { key: 'marketing', label: 'Marketing', to: '/marketing', permission: 'broadcast.send' },
  { key: 'automations', label: 'Automations', to: '/automations', permission: 'automation.manage' },
  { key: 'reports', label: 'Reports', to: '/reports', permission: 'report.view' },
  // S10: the owner's roll-up, gym → region → branch, and its phone summary.
  { key: 'analytics', label: 'Analytics', to: '/analytics', permission: 'report.view' },
  // S09: CSV import and export, sync with other software, the accounting export.
  { key: 'data', label: 'Data', to: '/data', permission: 'data.export', orPermissions: ['data.import', 'data.sync', 'accounting.export'] },
  { key: 'support', label: 'Support', to: '/support', permission: 'support.manage' },
  { key: 'settings', label: 'Settings', to: '/settings', permission: 'settings.manage' },
  { key: 'platform', label: 'Platform', to: '/platform', permission: 'platform.admin' },
];

/**
 * The rail for roles whose permissions open more modules than their day needs
 * (Design PRD §3.1: "Reception staff should not see sixteen modules when they
 * only need five"). Everything else their permissions allow stays one ⌘K away
 * (`modulesFor`), and Tasks is always in the status strip as "My tasks".
 */
const RAIL_FOCUS: Partial<Record<Role, string[]>> = {
  reception: ['home', 'inbox', 'members', 'attendance', 'billing', 'schedule', 'leads'],
};

/** Roles that operate the product rather than use it. They have no gym. */
const PLATFORM_ROLES: Role[] = ['platform_admin', 'platform_support'];

/**
 * The modules a role sees.
 *
 * Permission-driven, with one carve-out. A platform operator holds every
 * permission — `platform_admin` is `ALL` — but their tenant contains no gym,
 * so fifteen of the sixteen modules would open on an empty screen for a
 * building that does not exist. They get the platform console and reach a
 * customer's own modules by entering that customer's account, which is what
 * support access is for and what the audit trail is written against.
 *
 * `platform_support` reaches the same console with less in it: they may find
 * an account and enter it, and may not administer anybody.
 */
export function navFor(role: Role): NavModule[] {
  const modules = modulesFor(role);
  const focus = RAIL_FOCUS[role];
  return focus ? modules.filter((m) => focus.includes(m.key)) : modules;
}

/** Every module a role may open, rail or not — what the command palette lists. */
export function modulesFor(role: Role): NavModule[] {
  if (PLATFORM_ROLES.includes(role)) {
    return [{ key: 'platform', label: 'Platform', to: '/platform', permission: 'platform.impersonate' }];
  }
  return ADMIN_NAV.filter(
    (m) => (can(role, m.permission) || (m.orPermissions ?? []).some((p) => can(role, p))) && (!m.onlyRoles || m.onlyRoles.includes(role)),
  );
}
