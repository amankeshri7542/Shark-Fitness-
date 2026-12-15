import type { InstallKey } from './en-install';

/** Installing the app in Hindi (S08). A draft by the build; a native speaker reviews it. */
export const installHi: Partial<Record<InstallKey, string>> = {
  'install.ios.title': 'होम स्क्रीन पर जोड़ें',
  'install.ios.step1': 'Safari के टूलबार में **Share** दबाएँ (ऊपर की ओर तीर वाला चौकोर)।',
  'install.ios.step2': 'नीचे स्क्रॉल करके **Add to Home Screen** दबाएँ, फिर **Add**।',
  'install.ios.step3': 'होम स्क्रीन से Shark खोलें। सूचनाएँ वहीं से चालू हो सकती हैं (iOS 16.4 या नया)।',
  'install.ios.note':
    'iPhone पर ऐप App Store से नहीं, Safari से इंस्टॉल होता है। यह वही ऐप है, और आपका डेटा हमारे सर्वर पर रहता है, Apple के नहीं।',
  'install.banner.title': 'Shark इंस्टॉल करें',
  'install.banner.body': 'होम स्क्रीन से खोलें, पूरी स्क्रीन पर, ऑफ़लाइन भी।',
  'install.banner.install': 'इंस्टॉल करें',
  'install.banner.notNow': 'अभी नहीं',
};
