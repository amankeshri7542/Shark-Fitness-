/* ============================================================================
   Sellable modules and per-tenant licences (PRD-v3 §4, phase S03).

   A gym buys modules. `core` is the product itself and is never sold or
   withdrawn: without it there is nobody to sign in. Every other module is
   licensed per tenant, and the licence is enforced on the server for API
   routes, scheduled jobs, the door and the public website — the screens only
   mirror what the server already decided.

   Prices, bundles and trial lengths are Aman's decision (PRD-v3 §13.2). This
   file holds the mechanism only: which modules exist, what each depends on,
   and how a licence row turns into "may use it now".
   ========================================================================= */

export const MODULE_KEYS = [
  'core',
  'billing',
  'access',
  'crm',
  'classes',
  'pt',
  'training',
  'engagement',
  'messaging',
  'store',
  'facility',
  'reports',
  'integrations',
  'website',
  'member_app',
] as const;

export type ModuleKey = (typeof MODULE_KEYS)[number];

/** Modules a gym can buy: everything but core, which always comes with the account. */
export const SELLABLE_MODULES: readonly Exclude<ModuleKey, 'core'>[] = MODULE_KEYS.filter(
  (key): key is Exclude<ModuleKey, 'core'> => key !== 'core',
);

export interface ModuleInfo {
  key: ModuleKey;
  label: string;
  /** One line for the platform console and the "not included" screen. */
  summary: string;
  /** Modules that must also be licensed for this one to work. */
  dependsOn: ModuleKey[];
}

export const MODULES: Record<ModuleKey, ModuleInfo> = {
  core: { key: 'core', label: 'Core', summary: 'Branches, staff, roles, members, audit and settings.', dependsOn: [] },
  billing: { key: 'billing', label: 'Billing', summary: 'Plans, memberships, invoices, payments, dues and refunds.', dependsOn: ['core'] },
  access: { key: 'access', label: 'Access', summary: 'Member pass, check-in, door readers and staff attendance.', dependsOn: ['core'] },
  crm: { key: 'crm', label: 'CRM', summary: 'Leads, follow-ups, trials, referrals and renewals.', dependsOn: ['core'] },
  classes: { key: 'classes', label: 'Classes', summary: 'Class schedule, booking, capacity and waitlists.', dependsOn: ['core'] },
  pt: { key: 'pt', label: 'Personal training', summary: 'PT packages, sessions and trainer commission.', dependsOn: ['classes'] },
  training: { key: 'training', label: 'Training', summary: 'Workouts, programs, logs, nutrition, habits and progress.', dependsOn: ['core'] },
  engagement: { key: 'engagement', label: 'Engagement', summary: 'Community, challenges, leaderboards and announcements.', dependsOn: ['core'] },
  messaging: { key: 'messaging', label: 'Messaging', summary: 'Inbox, notifications, automations and broadcasts.', dependsOn: ['core'] },
  store: { key: 'store', label: 'Store', summary: 'Point of sale, products and inventory.', dependsOn: ['billing'] },
  facility: { key: 'facility', label: 'Facility', summary: 'Equipment, maintenance and support tickets.', dependsOn: ['core'] },
  reports: { key: 'reports', label: 'Reports', summary: 'Branch and roll-up reports and exports.', dependsOn: ['core'] },
  integrations: { key: 'integrations', label: 'Integrations', summary: 'API keys, outbound webhooks and data exchange.', dependsOn: ['core'] },
  website: { key: 'website', label: 'Website', summary: 'Public website and its lead and trial forms.', dependsOn: ['crm'] },
  member_app: { key: 'member_app', label: 'Member app', summary: 'The member app: pass, bookings, training and billing for members.', dependsOn: ['core'] },
};

export function isModuleKey(value: unknown): value is ModuleKey {
  return typeof value === 'string' && (MODULE_KEYS as readonly string[]).includes(value);
}

/* ---------------------------------------------------------------------------
   Licence state
   ------------------------------------------------------------------------- */

export const LICENCE_STATUSES = ['active', 'trial', 'suspended'] as const;
export type LicenceStatus = (typeof LICENCE_STATUSES)[number];

/** One stored licence: what the platform admin set for a gym and a module. */
export interface LicenceRecord {
  module: ModuleKey;
  status: LicenceStatus;
  /** Epoch ms. A trial ends here; required for a trial. */
  trialEndsAt: number | null;
  /** Epoch ms. A paid licence stops here; null means until changed. */
  expiresAt: number | null;
}

/** What a licence means at a moment: `expired` is derived, never stored. */
export type LicenceState = 'active' | 'trial' | 'expired' | 'suspended' | 'none';

export function licenceState(record: LicenceRecord | undefined, now: number): LicenceState {
  if (!record) return 'none';
  if (record.status === 'suspended') return 'suspended';
  if (record.status === 'trial') {
    // A trial without an end is a data error: refuse rather than grant forever.
    return record.trialEndsAt !== null && now < record.trialEndsAt ? 'trial' : 'expired';
  }
  return record.expiresAt === null || now < record.expiresAt ? 'active' : 'expired';
}

/**
 * The modules a gym may use now.
 *
 * Core is always in. A module counts only when its own licence is live **and**
 * everything it depends on is in too, so a lapsed billing licence also takes
 * the store with it — selling stock with no way to raise the invoice would be
 * worse than not selling at all.
 */
export function licensedModules(records: readonly LicenceRecord[], now: number): ModuleKey[] {
  const live = new Set<ModuleKey>(['core']);
  for (const record of records) {
    const state = licenceState(record, now);
    if (state === 'active' || state === 'trial') live.add(record.module);
  }
  // Dependencies can chain (website → crm, pt → classes); drop until stable.
  let changed = true;
  while (changed) {
    changed = false;
    for (const key of [...live]) {
      if (MODULES[key].dependsOn.some((dep) => !live.has(dep))) {
        live.delete(key);
        changed = true;
      }
    }
  }
  return MODULE_KEYS.filter((key) => live.has(key));
}

/** Modules a set of chosen modules still needs, so the console can add them with one choice. */
export function missingDependencies(chosen: readonly ModuleKey[]): ModuleKey[] {
  const have = new Set<ModuleKey>(['core', ...chosen]);
  const missing = new Set<ModuleKey>();
  const visit = (key: ModuleKey) => {
    for (const dep of MODULES[key].dependsOn) {
      if (!have.has(dep) && !missing.has(dep)) {
        missing.add(dep);
        visit(dep);
      }
    }
  };
  chosen.forEach(visit);
  return MODULE_KEYS.filter((key) => missing.has(key));
}

/* ---------------------------------------------------------------------------
   Where each module lives in the product
   ------------------------------------------------------------------------- */

/**
 * The staff API, by mount under `/v1/admin`. The longest matching prefix wins
 * (`/staff/commission` before `/staff`). A mount that is not listed is core;
 * `apps/api` has a test that every mounted prefix appears here or in
 * `CORE_ADMIN_MOUNTS`, so a new area cannot slip in unlicensed by omission.
 *
 * One area shares a core mount: a member's progress photos
 * (`/members/:memberId/progress-photos`, training) sit under `/members`, so
 * that route carries its own guard.
 */
export const ADMIN_MOUNT_MODULES: Readonly<Record<string, ModuleKey>> = {
  '/leads': 'crm',
  // S06: the renewal desk, win-back and referrals.
  '/renewals': 'crm',
  '/referrals': 'crm',
  '/billing': 'billing',
  '/attendance': 'access',
  // S05: devices, guests and staff clock-in/out (PRD-v3 §4: staff attendance is part of access).
  '/access': 'access',
  '/schedule': 'classes',
  '/training': 'training',
  '/coaching': 'training',
  '/staff/commission': 'pt',
  // S07: PT bookings, availability and the session log.
  '/pt': 'pt',
  // S07: the trainer's console (today, clients, diet plans, private notes,
  // measurements). Coaching clients is training; PT pieces inside it are also
  // checked against the pt licence per call.
  '/trainer': 'training',
  '/store': 'store',
  '/facility': 'facility',
  '/support': 'facility',
  '/reports': 'reports',
  // S10: branch ownership, franchisee details and royalty rules; the royalty
  // and settlement statements themselves sit under '/reports'.
  '/franchise': 'reports',
  '/automations': 'messaging',
  '/inbox': 'messaging',
  '/broadcasts': 'messaging',
  // S06: campaigns to members or leads (messaging), and the sales reports sit under '/reports'.
  '/campaigns': 'messaging',
  '/engagement': 'engagement',
  '/community': 'engagement',
  '/integrations': 'integrations',
  // S09: CSV import/export, sync adapters and the accounting export.
  '/data': 'integrations',
};

/** Staff API mounts that are part of core on purpose. */
export const CORE_ADMIN_MOUNTS: readonly string[] = [
  '/dashboard',
  '/members',
  '/staff',
  '/settings',
  '/privacy',
  '/security',
  '/tasks',
  '/search',
];

/**
 * The member API, by mount under `/v1/member`. Every member route also needs
 * `member_app`: the member app is itself a module.
 */
export const MEMBER_MOUNT_MODULES: Readonly<Record<string, ModuleKey>> = {
  '/pass': 'access',
  '/schedule': 'classes',
  '/training': 'training',
  '/progress': 'training',
  '/habits': 'training',
  '/engagement': 'engagement',
  '/messages': 'messaging',
  '/billing': 'billing',
  // S07: PT availability and bookings for members.
  '/pt': 'pt',
};

export const CORE_MEMBER_MOUNTS: readonly string[] = ['/home', '/media'];

/** The module a staff API path needs, given the path below `/v1/admin`. */
export function moduleForAdminPath(path: string): ModuleKey {
  return longestPrefix(ADMIN_MOUNT_MODULES, path) ?? 'core';
}

/** The module a member API path needs, given the path below `/v1/member`. */
export function moduleForMemberPath(path: string): ModuleKey {
  return longestPrefix(MEMBER_MOUNT_MODULES, path) ?? 'core';
}

function longestPrefix(map: Readonly<Record<string, ModuleKey>>, path: string): ModuleKey | undefined {
  let best: string | undefined;
  for (const prefix of Object.keys(map)) {
    if ((path === prefix || path.startsWith(`${prefix}/`)) && (!best || prefix.length > best.length)) best = prefix;
  }
  return best ? map[best] : undefined;
}

/** The console's rail, by `ADMIN_NAV` key. A key not listed is core. */
export const NAV_MODULES: Readonly<Record<string, ModuleKey>> = {
  inbox: 'messaging',
  leads: 'crm',
  renewals: 'crm',
  referrals: 'crm',
  memberships: 'billing',
  billing: 'billing',
  attendance: 'access',
  schedule: 'classes',
  training: 'training',
  coaching: 'training',
  trainer: 'training',
  pt: 'pt',
  community: 'engagement',
  store: 'store',
  equipment: 'facility',
  marketing: 'messaging',
  automations: 'messaging',
  reports: 'reports',
  analytics: 'reports',
  support: 'facility',
  data: 'integrations',
};

/** The member app's areas, by route. A route not listed needs only `member_app`. */
export const MEMBER_ROUTE_MODULES: Readonly<Record<string, ModuleKey>> = {
  '/pass': 'access',
  '/train': 'training',
  '/progress': 'training',
  '/library': 'training',
  '/habits': 'training',
  '/workout': 'training',
  '/pack': 'engagement',
  '/billing': 'billing',
  '/messages': 'messaging',
  '/book': 'classes',
  // S07: personal training (trainers, open times, my sessions).
  '/pt': 'pt',
};

export function moduleForMemberRoute(path: string): ModuleKey {
  return longestPrefix(MEMBER_ROUTE_MODULES, path) ?? 'member_app';
}

/* ---------------------------------------------------------------------------
   Usage limits
   ------------------------------------------------------------------------- */

/**
 * Limits a licence can carry, stored in `tenants.quotas`. Absent or 0 means
 * no limit, as for the existing quotas (`meterHealth`): a gym is never blocked
 * by a number nobody set.
 */
export const LIMIT_KEYS = ['branches', 'staffSeats', 'activeMembers'] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

export interface LimitCheck {
  allowed: boolean;
  used: number;
  limit: number | null;
}

/** Whether `adding` more fit under the limit. */
export function checkLimit(used: number, limit: number | undefined | null, adding = 1): LimitCheck {
  if (!limit || limit <= 0) return { allowed: true, used, limit: null };
  return { allowed: used + adding <= limit, used, limit };
}
