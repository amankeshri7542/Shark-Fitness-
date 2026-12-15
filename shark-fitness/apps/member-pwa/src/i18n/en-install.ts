/**
 * Installing the app (S08): the banner on Home and the iPhone steps opened
 * from Home or Profile. English, the source; Hindi is hi-install.ts. `**`
 * marks the words of a button to find (withBold in lib/i18n-screen.ts).
 */
export const installEn = {
  'install.ios.title': 'Add to Home Screen',
  'install.ios.step1': "Tap **Share** in Safari's toolbar (the square with an arrow pointing up).",
  'install.ios.step2': 'Scroll down and tap **Add to Home Screen**, then **Add**.',
  'install.ios.step3': 'Open Shark from your Home Screen. Notifications can be turned on from there (iOS 16.4 or later).',
  'install.ios.note':
    "On an iPhone the app is installed from Safari, not the App Store. It is the same app, with your data on our servers, not on Apple's.",
  'install.banner.title': 'Install Shark',
  'install.banner.body': 'Open it from your home screen, full screen, even offline.',
  'install.banner.install': 'Install',
  'install.banner.notNow': 'Not now',
} as const;

export type InstallKey = keyof typeof installEn;
