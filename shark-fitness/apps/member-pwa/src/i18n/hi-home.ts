import type { HomeMessageKey } from './en-home';

/**
 * Home in Hindi (S08). A draft written by the build, not by a Hindi
 * copywriter: it must be reviewed by a native speaker before Hindi is marked
 * ready. Plain register only, like hi.ts.
 */
export const homeHi: Partial<Record<HomeMessageKey, string>> = {
  'home.error.title': 'आपका दिन लोड नहीं हो सका',
  'home.error.body': 'जिम के सिस्टम से जवाब नहीं मिला। आपका वर्कआउट डेटा इस फ़ोन पर सुरक्षित है।',
  'home.noPermission.title': 'होम सिर्फ़ सदस्यों के लिए है',
  'home.noPermission.body': 'यह खाता जिम सदस्य के रूप में साइन इन नहीं है, इसलिए दिखाने के लिए कोई दिन नहीं है। रिसेप्शन मदद कर सकता है।',

  'home.today.title': 'आज',
  'home.today.label': 'आज, {date}',
  'home.today.pass.title': 'एंट्री कोड',
  'home.today.pass.ready': 'दरवाज़े पर तैयार',
  'home.today.pass.blocked': 'सदस्यता ठीक होने तक एंट्री नहीं',
  'home.today.pass.none': 'अभी कोई सदस्यता नहीं',
  'home.today.class.title': 'क्लास',
  'home.today.class.at': '{time} · {name}',
  'home.today.class.cancelled': '{name} रद्द हो गई',
  'home.today.class.none': 'आज कोई क्लास बुक नहीं',
  'home.today.workout.title': 'वर्कआउट',
  'home.today.workout.ready': '{title} · लगभग {minutes} मिनट',
  'home.today.workout.inProgress': '{title} · चल रहा है',
  'home.today.workout.done': '{title} · दर्ज हो गया',
  'home.today.workout.rest': 'आराम का दिन',
  'home.today.workout.noPlan': 'अभी कोई प्लान नहीं मिला',
  'home.today.dues.title': 'बकाया',
  'home.today.dues.amount': '{amount} बकाया',
  'home.today.dues.none': 'कुछ बकाया नहीं',

  'home.training.rest': 'आराम का दिन',
  'home.training.today': 'आज का सेट',
  'home.training.block': 'ब्लॉक {block} · हफ़्ता {week}',
  'home.training.restBody': 'आज कुछ तय नहीं है। आराम भी प्लान का हिस्सा है — चाहें तो मोबिलिटी के लिए आ जाएँ।',
  'home.training.noPlanTitle': 'अभी कोई प्लान नहीं मिला',
  'home.training.noPlanBody': 'अभी किसी कोच ने आपको प्लान नहीं दिया है। आप एक्सरसाइज़ लाइब्रेरी से सेशन दर्ज कर सकते हैं।',
  'home.training.browse': 'एक्सरसाइज़ देखें',
  'home.training.exercises': '{count, plural, one {# एक्सरसाइज़} other {# एक्सरसाइज़}}',
  'home.training.minutes': '~{count} मिनट',
  'home.training.logged': 'आज दर्ज हो गया',
  'home.training.plan': 'प्लान',

  'home.adaptive.label': 'आपका प्लान बदला है',
  'home.adaptive.rules': 'नियम {version}। ये सिर्फ़ अनुमान हैं — कहीं दर्द हो तो कोच को बताएँ।',
  'home.adaptive.rulesReviewed': 'नियम {version} · {name} ने जाँचा। ये सिर्फ़ अनुमान हैं — कहीं दर्द हो तो कोच को बताएँ।',
  'home.adaptive.see': 'बदलाव देखें',

  'home.booking.today': 'आज',
  'home.booking.next': 'अगली',
  'home.booking.cancelled': 'यह क्लास रद्द हो गई।',
  'home.booking.detail': '{trainer} · {room} · {capacity} में से सीट {seat}',
  'home.booking.open': 'अपनी बुकिंग खोलें',

  'home.stats.days': '{count, plural, one {दिन} other {दिन}}',
  'home.stats.week': 'इस हफ़्ते {target} में से {done}',
  'home.stats.tier': 'एपेक्स टियर',
  'home.stats.toNext': '{name} तक {into} / {next}',
  'home.stats.top': 'सबसे ऊँचा टियर मिल गया',
  'home.hero.volume': 'वॉल्यूम / माह',
  'home.hero.unitMetric': 'टन',
  'home.hero.unitImperial': 'हज़ार lb',

  'home.coach.from': '{name} · कोच · {time}',

  'home.occupancy.title': 'फ़्लोर पर भीड़',
  'home.occupancy.level': '{level, select, quiet {खाली} steady {सामान्य} busy {व्यस्त} peak {सबसे ज़्यादा} other {{level}}}',
  'home.occupancy.now': '/ {capacity} अभी',
  'home.occupancy.quiet': 'खाली',
  'home.occupancy.peak': 'सबसे ज़्यादा शाम 7 बजे',

  'home.challenge.daysLeft': '{count, plural, one {# दिन बाकी} other {# दिन बाकी}}',
  'home.challenge.ranked': 'रैंक {metric} की हाज़िरी पर है। उठाया गया वज़न कभी रैंक नहीं होता।',

  'home.quick.title': 'जल्दी के काम',
  'home.quick.pass': 'एंट्री कोड',
  'home.quick.book': 'क्लास बुक करें',
  'home.quick.habits': 'रोज़ की आदतें',
  'home.quick.messages': 'कोच को संदेश',
};
