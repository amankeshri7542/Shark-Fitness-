/**
 * Personal training in the member app (S07, K-66): the PT screen, the diet
 * plan on Train and the links to PT. English, the source.
 *
 * Kept out of the main catalogue (en.ts) on purpose: en.ts ships in the main
 * chunk, which sits under the precache limit (vite.config.ts, K-61). These
 * strings travel with the screens that use them, through lib/i18n-pt.ts. The
 * rules are the same as en.ts: `area.thing` keys, ICU messages, one sentence
 * per message, never joined fragments. Hindi is hi-pt.ts; the catalogue test
 * (src/i18n/__tests__/catalogue.test.ts) checks both.
 */
export const ptEn = {
  'pt.title': 'Personal training',
  'pt.loading': 'Loading personal training',
  'pt.error.title': 'Could not load personal training',
  'pt.error.body': 'Any sessions you already hold are unaffected.',
  'pt.retry': 'Try again',
  'pt.offline.title': 'You are offline',
  'pt.offline.body': 'Open times and booking need a connection. Sessions you hold are kept.',
  'pt.timeZone': 'Times are branch time ({zone}).',

  // Credits.
  'pt.credits.label': 'PT credits',
  'pt.credits.usable': '{count, plural, one {# credit to use} other {# credits to use}}',
  'pt.credits.any': '{count} for any trainer',
  'pt.credits.trainer': '{count} for {name} only',
  'pt.credits.otherTrainer': '{count} for another trainer',
  'pt.credits.none': 'You have no PT credits. A PT pack is needed before a session can be booked: ask at the front desk.',
  'pt.credits.boundElsewhere': 'Your PT credits are for another trainer, not {name}. Choose that trainer, or ask the front desk about a pack for {name}.',

  // Choosing a trainer and a time.
  'pt.trainers.label': 'Choose a trainer',
  'pt.trainers.empty.title': 'No trainers to book yet',
  'pt.trainers.empty.body': 'No trainer at your branch has open times yet. Ask at the front desk.',
  'pt.days.label': 'Choose a day',
  'pt.day.option': '{date}, {count, plural, =0 {no open times} one {# open time} other {# open times}}',
  'pt.slots.label': 'Open times with {name}',
  'pt.slots.loading': 'Loading open times',
  'pt.slots.error': 'Could not load the open times.',
  'pt.slots.empty': 'No open times with {name} on this day. Try another day.',
  'pt.slot.bookLabel': 'Book {time} with {name}',

  // Confirming a booking.
  'pt.confirm.sheet': 'Book a PT session',
  'pt.confirm.title': 'Book this session?',
  'pt.confirm.body': '{date} at {time} with {name}.',
  'pt.confirm.credit': 'One PT credit is held for it now.',
  'pt.confirm.cancelRule': 'Cancelling gives the credit back, unless it is inside your gym’s late-cancellation window.',
  'pt.confirm.note': 'Note for your trainer (optional)',
  'pt.confirm.book': 'Book session',
  'pt.confirm.booking': 'Booking…',
  'pt.confirm.notNow': 'Not now',
  'pt.booked': 'Booked: {date} at {time} with {name}.',

  // Why a booking was refused (the server's sentence is the detail).
  'pt.refusal.noCredit': 'No PT credit to use',
  'pt.refusal.boundToOther': 'Your credits are for another trainer',
  'pt.refusal.expiresBefore': 'Your credits expire before this session',
  'pt.refusal.slotTaken': 'That time is no longer open',
  'pt.refusal.doubleBooked': 'You already have a session then',
  'pt.refusal.branch': 'Not bookable at this branch',
  'pt.refusal.generic': 'The booking did not go through',
  'pt.refusal.offline': 'You are offline. Nothing was booked.',

  // My sessions.
  'pt.upcoming.title': 'Your sessions',
  'pt.upcoming.empty': 'No PT sessions booked.',
  'pt.past.title': 'Past sessions',
  'pt.session.when': '{date} · {time}',
  'pt.session.with': 'with {name}',
  'pt.session.state': '{state, select, booked {Booked} attended {Attended} no_show {Missed} cancelled {Cancelled} late_cancelled {Cancelled late} other {Done}}',
  'pt.session.log': 'Session log: {notes}',
  'pt.session.cancel': 'Cancel',
  'pt.session.cancelLabel': 'Cancel the session on {date} at {time}',

  // Cancelling.
  'pt.cancel.sheet': 'Cancel a PT session',
  'pt.cancel.title': 'Cancel this session?',
  'pt.cancel.reason': 'Reason (optional)',
  'pt.cancel.confirm': 'Cancel session',
  'pt.cancel.cancelling': 'Cancelling…',
  'pt.cancel.keep': 'Keep it',
  'pt.cancelled.refunded': 'Cancelled. The credit is back.',
  'pt.cancelled.forfeited': 'Cancelled inside the late-cancellation window, so the credit is used.',
  'pt.cancel.failed': 'The session was not cancelled.',

  // Links to PT from Train and Book.
  'pt.link.title': 'Personal training',
  'pt.link.hint': 'Book a session with a trainer',

  // The coach's diet plan on Train (read only).
  'pt.diet.title': 'Diet plan from your coach',
  'pt.diet.by': 'From {name} · version {version}',
  'pt.diet.energy': 'Energy',
  'pt.diet.protein': 'Protein',
  'pt.diet.carbs': 'Carbs',
  'pt.diet.fat': 'Fat',
  'pt.diet.water': 'Water',
  'pt.diet.kcal': '{value} kcal',
  'pt.diet.grams': '{value} g',
  'pt.diet.ml': '{value} ml',
  'pt.diet.meals': 'Meals',
  'pt.diet.notes': 'Coach notes',
  'pt.diet.readOnly': 'Your coach sets this plan. Ask them to change it.',
} as const;

export type PtMessageKey = keyof typeof ptEn;
