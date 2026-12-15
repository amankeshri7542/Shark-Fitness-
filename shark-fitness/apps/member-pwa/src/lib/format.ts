import * as domain from '@shark/domain/format';
import type { ClockStyle, DateStyle, FormatLocale, Instant, MoneyFormatOptions, NumberFormatOptions } from '@shark/domain/format';
import { LOCALES } from '@shark/i18n';
import { useLocale } from './i18n';

/**
 * `@shark/domain/format` in the member's language (S08).
 *
 * The same functions with the same arguments, each formatted in the app's
 * current language (`en-IN` or `hi-IN`), read at call time like `t` in
 * lib/i18n.ts. A screen re-renders when the language changes (it reads `useT`),
 * so what it formats follows. Screens import from here, never from the domain
 * module directly, so no figure is left in English on a Hindi screen.
 */

export { MINUS } from '@shark/domain/format';
export type { ClockStyle, DateStyle, Instant };

/** The Intl locale of the app's current language. */
export function formatLocale(): FormatLocale {
  return LOCALES[useLocale.getState().locale].intl;
}

export const formatMoney = (minor: number, currency = 'INR', options: MoneyFormatOptions = {}): string =>
  domain.formatMoney(minor, currency, { locale: formatLocale(), ...options });

export const formatNumber = (value: number, options: NumberFormatOptions = {}): string =>
  domain.formatNumber(value, { locale: formatLocale(), ...options });

export const formatBasisPoints = (bp: number, fractionDigits = 1): string => domain.formatBasisPoints(bp, fractionDigits, formatLocale());

export const formatDate = (value: Instant, timeZone: string, style: DateStyle = 'medium'): string =>
  domain.formatDate(value, timeZone, style, formatLocale());

export const formatTime = (value: Instant, timeZone: string, clock: ClockStyle = '24h'): string =>
  domain.formatTime(value, timeZone, clock, formatLocale());

export const formatDateTime = (
  value: Instant,
  timeZone: string,
  style: Extract<DateStyle, 'medium' | 'short' | 'weekday'> = 'medium',
  clock: ClockStyle = '24h',
): string => domain.formatDateTime(value, timeZone, style, clock, formatLocale());

export const formatCalendarDate = (isoDate: string, style: DateStyle = 'medium'): string => domain.formatCalendarDate(isoDate, style, formatLocale());

export const formatClock = (hhmm: string, clock: ClockStyle = '24h'): string => domain.formatClock(hhmm, clock, formatLocale());
