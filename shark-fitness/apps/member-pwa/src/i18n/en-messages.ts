/**
 * Messages, a thread, a new message and notifications (S08). English, the
 * source; Hindi is hi-messages.ts. Loaded with those screens, not in the main
 * chunk (lib/i18n-screen.ts). Names, notes and topics the gym writes come from
 * the API and stay as written (K-70).
 */
export const messagesEn = {
  'messages.error.title': 'Could not load your messages',
  'messages.error.body': 'Nothing you sent has been lost. Try again in a moment.',
  'messages.deskClosed': 'Reception is closed',
  'messages.new': 'New message',
  'messages.unread': '{count} unread',
  'messages.threads': '{branch} · {count, plural, one {# thread} other {# threads}}',
  'messages.empty.title': 'No messages yet',
  'messages.empty.body':
    'Your coach and the front desk can reach you here, and you can reach them. Anything about billing or access gets answered fastest at reception.',
  'messages.empty.action': 'Write to the gym',
  'messages.replies': 'replies {window}',
  'messages.you': 'You: {message}',
  'messages.newCount': '{count} new',
  'messages.muted': 'Muted',

  'messages.thread.error.title': 'Could not open this thread',
  'messages.thread.safety': 'Someone is reading this',
  'messages.thread.empty': 'Nothing here yet. Write the first message below.',
  'messages.thread.you': 'You',
  'messages.thread.justNow': 'just now',
  'messages.thread.queued': 'Queued — sends when you are back online',
  'messages.thread.notSent': 'Not sent',
  'messages.thread.read': 'Read',
  'messages.thread.discard': 'Discard',
  'messages.thread.files': 'Files to send',
  'messages.thread.removeFile': 'Remove {name}',
  'messages.thread.attach': 'Attach a photo or PDF',
  'messages.thread.message': 'Message',
  'messages.thread.placeholder': 'Write a message',
  'messages.thread.send': 'Send',
  'messages.thread.uploadOffline': 'You are offline. Photos and files need a connection to attach.',
  'messages.thread.uploadFailed': 'That file did not upload. Try again.',
  'messages.thread.queueFailed': 'That message is saved on this device but could not be queued. Try sending again.',
  'messages.thread.fileFailed': '{name} — did not upload',

  'messages.start.error.title': 'Could not open a new message',
  'messages.start.error.offline': 'You are offline. Starting a conversation needs a connection.',
  'messages.start.error.body': 'Try again in a moment.',
  'messages.start.blocked': 'Messages are not available',
  'messages.start.back': 'Back to messages',
  'messages.start.who': 'Who to',
  'messages.start.yourCoach': 'Your coach',
  'messages.start.coachWindow': 'Coach · {window}',
  'messages.start.noCoach': 'No coach assigned',
  'messages.start.about': 'About',
  'messages.start.topic': 'Choose a topic',
  'messages.start.message': 'Message',
  'messages.start.placeholder': 'Write your message',
  'messages.start.hint':
    'You can add a photo or PDF once the conversation is open. If something is urgent or you are hurt, tell the team in person.',
  'messages.start.offline': 'You are offline. Your message is still here — send it when you have signal.',
  'messages.start.failed': 'That did not send. Your message is still here; try again.',
  'messages.start.chooseWho': 'Choose who to write to',
  'messages.start.sending': 'Sending…',
  'messages.start.send': 'Send',

  'notifications.error.title': 'Could not load notifications',
  'notifications.error.body': 'Nothing has been missed — they are still on the server. Try again in a moment.',
  'notifications.empty.title': 'Nothing to read',
  'notifications.empty.body': 'Class changes, waitlist offers and anything to do with your membership will show up here.',
  'notifications.markAll': 'Mark all read',
  'notifications.unread': '{count} unread',
  'notifications.allRead': 'All read',
  'notifications.kind':
    '{kind, select, waitlist_offer {Seat offered} session_cancelled {Class cancelled} session_changed {Class changed} payment_failed {Payment} payment_succeeded {Payment} invoice_due {Billing} membership_expiring {Membership} other {Update}}',
} as const;

export type MessagesKey = keyof typeof messagesEn;
