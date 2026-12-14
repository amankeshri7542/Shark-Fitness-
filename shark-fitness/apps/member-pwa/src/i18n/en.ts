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

  // S04: the member's own membership changes (Billing → pause days, move branch, credit notes).
  // Plain register only: these are billing surfaces.
  'membership.links.title': 'Change your membership',
  'membership.links.pause': 'Pause days',
  'membership.links.pauseHint': 'Pause your membership for a while',
  'membership.links.transfer': 'Move branch',
  'membership.links.transferHint': 'Make another branch your home',
  'membership.links.creditNotes': 'Credit notes',
  'membership.links.creditNotesHint': 'Credits raised when your plan changed',
  'membership.back': 'Back to billing',
  'membership.loading': 'Loading',
  'membership.retry': 'Try again',
  'membership.offline.title': 'You are offline',
  'membership.offline.body': 'This needs a connection. Nothing was sent. Try again when you are back online.',
  'membership.noMembership.title': 'No current membership',
  'membership.noMembership.body': 'There is no membership to change. Reception can help you start one.',
  'membership.error.body': 'The connection did not answer. Nothing has changed.',
  'membership.failed': 'That did not go through. Nothing has changed.',
  'membership.quoteChanged': 'The price changed since you looked. Check the new figures and confirm again.',

  // Why the gym's server said no (error.details.code), in plain words.
  'refusal.pauseNotAllowed': 'Your plan does not include pause days.',
  'refusal.pauseState': 'A pause can only be scheduled on an active membership.',
  'refusal.pauseInPast': 'Choose today or a later day for the pause to start.',
  'refusal.pauseOverlap': 'A pause is already scheduled or running. Cancel it or resume first.',
  'refusal.pauseAfterEnd': 'Your membership ends before that day. Choose an earlier start.',
  'refusal.pauseTooShort': 'That pause is shorter than your plan allows.',
  'refusal.pauseBalance': 'You do not have that many pause days left this term.',
  'refusal.pauseStarted': 'This pause has already started. Resume instead.',
  'refusal.pauseNotStarted': 'This pause has not started yet. Cancel it instead.',
  'refusal.pauseAlreadyEnded': 'There is no running pause to resume.',
  'refusal.transferNotAllowed': 'Your plan does not allow moving to another branch.',
  'refusal.transferState': 'Only an active membership can move branch.',
  'refusal.transferSameBranch': 'That is already your home branch.',
  'refusal.transferBranchClosed': 'That branch is not taking new members.',
  'refusal.transferLimit': 'You have used every branch move your plan allows this term.',
  'refusal.transferGap': 'It is too soon after your last move. Try again later.',
  'refusal.transferPlanNotSold': 'That branch does not sell this plan. Choose a plan sold there.',
  'refusal.transferNeedsStaff': 'Moving to a cheaper plan is done at the front desk.',
  'refusal.creditNeedsPaidInvoice': 'Your current plan’s invoice has to be paid first.',

  'pause.title': 'Pause days',
  'pause.error.title': 'Could not load your pause days',
  'pause.wallet.label': 'Pause days left this term',
  'pause.wallet.days': '{count, plural, one {# day} other {# days}}',
  'pause.wallet.summary': '{used} used · {reserved} held for a scheduled pause · {granted} in all',
  'pause.endsOn': 'Your membership ends on {date}',
  'pause.noEnd': 'Your membership has no fixed end date',
  'pause.extends': 'A pause moves your end date out by the days paused.',
  'pause.noExtend': 'A pause does not move your end date.',
  'pause.notAllowed.title': 'Your plan has no pause days',
  'pause.notAllowed.body': 'Pausing is not part of the plan you bought. Reception can tell you which plans include it.',
  'pause.empty.title': 'No pause days left',
  'pause.empty.body': 'You have used the pause days your plan gives this term. Reception can help if something has come up.',
  'pause.form.title': 'Schedule a pause',
  'pause.form.startOn': 'Last day with access',
  'pause.form.startOnHint': 'You can train all of this day. The pause starts at midnight.',
  'pause.form.days': 'Days to pause',
  'pause.form.daysHint': 'From {min} to {max} days.',
  'pause.form.reason': 'Reason (optional)',
  'pause.form.reasonHint': 'Reception sees this.',
  'pause.form.preview': 'No access from {from}. Back on {back}.',
  'pause.form.submit': 'Schedule pause',
  'pause.form.busy': 'Scheduling…',
  'pause.form.invalid.start': 'Choose today or a later day.',
  'pause.form.invalid.afterEnd': 'Your membership ends on {date}. Choose an earlier day.',
  'pause.form.invalid.days': 'Enter whole days from {min} to {max}.',
  'pause.form.invalid.reason': 'Write at least 4 characters, or leave the reason empty.',
  'pause.scheduledDone': 'Pause scheduled. No access from {from}. Back on {back}.',
  'pause.scheduled.title': 'Pause scheduled',
  'pause.scheduled.body': 'No access from {from}. Back on {back}. {count, plural, one {# day is} other {# days are}} held from your wallet.',
  'pause.cancel': 'Cancel this pause',
  'pause.cancelConfirm': 'Cancel this pause? {count, plural, one {Its # day goes} other {Its # days go}} back in your wallet.',
  'pause.cancelYes': 'Yes, cancel it',
  'pause.cancelBusy': 'Cancelling…',
  'pause.keep': 'Keep the pause',
  'pause.cancelled': 'Pause cancelled. {count, plural, one {# day is} other {# days are}} back in your wallet.',
  'pause.active.title': 'Paused',
  'pause.active.body': 'Paused since {from}. Access returns on {back}.',
  'pause.resume': 'Resume now',
  'pause.resumeConfirm': 'Resume today? Pause days you have not used go back in your wallet.',
  'pause.resumeYes': 'Yes, resume',
  'pause.resumeBusy': 'Resuming…',
  'pause.keepPaused': 'Stay paused',
  'pause.resumed': 'Your membership is active again. {count, plural, =0 {} one {# pause day went back in your wallet.} other {# pause days went back in your wallet.}}',
  'pause.history.title': 'Pauses this term',
  'pause.history.empty': 'No pauses yet this term.',
  'pause.history.row': '{from} to {back} · {count, plural, one {# day} other {# days}}',
  'pause.state.scheduled': 'Scheduled',
  'pause.state.active': 'Paused',
  'pause.state.completed': 'Done',
  'pause.state.resumedEarly': 'Resumed early',
  'pause.state.cancelled': 'Cancelled',

  'transfer.title': 'Move branch',
  'transfer.error.title': 'Could not load your branch options',
  'transfer.rules.label': 'What your plan allows',
  'transfer.rules.left': '{count, plural, =0 {No moves left} one {# move left} other {# moves left}} of {max} this term.',
  'transfer.rules.gap': 'At least {count, plural, one {# day} other {# days}} between two moves.',
  'transfer.rules.fee': 'Each move costs {fee} plus GST.',
  'transfer.rules.noFee': 'No fee for moving.',
  'transfer.notAllowed.title': 'Your plan does not allow moving branch',
  'transfer.notAllowed.body': 'Moving your home branch is not part of the plan you bought. Reception can tell you which plans allow it.',
  'transfer.used.title': 'No moves left this term',
  'transfer.used.body': 'You have used every branch move your plan allows this term.',
  'transfer.noBranches.title': 'No other branch to move to',
  'transfer.noBranches.body': 'There is no other open branch to move to right now.',
  'transfer.choose.branch': 'Choose your new home branch',
  'transfer.choose.samePlan': 'Your plan works here',
  'transfer.choose.newPlan': 'Needs a plan sold there',
  'transfer.choose.noPlan': 'No plan for you here',
  'transfer.choose.plan': 'Choose a plan at {branch}',
  'transfer.choose.next': 'See the price',
  'transfer.quote.title': 'Moving to {branch}',
  'transfer.quote.daysLeft': 'Days left in your term',
  'transfer.quote.days': '{count, plural, one {# day} other {# days}}',
  'transfer.quote.endsOn': 'Term ends',
  'transfer.quote.difference': 'Price difference',
  'transfer.quote.fee': 'Moving fee',
  'transfer.quote.none': 'None',
  'transfer.quote.total': 'To pay, with GST',
  'transfer.quote.invoice': 'An invoice for {total} will be raised. Pay it here or at reception.',
  'transfer.quote.free': 'Nothing to pay. Your home branch changes as soon as you confirm.',
  'transfer.quote.credit': 'This move would leave you a credit, so it is done at the front desk.',
  'transfer.quote.back': 'Choose again',
  'transfer.confirm.action': 'Move to {branch}',
  'transfer.confirm.busy': 'Moving…',
  'transfer.done': 'Done. {branch} is now your home branch.',
  'transfer.doneInvoice': 'Done. {branch} is now your home branch. The invoice is on your billing page.',

  'creditNotes.title': 'Credit notes',
  'creditNotes.error.title': 'Could not load your credit notes',
  'creditNotes.empty.title': 'No credit notes',
  'creditNotes.empty.body': 'A credit note appears here when a plan change leaves you money owed back.',
  'creditNotes.intro': 'A credit note records money owed back to you. It is not paid out automatically; reception settles it with you.',
  'creditNotes.kind.gst': 'GST credit note',
  'creditNotes.kind.plain': 'Credit note',
  'creditNotes.against': 'Against invoice {invoice}, issued {date}',
  'creditNotes.tax': '{taxable} before tax, {tax} tax',
} as const;

export const en = { ...tone, ...messages };

export type MessageKey = keyof typeof en;
