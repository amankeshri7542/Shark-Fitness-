import type { T } from '../../lib/i18n';

/** The gym's referral reward for the referrer (S06 rule); null when referrals earn nothing. */
export interface ReferralReward {
  kind: 'class' | 'pt';
  units: number;
  validDays: number | null;
  requiresApproval: boolean;
}

/**
 * What the referral card says about a reward, in the member's language (K-56).
 * Only what the gym's rule gives, to whom, and when: nothing when there is no rule.
 */
export function referralRewardNote(t: T, reward: ReferralReward | null | undefined): string {
  if (!reward) return t('pack.referral.note.off');
  // One message, so the catalogue stays small: the main bundle carries it and the precache has a per-file budget.
  return t('pack.referral.note.reward', {
    count: reward.units,
    kind: reward.kind,
    approval: reward.requiresApproval ? 'yes' : 'no',
    days: reward.validDays ?? 0,
  });
}

/** The message a member copies for a friend. It never promises the friend anything. */
export function referralShareMessage(t: T, referral: { code: string; gymName?: string; branchName?: string }): string {
  const place = [referral.gymName, referral.branchName].filter(Boolean).join(' ');
  return t('pack.referral.share', { place: place || 'none', code: referral.code });
}
