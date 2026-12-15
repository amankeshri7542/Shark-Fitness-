/**
 * Home (S08): the "today" card and every other card. English, the source.
 * Kept out of the main catalogue (en.ts) on purpose: see lib/i18n-screen.ts.
 * Hindi is hi-home.ts.
 */
export const homeEn = {
  'home.error.title': 'Could not load your day',
  'home.error.body': "The gym's systems did not answer. Your workout data is safe on this phone.",
  'home.noPermission.title': 'Home is for members',
  'home.noPermission.body': 'This account is not signed in as a gym member, so there is no day to show. Reception can help.',

  'home.today.title': 'Today',
  'home.today.label': 'Today, {date}',
  'home.today.pass.title': 'Entry code',
  'home.today.pass.ready': 'Ready at the door',
  'home.today.pass.blocked': 'No entry until your membership is sorted',
  'home.today.pass.none': 'No membership yet',
  'home.today.class.title': 'Class',
  'home.today.class.at': '{time} · {name}',
  'home.today.class.cancelled': '{name} was cancelled',
  'home.today.class.none': 'No class booked today',
  'home.today.workout.title': 'Workout',
  'home.today.workout.ready': '{title} · about {minutes} min',
  'home.today.workout.inProgress': '{title} · under way',
  'home.today.workout.done': '{title} · logged',
  'home.today.workout.rest': 'Rest day',
  'home.today.workout.noPlan': 'No plan assigned yet',
  'home.today.dues.title': 'Dues',
  'home.today.dues.amount': '{amount} due',
  'home.today.dues.none': 'Nothing due',

  'home.training.rest': 'Rest day',
  'home.training.today': "Today's set",
  'home.training.block': 'Block {block} · Week {week}',
  'home.training.restBody': 'Nothing scheduled. Rest is part of the plan — come in for mobility if you want to move.',
  'home.training.noPlanTitle': 'No plan assigned yet',
  'home.training.noPlanBody': 'No coach has assigned you a plan yet. You can still log a session from the exercise library.',
  'home.training.browse': 'Browse exercises',
  'home.training.exercises': '{count, plural, one {# exercise} other {# exercises}}',
  'home.training.minutes': '~{count} min',
  'home.training.logged': 'Logged today',
  'home.training.plan': 'Plan',

  'home.adaptive.label': 'Your plan changed',
  'home.adaptive.rules': 'Rules {version}. Estimates only — tell your coach if anything hurts.',
  'home.adaptive.rulesReviewed': 'Rules {version} · reviewed by {name}. Estimates only — tell your coach if anything hurts.',
  'home.adaptive.see': 'See the change',

  'home.booking.today': 'Today',
  'home.booking.next': 'Next',
  'home.booking.cancelled': 'This class was cancelled.',
  'home.booking.detail': '{trainer} · {room} · seat {seat} of {capacity}',
  'home.booking.open': 'Open your bookings',

  'home.stats.days': '{count, plural, one {day} other {days}}',
  'home.stats.week': '{done} of {target} this week',
  'home.stats.tier': 'Apex tier',
  'home.stats.toNext': '{into} / {next} to {name}',
  'home.stats.top': 'Top tier reached',
  'home.hero.volume': 'Volume / mo',
  'home.hero.unitMetric': 't',
  'home.hero.unitImperial': 'k lb',

  'home.coach.from': '{name} · coach · {time}',

  'home.occupancy.title': 'Floor occupancy',
  'home.occupancy.level': '{level, select, quiet {quiet} steady {steady} busy {busy} peak {peak} other {{level}}}',
  'home.occupancy.now': '/ {capacity} now',
  'home.occupancy.quiet': 'QUIET',
  'home.occupancy.peak': 'PEAK 7PM',

  'home.challenge.daysLeft': '{count, plural, one {# day left} other {# days left}}',
  'home.challenge.ranked': 'Ranked on {metric} attended. Volume lifted is never ranked.',

  'home.quick.title': 'Quick actions',
  'home.quick.pass': 'Entry code',
  'home.quick.book': 'Book a class',
  'home.quick.habits': 'Daily habits',
  'home.quick.messages': 'Message coach',
} as const;

export type HomeMessageKey = keyof typeof homeEn;
