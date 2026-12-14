import { describe, expect, it } from 'vitest';
import {
  dltFieldErrors,
  dltReady,
  furthestFunnelIndex,
  isDltId,
  isSenderId,
  leadConsentAllows,
  median,
  smsQuotaDecision,
} from '../campaigns.js';

const approved = {
  dltEntityId: '1201159000000000001',
  dltTemplateId: '1207161000000000002',
  senderId: 'SHRKFT',
  dltApprovalState: 'approved',
};

describe('DLT fields', () => {
  it('accepts the 19-digit ids the DLT portals issue and refuses anything with letters or spaces', () => {
    expect(isDltId('1201159000000000001')).toBe(true);
    expect(isDltId('12011590000000000O1')).toBe(false);
    expect(isDltId('1201 1590 0000 0000')).toBe(false);
    expect(isDltId('12345')).toBe(false);
  });

  it('takes a six-letter header (any case, stored in capitals) or a six-digit promotional header', () => {
    expect(isSenderId('shrkft')).toBe(true);
    expect(isSenderId('123456')).toBe(true);
    expect(isSenderId('SHRK1T')).toBe(false);
    expect(isSenderId('SHARKFIT')).toBe(false);
  });

  it('names every bad field, and an approved template must carry all three ids', () => {
    expect(dltFieldErrors(approved)).toEqual([]);
    const errors = dltFieldErrors({ dltEntityId: 'abc', dltTemplateId: null, senderId: 'TOOLONGID', dltApprovalState: 'approved' });
    expect(errors.map((e) => e.field)).toEqual(['dltEntityId', 'senderId', 'dltApprovalState']);
    expect(dltFieldErrors({ dltApprovalState: 'live' }).map((e) => e.field)).toEqual(['dltApprovalState']);
  });

  it('is ready only when approved with valid ids', () => {
    expect(dltReady(approved)).toBe(true);
    expect(dltReady({ ...approved, dltApprovalState: 'submitted' })).toBe(false);
    expect(dltReady({ ...approved, dltTemplateId: null })).toBe(false);
    expect(dltReady(null)).toBe(false);
  });
});

describe('SMS quota', () => {
  it('has no limit when none is set (null or 0)', () => {
    expect(smsQuotaDecision({ limit: null, used: 900, pending: 0, needed: 5000 })).toEqual({ allowed: true, remaining: null });
    expect(smsQuotaDecision({ limit: 0, used: 900, pending: 0, needed: 5000 })).toEqual({ allowed: true, remaining: null });
  });

  it('counts what is still waiting to go against what is left', () => {
    expect(smsQuotaDecision({ limit: 100, used: 60, pending: 30, needed: 10 })).toEqual({ allowed: true, remaining: 10 });
    expect(smsQuotaDecision({ limit: 100, used: 60, pending: 30, needed: 11 })).toEqual({ allowed: false, remaining: 10 });
    expect(smsQuotaDecision({ limit: 100, used: 120, pending: 0, needed: 1 })).toEqual({ allowed: false, remaining: 0 });
  });
});

describe('lead consent', () => {
  const row = (purpose: string, granted: boolean, capturedAt: number) => ({ purpose, granted, capturedAt });

  it('refuses a lead who never said yes, and in-app or push for anyone without an account', () => {
    expect(leadConsentAllows('sms', [row('processing', true, 1)]).code).toBe('no_consent');
    expect(leadConsentAllows('in_app', [row('marketing', true, 1)]).code).toBe('channel_unavailable');
    expect(leadConsentAllows('push', [row('marketing', true, 1)]).code).toBe('channel_unavailable');
  });

  it('takes the newest answer, and a per-channel answer over the general one', () => {
    expect(leadConsentAllows('sms', [row('marketing', true, 1), row('marketing', false, 2)]).code).toBe('opted_out');
    expect(leadConsentAllows('sms', [row('marketing', false, 2), row('marketing', true, 1)]).code).toBe('opted_out');
    expect(leadConsentAllows('sms', [row('marketing', true, 5), row('marketing_sms', false, 1)]).code).toBe('opted_out');
    expect(leadConsentAllows('email', [row('marketing', true, 5), row('marketing_sms', false, 1)]).allowed).toBe(true);
  });
});

describe('funnel', () => {
  it('credits a lead with every funnel stage up to the furthest it reached', () => {
    expect(furthestFunnelIndex(['new'])).toBe(0);
    expect(furthestFunnelIndex(['new', 'contacted', 'nurture', 'trial_booked', 'lost'])).toBe(3);
    expect(furthestFunnelIndex(['new', 'won'])).toBe(5);
    expect(furthestFunnelIndex(['lost', 'reopened'])).toBe(0);
  });

  it('takes the median of odd and even counts', () => {
    expect(median([])).toBeNull();
    expect(median([9, 1, 5])).toBe(5);
    expect(median([1, 2, 3, 10])).toBe(2.5);
  });
});
