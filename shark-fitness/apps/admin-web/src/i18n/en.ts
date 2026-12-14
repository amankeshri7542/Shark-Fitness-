import { ADMIN_NAV, MODULES } from '@shark/domain';

/**
 * The staff console's English catalogue: the source of truth other languages
 * are checked against (src/i18n/__tests__/catalogue.test.ts).
 *
 * How to add a string (docs/adr/0005-i18n-foundation.md):
 * 1. Add a key here, `area.thing[.detail]`, with the English text. Messages
 *    are ICU: `{name}`, `{count, plural, one {# task} other {# tasks}}`.
 * 2. Render it with `const t = useT()` → `t('area.thing', { name })`.
 * 3. Never build a sentence by joining translated fragments: one sentence,
 *    one message, with plural or select inside it.
 *
 * Module names come from the navigation model in `@shark/domain`
 * (permissions.ts ADMIN_NAV), which also decides who sees them; they are
 * exposed here as `nav.<module key>` so a language can translate them.
 */
type NavKey = `nav.${string}`;

const nav = Object.fromEntries(ADMIN_NAV.map((module) => [`nav.${module.key}`, module.label])) as Record<NavKey, string>;

/**
 * Sellable modules (S03), from the catalogue in `@shark/domain` (modules.ts
 * MODULES), as `module.<key in lower camel case>`: `member_app` is
 * `module.memberApp`. Used where the console names what a plan lacks.
 */
type ModuleLabelKey = `module.${string}`;

export const moduleMessageKey = (key: string): ModuleLabelKey =>
  `module.${key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())}`;

const moduleLabels = Object.fromEntries(
  Object.values(MODULES).map((module) => [moduleMessageKey(module.key), module.label]),
) as Record<ModuleLabelKey, string>;

const messages = {
  // The frame around every screen: module rail and status strip.
  'shell.brand': 'Shark',
  'shell.brandFull': 'Shark Ops',
  'shell.brandSuffix': 'Ops',
  'shell.rail.label': 'Modules',
  'shell.branch.label': 'Branch',
  'shell.branch.select': 'Active branch',
  'shell.branch.all': 'All branches ({count})',
  'shell.search.open': 'Search',
  'shell.search.shortcut': '⌘K',
  'shell.tasks.link': 'My tasks: {open} open{overdue, plural, =0 {} other {, # overdue}}',
  'shell.tasks.chip': 'My tasks {open}{overdue, plural, =0 {} other { · # late}}',
  'shell.alerts.toActOn': '{count} to act on',
  'shell.density.toComfortable': 'Switch to comfortable density',
  'shell.density.toCompact': 'Switch to compact density',
  'shell.density.compact': 'Compact',
  'shell.density.comfortable': 'Comfy',
  'shell.theme.toLight': 'Switch to light theme',
  'shell.theme.toDark': 'Switch to dark theme',
  'shell.theme.dark': 'Dark',
  'shell.theme.light': 'Light',
  'shell.account.link': 'Your account',
  'shell.account.linkNamed': 'Your account ({name})',
  'shell.signOut': 'Sign out',
  'shell.connection.offline': 'Offline',
  'shell.connection.live': 'Live',
  'shell.connection.reconnecting': 'Reconnecting',
  'shell.connection.notLive': 'Not live',
  'shell.support.acting': 'Support access — {actor} is acting as this account',
  'shell.support.audited': 'Every action is audited. Access ends at {time}.',

  // An area the gym has not added to its plan, and plan limits (S03).
  'licence.notIncluded.title': 'Not included in your plan',
  'licence.notIncluded.body': '{module} is not part of this gym’s plan, so this area is closed. The gym owner can ask Shark support to add it.',
  'licence.notIncluded.home': 'Back to Command',
  'licence.limit.branches':
    '{max, plural, one {Your plan allows # branch} other {Your plan allows # branches}} and you have {used}. {owner, select, yes {Ask Shark support to raise the limit.} other {Ask the gym owner to have it raised.}}',
  'licence.limit.staffSeats':
    '{max, plural, one {Your plan allows # staff seat} other {Your plan allows # staff seats}} and you have {used}. {owner, select, yes {Ask Shark support to raise the limit.} other {Ask the gym owner to have it raised.}}',
  'licence.limit.activeMembers':
    '{max, plural, one {Your plan allows # active member} other {Your plan allows # active members}} and you have {used}. {owner, select, yes {Ask Shark support to raise the limit.} other {Ask the gym owner to have it raised.}}',

  // Settings → Regions (S03): tenant → region → branch.
  'settings.tabs.regions': 'Regions',
  'settings.regions.intro':
    'Group branches into regions. Someone placed in a region reaches every open branch in it, including branches added to it later.',
  'settings.regions.noPermission.title': 'Not available to your role',
  'settings.regions.noPermission.body': 'Only the gym owner can set up regions.',
  'settings.regions.error.title': 'Your regions could not be read',
  'settings.regions.error.body': 'The server did not answer. Nothing has changed.',
  'settings.regions.empty.title': 'No regions yet',
  'settings.regions.empty.body': 'A gym in one city rarely needs them. Add one when a manager looks after several branches.',
  'settings.regions.create.label': 'New region',
  'settings.regions.create.placeholder': 'Bengaluru South',
  'settings.regions.create.submit': 'Add region',
  'settings.regions.create.pending': 'Adding…',
  'settings.regions.table.label': 'Regions',
  'settings.regions.table.name': 'Region',
  'settings.regions.table.branches': 'Branches',
  'settings.regions.table.staff': 'Staff placed here',
  'settings.regions.table.actions': 'Actions',
  'settings.regions.branchCount': '{count, plural, =0 {No branches} one {# branch} other {# branches}}',
  'settings.regions.staffCount': '{count, plural, =0 {Nobody} one {# person} other {# people}}',
  'settings.regions.rename.open': 'Rename',
  'settings.regions.rename.openNamed': 'Rename {name}',
  'settings.regions.rename.label': 'Name for {name}',
  'settings.regions.rename.save': 'Save name',
  'settings.regions.rename.pending': 'Saving…',
  'settings.regions.rename.cancel': 'Cancel',
  'settings.regions.delete.open': 'Delete',
  'settings.regions.delete.openNamed': 'Delete {name}',
  'settings.regions.delete.title': 'Delete {name}?',
  'settings.regions.delete.body':
    'Its branches stay as they are, with no region. If someone reaches branches only through this region, the deletion is refused until their regions change.',
  'settings.regions.delete.confirm': 'Delete region',
  'settings.regions.failed': 'That did not go through. Nothing has changed.',
  'settings.regions.notice.created': '{name} added.',
  'settings.regions.notice.renamed': 'Renamed to {name}.',
  'settings.regions.notice.deleted': '{name} deleted.',
  'settings.regions.notice.branchMoved': '{branch} is now in {region}.',
  'settings.regions.notice.branchCleared': '{branch} has no region now.',
  'settings.regions.branches.title': 'Branches by region',
  'settings.regions.branches.intro': 'Moving a branch changes who reaches it straight away.',
  'settings.regions.branches.regionFor': 'Region for {branch}',
  'settings.regions.branches.none': 'No region',
  'settings.regions.branches.empty': 'No open branches yet. Add one under Locations first.',

  // Staff profile → regions (S03), owner only.
  'staff.regions.title': 'Regions',
  'staff.regions.intro':
    'Place this person in regions and their branches follow: every open branch in those regions, now and later. Clear every region to pick branches one by one again.',
  'staff.regions.current':
    '{count, plural, =0 {Not in a region: their branches are picked one by one.} one {Their branches follow # region.} other {Their branches follow # regions.}}',
  'staff.regions.save': 'Save regions',
  'staff.regions.saving': 'Saving…',
  'staff.regions.saved': 'Regions saved. Their branches now follow them.',
  'staff.regions.loading': 'Loading regions…',
  'staff.regions.error': 'The regions could not be read.',
  'staff.regions.retry': 'Try again',
  'staff.regions.failed': 'That did not go through. Nothing has changed.',
  'staff.regions.empty': 'This gym has no regions yet.',
  'staff.regions.setUp': 'Set up regions',

  // Platform console (S03): a gym's modules and plan limits, and opening a new gym.
  'platform.form.reason': 'Reason',
  'platform.form.reasonHint': 'Recorded in this gym’s audit log. They can read it.',
  'platform.form.reasonShort': 'Say why in a few words.',
  'platform.form.required': 'Required.',
  'platform.form.saving': 'Saving…',
  'platform.form.cancel': 'Cancel',
  'platform.modules.title': 'Modules',
  'platform.modules.core': 'Always included',
  'platform.modules.state.active': 'Active',
  'platform.modules.state.activeUntil': 'Active until {date}',
  'platform.modules.state.trial': 'Trial until {date}',
  'platform.modules.state.expired': 'Expired',
  'platform.modules.state.expiredOn': 'Expired {date}',
  'platform.modules.state.suspended': 'Suspended',
  'platform.modules.state.none': 'Not included',
  'platform.modules.blocked': 'Off: needs {modules}',
  'platform.modules.change': 'Change modules',
  'platform.modules.readOnly': 'Only a platform admin can change a gym’s modules or limits.',
  'platform.licences.status': '{module} licence',
  'platform.licences.status.active': 'Active',
  'platform.licences.status.trial': 'Trial',
  'platform.licences.status.suspended': 'Suspended',
  'platform.licences.trialEnds': '{module} trial ends on',
  'platform.licences.paidUntil': '{module} paid until',
  'platform.licences.paidUntilHint': 'Optional. Blank: until someone changes it.',
  'platform.licences.needs': 'Needs {modules}',
  'platform.licences.problem.trialMissing': 'A trial needs the day it ends.',
  'platform.licences.problem.trialOver': 'Pick today or a later day.',
  'platform.licences.problem.notADay': 'That is not a date.',
  'platform.licences.unmet': '{module} needs {modules} to work.',
  'platform.licences.addMissing': 'Add what they need',
  'platform.licences.replaceNote': 'Saving replaces the gym’s whole set of modules: anything unticked is no longer included.',
  'platform.licences.dayNote': 'Days are read in your own time zone: a licence runs to the end of the day you pick.',
  'platform.licences.reasonPlaceholder': 'Signed order form for Classes and PT, ticket SAL-210',
  'platform.licences.save': 'Save modules',
  'platform.licences.failed': 'The modules could not be saved.',
  'platform.usage.title': 'Plan limits',
  'platform.usage.branches': 'Branches',
  'platform.usage.staffSeats': 'Staff seats',
  'platform.usage.activeMembers': 'Active members',
  'platform.usage.usedOfMax': '{used} / {max}',
  'platform.usage.usedNoLimit': '{used} · No limit',
  'platform.usage.atLimit': 'At limit',
  'platform.usage.overLimit': 'Over limit',
  'platform.usage.empty': 'No limits are recorded for this gym.',
  'platform.usage.change': 'Change limits',
  'platform.limits.field': '{limit} limit',
  'platform.limits.hint': 'Blank: no limit.',
  'platform.limits.invalid': 'Use a whole number from 1 to {max}, or leave it blank.',
  'platform.limits.belowUse': 'Below what they use now ({used}). Nothing is removed, but they cannot add more.',
  'platform.limits.reasonPlaceholder': 'Upgraded to three branches, order form OF-88',
  'platform.limits.save': 'Save limits',
  'platform.limits.failed': 'The limits could not be saved.',
  'platform.newGym.open': 'New gym',
  'platform.newGym.title': 'Open a new gym',
  'platform.newGym.section.gym': 'Gym',
  'platform.newGym.section.owner': 'Owner',
  'platform.newGym.section.branch': 'First branch',
  'platform.newGym.section.modules': 'Status and modules',
  'platform.newGym.displayName': 'Name members see',
  'platform.newGym.displayNameHint': 'On the app, the website and the sign-in screen.',
  'platform.newGym.legalName': 'Legal name',
  'platform.newGym.legalNameHint': 'As on the contract and invoices.',
  'platform.newGym.slug': 'Web address name',
  'platform.newGym.slugHint': 'Lowercase letters, numbers and single hyphens, such as reef-gym. Sign-in links use it.',
  'platform.newGym.timezone': 'Time zone',
  'platform.newGym.timezoneHint': 'A time zone name, such as Asia/Kolkata.',
  'platform.newGym.ownerNote': 'The owner sets their own password from the link you get at the end. No email or SMS is sent.',
  'platform.newGym.ownerName': 'Owner’s name',
  'platform.newGym.ownerEmail': 'Owner’s email',
  'platform.newGym.branchName': 'Branch name',
  'platform.newGym.branchSlug': 'Branch code',
  'platform.newGym.branchSlugHint': 'Lowercase letters, numbers and hyphens.',
  'platform.newGym.address': 'Address',
  'platform.newGym.city': 'City',
  'platform.newGym.capacity': 'Capacity',
  'platform.newGym.capacityHint': 'People on the floor at once.',
  'platform.newGym.opensAt': 'Opens at',
  'platform.newGym.closesAt': 'Closes at',
  'platform.newGym.clockHint': '24-hour time.',
  'platform.newGym.closesHint': 'Open past midnight: 24:00.',
  'platform.newGym.status': 'Start as',
  'platform.newGym.status.choose': 'Choose…',
  'platform.newGym.status.trial': 'Trial',
  'platform.newGym.status.active': 'Active (paid)',
  'platform.newGym.trialEnds': 'Trial ends on',
  'platform.newGym.trialEndsHint': 'Every ticked module is on trial until the end of this day.',
  'platform.newGym.modulesNote': 'Untick what the gym has not bought. Core is always included.',
  'platform.newGym.limitsNote': 'Optional. Leave a limit blank for no limit.',
  'platform.newGym.reason': 'Why this gym is being opened',
  'platform.newGym.reasonPlaceholder': 'Signed order form, ticket SAL-204',
  'platform.newGym.submit': 'Open gym',
  'platform.newGym.submitting': 'Opening…',
  'platform.newGym.fix': 'Some fields need attention before the gym can be opened.',
  'platform.newGym.stepUp': 'Opening a gym needs you to confirm it’s you. Nothing was created; open it again when you are ready.',
  'platform.newGym.failed': 'The gym could not be opened.',
  'platform.newGym.error.slug': 'Use 2 to 64 lowercase letters, numbers and single hyphens.',
  'platform.newGym.error.branchSlug': 'Use lowercase letters, numbers and hyphens.',
  'platform.newGym.error.email': 'Enter an email address.',
  'platform.newGym.error.capacity': 'Use a whole number from 1 to 10,000.',
  'platform.newGym.error.clock': 'Use a 24-hour time, such as 06:00.',
  'platform.newGym.error.closesBeforeOpens': 'Close after it opens. For a site open past midnight, close at 24:00.',
  'platform.newGym.done.heading': '{name} is open.',
  'platform.newGym.done.once':
    'This link is shown once. Copy it now and hand it to the owner privately: closing this window hides it for good, and no email or SMS is sent.',
  'platform.newGym.done.link': 'Owner’s activation link',
  'platform.newGym.done.copy': 'Copy',
  'platform.newGym.done.copied': 'Copied',
  'platform.newGym.done.copyBlocked': 'Copying is blocked in this browser. Select the link and copy it by hand.',
  'platform.newGym.done.forOwner': 'For {email}. Expires {time}.',
  'platform.newGym.done.close': 'Done',

  // Billing → dues ageing (S04): unpaid balances by days past due, per branch.
  'billing.ageing.title': 'Dues by age',
  'billing.ageing.intro': 'Unpaid balances by how many days they are past due, counted from each branch’s own date.',
  'billing.ageing.loading': 'Loading dues…',
  'billing.ageing.error.title': 'Dues could not be read',
  'billing.ageing.error.body': 'The server did not answer. Nothing has changed.',
  'billing.ageing.noPermission.title': 'Not available to your role',
  'billing.ageing.noPermission.body': 'Dues are shown to staff who can see billing.',
  'billing.ageing.empty.title': 'No dues',
  'billing.ageing.empty.body': 'Every invoice in your branches is paid up.',
  'billing.ageing.table.label': 'Dues by age',
  'billing.ageing.table.branch': 'Branch',
  'billing.ageing.table.total': 'Total',
  'billing.ageing.bucket.current': 'Not yet due',
  'billing.ageing.bucket.days1To30': '1–30 days',
  'billing.ageing.bucket.days31To60': '31–60 days',
  'billing.ageing.bucket.days61To90': '61–90 days',
  'billing.ageing.bucket.over90': 'Over 90 days',
  'billing.ageing.allBranches': 'All branches',
  'billing.ageing.asOf': 'As of {date}',
  'billing.ageing.invoices': '{count, plural, =0 {No invoices} one {# invoice} other {# invoices}}',

  // Settings → Billing (S04): the gym's dunning schedule, owner only.
  'settings.tabs.billing': 'Billing',
  'settings.dunning.title': 'Payment reminders',
  'settings.dunning.intro':
    'When a payment fails, the member is reminded on these days after it. The last reminder also hands the debt to your staff.',
  'settings.dunning.noPermission.title': 'Not available to your role',
  'settings.dunning.noPermission.body': 'Only the gym owner can change the reminder schedule.',
  'settings.dunning.error.title': 'The reminder schedule could not be read',
  'settings.dunning.error.body': 'The server did not answer. Nothing has changed.',
  'settings.dunning.source.default': 'Shark’s default',
  'settings.dunning.source.tenant': 'Set by the owner',
  'settings.dunning.step': 'Reminder {number}: days after the failed payment',
  'settings.dunning.stepHint': '0 is the same day.',
  'settings.dunning.remove': 'Remove',
  'settings.dunning.removeNamed': 'Remove reminder {number}',
  'settings.dunning.add': 'Add a reminder',
  'settings.dunning.useDefault': 'Use the default ({days})',
  'settings.dunning.save': 'Save schedule',
  'settings.dunning.saving': 'Saving…',
  'settings.dunning.saved': 'Saved. Cases opened from now on follow the new schedule.',
  'settings.dunning.failed': 'That did not go through. Nothing has changed.',
  'settings.dunning.appliesTo':
    'A change applies to cases opened after you save. {count, plural, =0 {No case is running now.} one {The # case running now keeps the schedule it started with.} other {The # cases running now keep the schedule they started with.}}',
  'settings.dunning.problem.empty': 'Keep at least one reminder.',
  'settings.dunning.problem.tooMany': 'Use at most {max} reminders.',
  'settings.dunning.problem.range': 'Use whole days from 0 to {max}.',
  'settings.dunning.problem.order': 'Each reminder must come on a later day than the one before it.',
} as const;

export const en: Record<NavKey | ModuleLabelKey, string> & typeof messages = { ...nav, ...moduleLabels, ...messages };

export type MessageKey = keyof typeof messages | NavKey | ModuleLabelKey;
