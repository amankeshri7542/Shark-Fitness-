/**
 * iCalendar (RFC 5545) for a member's class bookings (S07). Pure: the API
 * gathers the bookings and serves the text.
 *
 * The three rules a calendar app is strict about:
 * - TEXT values escape backslash, semicolon and comma, and a line break is
 *   written as `\n` (§3.3.11);
 * - a content line is at most 75 octets, folded with CRLF and one space, and
 *   a fold never splits a UTF-8 character (§3.1);
 * - times are UTC in the basic format with a trailing `Z` (§3.3.5, form #2),
 *   so no time zone definition is needed.
 */

export interface IcsEvent {
  /** Globally unique and stable for the same booking, so an update replaces the event. */
  uid: string;
  start: Date;
  end: Date;
  summary: string;
  location?: string | null;
  description?: string | null;
}

export interface IcsCalendar {
  prodId: string;
  name: string;
  /** DTSTAMP for every event: when this feed was generated. */
  generatedAt: Date;
  events: IcsEvent[];
}

const CRLF = '\r\n';
const MAX_OCTETS = 75;

/** §3.3.11 TEXT escaping. */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** §3.3.5 DATE-TIME in UTC: 19980119T070000Z. */
export function icsDateTime(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

const encoder = new TextEncoder();

/**
 * §3.1 folding: no line longer than 75 octets; each continuation starts with
 * a single space, which counts toward its own line's 75.
 */
export function foldIcsLine(line: string): string {
  if (encoder.encode(line).length <= MAX_OCTETS) return line;
  const parts: string[] = [];
  let current = '';
  let currentOctets = 0;
  let limit = MAX_OCTETS;
  for (const char of line) {
    const octets = encoder.encode(char).length;
    if (currentOctets + octets > limit) {
      parts.push(current);
      current = '';
      currentOctets = 0;
      limit = MAX_OCTETS - 1; // the leading space of a continuation line
    }
    current += char;
    currentOctets += octets;
  }
  parts.push(current);
  return parts.join(`${CRLF} `);
}

function property(name: string, value: string): string {
  return foldIcsLine(`${name}:${value}`);
}

export function buildIcsCalendar(calendar: IcsCalendar): string {
  const stamp = icsDateTime(calendar.generatedAt);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    property('PRODID', escapeIcsText(calendar.prodId)),
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    property('X-WR-CALNAME', escapeIcsText(calendar.name)),
  ];
  for (const event of calendar.events) {
    lines.push(
      'BEGIN:VEVENT',
      property('UID', escapeIcsText(event.uid)),
      `DTSTAMP:${stamp}`,
      `DTSTART:${icsDateTime(event.start)}`,
      `DTEND:${icsDateTime(event.end)}`,
      property('SUMMARY', escapeIcsText(event.summary)),
    );
    if (event.location) lines.push(property('LOCATION', escapeIcsText(event.location)));
    if (event.description) lines.push(property('DESCRIPTION', escapeIcsText(event.description)));
    lines.push('STATUS:CONFIRMED', 'TRANSP:OPAQUE', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join(CRLF) + CRLF;
}
