import type { MessagesKey } from './en-messages';

/**
 * Messages and notifications in Hindi (S08). A draft written by the build, not
 * by a Hindi copywriter: a native speaker reviews it before Hindi is marked
 * ready. Plain register, like hi.ts.
 */
export const messagesHi: Partial<Record<MessagesKey, string>> = {
  'messages.error.title': 'आपके संदेश लोड नहीं हो सके',
  'messages.error.body': 'आपका भेजा कुछ भी खोया नहीं है। थोड़ी देर में फिर कोशिश करें।',
  'messages.deskClosed': 'रिसेप्शन बंद है',
  'messages.new': 'नया संदेश',
  'messages.unread': '{count} बिना पढ़े',
  'messages.threads': '{branch} · {count, plural, one {# बातचीत} other {# बातचीत}}',
  'messages.empty.title': 'अभी कोई संदेश नहीं',
  'messages.empty.body':
    'आपके कोच और फ़्रंट डेस्क आपसे यहाँ बात कर सकते हैं, और आप उनसे। बिलिंग या एंट्री की बात का जवाब रिसेप्शन पर सबसे जल्दी मिलता है।',
  'messages.empty.action': 'जिम को लिखें',
  'messages.replies': '{window} में जवाब',
  'messages.you': 'आप: {message}',
  'messages.newCount': '{count} नए',
  'messages.muted': 'म्यूट',

  'messages.thread.error.title': 'यह बातचीत नहीं खुल सकी',
  'messages.thread.safety': 'इसे कोई पढ़ रहा है',
  'messages.thread.empty': 'अभी यहाँ कुछ नहीं है। नीचे पहला संदेश लिखें।',
  'messages.thread.you': 'आप',
  'messages.thread.justNow': 'अभी',
  'messages.thread.queued': 'कतार में — नेटवर्क आते ही जाएगा',
  'messages.thread.notSent': 'नहीं गया',
  'messages.thread.read': 'पढ़ लिया',
  'messages.thread.discard': 'हटाएँ',
  'messages.thread.files': 'भेजने वाली फ़ाइलें',
  'messages.thread.removeFile': '{name} हटाएँ',
  'messages.thread.attach': 'फ़ोटो या PDF जोड़ें',
  'messages.thread.message': 'संदेश',
  'messages.thread.placeholder': 'संदेश लिखें',
  'messages.thread.send': 'भेजें',
  'messages.thread.uploadOffline': 'आप ऑफ़लाइन हैं। फ़ोटो और फ़ाइल जोड़ने के लिए इंटरनेट चाहिए।',
  'messages.thread.uploadFailed': 'यह फ़ाइल अपलोड नहीं हुई। फिर कोशिश करें।',
  'messages.thread.queueFailed': 'यह संदेश इस फ़ोन पर सेव है, पर कतार में नहीं जुड़ सका। फिर से भेजें।',
  'messages.thread.fileFailed': '{name} — अपलोड नहीं हुई',

  'messages.start.error.title': 'नया संदेश नहीं खुल सका',
  'messages.start.error.offline': 'आप ऑफ़लाइन हैं। बातचीत शुरू करने के लिए इंटरनेट चाहिए।',
  'messages.start.error.body': 'थोड़ी देर में फिर कोशिश करें।',
  'messages.start.blocked': 'संदेश अभी उपलब्ध नहीं हैं',
  'messages.start.back': 'संदेशों पर वापस',
  'messages.start.who': 'किसे लिखें',
  'messages.start.yourCoach': 'आपके कोच',
  'messages.start.coachWindow': 'कोच · {window}',
  'messages.start.noCoach': 'कोई कोच तय नहीं',
  'messages.start.about': 'विषय',
  'messages.start.topic': 'विषय चुनें',
  'messages.start.message': 'संदेश',
  'messages.start.placeholder': 'अपना संदेश लिखें',
  'messages.start.hint':
    'बातचीत खुलने के बाद आप फ़ोटो या PDF जोड़ सकते हैं। कुछ ज़रूरी हो या चोट लगी हो, तो टीम को सामने बताएँ।',
  'messages.start.offline': 'आप ऑफ़लाइन हैं। आपका संदेश यहीं है — नेटवर्क आने पर भेजें।',
  'messages.start.failed': 'यह नहीं गया। आपका संदेश यहीं है; फिर कोशिश करें।',
  'messages.start.chooseWho': 'चुनें कि किसे लिखना है',
  'messages.start.sending': 'भेजा जा रहा है…',
  'messages.start.send': 'भेजें',

  'notifications.error.title': 'सूचनाएँ लोड नहीं हो सकीं',
  'notifications.error.body': 'कुछ छूटा नहीं है — सब सर्वर पर है। थोड़ी देर में फिर कोशिश करें।',
  'notifications.empty.title': 'पढ़ने को कुछ नहीं',
  'notifications.empty.body': 'क्लास में बदलाव, वेटलिस्ट की सीट और सदस्यता से जुड़ी हर बात यहाँ दिखेगी।',
  'notifications.markAll': 'सब पढ़ा हुआ करें',
  'notifications.unread': '{count} बिना पढ़ी',
  'notifications.allRead': 'सब पढ़ ली गईं',
  'notifications.kind':
    '{kind, select, waitlist_offer {सीट मिली} session_cancelled {क्लास रद्द} session_changed {क्लास बदली} payment_failed {भुगतान} payment_succeeded {भुगतान} invoice_due {बिलिंग} membership_expiring {सदस्यता} other {अपडेट}}',
};
