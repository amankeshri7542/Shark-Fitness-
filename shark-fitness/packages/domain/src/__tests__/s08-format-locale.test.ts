import { describe, expect, it } from 'vitest';
import {
  FORMAT_LOCALES,
  formatBasisPoints,
  formatCalendarDate,
  formatClock,
  formatDate,
  formatDateTime,
  formatMoney,
  formatNumber,
  formatTime,
  type FormatLocale,
} from '../format.js';

/**
 * S08: the same values in English (India) and Hindi (India). Nothing here is
 * assumed about Hindi: the expected text is read from Intl itself (an
 * independent oracle; tests may use Intl, the apps may not), and the facts the
 * member app relies on are asserted outright: Latin digits, lakh grouping, the
 * rupee sign, U+2212 for a negative, Devanagari month names.
 */

const ZONE = 'Asia/Kolkata';
const AT = Date.UTC(2026, 10, 26, 13, 0); // 26 Nov 2026, 18:30 in Kolkata (a Thursday)
const DEVANAGARI_DIGIT = /[०-९]/;
const DEVANAGARI = /[ऀ-ॿ]/;

describe('[S08-FMT] locale parameter', () => {
  it('defaults to en-IN, so callers written before S08 are unchanged', () => {
    expect(formatMoney(123_400)).toBe(formatMoney(123_400, 'INR', { locale: 'en-IN' }));
    expect(formatNumber(1_234_567)).toBe(formatNumber(1_234_567, { locale: 'en-IN' }));
    expect(formatDate(AT, ZONE)).toBe(formatDate(AT, ZONE, 'medium', 'en-IN'));
    expect(formatDate(AT, ZONE)).toBe('26 Nov 2026');
    expect(formatClock('18:30', '12h')).toBe('6:30 pm');
  });

  it('hi-IN keeps Latin digits and lakh grouping (verified against Intl, not assumed)', () => {
    expect(new Intl.NumberFormat('hi-IN').resolvedOptions().numberingSystem).toBe('latn');
    expect(formatNumber(1_234_567, { locale: 'hi-IN' })).toBe('12,34,567');
    expect(formatNumber(1_234_567.5, { locale: 'hi-IN', minimumFractionDigits: 2 })).toBe('12,34,567.50');
    expect(formatNumber(-42, { locale: 'hi-IN' })).toBe('−42');
    expect(formatBasisPoints(1250, 1, 'hi-IN')).toBe('12.5%');
    for (const text of [formatNumber(9_876_543, { locale: 'hi-IN' }), formatMoney(98_765_432, 'INR', { locale: 'hi-IN' }), formatDate(AT, ZONE, 'long', 'hi-IN')]) {
      expect(text).not.toMatch(DEVANAGARI_DIGIT);
    }
  });

  it.each(FORMAT_LOCALES.map((locale) => [locale]))('rupees in %s match Intl’s own INR currency format', (locale: FormatLocale) => {
    for (const minor of [0, 5, 123_400, 12_345_678, 1_000_000_000]) {
      const oracle = new Intl.NumberFormat(locale, { style: 'currency', currency: 'INR' }).format(minor / 100);
      expect(formatMoney(minor, 'INR', { locale })).toBe(oracle);
    }
    expect(formatMoney(-123_400, 'INR', { locale })).toBe('−₹1,234.00');
    expect(formatMoney(299_900, 'INR', { locale, dropZeroDecimals: true })).toBe('₹2,999');
  });

  it('another currency keeps its own locale whatever the member’s language', () => {
    expect(formatMoney(123_456_789, 'USD', { locale: 'hi-IN' })).toBe(formatMoney(123_456_789, 'USD'));
    expect(formatMoney(123_456_789, 'USD', { locale: 'hi-IN' })).toBe('$1,234,567.89');
  });

  it('hi-IN writes month and weekday names in Devanagari, the same as Intl', () => {
    const styles = ['medium', 'short', 'weekday', 'weekdayLong', 'dayLong', 'long', 'month', 'dayOfWeek', 'monthShort'] as const;
    for (const style of styles) {
      const text = formatDate(AT, ZONE, style, 'hi-IN');
      expect(text).toMatch(DEVANAGARI);
      expect(text).not.toBe(formatDate(AT, ZONE, style, 'en-IN'));
    }
    const oracle = new Intl.DateTimeFormat('hi-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: ZONE }).format(AT);
    expect(formatDate(AT, ZONE, 'dayLong', 'hi-IN')).toBe(oracle);
    expect(formatCalendarDate('2026-11-26', 'medium', 'hi-IN')).toBe(new Intl.DateTimeFormat('hi-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(Date.UTC(2026, 10, 26)));
  });

  it('times read the same digits in both languages', () => {
    for (const locale of FORMAT_LOCALES) {
      expect(formatTime(AT, ZONE, '24h', locale)).toBe('18:30');
      expect(formatTime(AT, ZONE, '12h', locale)).toBe(new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: ZONE }).format(AT));
      expect(formatClock('18:30', '24h', locale)).toBe('18:30');
      expect(formatClock('18:30', '12h', locale)).toBe(formatTime(AT, ZONE, '12h', locale));
      expect(formatClock('00:05', '12h', locale)).toMatch(/^12:05/);
    }
    expect(formatDateTime(AT, ZONE, 'short', '12h', 'hi-IN')).toMatch(DEVANAGARI);
  });

  it('a wall clock that does not exist is still refused in Hindi', () => {
    expect(formatClock('25:00', '12h', 'hi-IN')).toBe('—');
    expect(formatClock('later', '12h', 'hi-IN')).toBe('later');
  });

  it('an unknown locale is the default, never a throw', () => {
    const bad = 'xx-YY' as FormatLocale;
    expect(formatMoney(123_400, 'INR', { locale: bad })).toBe('₹1,234.00');
    expect(formatDate(AT, ZONE, 'medium', bad)).toBe('26 Nov 2026');
    expect(formatClock('18:30', '12h', bad)).toBe('6:30 pm');
    expect(formatDate(AT, ZONE, 'medium', '__proto__' as FormatLocale)).toBe('26 Nov 2026');
  });
});
