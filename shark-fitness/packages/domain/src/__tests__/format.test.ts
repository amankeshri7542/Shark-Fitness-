import { describe, expect, it } from 'vitest';
import {
  MINUS,
  formatBasisPoints,
  formatCalendarDate,
  formatClock,
  formatDate,
  formatDateTime,
  formatMoney,
  formatNumber,
  formatTime,
} from '../format.js';

describe('[P09-FMT] formatMoney', () => {
  it('always shows paise, with en-IN grouping', () => {
    expect(formatMoney(123_400)).toBe('₹1,234.00');
    expect(formatMoney(123_456)).toBe('₹1,234.56');
    expect(formatMoney(5)).toBe('₹0.05');
  });

  it('writes zero one way, including negative zero', () => {
    expect(formatMoney(0)).toBe('₹0.00');
    expect(formatMoney(-0)).toBe('₹0.00');
  });

  it('writes every negative with U+2212 before the symbol', () => {
    expect(formatMoney(-123_400)).toBe('−₹1,234.00');
    expect(formatMoney(-123_400).codePointAt(0)).toBe(0x2212);
    expect(formatMoney(-50)).toBe('−₹0.50');
    expect(formatMoney(-123_400)).not.toMatch(/₹-|^-/);
  });

  it('groups lakhs and crores', () => {
    expect(formatMoney(1_00_000_00)).toBe('₹1,00,000.00');
    expect(formatMoney(12_34_567_89)).toBe('₹12,34,567.89');
    expect(formatMoney(1_00_00_000_00)).toBe('₹1,00,00,000.00');
    expect(formatMoney(-12_34_56_789_00)).toBe('−₹12,34,56,789.00');
  });

  it('drops .00 only for a price tag, and only when the amount is whole', () => {
    expect(formatMoney(299_900, 'INR', { dropZeroDecimals: true })).toBe('₹2,999');
    expect(formatMoney(299_950, 'INR', { dropZeroDecimals: true })).toBe('₹2,999.50');
    expect(formatMoney(-299_900, 'INR', { dropZeroDecimals: true })).toBe('−₹2,999');
  });

  it('uses the currency’s own symbol and grouping, falling back to INR', () => {
    expect(formatMoney(123_456_700, 'USD')).toBe('$1,234,567.00');
    expect(formatMoney(-1_000, 'GBP')).toBe('−£10.00');
    expect(formatMoney(1_000, 'XYZ')).toBe('₹10.00');
  });

  it('rounds a stray fraction of a paisa instead of printing it', () => {
    expect(formatMoney(100.6)).toBe('₹1.01');
  });

  it('shows an em dash for a value that is not a number', () => {
    expect(formatMoney(Number.NaN)).toBe('—');
    expect(formatMoney(Number.POSITIVE_INFINITY)).toBe('—');
  });
});

describe('[P09-FMT] formatNumber and formatBasisPoints', () => {
  it('groups en-IN and keeps the minus sign consistent', () => {
    expect(formatNumber(1_234_567)).toBe('12,34,567');
    expect(formatNumber(-1_234_567)).toBe(`${MINUS}12,34,567`);
    expect(formatNumber(0)).toBe('0');
    expect(formatNumber(-0)).toBe('0');
    expect(formatNumber(-0.001)).toBe('0');
    expect(formatNumber(1234.567)).toBe('1,234.57');
    expect(formatNumber(1234.5, { minimumFractionDigits: 1, maximumFractionDigits: 1 })).toBe('1,234.5');
  });

  it('renders basis points as a percentage', () => {
    expect(formatBasisPoints(1250)).toBe('12.5%');
    expect(formatBasisPoints(1800, 0)).toBe('18%');
    expect(formatBasisPoints(-75)).toBe(`${MINUS}0.8%`);
    expect(formatBasisPoints(0)).toBe('0.0%');
  });
});

describe('[P09-FMT] dates in the branch timezone', () => {
  // 20:00 UTC on 25 Nov is 01:30 on 26 Nov in Bengaluru: the business date is the 26th.
  const lateUtc = '2026-11-25T20:00:00.000Z';

  it('takes the calendar date from the branch zone, not UTC or the device', () => {
    expect(formatDate(lateUtc, 'Asia/Kolkata')).toBe('26 Nov 2026');
    expect(formatDate(lateUtc, 'UTC')).toBe('25 Nov 2026');
    expect(formatDate(lateUtc, 'America/New_York')).toBe('25 Nov 2026');
  });

  it('crosses a year boundary in the zone, not in UTC', () => {
    expect(formatDate('2026-12-31T19:00:00.000Z', 'Asia/Kolkata', 'medium')).toBe('1 Jan 2027');
  });

  it('handles half-hour offsets and DST zones', () => {
    expect(formatTime(lateUtc, 'Asia/Kolkata')).toBe('01:30');
    expect(formatTime('2026-03-08T07:30:00.000Z', 'America/New_York')).toBe('03:30'); // after the spring-forward gap
    expect(formatTime('2026-03-08T06:30:00.000Z', 'America/New_York')).toBe('01:30');
  });

  it('offers the date styles the apps use', () => {
    const at = '2026-11-26T13:00:00.000Z';
    expect(formatDate(at, 'Asia/Kolkata', 'short')).toBe('26 Nov');
    expect(formatDate(at, 'Asia/Kolkata', 'weekday')).toBe('Thu, 26 Nov');
    expect(formatDate(at, 'Asia/Kolkata', 'long')).toBe('Thursday, 26 November 2026');
    expect(formatDate(at, 'Asia/Kolkata', 'month')).toBe('November 2026');
    expect(formatDate(at, 'Asia/Kolkata', 'weekdayLong')).toBe('Thursday, 26 Nov');
    expect(formatDate(at, 'Asia/Kolkata', 'dayLong')).toBe('Thursday, 26 November');
    expect(formatDate(at, 'Asia/Kolkata', 'dayOfWeek')).toBe('Thu');
    expect(formatDate(at, 'Asia/Kolkata', 'monthShort')).toBe('Nov');
  });

  it('formats times in 24h for the console and 12h for members', () => {
    const at = '2026-11-26T13:00:00.000Z';
    expect(formatTime(at, 'Asia/Kolkata')).toBe('18:30');
    expect(formatTime(at, 'Asia/Kolkata', '12h')).toBe('6:30 pm');
    expect(formatTime('2026-11-26T18:45:00.000Z', 'Asia/Kolkata', '24h')).toBe('00:15');
  });

  it('formats date and time together', () => {
    const at = '2026-11-26T13:00:00.000Z';
    expect(formatDateTime(at, 'Asia/Kolkata')).toBe('26 Nov 2026, 18:30');
    expect(formatDateTime(at, 'Asia/Kolkata', 'short')).toBe('26 Nov, 18:30');
    expect(formatDateTime(at, 'Asia/Kolkata', 'weekday', '12h')).toBe('Thu, 26 Nov, 6:30 pm');
  });

  it('accepts epoch milliseconds and Date objects, and dashes a bad value', () => {
    const ms = Date.UTC(2026, 10, 26, 13, 0);
    expect(formatDate(ms, 'Asia/Kolkata')).toBe('26 Nov 2026');
    expect(formatDate(new Date(ms), 'Asia/Kolkata')).toBe('26 Nov 2026');
    expect(formatDate('not a date', 'Asia/Kolkata')).toBe('—');
    expect(formatTime(Number.NaN, 'Asia/Kolkata')).toBe('—');
  });
});

describe('[P09-FMT] calendar dates and wall-clock strings', () => {
  it('formats a YYYY-MM-DD date as that day, with no zone shift', () => {
    expect(formatCalendarDate('2026-12-01')).toBe('1 Dec 2026');
    expect(formatCalendarDate('2026-12-01', 'weekday')).toBe('Tue, 1 Dec');
    expect(formatCalendarDate('2026-01-01T00:00:00Z', 'short')).toBe('1 Jan');
    expect(formatCalendarDate('soon')).toBe('—');
  });

  it('[S01-ADV] dashes a day that does not exist instead of rolling it into the next month', () => {
    // Most API date inputs are checked by shape only (/^\d{4}-\d{2}-\d{2}$/), so
    // "2026-02-29" can be stored; it must not be shown as a real, different day.
    expect(formatCalendarDate('2028-02-29', 'long')).toBe('Tuesday, 29 February 2028');
    expect(formatCalendarDate('2026-02-29')).toBe('—');
    expect(formatCalendarDate('2026-04-31')).toBe('—');
    expect(formatCalendarDate('2026-13-01')).toBe('—');
    expect(formatCalendarDate('2026-00-10')).toBe('—');
  });

  it('turns a branch-local HH:MM into either clock', () => {
    expect(formatClock('18:30', '12h')).toBe('6:30 pm');
    expect(formatClock('00:05', '12h')).toBe('12:05 am');
    expect(formatClock('12:00', '12h')).toBe('12:00 pm');
    expect(formatClock('7:05')).toBe('07:05');
    expect(formatClock('24:00', '12h')).toBe('12:00 am');
    expect(formatClock('later')).toBe('later');
  });
});
