import { PREDATOR_COPY, type CopyKey, type Register } from '@shark/design-tokens';

/**
 * The member app's English catalogue: the source of truth every other
 * language is checked against (src/i18n/__tests__/catalogue.test.ts).
 *
 * How to add a string (docs/adr/0005-i18n-foundation.md):
 * 1. Add a key here, `area.thing[.detail]`, with the English text. Messages
 *    are ICU: `{name}`, `{count, plural, one {# day} other {# days}}`.
 * 2. Render it with `const t = useT()` → `t('area.thing', { name })`.
 * 3. Add the Hindi text to hi.ts when it has been translated; until then the
 *    English shows. Never build a sentence by joining translated fragments.
 *
 * Voice: strings with a predator and a plain register stay in
 * `@shark/design-tokens` (tone.ts), which also decides where the predator
 * register may appear. They are exposed here as `tone.<key>.<register>` so a
 * language can translate them like any other string.
 */
type ToneKey = `tone.${CopyKey}.${Register}`;

const tone = Object.fromEntries(
  (Object.keys(PREDATOR_COPY) as CopyKey[]).flatMap((key) => [
    [`tone.${key}.predator`, PREDATOR_COPY[key].predator],
    [`tone.${key}.plain`, PREDATOR_COPY[key].plain],
  ]),
) as Record<ToneKey, string>;

const messages = {
  // The frame around every screen: header, bottom navigation, banners.
  'shell.brand': 'Shark',
  'shell.loading': 'Loading',
  'shell.nav.label': 'Main',
  'shell.nav.pass': 'Pass',
  'shell.status.queued': '{count} queued',
  'shell.status.live': 'Live',
  'shell.status.syncing': 'Syncing',
  'shell.status.offline': 'Offline',
  'shell.profile.link': 'Your profile and settings',
  'shell.notifications.link': 'Notifications',
  'shell.notifications.unread': 'Notifications, {count} unread',
  'shell.notifications.overflow': '99+',
  'shell.offline.savedAt': 'Offline — showing what was saved at {time}',
  'shell.offline.saved': 'Offline — showing what this phone has saved',
  'shell.update.ready': 'Update ready',
  'shell.update.reload': 'Reload',

  // Profile → More: everything that is not a tab.
  'more.title': 'More',
  'more.billing.title': 'Billing',
  'more.billing.hint': 'Membership, invoices and receipts',
  'more.library.title': 'Library',
  'more.library.hint': 'Exercise demos and how-tos',
  'more.messages.title': 'Messages',
  'more.messages.hint': 'Your coach and the front desk',
  'more.install.title': 'Install app',
  'more.install.installed': 'Installed',
  'more.install.hintInstalled': 'Shark is installed on this device.',
  'more.install.hintManual': "Use your browser's menu and choose Install app or Add to Home screen.",
  'more.install.hint': 'Open Shark from your home screen, full screen.',
  'more.help.title': 'Help',
  'more.help.hint': 'Contact the gym, opening hours, how the app works',

  // An area the gym has not added to its plan (S03 module licences).
  'licence.notIncluded.title': "Not included in your gym's plan",
  'licence.notIncluded.body': "Your gym hasn't added this part of the app. Reception can tell you more.",
  'licence.notIncluded.home': 'Back to Home',
} as const;

export const en = { ...tone, ...messages };

export type MessageKey = keyof typeof en;
