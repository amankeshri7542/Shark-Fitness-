import type { MessageKey } from './en';

/**
 * Hindi: a scaffold (`LOCALES.hi.status === 'scaffold'` in @shark/i18n).
 *
 * It covers the app frame only, which is enough to prove the pipeline end to
 * end (lookup, fallback, plural rules, layout at 360 px). Members are never
 * offered it yet; `/app/?lang=hi` previews it for one tab. Phase S08 completes
 * the catalogue.
 *
 * These strings were drafted by the build, not by a Hindi copywriter: they
 * must be reviewed by a native speaker before the language is marked ready.
 *
 * Voice: only the plain register is translated. A Hindi predator voice is a
 * brand decision (an open question for the owner), so until one is written
 * the app uses the plain register in Hindi whatever the member's preference
 * (lib/i18n.ts PREDATOR_VOICE_LOCALES).
 */
export const hi: Partial<Record<MessageKey, string>> = {
  'tone.navHome.plain': 'आज',
  'tone.navTrain.plain': 'ट्रेनिंग',
  'tone.navProgress.plain': 'प्रगति',
  'tone.navPack.plain': 'समुदाय',

  'shell.loading': 'लोड हो रहा है',
  'shell.nav.label': 'मुख्य',
  'shell.nav.pass': 'पास',
  'shell.status.queued': '{count} कतार में',
  'shell.status.live': 'लाइव',
  'shell.status.syncing': 'सिंक हो रहा है',
  'shell.status.offline': 'ऑफ़लाइन',
  'shell.profile.link': 'आपकी प्रोफ़ाइल और सेटिंग्स',
  'shell.notifications.link': 'सूचनाएँ',
  'shell.notifications.unread': 'सूचनाएँ, {count} अपठित',
  'shell.offline.savedAt': 'ऑफ़लाइन — {time} पर सेव की गई जानकारी दिख रही है',
  'shell.offline.saved': 'ऑफ़लाइन — इस फ़ोन में सेव की गई जानकारी दिख रही है',
  'shell.update.ready': 'अपडेट तैयार है',
  'shell.update.reload': 'रीलोड करें',

  'more.title': 'और',
  'more.billing.title': 'बिलिंग',
  'more.billing.hint': 'सदस्यता, इनवॉइस और रसीदें',
  'more.library.title': 'लाइब्रेरी',
  'more.library.hint': 'एक्सरसाइज़ के डेमो और तरीके',
  'more.messages.title': 'संदेश',
  'more.messages.hint': 'आपके कोच और फ़्रंट डेस्क',
  'more.install.title': 'ऐप इंस्टॉल करें',
  'more.install.installed': 'इंस्टॉल है',
  'more.install.hintInstalled': 'Shark इस डिवाइस पर इंस्टॉल है।',
  'more.install.hintManual': 'अपने ब्राउज़र के मेन्यू में “ऐप इंस्टॉल करें” या “होम स्क्रीन पर जोड़ें” चुनें।',
  'more.install.hint': 'Shark को होम स्क्रीन से, पूरी स्क्रीन पर खोलें।',
  'more.help.title': 'सहायता',
  'more.help.hint': 'जिम से संपर्क, खुलने का समय, ऐप कैसे काम करता है',

  'licence.notIncluded.title': 'आपके जिम के प्लान में शामिल नहीं',
  'licence.notIncluded.body': 'आपके जिम ने ऐप का यह हिस्सा नहीं जोड़ा है। रिसेप्शन पर और जानकारी मिल सकती है।',
  'licence.notIncluded.home': 'होम पर वापस जाएँ',
};
