import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LEAD_STALE_HOURS,
  DEFAULT_REFERRAL_POLICY,
  SELF_REFERRAL_REASON,
  assessReferral,
  canTransitionLead,
  leadMoveTargets,
  leadSlaBreached,
  leadSlaDueAt,
  normalizeReferralCode,
  referralPolicyOf,
  referralRewardConfigured,
  slaHoursOf,
  validateReferralPolicy,
  validateSlaHours,
} from '../crm.js';

/* S06 pipeline rules: the moves a lead may make, when its follow-up falls
   due, and the referral rule that stays off until the owner sets it. */

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 14, 4, 30);

describe('lead moves', () => {
  it('allows only the table, needs a reason to lose or disqualify, and never offers won', () => {
    expect(canTransitionLead({ from: 'new', to: 'contacted' })).toEqual({ ok: true });
    expect(canTransitionLead({ from: 'new', to: 'qualified' })).toMatchObject({ ok: false });
    expect(canTransitionLead({ from: 'new', to: 'new' })).toEqual({ ok: false, message: 'Already in that stage.' });
    expect(canTransitionLead({ from: 'contacted', to: 'lost' })).toMatchObject({ ok: false, message: expect.stringMatching(/reason/) });
    expect(canTransitionLead({ from: 'contacted', to: 'lost', reason: '  ' })).toMatchObject({ ok: false });
    expect(canTransitionLead({ from: 'contacted', to: 'lost', reason: 'Moved city' })).toEqual({ ok: true });
    expect(canTransitionLead({ from: 'won', to: 'reopened' })).toMatchObject({ ok: false });
    for (const stage of ['new', 'contacted', 'qualified', 'trial_booked', 'trial_completed', 'nurture', 'reopened', 'lost', 'disqualified', 'won']) {
      expect(leadMoveTargets(stage)).not.toContain('won');
    }
    expect(leadMoveTargets('won')).toEqual([]);
    expect(leadMoveTargets('nonsense')).toEqual([]);
  });
});

describe('follow-up SLA', () => {
  const lead = { stage: 'new', nextActionAt: null, lastTouchedAt: null, createdAt: T0 };

  it('keeps the shipped three days when the gym has set no hours', () => {
    expect(DEFAULT_LEAD_STALE_HOURS).toBe(72);
    expect(leadSlaDueAt(lead)).toBe(T0 + 72 * HOUR);
    expect(leadSlaBreached(lead, T0 + 72 * HOUR)).toBe(false);
    expect(leadSlaBreached(lead, T0 + 72 * HOUR + 1)).toBe(true);
  });

  it('uses the stage hours the gym set, and the default for a stage it did not', () => {
    const hours = { new: 4 };
    expect(leadSlaDueAt(lead, hours)).toBe(T0 + 4 * HOUR);
    expect(leadSlaDueAt({ ...lead, stage: 'contacted' }, hours)).toBe(T0 + 72 * HOUR);
    expect(leadSlaDueAt({ ...lead, lastTouchedAt: T0 + HOUR }, hours)).toBe(T0 + 5 * HOUR);
  });

  it('lets a next action somebody set win, overdue the moment it passes', () => {
    const promised = { ...lead, nextActionAt: T0 + 30 * 60_000 };
    expect(leadSlaDueAt(promised, { new: 4 })).toBe(T0 + 30 * 60_000);
    expect(leadSlaBreached(promised, T0 + 30 * 60_000)).toBe(false);
    expect(leadSlaBreached(promised, T0 + 30 * 60_000 + 1)).toBe(true);
  });

  it('never makes a closed lead due', () => {
    for (const stage of ['won', 'lost', 'disqualified']) {
      expect(leadSlaDueAt({ ...lead, stage }, { new: 1 })).toBeNull();
      expect(leadSlaBreached({ ...lead, stage }, T0 + 1000 * HOUR)).toBe(false);
    }
  });

  it('drops a damaged stored policy rather than trusting it', () => {
    expect(slaHoursOf(null)).toBeNull();
    expect(slaHoursOf([4])).toBeNull();
    expect(slaHoursOf({ new: 0, contacted: 721, qualified: 2.5, won: 4, nurture: '6' })).toBeNull();
    expect(slaHoursOf({ new: 1, contacted: 720, lost: 4 })).toEqual({ new: 1, contacted: 720 });
  });

  it('validates hours from the owner: whole, 1 to 720, open stages only', () => {
    expect(validateSlaHours(null)).toEqual({ ok: true, hours: null });
    expect(validateSlaHours({ new: null })).toEqual({ ok: true, hours: null });
    expect(validateSlaHours({ new: 24, trial_booked: 2 })).toEqual({ ok: true, hours: { new: 24, trial_booked: 2 } });
    expect(validateSlaHours({ new: 0 })).toMatchObject({ ok: false });
    expect(validateSlaHours({ new: 721 })).toMatchObject({ ok: false });
    expect(validateSlaHours({ new: 1.5 })).toMatchObject({ ok: false });
    expect(validateSlaHours({ won: 4 })).toMatchObject({ ok: false, message: 'won is not an open stage.' });
  });
});

describe('referral rule', () => {
  it('ships off, with no reward, and asks for approval once on', () => {
    expect(DEFAULT_REFERRAL_POLICY).toEqual({ enabled: false, rewardKind: null, rewardUnits: null, rewardValidDays: null, requiresApproval: true });
    expect(referralPolicyOf(undefined)).toEqual(DEFAULT_REFERRAL_POLICY);
    expect(referralRewardConfigured(DEFAULT_REFERRAL_POLICY)).toBe(false);
  });

  it('reads a stored rule strictly: anything malformed is off or empty, approval stays on unless explicitly false', () => {
    expect(referralPolicyOf({ enabled: 'yes', rewardKind: 'cash', rewardUnits: 0, rewardValidDays: -3 })).toEqual(DEFAULT_REFERRAL_POLICY);
    expect(referralPolicyOf({ enabled: true, rewardKind: 'pt', rewardUnits: 1, requiresApproval: 0 })).toMatchObject({
      enabled: true,
      rewardKind: 'pt',
      rewardUnits: 1,
      requiresApproval: true,
    });
    expect(referralPolicyOf({ requiresApproval: false }).requiresApproval).toBe(false);
  });

  it('is configured only when on, with a kind and an amount', () => {
    expect(referralRewardConfigured({ ...DEFAULT_REFERRAL_POLICY, enabled: true, rewardKind: 'class' })).toBe(false);
    expect(referralRewardConfigured({ ...DEFAULT_REFERRAL_POLICY, rewardKind: 'class', rewardUnits: 2 })).toBe(false);
    expect(referralRewardConfigured({ ...DEFAULT_REFERRAL_POLICY, enabled: true, rewardKind: 'class', rewardUnits: 2 })).toBe(true);
  });

  it('refuses switching on without a reward, and amounts out of range', () => {
    expect(validateReferralPolicy({ ...DEFAULT_REFERRAL_POLICY, enabled: true })).toMatchObject({ ok: false });
    expect(validateReferralPolicy({ ...DEFAULT_REFERRAL_POLICY, rewardUnits: 0 })).toMatchObject({ ok: false });
    expect(validateReferralPolicy({ ...DEFAULT_REFERRAL_POLICY, rewardValidDays: 0 })).toMatchObject({ ok: false });
    expect(validateReferralPolicy(DEFAULT_REFERRAL_POLICY)).toEqual({ ok: true });
    expect(validateReferralPolicy({ ...DEFAULT_REFERRAL_POLICY, enabled: true, rewardKind: 'pt', rewardUnits: 1 })).toEqual({ ok: true });
  });
});

describe('referral codes and checks', () => {
  it('compares codes without case or spaces and refuses junk', () => {
    expect(normalizeReferralCode(' sf-anna-7q2 ')).toBe('SF-ANNA-7Q2');
    expect(normalizeReferralCode('SF ANNA 7Q2')).toBe('SFANNA7Q2');
    expect(normalizeReferralCode('ab')).toBeNull();
    expect(normalizeReferralCode('SF_ANNA')).toBeNull();
    expect(normalizeReferralCode('')).toBeNull();
    expect(normalizeReferralCode(null)).toBeNull();
  });

  it('flags a self-referral first, then the existing device rule', () => {
    expect(assessReferral({ selfReferral: true, sameDeviceCount: 1, joinedWithinMinutes: 9999 })).toEqual({ suspicious: true, reason: SELF_REFERRAL_REASON });
    expect(assessReferral({ selfReferral: false, sameDeviceCount: 3, joinedWithinMinutes: 9999 })).toMatchObject({ suspicious: true });
    expect(assessReferral({ selfReferral: false, sameDeviceCount: 2, joinedWithinMinutes: 2 })).toMatchObject({ suspicious: true });
    expect(assessReferral({ selfReferral: false, sameDeviceCount: 1, joinedWithinMinutes: 2 })).toEqual({ suspicious: false, reason: null });
  });
});
