import { describe, expect, it } from 'vitest';
import {
  CHILD_AGE_YEARS,
  EMPTY_RETENTION,
  EMPTY_SLA,
  PRIVACY_REQUEST_KINDS,
  RETENTION_CATEGORIES,
  ageInYears,
  canMoveIncident,
  childConsentVerdict,
  isChild,
  isMinor,
  isoDayPlusDays,
  requestDueAt,
  requestOverdue,
  retentionElapsed,
} from '../index.js';

/* S11 personal-data rules. Every clock here is fixed. */

const DAY = 24 * 60 * 60 * 1000;
const SUBMITTED = Date.UTC(2026, 11, 1, 10, 0);

describe('request timers', () => {
  it('has no timer for any kind until the owner sets one', () => {
    for (const kind of PRIVACY_REQUEST_KINDS) {
      expect(EMPTY_SLA[kind]).toBeNull();
      expect(requestDueAt(kind, SUBMITTED, EMPTY_SLA)).toBeNull();
    }
    expect(requestDueAt('export', SUBMITTED, null)).toBeNull();
  });

  it('counts the owner’s days from the moment the request arrived', () => {
    expect(requestDueAt('export', SUBMITTED, { ...EMPTY_SLA, export: 7 })).toBe(SUBMITTED + 7 * DAY);
    expect(requestDueAt('access', SUBMITTED, { ...EMPTY_SLA, export: 7 })).toBeNull();
  });

  it('ignores a value that is not a whole positive number of days', () => {
    expect(requestDueAt('export', SUBMITTED, { ...EMPTY_SLA, export: 0 })).toBeNull();
    expect(requestDueAt('export', SUBMITTED, { ...EMPTY_SLA, export: 2.5 })).toBeNull();
  });

  it('is overdue only while open and past due, never without a timer', () => {
    const due = SUBMITTED + 7 * DAY;
    expect(requestOverdue('submitted', due, due + 1)).toBe(true);
    expect(requestOverdue('on_hold', due, due + 1)).toBe(true);
    expect(requestOverdue('in_review', due, due)).toBe(false);
    expect(requestOverdue('completed', due, due + DAY)).toBe(false);
    expect(requestOverdue('refused', due, due + DAY)).toBe(false);
    expect(requestOverdue('submitted', null, due + 365 * DAY)).toBe(false);
  });
});

describe('retention periods', () => {
  it('keeps everything until the owner sets a period', () => {
    for (const category of RETENTION_CATEGORIES) expect(EMPTY_RETENTION[category]).toBeNull();
    expect(retentionElapsed(SUBMITTED, null, SUBMITTED + 10_000 * DAY)).toBe(false);
  });

  it('passes on the day the period ends, not before', () => {
    const from = isoDayPlusDays('2020-01-01', 0);
    expect(from).toBe(Date.UTC(2020, 0, 1));
    expect(retentionElapsed(from, 30, from + 30 * DAY - 1)).toBe(false);
    expect(retentionElapsed(from, 30, from + 30 * DAY)).toBe(true);
    expect(retentionElapsed(null, 30, from + 999 * DAY)).toBe(false);
  });
});

describe('children (DPDP Act 2023 s. 2(f): under eighteen)', () => {
  it('uses eighteen as the age, from the Act', () => {
    expect(CHILD_AGE_YEARS).toBe(18);
  });

  it('counts whole years, birthday inclusive', () => {
    expect(ageInYears('2008-12-15', '2026-12-14')).toBe(17);
    expect(ageInYears('2008-12-15', '2026-12-15')).toBe(18);
    expect(ageInYears(null, '2026-12-15')).toBeNull();
    expect(ageInYears('not a date', '2026-12-15')).toBeNull();
  });

  it('decides by date of birth when there is one, by the staff flag otherwise', () => {
    expect(isChild({ dob: '2008-12-16', minorFlag: false }, '2026-12-15')).toBe(true);
    expect(isChild({ dob: '2008-12-15', minorFlag: true }, '2026-12-15')).toBe(false);
    expect(isChild({ dob: null, minorFlag: true }, '2026-12-15')).toBe(true);
    expect(isChild({ dob: null, minorFlag: false }, '2026-12-15')).toBe(false);
    // The notification rule shares the same age.
    expect(isMinor('2008-12-16', '2026-12-15')).toBe(true);
    expect(isMinor('2008-12-15', '2026-12-15')).toBe(false);
  });

  it('never lets a child be opted into marketing or public boards, guardian or not', () => {
    for (const purpose of ['marketing_email', 'marketing_sms', 'marketing_whatsapp', 'community_visibility']) {
      expect(childConsentVerdict(purpose, true, true)).toBe('never_for_children');
      expect(childConsentVerdict(purpose, true, false)).toBe('never_for_children');
    }
  });

  it('needs a verified guardian for anything optional, and nothing for what the membership needs', () => {
    expect(childConsentVerdict('progress_photos', true, false)).toBe('needs_guardian');
    expect(childConsentVerdict('push_notifications', true, false)).toBe('needs_guardian');
    expect(childConsentVerdict('progress_photos', true, true)).toBe('allowed');
    expect(childConsentVerdict('terms', true, false)).toBe('allowed');
    expect(childConsentVerdict('notifications_operational', true, false)).toBe('allowed');
  });

  it('always allows withdrawing', () => {
    expect(childConsentVerdict('marketing_email', false, false)).toBe('allowed');
    expect(childConsentVerdict('progress_photos', false, false)).toBe('allowed');
  });
});

describe('breach incidents', () => {
  it('moves forward only, and a closed incident stays closed', () => {
    expect(canMoveIncident('open', 'contained')).toBe(true);
    expect(canMoveIncident('contained', 'notified')).toBe(true);
    expect(canMoveIncident('notified', 'closed')).toBe(true);
    expect(canMoveIncident('notified', 'open')).toBe(false);
    expect(canMoveIncident('closed', 'open')).toBe(false);
    expect(canMoveIncident('bogus', 'open')).toBe(false);
  });
});
