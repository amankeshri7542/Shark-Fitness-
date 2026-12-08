import { ADMIN_NAV } from '@shark/domain';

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
} as const;

export const en: Record<NavKey, string> & typeof messages = { ...nav, ...messages };

export type MessageKey = keyof typeof messages | NavKey;
