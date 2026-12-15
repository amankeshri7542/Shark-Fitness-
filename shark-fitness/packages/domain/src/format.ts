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
 * Language (S08): every function takes an optional `locale`, `en-IN` (the
 * default, so callers written before S08 are unchanged) or `hi-IN`. Only those
 * two are read; anything else is `en-IN`, so a stray value never throws. With
 * ICU's data `hi-IN` keeps Latin digits (`latn`) and lakh grouping, and writes
 * month and weekday names in Devanagari (`26 नव॰ 2026`, `गुरुवार`). The rupee
 * sign, the U+2212 minus and the `am`/`pm` of a 12-hour clock are the same in
 * both. Money in another currency keeps that currency's own locale.
 */
import { CURRENCIES, type Currency } from './money.js';

/** U+2212, the typographic minus used for every negative amount and number. */
export const MINUS = '−';

const LOCALE = 'en-IN';

/** The locales the apps format in (S08). `en-IN` is the default everywhere. */
export const FORMAT_LOCALES = ['en-IN', 'hi-IN'] as const;
export type FormatLocale = (typeof FORMAT_LOCALES)[number];

/** Only a known locale is handed to Intl; anything else is the default. */
function localeOf(locale: unknown): FormatLocale {
  return (FORMAT_LOCALES as readonly unknown[]).includes(locale) ? (locale as FormatLocale) : LOCALE;
}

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
  /** `en-IN` (default) or `hi-IN`; applies to rupees. Another currency keeps its own locale. */
  locale?: FormatLocale;
}

/** ISO 4217 codes the runtime knows; `null` where Intl cannot list them, and then every three-letter code counts. */
const ISO_CURRENCIES: ReadonlySet<string> | null = typeof Intl.supportedValuesOf === 'function' ? new Set(Intl.supportedValuesOf('currency')) : null;

/**
 * The symbol, grouping and minor unit for a currency code. The code is read
 * case-insensitively (`usd` is `USD`) and only from the table's own keys, so
 * `constructor` or `__proto__` is an unknown code, not an inherited property.
 * A real currency the table has no symbol for is written as its code before
 * the amount (`EUR 10.00`), like `AED 10.00`: never as rupees. A missing code,
 * or one that names no currency at all (`XYZ`), is the default, INR.
 */
function currencyFor(currency: unknown): Currency {
  const code = typeof currency === 'string' ? currency.trim().toUpperCase() : '';
  if (Object.hasOwn(CURRENCIES, code)) return CURRENCIES[code]!;
  if (/^[A-Z]{3}$/.test(code) && (ISO_CURRENCIES?.has(code) ?? true)) return { code, symbol: `${code} `, minorPerMajor: 100, locale: LOCALE };
  return CURRENCIES.INR!;
}

/**
 * `formatMoney(123400)` → `₹1,234.00`; `formatMoney(-123400)` → `−₹1,234.00`;
 * `formatMoney(299900, 'INR', { dropZeroDecimals: true })` → `₹2,999`;
 * `formatMoney(1000, 'EUR')` → `EUR 10.00`.
 * A value that is not a finite number renders as an em dash.
 */
export function formatMoney(minor: number, currency = 'INR', options: MoneyFormatOptions = {}): string {
  if (!Number.isFinite(minor)) return '—';
  const c = currencyFor(currency);
  // Round the magnitude, not the signed value: Math.round takes halves towards
  // +∞, so rounding first would make a refund of 150.5 paise ₹1.50 while the
  // charge is ₹1.51. A refund is always the mirror of its charge.
  const magnitude = Math.round(Math.abs(minor));
  const whole = magnitude % c.minorPerMajor === 0;
  const decimals = options.dropZeroDecimals && whole ? 0 : 2;
  const locale = c.code === 'INR' ? localeOf(options.locale) : c.locale;
  const body = numberFormat(locale, decimals, decimals).format(magnitude / c.minorPerMajor);
  return `${minor < 0 && magnitude > 0 ? MINUS : ''}${c.symbol}${body}`;
}

export interface NumberFormatOptions {
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
  /** `en-IN` (default) or `hi-IN`. */
  locale?: FormatLocale;
}

/** `formatNumber(1234567)` → `12,34,567`; negatives use U+2212. */
export function formatNumber(value: number, options: NumberFormatOptions = {}): string {
  if (!Number.isFinite(value)) return '—';
  const maximum = options.maximumFractionDigits ?? 2;
  const minimum = Math.min(options.minimumFractionDigits ?? 0, maximum);
  const text = numberFormat(localeOf(options.locale), minimum, maximum).format(Math.abs(value));
  const shownAsZero = /^[0.,]+$/.test(text);
  return `${value < 0 && !shownAsZero ? MINUS : ''}${text}`;
}

/** Basis points as a percentage: `formatBasisPoints(1250)` → `12.5%`. */
export function formatBasisPoints(bp: number, fractionDigits = 1, locale?: FormatLocale): string {
  if (!Number.isFinite(bp)) return '—';
  return `${formatNumber(bp / 100, { minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits, locale })}%`;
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
function dateFormat(timeZone: string, options: Intl.DateTimeFormatOptions, locale?: FormatLocale): Intl.DateTimeFormat {
  // Intl reads `timeZone: undefined` as "the host's zone", the one answer this
  // module must never give; an empty, null or unknown zone already throws.
  if (typeof timeZone !== 'string') throw new RangeError(`A time zone is required, got ${String(timeZone)}: there is no default zone.`);
  const tag = localeOf(locale);
  const key = `${tag}|${timeZone}|${JSON.stringify(options)}`;
  let format = dateFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(tag, { ...options, timeZone });
    dateFormats.set(key, format);
  }
  return format;
}

/**
 * Midnight UTC of a calendar day, or `null` for a day that does not exist.
 * Date.UTC rolls 2026-02-29 over to 1 March (and reads years 0–99 as
 * 1900–1999), so the day is only accepted if it comes back unchanged.
 */
function utcDay(year: number, month: number, day: number): number | null {
  const ms = Date.UTC(year, month - 1, day);
  const date = new Date(ms);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? ms : null;
}

/**
 * ISO 8601 / RFC 3339: a calendar date, or a date and time with `Z` or an
 * offset. A date and time with no zone (`2026-11-26T22:00:00`) is refused:
 * `new Date()` would read it in the host's zone, so it would be a different
 * instant on a phone in Dubai and on the server. A bare date is midnight UTC,
 * as `new Date('2026-11-26')` reads it on every host.
 */
const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2}))?$/i;

function parseIsoInstant(text: string): Date | null {
  const match = ISO_INSTANT.exec(text);
  if (!match) return null;
  const [, year, month, day, hours, minutes, seconds, fraction, zone] = match;
  const midnight = utcDay(Number(year), Number(month), Number(day));
  if (midnight === null) return null;
  if (hours === undefined) return new Date(midnight);
  const [h, m, s] = [Number(hours), Number(minutes), Number(seconds ?? 0)];
  const ms = Number((fraction ?? '').padEnd(3, '0').slice(0, 3));
  // 24:00 is the end of a day (ISO 8601); no other time past 23:59:59 exists.
  if (m > 59 || s > 59 || h > 24 || (h === 24 && (m > 0 || s > 0 || /[1-9]/.test(fraction ?? '')))) return null;
  let offsetMinutes = 0;
  if (zone!.toUpperCase() !== 'Z') {
    const digits = zone!.slice(1).replace(':', '');
    const [offsetHours, offsetMins] = [Number(digits.slice(0, 2)), Number(digits.slice(2))];
    if (offsetHours > 23 || offsetMins > 59) return null;
    offsetMinutes = (zone![0] === '-' ? -1 : 1) * (offsetHours * 60 + offsetMins);
  }
  const date = new Date(midnight + ((h * 60 + m - offsetMinutes) * 60 + s) * 1000 + ms);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * A Date, epoch milliseconds or an ISO string with a zone. Anything else —
 * null (which `new Date` reads as 1 January 1970), a boolean, an object, a
 * string the host would read in its own zone — is not an instant.
 */
function toDate(value: Instant): Date | null {
  const date = value instanceof Date ? value : typeof value === 'number' ? new Date(value) : typeof value === 'string' ? parseIsoInstant(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

/** An instant's calendar date in `timeZone`. */
export function formatDate(value: Instant, timeZone: string, style: DateStyle = 'medium', locale?: FormatLocale): string {
  const date = toDate(value);
  return date ? dateFormat(timeZone, DATE_OPTIONS[style], locale).format(date) : '—';
}

/** An instant's wall-clock time in `timeZone`. */
export function formatTime(value: Instant, timeZone: string, clock: ClockStyle = '24h', locale?: FormatLocale): string {
  const date = toDate(value);
  return date ? dateFormat(timeZone, TIME_OPTIONS[clock], locale).format(date) : '—';
}

/** Date and time: `26 Nov 2026, 18:30` (`medium`) or `26 Nov, 18:30` (`short`). */
export function formatDateTime(
  value: Instant,
  timeZone: string,
  style: Extract<DateStyle, 'medium' | 'short' | 'weekday'> = 'medium',
  clock: ClockStyle = '24h',
  locale?: FormatLocale,
): string {
  const date = toDate(value);
  return date ? dateFormat(timeZone, { ...DATE_OPTIONS[style], ...TIME_OPTIONS[clock] }, locale).format(date) : '—';
}

/**
 * `YYYY-MM-DD`, or that day at midnight UTC (`2026-01-01T00:00:00.000Z`), which
 * is what a calendar date becomes once it has been through `new Date(day)` and
 * JSON. The whole string must match: `2026-12-011` is not 1 December.
 */
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]00:00(?::00(?:\.0{1,9})?)?(?:Z|[+-]00:?00))?$/i;

/**
 * A calendar date that is not an instant (`YYYY-MM-DD`). Formatted as that
 * day wherever the reader is: no zone can move a due date to the day before.
 *
 * An instant at any other time of day (`2027-01-10T20:30:00Z`) is refused
 * (`—`): which day it falls on depends on a zone this function is not given —
 * that is 11 January in India — so its UTC day is not shown as the date. Use
 * `formatDate(instant, zone)` for an instant.
 */
export function formatCalendarDate(isoDate: string, style: DateStyle = 'medium', locale?: FormatLocale): string {
  const match = typeof isoDate === 'string' ? CALENDAR_DATE.exec(isoDate) : null;
  if (!match) return '—';
  // utcDay refuses 2026-02-29 rather than rolling it into 1 March: a day that
  // does not exist is not shown as another one.
  const midnight = utcDay(Number(match[1]), Number(match[2]), Number(match[3]));
  return midnight === null ? '—' : dateFormat('UTC', DATE_OPTIONS[style], locale).format(midnight);
}

/** `H:MM` or `HH:MM`, optionally `:SS`; the whole string, nothing after it. */
const WALL_CLOCK = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/**
 * A branch-local wall-clock string (`18:30`, as schedules store it) in the
 * chosen clock style. `formatClock('18:30', '12h')` → `6:30 pm`.
 *
 * Text that does not start like a clock (`later`) is shown as it is. Text that
 * does must be a time that exists — 00:00 to 23:59, or 24:00, the end of a day
 * (ISO 8601) — or it is `—`: a time that does not exist is not shown as
 * another one (`25:00` is not 01:00, `18:60` is not a time, and `1:30 pm` is
 * not the stored 24-hour form, so it is not read as 01:30).
 */
export function formatClock(hhmm: string, clock: ClockStyle = '24h', locale?: FormatLocale): string {
  if (typeof hhmm !== 'string') return '—';
  if (!/^\d+:\d/.test(hhmm)) return hhmm;
  const match = WALL_CLOCK.exec(hhmm);
  if (!match) return '—';
  const [h, m, s] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  if (m > 59 || s > 59 || h > 24 || (h === 24 && (m > 0 || s > 0))) return '—';
  const hours = h % 24;
  const minutes = match[2]!;
  if (clock === '24h') return `${String(hours).padStart(2, '0')}:${minutes}`;
  // A locale other than the default asks Intl, reading the wall clock as that time on a UTC day.
  if (locale !== undefined && localeOf(locale) !== LOCALE) return dateFormat('UTC', TIME_OPTIONS['12h'], locale).format(Date.UTC(2000, 0, 1, hours, Number(minutes)));
  const suffix = hours < 12 ? 'am' : 'pm';
  return `${hours % 12 === 0 ? 12 : hours % 12}:${minutes} ${suffix}`;
}
