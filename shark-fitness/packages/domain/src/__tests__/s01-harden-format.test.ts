import { afterEach, describe, expect, it } from 'vitest';
import { MINUS, formatCalendarDate, formatClock, formatDate, formatDateTime, formatMoney, formatNumber, formatTime } from '../format.js';
import { evaluateEligibility, type EligibilityInput } from '../booking.js';

/**
 * S01 hardening (QA): the one formatting module under odd input.
 * "[S01-QA-BUG]" tests FAIL on the S01 branch (reported findings); "[S01-QA-HELD]" tests pass.
 */

const IST = 'Asia/Kolkata';
const NY = 'America/New_York';

/** Run-time values TypeScript would refuse: what an API field or a cast can still deliver. */
const loose = <T>(value: unknown): T => value as T;

const attempt = (run: () => string): string => {
  try {
    return run();
  } catch (error) {
    return `threw ${(error as Error).name}`;
  }
};

/* -------------------------------------------------------------------------- */
/* Findings: these fail on the S01 branch                                      */
/* -------------------------------------------------------------------------- */

describe('[S01-QA-BUG] formatMoney and the currency code', () => {
  // format.ts:56 `CURRENCIES[currency] ?? CURRENCIES.INR` reads through the prototype chain.
  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'])('does not print "undefinedNaN" for the currency %s', (currency) => {
    const shown = formatMoney(-123_456, currency);
    expect(shown).not.toContain('undefined'); // actual: "−undefinedNaN"
    expect(shown).not.toContain('NaN');
    expect(shown).toMatch(/1,234\.56/);
  });

  // The settings contract accepts any three characters as a currency (packages/contracts/src/schemas/
  // settings.ts:78 `z.string().trim().length(3)`), so "usd" and "EUR" can be a tenant's currency.
  // Both are printed as rupees: the receipt states the wrong currency.
  it('does not print a dollar amount as rupees because the code is lower case', () => {
    expect(formatMoney(1_000, 'USD')).toBe('$10.00');
    expect(formatMoney(1_000, 'usd')).toBe('$10.00'); // actual: "₹10.00"
  });

  it('does not put the rupee sign on an amount in a currency it has no symbol for', () => {
    expect(formatMoney(1_000, 'EUR')).not.toContain('₹'); // actual: "₹10.00"
  });
});

describe('[S01-QA-BUG] formatMoney rounds a negative fraction of a paisa the other way', () => {
  // format.ts:57 `Math.abs(Math.round(minor))`: Math.round rounds halves towards +∞, so the refund of
  // an amount is not the mirror of the charge. `Math.round(Math.abs(minor))` is symmetric.
  it.each([0.5, 1.5, 2.5, 99.5, 150.5])('a refund of %s paise is the mirror of the charge', (minor) => {
    const charge = formatMoney(minor);
    const refund = formatMoney(-minor);
    expect(refund).toBe(`${MINUS}${charge}`); // e.g. charge "₹1.51", refund actual "−₹1.50"; 0.5 → "₹0.01" vs "₹0.00"
  });
});

describe('[S01-QA-BUG] a missing instant is not 1 January 1970', () => {
  // format.ts:135-138 `new Date(null)` is the epoch. formatMoney(null) and formatNumber(null) give "—".
  it('dashes null like every other missing value', () => {
    expect(formatMoney(loose<number>(null))).toBe('—');
    expect(formatNumber(loose<number>(null))).toBe('—');
    expect(formatDate(loose<number>(null), IST)).toBe('—'); // actual: "1 Jan 1970"
    expect(formatTime(loose<number>(null), IST)).toBe('—'); // actual: "05:30"
    expect(formatDateTime(loose<number>(null), IST)).toBe('—'); // actual: "1 Jan 1970, 05:30"
  });

  it('dashes a boolean', () => {
    expect(formatDate(loose<number>(false), IST)).toBe('—'); // actual: "1 Jan 1970"
  });
});

describe('[S01-QA-BUG] no default zone', () => {
  // format.ts header: "There is no default zone on purpose: the device's zone is the wrong answer".
  // An invalid or empty zone throws; an undefined one silently formats in the host's zone
  // (Intl treats timeZone: undefined as "use the default").
  it('does not format in the host zone when the zone is undefined', () => {
    const instant = '2026-11-25T20:00:00.000Z';
    expect(attempt(() => formatDateTime(instant, ''))).toBe('threw RangeError');
    const shown = attempt(() => formatDateTime(instant, loose<string>(undefined)));
    expect(['—', 'threw RangeError']).toContain(shown); // actual: a date in whatever zone the process runs in
  });
});

describe('[S01-QA-BUG] a date-time string without a zone', () => {
  const original = process.env.TZ;
  afterEach(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  // `new Date('2026-11-26T22:00:00')` is read in the host's zone, so the same string is a different
  // instant on a phone in Dubai and on the server. The module's promise is that the host zone never matters.
  it('reads the same wherever the process runs (or is refused)', () => {
    process.env.TZ = 'America/New_York';
    const inNewYork = formatDateTime('2026-11-26T22:00:00', IST);
    process.env.TZ = 'Asia/Tokyo';
    const inTokyo = formatDateTime('2026-11-26T22:00:00', IST);
    expect(inNewYork).toBe(inTokyo); // actual: "27 Nov 2026, 08:30" vs "26 Nov 2026, 18:30"
  });
});

describe('[S01-QA-BUG] formatCalendarDate given an instant', () => {
  // format.ts:168 matches only the first ten characters, so an ISO instant is printed as its UTC day.
  // apps/member-pwa/src/screens/progress/PhotosSection.tsx:133 passes `deleteAfter`, which the API
  // sends as an instant (apps/api/src/services/progress-photos.ts:80), so a member in India who
  // withdraws photo consent between 00:00 and 05:30 is told the day before the real deletion day.
  it('does not print the UTC day of an instant as if it were the calendar date', () => {
    const deleteAfter = new Date(Date.UTC(2027, 0, 10, 20, 30)).toISOString(); // 11 Jan 2027, 02:00 in India
    expect(formatDate(deleteAfter, IST)).toBe('11 Jan 2027');
    expect(formatCalendarDate(deleteAfter)).not.toBe('10 Jan 2027'); // actual: "10 Jan 2027"
  });

  it('refuses a date with trailing digits instead of reading its first ten characters', () => {
    expect(formatCalendarDate('2026-12-011')).toBe('—'); // actual: "1 Dec 2026"
    expect(formatCalendarDate('2026-12-0199')).toBe('—'); // actual: "1 Dec 2026"
  });
});

describe('[S01-QA-BUG] formatClock shows a time that does not exist as another one', () => {
  // formatCalendarDate dashes 2026-02-29 ("a day that does not exist is not shown as another one");
  // formatClock (format.ts:181-189) wraps the hour and passes the minutes through.
  it.each([
    ['25:00', '24h', '01:00'],
    ['99:99', '24h', '03:99'],
    ['18:75', '12h', '6:75 pm'],
    ['18:60', '24h', '18:60'],
  ] as const)('%s (%s) is not shown as %s', (input, clock, wrong) => {
    expect(formatClock(input, clock)).not.toBe(wrong);
  });

  it('does not turn "1:30 pm" into "1:30 am"', () => {
    expect(formatClock('1:30 pm', '12h')).not.toBe('1:30 am'); // actual: "1:30 am"
  });
});

describe('[S01-QA-BUG] one formatting module: booking sentences', () => {
  // packages/domain/src/booking.ts:205-221 formats with toLocaleString('en-GB'), not format.ts, and the
  // "one formatting module" lint rule does not cover packages/. The same instant therefore reads
  // "Sun 13 Sept, 00:15" in a booking sentence and "Sun, 13 Sept, 00:15" everywhere else.
  const base: EligibilityInput = {
    now: new Date('2026-09-10T06:00:00.000Z'),
    startsAt: new Date('2026-09-14T01:30:00.000Z'),
    bookingOpensAt: new Date('2026-09-12T18:45:00.000Z'), // Sunday 13 September, 00:15 in India
    cancelDeadlineAt: null,
    capacity: 20,
    booked: 0,
    sessionCancelled: false,
    membershipEntitled: true,
    membershipReason: null,
    branchPermitted: true,
    creditsRequired: 0,
    creditsHeld: 0,
    dropInPriceMinor: null,
    lateCancelFeeMinor: 0,
    alreadyBooked: false,
    onWaitlist: false,
    conflictsWithSessionId: null,
    waitlistEnabled: true,
    timeZone: IST,
  };

  it('writes "Booking opens …" the way formatDateTime writes that instant', () => {
    const { reason } = evaluateEligibility(base);
    expect(reason).toBe(`Booking opens ${formatDateTime(base.bookingOpensAt!, IST, 'weekday')}.`);
    // actual: "Booking opens Sun 13 Sept, 00:15." vs "Booking opens Sun, 13 Sept, 00:15."
  });
});

/* -------------------------------------------------------------------------- */
/* Attacked and held                                                           */
/* -------------------------------------------------------------------------- */

describe('[S01-QA-HELD] formatMoney', () => {
  it('writes zero, minus zero and amounts that round to zero without a sign', () => {
    for (const minor of [0, -0, 0.4, -0.4, 0.005, -0.005, Number.MIN_VALUE, -Number.MIN_VALUE]) expect(formatMoney(minor), String(minor)).toBe('₹0.00');
    expect(formatMoney(-0, 'INR', { dropZeroDecimals: true })).toBe('₹0');
  });

  it('groups lakh and crore amounts and keeps the paise', () => {
    expect(formatMoney(1_00_00_000_00)).toBe('₹1,00,00,000.00'); // 1 crore
    expect(formatMoney(1_00_00_000_01)).toBe('₹1,00,00,000.01');
    expect(formatMoney(-99_99_99_999_99)).toBe(`${MINUS}₹99,99,99,999.99`);
    expect(formatMoney(123_456_789_012)).toBe('₹1,23,45,67,890.12');
  });

  it('is exact to the paisa for every amount up to ₹10 lakh crore (checked against integer arithmetic)', () => {
    const reference = (minor: number): string => {
      const rupees = Math.trunc(minor / 100);
      const paise = String(minor - rupees * 100).padStart(2, '0');
      const digits = String(rupees);
      const head = digits.length > 3 ? `${digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},` : '';
      return `₹${head}${digits.slice(-3)}.${paise}`;
    };
    let seed = 20261212;
    const random = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const wrong: string[] = [];
    for (let i = 0; i < 20_000; i += 1) {
      const minor = Math.floor(random() * 10 ** (1 + Math.floor(random() * 15)));
      if (formatMoney(minor) !== reference(minor)) wrong.push(`${minor}: ${formatMoney(minor)} ≠ ${reference(minor)}`);
    }
    expect(wrong.slice(0, 5)).toEqual([]);
  });

  it('never writes a negative with an ASCII hyphen, in any supported currency', () => {
    for (const currency of ['INR', 'USD', 'GBP', 'AED']) {
      const shown = formatMoney(-1_234_567, currency);
      expect(shown.startsWith(MINUS), currency).toBe(true);
      expect(shown, currency).not.toContain('-');
    }
  });

  it('dashes everything that is not a finite number', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null, undefined, '100', '', true, [], {}, 10n]) {
      expect(formatMoney(loose<number>(value)), String(value)).toBe('—');
      expect(formatNumber(loose<number>(value)), String(value)).toBe('—');
    }
  });
});

describe('[S01-QA-HELD] instants in a zone', () => {
  it('turns the day at IST midnight (18:30 UTC), not before', () => {
    expect(formatDateTime('2026-11-25T18:29:59.999Z', IST)).toBe('25 Nov 2026, 23:59');
    expect(formatDateTime('2026-11-25T18:30:00.000Z', IST)).toBe('26 Nov 2026, 00:00');
    expect(formatDateTime('2026-11-25T18:30:00.000Z', IST, 'medium', '12h')).toBe('26 Nov 2026, 12:00 am');
    expect(formatTime('2026-11-25T06:30:00.000Z', IST, '12h')).toBe('12:00 pm');
  });

  it('crosses month end, year end and 29 February in the zone', () => {
    expect(formatDate('2026-01-31T18:30:00.000Z', IST)).toBe('1 Feb 2026');
    expect(formatDate('2026-12-31T18:30:00.000Z', IST)).toBe('1 Jan 2027');
    expect(formatDate('2028-02-28T18:30:00.000Z', IST)).toBe('29 Feb 2028');
    expect(formatDate('2026-02-28T18:30:00.000Z', IST)).toBe('1 Mar 2026');
  });

  it('follows New York through both 2026 clock changes', () => {
    expect(formatDateTime('2026-03-08T06:59:59Z', NY)).toBe('8 Mar 2026, 01:59');
    expect(formatDateTime('2026-03-08T07:00:00Z', NY)).toBe('8 Mar 2026, 03:00'); // 02:00–02:59 does not exist
    expect(formatDateTime('2026-11-01T05:30:00Z', NY)).toBe('1 Nov 2026, 01:30'); // first 01:30 (EDT)
    expect(formatDateTime('2026-11-01T06:30:00Z', NY)).toBe('1 Nov 2026, 01:30'); // second 01:30 (EST)
    expect(formatDate('2026-03-08T04:59:59Z', NY)).toBe('7 Mar 2026');
    expect(formatDate('2026-11-01T04:00:00Z', NY)).toBe('1 Nov 2026');
  });

  it('dashes an unparseable or out-of-range instant and throws for a zone that does not exist', () => {
    for (const value of [undefined, '', 'soon', '26/11/2026', Number.NaN, 8.64e15 + 1, [], {}]) expect(formatDate(loose<number>(value), IST), String(value)).toBe('—');
    expect(() => formatDate(0, 'Mars/Phobos')).toThrow(RangeError);
    expect(() => formatDate(0, 'UTC+5:30')).toThrow(RangeError);
  });

  it('gives the same 12-hour and 24-hour text as formatClock for every minute of a day', () => {
    const midnight = Date.UTC(2026, 10, 25, 18, 30); // 26 Nov 00:00 IST
    const different: string[] = [];
    for (let minute = 0; minute < 1_440; minute += 1) {
      const hhmm = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
      const instant = midnight + minute * 60_000;
      if (formatTime(instant, IST, '12h') !== formatClock(hhmm, '12h') || formatTime(instant, IST, '24h') !== formatClock(hhmm, '24h')) different.push(hhmm);
    }
    expect(different).toEqual([]);
  });
});

describe('[S01-QA-HELD] calendar dates', () => {
  const original = process.env.TZ;
  afterEach(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  it('knows which years have a 29 February', () => {
    expect(formatCalendarDate('2028-02-29')).toBe('29 Feb 2028');
    expect(formatCalendarDate('2000-02-29')).toBe('29 Feb 2000');
    expect(formatCalendarDate('2026-02-29')).toBe('—');
    expect(formatCalendarDate('1900-02-29')).toBe('—');
    expect(formatCalendarDate('2100-02-29')).toBe('—');
  });

  it('dashes anything that is not YYYY-MM-DD', () => {
    for (const value of ['2026-1-1', '26-12-01', ' 2026-12-01', '2026/12/01', '20261201', '२०२६-१२-०१', '2026-12-32', '2026-00-10', '0026-11-26', '-2026-12-01', null, undefined, 20261201]) {
      expect(formatCalendarDate(loose<string>(value)), String(value)).toBe('—');
    }
  });

  it('is the same day whatever zone the process runs in', () => {
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/New_York', 'Asia/Kolkata']) {
      process.env.TZ = zone;
      expect(formatCalendarDate('2026-12-01', 'long'), zone).toBe('Tuesday, 1 December 2026');
      expect(formatCalendarDate('2026-03-08', 'weekday'), zone).toBe('Sun, 8 Mar');
    }
  });
});
