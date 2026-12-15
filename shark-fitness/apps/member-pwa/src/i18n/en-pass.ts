/**
 * The entry pass (S08). English, the source; Hindi is hi-pass.ts. Loaded with
 * the pass (lib/i18n-screen.ts). The pass's notice, the plan name, visit days
 * and the floor label come from the API as written (K-70).
 */
export const passEn = {
  'pass.eyebrow': 'Access',
  'pass.checkedIn': 'Checked in',
  'pass.grace': 'Grace period',
  'pass.valid': 'Valid',
  'pass.noCode': 'No entry code',
  'pass.insideFor': 'Inside for',
  'pass.minutes': 'min',
  'pass.floorNow': 'Floor now',
  'pass.checkingOut': 'Checking out…',
  'pass.checkOutFailed': 'Could not check you out. Try again, or tell reception on your way out.',
  'pass.membership': 'Membership',
  'pass.noPlan': 'No active plan',
  'pass.floor': 'Floor',
  'pass.visits': 'Recent visits',
  'pass.noVisits': 'No visits recorded yet. Your first one shows up here.',
  'pass.fresh': 'Getting a fresh code…',
  'pass.qr': 'Entry code for {name}. Show it to reception to scan.',
  'pass.changesIn': 'Code changes in',
  'pass.seconds': 'sec',
  'pass.rotates':
    'The code changes every {seconds} seconds and works once, so a screenshot will not get anyone in. Turn your screen brightness up if the scanner struggles.',
  'pass.offline': 'You are offline',
  'pass.noFresh': 'Could not get a fresh code',
  'pass.byNumber': 'Reception can check you in with this number.',
  'pass.byName': 'Reception can check you in by your name or phone number.',
  'pass.offlineBody': 'Your entry code needs a connection. It comes back as soon as you are online.',
  'pass.refreshBody': 'Your entry code could not be refreshed. Try again in a moment.',
  'pass.memberNo': 'Member number',
  'pass.openBilling': 'Open Billing',
  'pass.reception': 'Reception can help with this when you arrive.',
  'pass.branch': 'Branch you are checking in at',
  'pass.home': '(home branch)',
  'pass.close': 'Close entry pass',
} as const;

export type PassKey = keyof typeof passEn;
