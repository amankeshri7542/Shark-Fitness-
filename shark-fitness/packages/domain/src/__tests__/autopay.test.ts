import { describe, expect, it } from 'vitest';
import {
  AUTOPAY_OFF,
  PRE_DEBIT_NOTICE_MS,
  autopaySettingsOf,
  autopayStep,
  checkDebit,
  nextMandateState,
  preDebitNoticeOn,
  renewalDueOn,
} from '../autopay.js';
import { localDayStartMs } from '../access-network.js';

describe('autopay settings', () => {
  it('defaults to off with no debit limit', () => {
    expect(autopaySettingsOf(undefined)).toEqual(AUTOPAY_OFF);
    expect(autopaySettingsOf({ autopay: { enabled: 'yes' } })).toEqual(AUTOPAY_OFF);
    expect(autopaySettingsOf({ autopay: { enabled: true, maxDebitMinor: 250000 } })).toEqual({ enabled: true, maxDebitMinor: 250000 });
  });
});

describe('mandate states', () => {
  it('confirms only a pending mandate and cancels anything not already cancelled', () => {
    expect(nextMandateState('pending', 'confirm')).toBe('active');
    expect(nextMandateState('active', 'confirm')).toBeNull();
    expect(nextMandateState('cancelled', 'confirm')).toBeNull();
    expect(nextMandateState('pending', 'cancel')).toBe('cancelled');
    expect(nextMandateState('active', 'cancel')).toBe('cancelled');
    expect(nextMandateState('cancelled', 'cancel')).toBeNull();
  });
});

describe('renewal due dates', () => {
  it('falls due the day after the last day, across month ends and the leap day', () => {
    expect(renewalDueOn('2027-01-31')).toBe('2027-02-01');
    expect(renewalDueOn('2027-04-30')).toBe('2027-05-01');
    expect(renewalDueOn('2027-02-28')).toBe('2027-03-01');
    expect(renewalDueOn('2028-02-28')).toBe('2028-02-29');
    expect(renewalDueOn('2028-02-29')).toBe('2028-03-01');
    expect(renewalDueOn('2026-12-31')).toBe('2027-01-01');
  });

  it('gives notice the day before', () => {
    expect(preDebitNoticeOn('2028-03-01')).toBe('2028-02-29');
    expect(preDebitNoticeOn('2027-03-01')).toBe('2027-02-28');
    expect(preDebitNoticeOn('2027-05-01')).toBe('2027-04-30');
  });
});

describe('the renewal job step', () => {
  const dueOn = '2028-03-01';
  const istMidnight = (day: string) => localDayStartMs(day, 'Asia/Kolkata');

  it('waits until the day before, then notifies, at IST midnight', () => {
    const beforeNotice = istMidnight('2028-02-29') - 1000;
    expect(autopayStep({ dueOn, today: '2028-02-28', atMs: beforeNotice, mandateActiveOn: '2028-01-01', notifiedAtMs: null }))
      .toEqual({ kind: 'wait', reason: 'not_yet' });
    expect(autopayStep({ dueOn, today: '2028-02-29', atMs: istMidnight('2028-02-29'), mandateActiveOn: '2028-01-01', notifiedAtMs: null }))
      .toEqual({ kind: 'notify' });
  });

  it('debits on the due date only once 24 hours have passed since the notice', () => {
    const noticeAt = istMidnight('2028-02-29') + 10 * 60 * 60 * 1000; // 10:00 IST on the leap day
    const dueMidnight = istMidnight(dueOn);
    expect(autopayStep({ dueOn, today: '2028-03-01', atMs: dueMidnight, mandateActiveOn: '2028-01-01', notifiedAtMs: noticeAt }))
      .toEqual({ kind: 'wait', reason: 'notice_period' });
    expect(autopayStep({ dueOn, today: '2028-03-01', atMs: noticeAt + PRE_DEBIT_NOTICE_MS, mandateActiveOn: '2028-01-01', notifiedAtMs: noticeAt }))
      .toEqual({ kind: 'debit' });
    // Notified but the due date has not come: wait.
    expect(autopayStep({ dueOn, today: '2028-02-29', atMs: noticeAt + 1000, mandateActiveOn: '2028-01-01', notifiedAtMs: noticeAt }))
      .toEqual({ kind: 'wait', reason: 'not_yet' });
  });

  it('never reaches back to a term that ended before the mandate', () => {
    expect(autopayStep({ dueOn: '2027-02-01', today: '2027-03-10', atMs: Date.parse('2027-03-10T06:00:00Z'), mandateActiveOn: '2027-03-09', notifiedAtMs: null }))
      .toEqual({ kind: 'wait', reason: 'before_mandate' });
  });

  it('reads a non-IST branch\'s days on its own calendar', () => {
    // 1 March 02:00 UTC: still 28 Feb in New York, so a 1 March due date there is only at notice.
    const at = Date.parse('2027-03-01T02:00:00Z');
    expect(autopayStep({ dueOn: '2027-03-01', today: '2027-02-28', atMs: at, mandateActiveOn: '2027-01-01', notifiedAtMs: null }).kind).toBe('notify');
  });
});

describe('checking a debit', () => {
  it('refuses with no limit, a changed amount or an amount over the limit', () => {
    expect(checkDebit({ amountMinor: 100, notifiedAmountMinor: 100, maxAmountMinor: 0 })).toEqual({ ok: false, code: 'limit_not_set' });
    expect(checkDebit({ amountMinor: 120, notifiedAmountMinor: 100, maxAmountMinor: 500 })).toEqual({ ok: false, code: 'amount_changed' });
    expect(checkDebit({ amountMinor: 600, notifiedAmountMinor: 600, maxAmountMinor: 500 })).toEqual({ ok: false, code: 'over_mandate_limit' });
    expect(checkDebit({ amountMinor: 500, notifiedAmountMinor: 500, maxAmountMinor: 500 })).toEqual({ ok: true });
  });
});
