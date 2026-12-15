import type { ProfileMessageKey } from './en-profile';

/**
 * Profile, the language switch and phone notifications in Hindi (S08). A
 * draft written by the build, not by a Hindi copywriter: it must be reviewed
 * by a native speaker before Hindi is marked ready. Plain register only.
 */
export const profileHi: Partial<Record<ProfileMessageKey, string>> = {
  'profile.noEmail': 'कोई ईमेल दर्ज नहीं',
  'profile.accountState': '{state, select, active {सक्रिय} invited {आमंत्रित} disabled {बंद} deletion_requested {हटाने का अनुरोध} anonymized {गुमनाम किया गया} legal_hold {कानूनी रोक} other {{state}}}',
  'profile.failed': 'यह नहीं हो पाया। कुछ नहीं बदला।',
  'profile.deviceSignedOut': 'उस डिवाइस से साइन आउट हो गया है।',

  'profile.language.title': 'भाषा',
  'profile.language.label': 'ऐप की भाषा',
  'profile.language.en': 'English',
  'profile.language.hi': 'हिन्दी',
  'profile.language.draft': 'हिन्दी अनुवाद अभी ड्राफ़्ट है। कुछ स्क्रीन पर अब भी अंग्रेज़ी दिख सकती है और कुछ शब्द अटपटे लग सकते हैं। कुछ समझ न आए तो रिसेप्शन से पूछें।',
  'profile.language.saved': 'सेव हो गया। आप जिस भी फ़ोन पर साइन इन करेंगे, यही भाषा मिलेगी।',
  'profile.language.queued': 'इस फ़ोन पर सेव हो गया। इंटरनेट आने पर आपके खाते में भी सेव हो जाएगा।',
  'profile.language.failed': 'सिर्फ़ इस फ़ोन पर सेव हुआ। आपका खाता अपडेट नहीं हो सका।',

  'profile.speaks.title': 'ऐप कैसे बात करे',
  'profile.tone.label': 'अंदाज़',
  'profile.tone.predator': 'जोशीला',
  'profile.tone.plain': 'सीधा',
  'profile.tone.hint': 'जोशीला अंदाज़ ट्रेनिंग फ़्लोर वाला है। पैसे, एंट्री या आपकी सेहत की बात हमेशा सीधी भाषा में होती है, चाहे आप कुछ भी चुनें।',
  'profile.units.label': 'इकाई',
  'profile.units.kg': 'किलो (kg)',
  'profile.units.lb': 'पाउंड (lb)',
  'profile.theme.label': 'थीम',
  'profile.theme.dark': 'डार्क',
  'profile.theme.light': 'लाइट',
  'profile.theme.system': 'अपने-आप',
  'profile.haptics.label': 'वाइब्रेशन',
  'profile.haptics.hint': 'सेट दर्ज करने, आराम खत्म होने, रिसेप्शन पर चेक-इन या नया रिकॉर्ड बनने पर हल्का वाइब्रेशन। जो फ़ोन वाइब्रेट नहीं कर सकते, वे इसे छोड़ देते हैं।',
  'profile.motion.label': 'कम एनिमेशन',
  'profile.motion.hint': 'स्वीप और ट्रांज़िशन बंद करता है। कोई ज़रूरी चीज़ सिर्फ़ एनिमेशन पर निर्भर नहीं है।',

  'profile.data.title': 'आपका डेटा',
  'profile.data.error.title': 'आपकी अनुमतियाँ लोड नहीं हो सकीं',
  'profile.data.error.body': 'आपकी सेटिंग नहीं बदली। थोड़ी देर में फिर से कोशिश करें।',
  'profile.data.required': 'सदस्यता के लिए ज़रूरी।',

  'profile.devices.title': 'साइन इन किए डिवाइस',
  'profile.devices.error.title': 'आपके डिवाइस लोड नहीं हो सके',
  'profile.devices.error.body': 'आप यहाँ अब भी साइन इन हैं। थोड़ी देर में फिर से कोशिश करें।',
  'profile.devices.unknown': 'अनजान डिवाइस',
  'profile.devices.current': 'यह डिवाइस',
  'profile.devices.signOut': 'साइन आउट',

  'profile.rights.title': 'डेटा की कॉपी और खाता हटाना',
  'profile.rights.export': 'मेरे डेटा की कॉपी माँगें',
  'profile.rights.exportHint': 'इससे जिम के प्राइवेसी संपर्क के लिए अनुरोध दर्ज होता है। अभी फ़ाइल अपने-आप बनकर ईमेल नहीं होती।',
  'profile.rights.deleteTitle': 'अपना खाता हटाएँ',
  'profile.rights.deleteBody': 'इससे आप साइन आउट हो जाएँगे और प्राइवेसी जाँच के लिए अनुरोध दर्ज होगा। आपकी प्रोफ़ाइल, वर्कआउट, संदेश, भुगतान रिकॉर्ड या सुरक्षा रिकॉर्ड अपने-आप नहीं मिटते। जिम का प्राइवेसी संपर्क अपनी नीति के अनुसार बताएगा कि क्या हटाया जा सकता है।',
  'profile.rights.deleteConfirm': 'हटाने का अनुरोध करें',
  'profile.rights.keep': 'मेरा खाता रखें',
  'profile.rights.delete': 'खाता हटाने का अनुरोध करें',

  'push.title': 'फ़ोन नोटिफ़िकेशन',
  'push.on': 'इस फ़ोन पर चालू',
  'push.onBody': 'क्लास रिमाइंडर, बुकिंग और वेटलिस्ट के बदलाव, कोच के संदेश और भुगतान की जानकारी यहाँ आती है।',
  'push.turnOff': 'इस फ़ोन पर बंद करें',
  'push.blocked': 'आपके ब्राउज़र या फ़ोन की सेटिंग में इस ऐप के नोटिफ़िकेशन बंद हैं। वहाँ अनुमति दें, फिर यहाँ आकर चालू करें।',
  'push.why': 'हम सिर्फ़ उन्हीं बातों की सूचना देंगे जिनमें आपकी ज़रूरत है:',
  'push.why.class': '· बुक की गई क्लास से पहले रिमाइंडर',
  'push.why.booking': '· बुकिंग या वेटलिस्ट में बदलाव, सीट खाली होने पर भी',
  'push.why.message': '· कोच या फ़्रंट डेस्क का संदेश',
  'push.why.payment': '· भुगतान हुआ या नहीं हुआ',
  'push.privacy': 'कोई ऑफ़र या मार्केटिंग नहीं। जिम के शांत घंटों में कुछ नहीं आता। नोटिफ़िकेशन में एक शीर्षक और एक छोटी लाइन होती है, इसलिए जो आपकी लॉक स्क्रीन देख सकता है वह उन्हें पढ़ सकता है। इन्हें यहाँ कभी भी बंद करें।',
  'push.allow': 'नोटिफ़िकेशन की अनुमति दें',
  'push.notNow': 'अभी नहीं',
  'push.denied': 'नोटिफ़िकेशन की अनुमति नहीं मिली। कुछ नहीं बदला।',
  'push.offer': 'इस फ़ोन पर क्लास रिमाइंडर, बुकिंग के बदलाव, कोच के संदेश और भुगतान की जानकारी पाएँ।',
  'push.turnOn': 'नोटिफ़िकेशन चालू करें',
};
