/**
 * Profile, the language switch and phone notifications (S08). English, the
 * source. Kept out of the main catalogue (en.ts): see lib/i18n-screen.ts.
 * Plain register: preferences, privacy and permissions. Hindi is hi-profile.ts.
 */
export const profileEn = {
  'profile.noEmail': 'No email on file',
  'profile.accountState': '{state, select, active {active} invited {invited} disabled {disabled} deletion_requested {deletion requested} anonymized {anonymized} legal_hold {legal hold} other {{state}}}',
  'profile.failed': 'That did not go through. Nothing has changed.',
  'profile.deviceSignedOut': 'That device has been signed out.',

  'profile.language.title': 'Language',
  'profile.language.label': 'App language',
  'profile.language.en': 'English',
  'profile.language.hi': 'हिन्दी',
  'profile.language.draft': 'Hindi is a draft translation. Some screens may still show English, and a few words may read oddly. Reception can explain anything unclear.',
  'profile.language.saved': 'Saved. Your language follows you to any phone you sign in on.',
  'profile.language.queued': 'Saved on this phone. It will be saved to your account when you are back online.',
  'profile.language.failed': 'Saved on this phone only. Your account could not be updated.',

  'profile.speaks.title': 'How the app speaks',
  'profile.tone.label': 'Tone',
  'profile.tone.predator': 'Predator',
  'profile.tone.plain': 'Plain',
  'profile.tone.hint': 'Predator is the training-floor voice. Anything about money, access or your health always stays plain, whichever you pick.',
  'profile.units.label': 'Units',
  'profile.units.kg': 'kg',
  'profile.units.lb': 'lb',
  'profile.theme.label': 'Theme',
  'profile.theme.dark': 'Dark',
  'profile.theme.light': 'Light',
  'profile.theme.system': 'Auto',
  'profile.haptics.label': 'Haptics',
  'profile.haptics.hint': 'A short buzz when you log a set, a rest ends, reception checks you in or you set a record. Phones that cannot vibrate ignore it.',
  'profile.motion.label': 'Reduce motion',
  'profile.motion.hint': 'Turns off sweeps and transitions. Nothing essential is animation-only.',

  'profile.data.title': 'Your data',
  'profile.data.error.title': 'Could not load your permissions',
  'profile.data.error.body': 'Your settings are unchanged. Try again in a moment.',
  'profile.data.required': 'Required to hold a membership.',

  'profile.devices.title': 'Signed-in devices',
  'profile.devices.error.title': 'Could not load your devices',
  'profile.devices.error.body': 'You are still signed in here. Try again in a moment.',
  'profile.devices.unknown': 'Unknown device',
  'profile.devices.current': 'This device',
  'profile.devices.signOut': 'Sign out',

  'profile.rights.title': 'Export and deletion',
  'profile.rights.export': 'Request a copy of my data',
  'profile.rights.exportHint': 'This records a request for the gym’s privacy contact. The current release does not generate or email the file automatically.',
  'profile.rights.deleteTitle': 'Delete your account',
  'profile.rights.deleteBody': 'This signs you out and records a request for manual privacy review. It does not automatically erase your profile, workouts, messages, payment records or safety records. The gym’s privacy contact must apply its retention policy and tell you what can be removed.',
  'profile.rights.deleteConfirm': 'Request deletion',
  'profile.rights.keep': 'Keep my account',
  'profile.rights.delete': 'Request account deletion',

  'push.title': 'Phone notifications',
  'push.on': 'On for this phone',
  'push.onBody': 'Class reminders, booking and waitlist changes, messages from your coach and payment updates arrive here.',
  'push.turnOff': 'Turn off on this phone',
  'push.blocked': 'Notifications are blocked for this app in your browser or phone settings. Allow them there, then come back here to turn them on.',
  'push.why': 'We’ll only notify you about things that need you:',
  'push.why.class': '· a reminder before a class you booked',
  'push.why.booking': '· a booking or waitlist change, including a seat that opens up',
  'push.why.message': '· a message from your coach or the front desk',
  'push.why.payment': '· a payment that went through or failed',
  'push.privacy': 'No offers or marketing. Nothing arrives during your gym’s quiet hours. Notifications show a title and a short line, so anyone who can see your lock screen can read them. Turn them off here at any time.',
  'push.allow': 'Allow notifications',
  'push.notNow': 'Not now',
  'push.denied': 'Notifications were not allowed. Nothing has changed.',
  'push.offer': 'Get class reminders, booking changes, coach messages and payment updates on this phone.',
  'push.turnOn': 'Turn on notifications',
} as const;

export type ProfileMessageKey = keyof typeof profileEn;
