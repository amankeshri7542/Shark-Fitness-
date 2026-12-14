import { describe, expect, it } from 'vitest';
import { buildIcsCalendar, escapeIcsText, foldIcsLine, icsDateTime } from '../ics.js';

/** RFC 5545 examples, and the shapes a calendar app will choke on if they slip. */
describe('iCalendar text (RFC 5545)', () => {
  it('writes DATE-TIME in UTC as in §3.3.5 ("19980119T070000Z")', () => {
    expect(icsDateTime(new Date(Date.UTC(1998, 0, 19, 7, 0, 0)))).toBe('19980119T070000Z');
    // A branch's local 18:30 in Kolkata is 13:00 UTC: the feed never speaks in local time.
    expect(icsDateTime(new Date('2026-12-15T18:30:00+05:30'))).toBe('20261215T130000Z');
  });

  it('escapes TEXT as in §3.3.11', () => {
    expect(escapeIcsText('Project XYZ Final Review\nConference Room - 3B\nCome Prepared.')).toBe(
      'Project XYZ Final Review\\nConference Room - 3B\\nCome Prepared.',
    );
    expect(escapeIcsText('Studio 1, Koramangala; upstairs \\ left')).toBe('Studio 1\\, Koramangala\\; upstairs \\\\ left');
    expect(escapeIcsText('a\r\nb\rc')).toBe('a\\nb\\nc');
  });

  it('folds long lines at 75 octets with a leading space, as in §3.1, and unfolds back to the original', () => {
    const line = `DESCRIPTION:${'This is a long description that exists on a long line. '.repeat(3)}`;
    const folded = foldIcsLine(line);
    const lines = folded.split('\r\n');
    expect(lines.length).toBeGreaterThan(1);
    for (const [index, part] of lines.entries()) {
      expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75);
      if (index > 0) expect(part.startsWith(' ')).toBe(true);
    }
    expect(folded.replace(/\r\n /g, '')).toBe(line);
    expect(foldIcsLine('SUMMARY:Short')).toBe('SUMMARY:Short');
  });

  it('never splits a multi-octet character across a fold', () => {
    const line = `SUMMARY:${'योग '.repeat(30)}`;
    const folded = foldIcsLine(line);
    for (const part of folded.split('\r\n')) {
      expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75);
      expect(part).not.toContain('�');
    }
    expect(folded.replace(/\r\n /g, '')).toBe(line);
  });
});

describe('a class calendar', () => {
  const calendar = buildIcsCalendar({
    prodId: '-//Shark Fitness//Class bookings//EN',
    name: 'Shark Fitness classes',
    generatedAt: new Date(Date.UTC(2026, 11, 14, 9, 0, 0)),
    events: [
      {
        uid: 'bkg_1@classes.sharkfitness',
        start: new Date(Date.UTC(2026, 11, 15, 13, 0, 0)),
        end: new Date(Date.UTC(2026, 11, 15, 13, 45, 0)),
        summary: 'Power Yoga, beginners',
        location: 'Studio 1, Koramangala',
      },
    ],
  });

  it('is one VCALENDAR with CRLF line ends and the required properties', () => {
    expect(calendar.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:')).toBe(true);
    expect(calendar.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(calendar.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  it('writes one VEVENT per booking with UID, DTSTAMP, DTSTART, DTEND, SUMMARY and LOCATION', () => {
    const event = calendar.slice(calendar.indexOf('BEGIN:VEVENT'), calendar.indexOf('END:VEVENT'));
    expect(event).toContain('UID:bkg_1@classes.sharkfitness\r\n');
    expect(event).toContain('DTSTAMP:20261214T090000Z\r\n');
    expect(event).toContain('DTSTART:20261215T130000Z\r\n');
    expect(event).toContain('DTEND:20261215T134500Z\r\n');
    expect(event).toContain('SUMMARY:Power Yoga\\, beginners\r\n');
    expect(event).toContain('LOCATION:Studio 1\\, Koramangala\r\n');
    expect(calendar.match(/BEGIN:VEVENT/g)).toHaveLength(1);
  });

  it('is a valid empty calendar when nothing is booked', () => {
    const empty = buildIcsCalendar({ prodId: 'x', name: 'y', generatedAt: new Date(0), events: [] });
    expect(empty).toContain('BEGIN:VCALENDAR');
    expect(empty).not.toContain('VEVENT');
  });
});
