/**
 * The one place money, numbers and dates become text (P09, PRD 02 §11.5).
 *
 * The API's `*Label` fields, the console, the member app and the website all
 * format through these functions, so an amount or a date reads the same on
 * every surface. Lint forbids `toLocale*String` and `new Intl.*Format` in the
 * apps (eslint.config.js, "one formatting module"), which keeps it that way.
 *
 * Rules:
 * - Money is integer minor units in, text out. Two decimals always (an invoice
 *   and a receipt must agree to the paisa), unless the caller is showing a
 *   catalogue price tag and asks for `dropZeroDecimals`.
 * - A negative is written one way everywhere: U+2212 MINUS SIGN before the
 *   symbol, `−₹1,234.00`. Never `₹-1,234` or `-₹1,234`.
 * - Grouping follows the currency's locale; for INR that is lakh/crore
 *   (`₹1,23,45,678.00`).
 * - Every instant is formatted in an explicit IANA zone — the branch's, for
 *   business dates. There is no default zone on purpose: the device's zone is
 *   the wrong answer for a gym in Bengaluru viewed from a laptop in Dubai.
 * - A calendar date that is not an instant (`2026-11-26`: a due date, a
 *   birthday) is formatted as that day, with no zone arithmetic at all.
 *
 * English only (Decision 17); every string comes from `Intl` with the `en-IN`
 * locale, so adding a language later means passing a locale, not rewriting.
 */
import { CURRENCIES } from './money.js';

/** U+2212, the typographic minus used for every negative amount and number. */
export const MINUS = '−';

const LOCALE = 'en-IN';

const numberFormats = new Map<string, Intl.NumberFormat>();
function numberFormat(locale: string, minimumFractionDigits: number, maximumFractionDigits: number): Intl.NumberFormat {
  const key = `${locale}|${minimumFractionDigits}|${maximumFractionDigits}`;
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, { minimumFractionDigits, maximumFractionDigits });
    numberFormats.set(key, format);
  }
  return format;
}

export interface MoneyFormatOptions {
  /** A price tag (`₹2,999` on a plan card) drops `.00`; amounts never do. */
  dropZeroDecimals?: boolean;
}

/**
 * `formatMoney(123400)` → `₹1,234.00`; `formatMoney(-123400)` → `−₹1,234.00`;
 * `formatMoney(299900, 'INR', { dropZeroDecimals: true })` → `₹2,999`.
 * A value that is not a finite number renders as an em dash.
 */
export function formatMoney(minor: number, currency = 'INR', options: MoneyFormatOptions = {}): string {
  if (!Number.isFinite(minor)) return '—';
  const c = CURRENCIES[currency] ?? CURRENCIES.INR!;
  const magnitude = Math.abs(Math.round(minor));
  const whole = magnitude % c.minorPerMajor === 0;
  const decimals = options.dropZeroDecimals && whole ? 0 : 2;
  const body = numberFormat(c.locale, decimals, decimals).format(magnitude / c.minorPerMajor);
  return `${minor < 0 && magnitude > 0 ? MINUS : ''}${c.symbol}${body}`;
}

export interface NumberFormatOptions {
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
}

/** `formatNumber(1234567)` → `12,34,567`; negatives use U+2212. */
export function formatNumber(value: number, options: NumberFormatOptions = {}): string {
  if (!Number.isFinite(value)) return '—';
  const maximum = options.maximumFractionDigits ?? 2;
  const minimum = Math.min(options.minimumFractionDigits ?? 0, maximum);
  const text = numberFormat(LOCALE, minimum, maximum).format(Math.abs(value));
  const shownAsZero = /^[0.,]+$/.test(text);
  return `${value < 0 && !shownAsZero ? MINUS : ''}${text}`;
}

/** Basis points as a percentage: `formatBasisPoints(1250)` → `12.5%`. */
export function formatBasisPoints(bp: number, fractionDigits = 1): string {
  if (!Number.isFinite(bp)) return '—';
  return `${formatNumber(bp / 100, { minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits })}%`;
}

/* ------------------------------------------------------------------------ */
/* Dates and times                                                           */
/* ------------------------------------------------------------------------ */

export type Instant = Date | number | string;

/**
 * - `medium`      26 Nov 2026
 * - `short`       26 Nov
 * - `weekday`     Thu, 26 Nov
 * - `weekdayLong` Thursday, 26 Nov
 * - `dayLong`     Thursday, 26 November
 * - `long`        Thursday, 26 November 2026
 * - `month`       November 2026
 * - `dayOfWeek`   Thu (a calendar strip's column head)
 * - `monthShort`  Nov
 */
export type DateStyle = 'medium' | 'short' | 'weekday' | 'weekdayLong' | 'dayLong' | 'long' | 'month' | 'dayOfWeek' | 'monthShort';

/** `24h` → 18:30 (console, schedules); `12h` → 6:30 pm (member app, website). */
export type ClockStyle = '24h' | '12h';

const DATE_OPTIONS: Record<DateStyle, Intl.DateTimeFormatOptions> = {
  medium: { day: 'numeric', month: 'short', year: 'numeric' },
  short: { day: 'numeric', month: 'short' },
  weekday: { weekday: 'short', day: 'numeric', month: 'short' },
  weekdayLong: { weekday: 'long', day: 'numeric', month: 'short' },
  dayLong: { weekday: 'long', day: 'numeric', month: 'long' },
  long: { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' },
  month: { month: 'long', year: 'numeric' },
  dayOfWeek: { weekday: 'short' },
  monthShort: { month: 'short' },
};

const TIME_OPTIONS: Record<ClockStyle, Intl.DateTimeFormatOptions> = {
  '24h': { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  '12h': { hour: 'numeric', minute: '2-digit', hour12: true },
};

const dateFormats = new Map<string, Intl.DateTimeFormat>();
function dateFormat(timeZone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${timeZone}|${JSON.stringify(options)}`;
  let format = dateFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(LOCALE, { ...options, timeZone });
    dateFormats.set(key, format);
  }
  return format;
}

function toDate(value: Instant): Date | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** An instant's calendar date in `timeZone`. */
export function formatDate(value: Instant, timeZone: string, style: DateStyle = 'medium'): string {
  const date = toDate(value);
  return date ? dateFormat(timeZone, DATE_OPTIONS[style]).format(date) : '—';
}

/** An instant's wall-clock time in `timeZone`. */
export function formatTime(value: Instant, timeZone: string, clock: ClockStyle = '24h'): string {
  const date = toDate(value);
  return date ? dateFormat(timeZone, TIME_OPTIONS[clock]).format(date) : '—';
}

/** Date and time: `26 Nov 2026, 18:30` (`medium`) or `26 Nov, 18:30` (`short`). */
export function formatDateTime(
  value: Instant,
  timeZone: string,
  style: Extract<DateStyle, 'medium' | 'short' | 'weekday'> = 'medium',
  clock: ClockStyle = '24h',
): string {
  const date = toDate(value);
  return date ? dateFormat(timeZone, { ...DATE_OPTIONS[style], ...TIME_OPTIONS[clock] }).format(date) : '—';
}

/**
 * A calendar date that is not an instant (`YYYY-MM-DD`). Formatted as that
 * day wherever the reader is: no zone can move a due date to the day before.
 */
export function formatCalendarDate(isoDate: string, style: DateStyle = 'medium'): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!match) return '—';
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  // Date.UTC rolls 2026-02-29 over to 1 March: a day that does not exist is not shown as another one.
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '—';
  return dateFormat('UTC', DATE_OPTIONS[style]).format(date);
}

/**
 * A branch-local wall-clock string (`18:30`, as schedules store it) in the
 * chosen clock style. `formatClock('18:30', '12h')` → `6:30 pm`.
 */
export function formatClock(hhmm: string, clock: ClockStyle = '24h'): string {
  const match = /^(\d{1,2}):(\d{2})/.exec(hhmm);
  if (!match) return hhmm;
  const hours = Number(match[1]) % 24;
  const minutes = match[2]!;
  if (clock === '24h') return `${String(hours).padStart(2, '0')}:${minutes}`;
  const suffix = hours < 12 ? 'am' : 'pm';
  return `${hours % 12 === 0 ? 12 : hours % 12}:${minutes} ${suffix}`;
}
