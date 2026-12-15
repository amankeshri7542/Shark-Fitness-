/**
 * S08 in the console: gym announcements and polls (Community → Gym board) and
 * members' correction requests in the privacy request queue. Spread into the
 * console catalogue (en.ts), so its rules apply: ICU messages, one sentence
 * per message. Hindi is hi-community.ts.
 */
export const communityBoardMessages = {
  'gymboard.tab': 'Gym board',
  'gymboard.offline': 'Offline. Nothing can be posted until the connection is back.',
  'gymboard.audience.label': 'Who sees it',
  'gymboard.audience.branch': 'Members of {branch}',
  'gymboard.audience.gym': 'The whole gym',
  'gymboard.audience.gymHint': 'Only someone who covers every branch can post to the whole gym.',

  // Announcements.
  'gymboard.announcements.title': 'Announcements',
  'gymboard.announcements.loading': 'Loading announcements…',
  'gymboard.announcements.error': 'Could not load the announcements',
  'gymboard.announcements.errorBody': 'This is not an empty board: the announcements could not be read.',
  'gymboard.announcements.empty.title': 'No announcements yet',
  'gymboard.announcements.empty.body': 'An announcement reaches members on their gym board, marked unread until they read it.',
  'gymboard.announcement.body': 'Announcement',
  'gymboard.announcement.bodyHint': 'Between 3 and 1,000 characters. Members are not notified; it shows as unread on their board.',
  'gymboard.announcement.post': 'Post announcement',
  'gymboard.announcement.posted': 'Announcement posted.',
  'gymboard.announcement.reads': '{reads} of {audience} read',
  'gymboard.announcement.scope.gym': 'Whole gym',
  'gymboard.announcement.scope.branch': 'One branch',
  'gymboard.failed': 'That did not save.',

  // Polls.
  'gymboard.polls.title': 'Polls',
  'gymboard.polls.loading': 'Loading polls…',
  'gymboard.polls.error': 'Could not load the polls',
  'gymboard.polls.errorBody': 'This is not an empty list: the polls could not be read.',
  'gymboard.polls.empty.title': 'No polls yet',
  'gymboard.polls.empty.body': 'Ask members a question with two to six answers. They can change their vote until the poll closes.',
  'gymboard.poll.question': 'Question',
  'gymboard.poll.option': 'Answer {number}',
  'gymboard.poll.addOption': 'Add an answer',
  'gymboard.poll.removeOption': 'Remove answer {number}',
  'gymboard.poll.closesAt': 'Closes at',
  'gymboard.poll.closesAtHint': 'In this device’s time zone. Up to 90 days ahead.',
  'gymboard.poll.create': 'Start poll',
  'gymboard.poll.created': 'Poll started.',
  'gymboard.poll.state.open': 'Open',
  'gymboard.poll.state.closed': 'Closed',
  'gymboard.poll.state.withdrawn': 'Withdrawn',
  'gymboard.poll.closes': 'Closes {date}',
  'gymboard.poll.votes': '{count, plural, one {# vote} other {# votes}}',
  'gymboard.poll.audience': '{count, plural, one {# member can vote} other {# members can vote}}',
  'gymboard.poll.result': '{label}: {percent}%',
  'gymboard.poll.withdraw': 'Withdraw poll',
  'gymboard.poll.withdrawReason': 'Why it is withdrawn',
  'gymboard.poll.withdrawConfirm': 'Withdraw',
  'gymboard.poll.withdrawn': 'Poll withdrawn.',
  'gymboard.poll.cancel': 'Cancel',

  // Correction requests in the privacy queue.
  'privacyCorrection.kind': 'Correct a detail',
  'privacyCorrection.field': 'Detail',
  'privacyCorrection.value': 'What the member says it should be',
  'privacyCorrection.erased': 'Removed when the account was erased.',
  'privacyCorrection.howTo': 'Make the change in the member’s record yourself, then record the decision here. Nothing is changed automatically.',
  'privacyCorrection.note': 'Note to the member',
  'privacyCorrection.noteHint': 'At least 4 characters. The member sees it in their privacy centre.',
  'privacyCorrection.corrected': 'Mark as corrected',
  'privacyCorrection.refused': 'Refuse',
  'privacyCorrection.done': 'Decision recorded.',
  'privacyCorrection.closed': 'This request is closed.',
} as const;
