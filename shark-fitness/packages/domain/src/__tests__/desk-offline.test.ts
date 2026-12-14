import { describe, expect, it } from 'vitest';
import {
  CAPTURE_CLOCK_SKEW_MS,
  DESK_OFFLINE_DEFAULTS,
  KIOSK_DEFAULTS,
  checkCaptureTime,
  deskOfflineSettingsOf,
  kioskSettingsOf,
  offlineDeskVerdict,
} from '../desk-offline.js';

const IST = 'Asia/Kolkata';
/** 14 Dec 2026, 10:00 IST. */
const NOW = Date.parse('2026-12-14T04:30:00Z');
const HOUR = 3_600_000;

describe('offline desk settings', () => {
  it('defaults to the safest behaviour when the owner has chosen nothing', () => {
    expect(deskOfflineSettingsOf({})).toEqual({ admitOnCachedPass: false, maxCaptureAgeHours: null });
    expect(deskOfflineSettingsOf(null)).toEqual(DESK_OFFLINE_DEFAULTS);
    expect(kioskSettingsOf(undefined)).toEqual({ selfSearch: false, showRefusalReason: false });
    expect(kioskSettingsOf({ kiosk: 'yes' })).toEqual(KIOSK_DEFAULTS);
  });

  it('reads the owner’s choices and ignores anything malformed', () => {
    expect(deskOfflineSettingsOf({ deskOffline: { admitOnCachedPass: true, maxCaptureAgeHours: 24 } })).toEqual({
      admitOnCachedPass: true,
      maxCaptureAgeHours: 24,
    });
    // Truthy is not true, and an hour limit outside 1–72 falls back to "today only".
    expect(deskOfflineSettingsOf({ deskOffline: { admitOnCachedPass: 'true', maxCaptureAgeHours: 0 } })).toEqual(DESK_OFFLINE_DEFAULTS);
    expect(deskOfflineSettingsOf({ deskOffline: { maxCaptureAgeHours: 73 } }).maxCaptureAgeHours).toBeNull();
    expect(deskOfflineSettingsOf({ deskOffline: { maxCaptureAgeHours: 1.5 } }).maxCaptureAgeHours).toBeNull();
    expect(kioskSettingsOf({ kiosk: { selfSearch: true, showRefusalReason: 1 } })).toEqual({ selfSearch: true, showRefusalReason: false });
  });
});

describe('checkCaptureTime', () => {
  const today = (capturedAtMs: number, maxCaptureAgeHours: number | null = null) =>
    checkCaptureTime({ capturedAtMs, nowMs: NOW, timeZone: IST, maxCaptureAgeHours });

  it('accepts an attempt from earlier on the branch’s own day', () => {
    expect(today(NOW - 9 * HOUR)).toEqual({ ok: true });
    expect(today(NOW)).toEqual({ ok: true });
  });

  it('refuses yesterday by the branch clock, even an hour ago across midnight', () => {
    // 00:30 IST on the 14th; 23:45 IST on the 13th is 45 minutes earlier.
    const justAfterMidnight = Date.parse('2026-12-13T19:00:00Z');
    expect(checkCaptureTime({ capturedAtMs: justAfterMidnight - 45 * 60_000, nowMs: justAfterMidnight, timeZone: IST, maxCaptureAgeHours: null })).toEqual({
      ok: false,
      reason: 'capture_too_old',
    });
    // The same instants are one UTC day: the branch's zone decides, not UTC.
    expect(checkCaptureTime({ capturedAtMs: justAfterMidnight - 45 * 60_000, nowMs: justAfterMidnight, timeZone: 'UTC', maxCaptureAgeHours: null })).toEqual({ ok: true });
  });

  it('refuses a capture time in the future beyond the clock-skew allowance', () => {
    expect(today(NOW + CAPTURE_CLOCK_SKEW_MS)).toEqual({ ok: true });
    expect(today(NOW + CAPTURE_CLOCK_SKEW_MS + 1)).toEqual({ ok: false, reason: 'capture_in_future' });
    expect(today(Number.NaN)).toEqual({ ok: false, reason: 'capture_too_old' });
  });

  it('uses the owner’s hour limit instead of the day when one is set', () => {
    expect(today(NOW - 30 * HOUR, 48)).toEqual({ ok: true });
    expect(today(NOW - 48 * HOUR, 48)).toEqual({ ok: true });
    expect(today(NOW - 48 * HOUR - 1, 48)).toEqual({ ok: false, reason: 'capture_too_old' });
    expect(today(NOW - 2 * HOUR, 1)).toEqual({ ok: false, reason: 'capture_too_old' });
  });
});

describe('offlineDeskVerdict', () => {
  it('never claims admission offline unless the owner turned it on', () => {
    for (const state of ['active', 'grace', 'expired', null] as const) {
      expect(offlineDeskVerdict({ settings: { admitOnCachedPass: false }, cachedPassState: state })).toBe('unchecked');
    }
  });

  it('with the owner’s setting on, admits only a saved active or grace pass', () => {
    const on = { admitOnCachedPass: true };
    expect(offlineDeskVerdict({ settings: on, cachedPassState: 'active' })).toBe('admitted_offline');
    expect(offlineDeskVerdict({ settings: on, cachedPassState: 'grace' })).toBe('admitted_offline');
    for (const state of ['frozen', 'expired', 'suspended', 'cancelled', 'pending', 'none', null] as const) {
      expect(offlineDeskVerdict({ settings: on, cachedPassState: state })).toBe('unchecked');
    }
  });
});
