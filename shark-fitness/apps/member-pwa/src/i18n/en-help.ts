/** Help (S08). English, the source; Hindi is hi-help.ts. Loaded with the screen (lib/i18n-screen.ts). */
export const helpEn = {
  'help.eyebrow': 'Help',
  'help.title': 'How can we help',
  'help.talk.title': 'Talk to the gym',
  'help.talk.body': 'Questions about your membership, a payment, a class or your plan go to the front desk or your coach.',
  'help.talk.message': 'Send a message',
  'help.talk.call': 'Call {name} · {phone}',
  'help.talk.reception': 'reception',
  'help.talk.hours': '{name}: open {opens}–{closes}. {address}, {city}.',
  'help.app.title': 'Using the app',
  'help.app.signal.title': 'No signal on the gym floor?',
  'help.app.signal.body':
    'Log your sets anyway. They are saved on this phone and upload on their own when you are back online. Home, your plan and the class list show what was last saved.',
  'help.app.entry.title': 'Getting in',
  'help.app.entry.body':
    'Show your pass at reception. If the app is offline, give your member number; reception can check you in by hand.',
  'help.app.notifications.title': 'Notifications',
  'help.app.notifications.body':
    'Turn them on or off in Profile › Phone notifications. On iPhone, add the app to your Home Screen first (Profile › More › Install app).',
  'help.app.shared.title': 'A shared phone',
  'help.app.shared.body':
    'Sign out from Profile when you are done. It removes your data from the phone, including anything saved for offline use.',
  'help.app.data.title': 'Your data',
  'help.app.data.body': 'Export, consent and deletion requests are in Profile › Your data and Export and deletion.',
} as const;

export type HelpKey = keyof typeof helpEn;
