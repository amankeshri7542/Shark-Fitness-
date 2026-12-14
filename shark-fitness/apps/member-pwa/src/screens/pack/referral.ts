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
  return [
    t(reward.kind === 'pt' ? 'pack.referral.note.reward.pt' : 'pack.referral.note.reward.class', { count: reward.units }),
    t(reward.requiresApproval ? 'pack.referral.note.approval' : 'pack.referral.note.automatic'),
    t('pack.referral.note.yoursOnly'),
    reward.validDays ? t('pack.referral.note.validDays', { count: reward.validDays }) : t('pack.referral.note.noExpiry'),
    t('pack.referral.note.held'),
  ].join(' ');
}

/** The message a member copies for a friend. It never promises the friend anything. */
export function referralShareMessage(t: T, referral: { code: string; gymName?: string; branchName?: string }): string {
  const place = [referral.gymName, referral.branchName].filter(Boolean).join(' ');
  return place
    ? t('pack.referral.share', { place, code: referral.code })
    : t('pack.referral.shareNoPlace', { code: referral.code });
}
