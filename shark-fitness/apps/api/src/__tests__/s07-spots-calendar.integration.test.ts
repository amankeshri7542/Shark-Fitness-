import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, gt, inArray } from 'drizzle-orm';
import type { CalendarFeedView } from '@shark/contracts';
import { app } from '../app.js';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { DAY, now } from '../lib/time.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { TENANT, createClassSession, createMember, get, post, send, signIn, signInMember, type Session } from './support/fixtures.js';

/* ============================================================================
   S07 (builder A): spot booking and the member's calendar feed, over HTTP.
   Races for the last seat and the last named spot, the database's own guard
   on a spot, spots staff cannot take away from a booked member, and the
   feed's secret address: hashed at rest, dead after a reset, limited, never
   naming the member.

   The rooms, series and classes this file touches are put back in afterAll.
   ========================================================================= */

const KOR = 'br_kor';

let owner: Session;
let manager: Session;
let reception: Session;
let reefOwner: Session;

const licence = db
  .select()
  .from(schema.tenantModuleLicences)
  .where(and(eq(schema.tenantModuleLicences.tenantId, TENANT), eq(schema.tenantModuleLicences.module, 'classes')))
  .get()!;
const room = db.select().from(schema.rooms).where(and(eq(schema.rooms.tenantId, TENANT), eq(schema.rooms.branchId, KOR), eq(schema.rooms.name, 'Studio 2'))).get()!;
const series = db.select().from(schema.classSeries).where(and(eq(schema.classSeries.tenantId, TENANT), eq(schema.classSeries.branchId, KOR))).get()!;
const createdMembers: string[] = [];
const createdSessions: string[] = [];

beforeAll(async () => {
  owner = await signIn('owner@sharkfitness.in');
  manager = await signIn('manager@sharkfitness.in');
  reception = await signIn('reception@sharkfitness.in');
  reefOwner = await signIn('owner@reefathletic.in', 'shark1234', 'reef');
});

beforeEach(() => resetRateLimitsForTest());

afterAll(() => {
  db.update(schema.tenantModuleLicences).set({ status: licence.status }).where(eq(schema.tenantModuleLicences.id, licence.id)).run();
  db.update(schema.rooms).set({ spotLayout: room.spotLayout }).where(eq(schema.rooms.id, room.id)).run();
  db.update(schema.classSeries).set({ spotLayout: series.spotLayout }).where(eq(schema.classSeries.id, series.id)).run();
  const seriesSessions = db.select({ id: schema.classSessions.id }).from(schema.classSessions).where(eq(schema.classSessions.seriesId, series.id)).all().map((row) => row.id);
  if (seriesSessions.length > 0) {
    db.update(schema.bookings).set({ spotId: null }).where(inArray(schema.bookings.sessionId, seriesSessions)).run();
    db.update(schema.classSessions).set({ spotLayout: null }).where(inArray(schema.classSessions.id, seriesSessions)).run();
  }
  if (createdMembers.length > 0) {
    db.delete(schema.calendarFeeds).where(inArray(schema.calendarFeeds.memberId, createdMembers)).run();
    db.update(schema.members).set({ deletedAt: now() }).where(inArray(schema.members.id, createdMembers)).run();
  }
  if (createdSessions.length > 0) {
    db.update(schema.classSessions).set({ state: 'cancelled', cancelledReason: 'S07 test fixture' }).where(inArray(schema.classSessions.id, createdSessions)).run();
  }
});

async function newMember(firstName = 'Spot'): Promise<{ memberId: string; session: Session }> {
  const fixture = createMember({ branchId: KOR, withLogin: true, firstName });
  createdMembers.push(fixture.memberId);
  return { memberId: fixture.memberId, session: await signInMember(fixture) };
}

function newClass(capacity: number, startsInMs = 2 * DAY): string {
  const sessionId = createClassSession({ capacity, startsInMs });
  createdSessions.push(sessionId);
  return sessionId;
}

const book = (session: Session, sessionId: string, spotId?: string) =>
  post(session, '/v1/member/schedule/book', { sessionId, idempotencyKey: id('idem'), ...(spotId ? { spotId } : {}) });

async function refusal(response: Response) {
  const body = (await response.json()) as { error?: { code?: string; details?: Record<string, unknown> } };
  return { status: response.status, error: body.error?.code, code: body.error?.details?.code };
}

const spotOf = (bookingId: string) => db.select({ spotId: schema.bookings.spotId }).from(schema.bookings).where(eq(schema.bookings.id, bookingId)).get()!.spotId;

const grid = (rows: number, cols: number, missing: string[] = []) => ({ kind: 'grid' as const, rows, cols, missing });

/* — Spot layouts ———————————————————————————————————————————————————— */

describe('spot layouts set by staff', () => {
  it('lets a manager draw a room layout, refuses reception and another gym, and refuses too few spots', async () => {
    const path = `/v1/admin/schedule/rooms/${room.id}/spot-layout`;
    expect((await send(reception, 'PUT', path, { layout: grid(5, 5) })).status).toBe(403);
    expect((await send(reefOwner, 'PUT', path, { layout: grid(5, 5) })).status).toBe(404);
    expect((await send(manager, 'PUT', path, { layout: grid(2, 2) })).status).toBe(422);
    expect((await send(manager, 'PUT', path, { layout: { kind: 'named', names: ['Mat 1', 'mat 1'] } })).status).toBe(422);
    const ok = await send(manager, 'PUT', path, { layout: grid(3, 6) });
    expect(ok.status).toBe(200);
    const resources = (await (await get(manager, '/v1/admin/schedule/resources')).json()) as { rooms: Array<{ id: string; spotLayout: { spots: unknown[] } | null }> };
    expect(resources.rooms.find((r) => r.id === room.id)?.spotLayout?.spots).toHaveLength(18);
    expect((await send(manager, 'PUT', path, { layout: null })).status).toBe(200);
  });

  it('shows no picker for a class without a layout, and refuses a spot asked for there', async () => {
    const { session } = await newMember();
    const classId = newClass(3);
    expect(await refusal(await book(session, classId, 'A1'))).toMatchObject({ status: 422, code: 'SPOT_UNKNOWN' });
    const booked = (await (await book(session, classId)).json()) as { booking: { id: string; spotId: string | null }; session: { spots: unknown } };
    expect(booked.booking.spotId).toBeNull();
    expect(booked.session.spots).toBeNull();
  });

  it('books a named spot, refuses a taken or unknown one, and gives the first free spot when none is named', async () => {
    const classId = newClass(3);
    const layout = await send(manager, 'PUT', `/v1/admin/schedule/session/${classId}/spot-layout`, { source: 'custom', layout: { kind: 'named', names: ['Bike 1', 'Bike 2', 'Bike 3', 'Bike 4'] } });
    expect(layout.status).toBe(200);

    const a = await newMember();
    const b = await newMember();
    const c = await newMember();
    const first = (await (await book(a.session, classId, 'Bike 3')).json()) as { booking: { id: string } };
    expect(spotOf(first.booking.id)).toBe('Bike 3');
    expect(await refusal(await book(b.session, classId, 'Bike 3'))).toMatchObject({ status: 409, code: 'SPOT_TAKEN' });
    expect(await refusal(await book(b.session, classId, 'Bike 9'))).toMatchObject({ status: 422, code: 'SPOT_UNKNOWN' });
    const second = (await (await book(b.session, classId)).json()) as { booking: { id: string } };
    expect(spotOf(second.booking.id)).toBe('Bike 1');

    // The member sees which spots are taken, never by whom.
    const startsAt = db.select().from(schema.classSessions).where(eq(schema.classSessions.id, classId)).get()!.startsAt;
    const day = new Date(startsAt + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const list = (await (await get(c.session, `/v1/member/schedule?branchId=${KOR}&date=${day}`)).json()) as { items: Array<{ id: string; spots: { spots: Array<{ id: string; taken: boolean; memberId?: string }> } | null }> };
    const spots = list.items.find((item) => item.id === classId)!.spots!.spots;
    expect(spots.filter((spot) => spot.taken).map((spot) => spot.id).sort()).toEqual(['Bike 1', 'Bike 3']);
    expect(JSON.stringify(spots)).not.toContain(a.memberId);
  });

  it('refuses to take spots away from a booked member, and to raise capacity past the spots', async () => {
    const classId = newClass(2);
    expect((await send(manager, 'PUT', `/v1/admin/schedule/session/${classId}/spot-layout`, { source: 'custom', layout: grid(1, 1) })).status).toBe(422);
    expect((await send(manager, 'PUT', `/v1/admin/schedule/session/${classId}/spot-layout`, { source: 'custom', layout: grid(1, 3) })).status).toBe(200);
    const a = await newMember();
    const booked = (await (await book(a.session, classId, 'A3')).json()) as { booking: { id: string } };
    expect(spotOf(booked.booking.id)).toBe('A3');

    expect(await refusal(await send(manager, 'PUT', `/v1/admin/schedule/session/${classId}/spot-layout`, { source: 'none' }))).toMatchObject({ status: 409, code: 'SPOT_IN_USE' });
    expect(await refusal(await send(manager, 'PUT', `/v1/admin/schedule/session/${classId}/spot-layout`, { source: 'custom', layout: grid(1, 2) }))).toMatchObject({ status: 409, code: 'SPOT_IN_USE' });
    expect(await refusal(await send(manager, 'PUT', `/v1/admin/schedule/session/${classId}/spot-layout`, { source: 'room' }))).toMatchObject({ status: 422 });

    const version = db.select().from(schema.classSessions).where(eq(schema.classSessions.id, classId)).get()!.version;
    expect((await send(manager, 'PATCH', `/v1/admin/schedule/session/${classId}`, { capacity: 4, version })).status).toBe(422);
    expect((await send(manager, 'PATCH', `/v1/admin/schedule/session/${classId}`, { capacity: 3, version })).status).toBe(200);
  });

  it('gives spots to members already booked when a layout is added later', async () => {
    const classId = newClass(2);
    const a = await newMember();
    const booked = (await (await book(a.session, classId)).json()) as { booking: { id: string } };
    expect(spotOf(booked.booking.id)).toBeNull();
    const response = await send(manager, 'PUT', `/v1/admin/schedule/session/${classId}/spot-layout`, { source: 'custom', layout: grid(1, 2) });
    expect((await response.json()) as { assigned: number }).toMatchObject({ assigned: 1 });
    expect(spotOf(booked.booking.id)).toBe('A1');
    const detail = (await (await get(manager, `/v1/admin/schedule/session/${classId}`)).json()) as { session: { spots: { spots: unknown[] } }; roster: Array<{ bookingId: string; spotId: string | null }> };
    expect(detail.session.spots.spots).toHaveLength(2);
    expect(detail.roster.find((row) => row.bookingId === booked.booking.id)?.spotId).toBe('A1');
  });

  it('puts a series layout on its future classes and lists the ones it cannot', async () => {
    expect((await send(reception, 'PUT', `/v1/admin/schedule/series/${series.id}/spot-layout`, { source: 'custom', layout: grid(10, 10) })).status).toBe(403);
    const response = await send(manager, 'PUT', `/v1/admin/schedule/series/${series.id}/spot-layout`, { source: 'custom', layout: grid(10, 10) });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { applied: number; skipped: unknown[] };
    const future = db
      .select({ spotLayout: schema.classSessions.spotLayout })
      .from(schema.classSessions)
      .where(and(eq(schema.classSessions.seriesId, series.id), gt(schema.classSessions.startsAt, now())))
      .all();
    expect(body.applied + body.skipped.length).toBeGreaterThan(0);
    expect(future.filter((row) => row.spotLayout !== null).length).toBe(body.applied);
  });

  it('lets the desk book a member onto a named spot', async () => {
    const classId = newClass(2);
    await send(manager, 'PUT', `/v1/admin/schedule/session/${classId}/spot-layout`, { source: 'custom', layout: grid(1, 2) });
    const a = await newMember();
    const response = await post(manager, `/v1/admin/schedule/session/${classId}/book`, { memberId: a.memberId, idempotencyKey: id('idem'), spotId: 'A2' });
    expect(response.status).toBe(200);
    expect((await response.json()) as { booking: { spotId: string } }).toMatchObject({ booking: { spotId: 'A2' } });
  });
});

/* — Races ——————————————————————————————————————————————————————————— */

describe('races for the last seat and the last named spot', () => {
  it('gives the last seat to one of two members booking at once', async () => {
    const classId = newClass(1);
    const [a, b] = await Promise.all([newMember(), newMember()]);
    const results = await Promise.all([book(a.session, classId), book(b.session, classId)]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    const loser = results.find((r) => r.status === 409)!;
    expect(((await loser.json()) as { error: { code: string } }).error.code).toBe('CAPACITY_EXHAUSTED');
    expect(db.select().from(schema.classSessions).where(eq(schema.classSessions.id, classId)).get()!.booked).toBe(1);
  });

  it('gives the last free named spot to one of two members asking for it at once', async () => {
    const classId = newClass(2);
    await send(manager, 'PUT', `/v1/admin/schedule/session/${classId}/spot-layout`, { source: 'custom', layout: grid(1, 2) });
    const [d, e] = await Promise.all([newMember(), newMember()]);
    const both = await Promise.all([book(d.session, classId, 'A2'), book(e.session, classId, 'A2')]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = both.find((r) => r.status === 409)!;
    expect(((await loser.json()) as { error: { details: { code: string } } }).error.details.code).toBe('SPOT_TAKEN');
    expect(db.select().from(schema.bookings).where(and(eq(schema.bookings.sessionId, classId), eq(schema.bookings.spotId, 'A2'))).all()).toHaveLength(1);
    // The loser's seat was never taken: the class still has one.
    expect(db.select().from(schema.classSessions).where(eq(schema.classSessions.id, classId)).get()!.booked).toBe(1);
  });

  it('holds the line in the database: a second live booking on one spot is refused', async () => {
    const classId = newClass(2);
    await send(manager, 'PUT', `/v1/admin/schedule/session/${classId}/spot-layout`, { source: 'custom', layout: grid(1, 2) });
    const a = await newMember();
    const b = await newMember();
    const booked = (await (await book(a.session, classId, 'A1')).json()) as { booking: { id: string } };
    const row = db.select().from(schema.bookings).where(eq(schema.bookings.id, booked.booking.id)).get()!;
    expect(() =>
      db.insert(schema.bookings).values({ ...row, id: id('bkg'), memberId: b.memberId, idempotencyKey: id('idem') }).run(),
    ).toThrow(/UNIQUE|bookings_live_spot_uq/);
    // A cancelled booking frees its spot for the next person.
    expect((await send(a.session, 'DELETE', `/v1/member/schedule/booking/${booked.booking.id}`)).status).toBe(200);
    expect((await book(b.session, classId, 'A1')).status).toBe(200);
  });
});

/* — Calendar feed ———————————————————————————————————————————————————— */

describe('the member’s calendar feed', () => {
  const feed = (path: string) => app.request(path);

  it('makes a secret address that serves RFC 5545 and stores only its hash', async () => {
    const { session, memberId } = await newMember('Calendar');
    expect((await (await get(session, '/v1/member/schedule/calendar-feed')).json()) as CalendarFeedView).toMatchObject({ active: false });
    const classId = newClass(4);
    const booked = (await (await book(session, classId)).json()) as { booking: { id: string } };

    const made = (await (await post(session, '/v1/member/schedule/calendar-feed')).json()) as CalendarFeedView;
    expect(made.active).toBe(true);
    expect(made.path).toMatch(/^\/v1\/calendar\/cal_[A-Za-z0-9_-]+\.ics$/);
    const token = made.path!.split('/').pop()!.replace('.ics', '');
    const stored = db.select().from(schema.calendarFeeds).where(eq(schema.calendarFeeds.memberId, memberId)).all();
    expect(stored).toHaveLength(1);
    expect(stored[0]!.tokenHash).not.toContain(token);
    expect(JSON.stringify(stored)).not.toContain(token);

    // The view never shows the address again.
    expect((await (await get(session, '/v1/member/schedule/calendar-feed')).json()) as CalendarFeedView).not.toHaveProperty('path');

    const response = await feed(made.path!);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/calendar');
    const text = await response.text();
    expect(text.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(text).toContain(`UID:${booked.booking.id}@classes.sharkfitness`);
    expect(text).toMatch(/DTSTART:\d{8}T\d{6}Z\r\n/);
    expect(text).toMatch(/DTEND:\d{8}T\d{6}Z\r\n/);
    expect(text.split('\r\n').every((line) => Buffer.byteLength(line, 'utf8') <= 75)).toBe(true);
    expect(text).not.toContain('Calendar Member');
    expect(text).not.toContain(memberId);
    expect(db.select().from(schema.calendarFeeds).where(eq(schema.calendarFeeds.memberId, memberId)).get()!.lastUsedAt).not.toBeNull();
  });

  it('kills the old address on reset and the new one on revoke, both answering 404', async () => {
    const { session } = await newMember('Calendar');
    const first = (await (await post(session, '/v1/member/schedule/calendar-feed')).json()) as CalendarFeedView;
    const second = (await (await post(session, '/v1/member/schedule/calendar-feed')).json()) as CalendarFeedView;
    expect(first.path).not.toBe(second.path);
    expect((await feed(first.path!)).status).toBe(404);
    expect((await feed(second.path!)).status).toBe(200);
    expect((await send(session, 'DELETE', '/v1/member/schedule/calendar-feed')).status).toBe(200);
    expect((await feed(second.path!)).status).toBe(404);
    expect((await feed('/v1/calendar/cal_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.ics')).status).toBe(404);
    expect((await feed('/v1/calendar/not-a-token')).status).toBe(404);
  });

  it('leaves out cancelled bookings and other members’ classes', async () => {
    const { session } = await newMember('Calendar');
    const other = await newMember('Other');
    const mine = newClass(4);
    const cancelled = newClass(4, 3 * DAY);
    const theirs = newClass(4, 4 * DAY);
    const kept = (await (await book(session, mine)).json()) as { booking: { id: string } };
    const dropped = (await (await book(session, cancelled)).json()) as { booking: { id: string } };
    await send(session, 'DELETE', `/v1/member/schedule/booking/${dropped.booking.id}`);
    const otherBooking = (await (await book(other.session, theirs)).json()) as { booking: { id: string } };
    const made = (await (await post(session, '/v1/member/schedule/calendar-feed')).json()) as CalendarFeedView;
    const text = await (await feed(made.path!)).text();
    expect(text).toContain(kept.booking.id);
    expect(text).not.toContain(dropped.booking.id);
    expect(text).not.toContain(otherBooking.booking.id);
  });

  it('refuses staff on the member routes, answers not-licensed with classes off, and limits each address', async () => {
    expect((await get(owner, '/v1/member/schedule/calendar-feed')).status).toBe(403);
    const { session } = await newMember('Calendar');
    const made = (await (await post(session, '/v1/member/schedule/calendar-feed')).json()) as CalendarFeedView;

    db.update(schema.tenantModuleLicences).set({ status: 'suspended' }).where(eq(schema.tenantModuleLicences.id, licence.id)).run();
    try {
      expect(await refusal(await feed(made.path!))).toMatchObject({ status: 403, error: 'MODULE_NOT_LICENSED' });
      expect((await get(session, '/v1/member/schedule/calendar-feed')).status).toBe(403);
    } finally {
      db.update(schema.tenantModuleLicences).set({ status: licence.status }).where(eq(schema.tenantModuleLicences.id, licence.id)).run();
    }

    resetRateLimitsForTest();
    const statuses: number[] = [];
    for (let i = 0; i < 31; i += 1) statuses.push((await feed(made.path!)).status);
    expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
  });
});
