import { and, asc, eq, gte, inArray, isNull, lte, ne } from 'drizzle-orm';
import type { CalendarFeedView } from '@shark/contracts';
import { buildIcsCalendar } from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { asSystem, bindRequestTenant } from '../db/tenant-scope.js';
import { audit } from '../lib/audit.js';
import type { RequestContext } from '../lib/context.js';
import { hashToken } from '../lib/crypto.js';
import { notFound } from '../lib/errors.js';
import { id, token } from '../lib/ids.js';
import { DAY, HOUR, now } from '../lib/time.js';
import { assertLicensed } from './licences.js';

/**
 * The member's class calendar feed (S07): a secret address a calendar app
 * subscribes to, answered as `text/calendar` (RFC 5545) with one event per
 * booked class.
 *
 * - The address carries a random token; only its SHA-256 is stored, so a
 *   database copy does not open anyone's calendar. The token is shown once,
 *   in the answer that made it.
 * - Resetting makes a new token and revokes the old one in the same
 *   transaction; a revoked or unknown token answers 404, the same for both.
 * - The feed says what the member already sees in the app: class name, times,
 *   room and branch. No member name, no other member, no money.
 * - The token names its gym, so the lookup by hash runs above the tenant
 *   scope (`asSystem`, allow-listed in eslint.config.js) and the request is
 *   then bound to that gym like any other.
 */

export const CALENDAR_FEED_PATH = '/v1/calendar';
/** Staff and branch feeds (S09, services/schedule-feeds.ts) share the address space under their own prefix. */
export const SCHEDULE_FEED_PREFIX = 'scf_';
const PAST_DAYS = 30;
const AHEAD_DAYS = 60;
const MAX_EVENTS = 200;
/** A calendar app polls; recording every poll would be a write per poll. */
const LAST_USED_RESOLUTION_MS = HOUR;

function liveFeed(tenantId: string, memberId: string) {
  return db
    .select()
    .from(schema.calendarFeeds)
    .where(and(eq(schema.calendarFeeds.tenantId, tenantId), eq(schema.calendarFeeds.memberId, memberId), isNull(schema.calendarFeeds.revokedAt)))
    .get();
}

function view(feed: typeof schema.calendarFeeds.$inferSelect | undefined, path?: string): CalendarFeedView {
  return {
    active: Boolean(feed),
    createdAt: feed ? new Date(feed.createdAt).toISOString() : null,
    lastUsedAt: feed?.lastUsedAt ? new Date(feed.lastUsedAt).toISOString() : null,
    ...(path ? { path } : {}),
  };
}

export function calendarFeedView(ctx: RequestContext): CalendarFeedView {
  return view(liveFeed(ctx.tenantId, ctx.memberId!));
}

/** Makes the member's feed address, revoking any earlier one. */
export function resetCalendarFeed(ctx: RequestContext): CalendarFeedView {
  const memberId = ctx.memberId!;
  const raw = `cal_${token(32)}`;
  const atMs = now();
  const feedId = id('cfd');
  const feed = transact(() => {
    const previous = liveFeed(ctx.tenantId, memberId);
    if (previous) {
      db.update(schema.calendarFeeds).set({ revokedAt: atMs }).where(eq(schema.calendarFeeds.id, previous.id)).run();
    }
    db.insert(schema.calendarFeeds)
      .values({ id: feedId, tenantId: ctx.tenantId, memberId, tokenHash: hashToken(raw), createdAt: atMs, revokedAt: null, lastUsedAt: null })
      .run();
    audit(ctx, {
      action: previous ? 'calendar_feed.reset' : 'calendar_feed.created',
      entityType: 'calendar_feed',
      entityId: feedId,
      before: previous ? { feedId: previous.id } : null,
      after: { feedId },
    });
    return db.select().from(schema.calendarFeeds).where(eq(schema.calendarFeeds.id, feedId)).get()!;
  });
  return view(feed, `${CALENDAR_FEED_PATH}/${raw}.ics`);
}

export function revokeCalendarFeed(ctx: RequestContext): CalendarFeedView {
  const feed = liveFeed(ctx.tenantId, ctx.memberId!);
  if (feed) {
    transact(() => {
      db.update(schema.calendarFeeds).set({ revokedAt: now() }).where(eq(schema.calendarFeeds.id, feed.id)).run();
      audit(ctx, { action: 'calendar_feed.revoked', entityType: 'calendar_feed', entityId: feed.id, before: { active: true }, after: { active: false } });
    });
  }
  return view(undefined);
}

/** The feed itself, for whoever holds the address. Throws NOT_FOUND for an unknown or revoked token. */
export function renderCalendarFeed(rawToken: string): string {
  const raw = rawToken.endsWith('.ics') ? rawToken.slice(0, -4) : rawToken;
  if (!/^cal_[A-Za-z0-9_-]{20,80}$/.test(raw)) throw notFound('That calendar');
  const hash = hashToken(raw);
  const feed = asSystem('calendar feed: find the feed by its token hash', () =>
    db
      .select({ id: schema.calendarFeeds.id, tenantId: schema.calendarFeeds.tenantId, memberId: schema.calendarFeeds.memberId, revokedAt: schema.calendarFeeds.revokedAt, lastUsedAt: schema.calendarFeeds.lastUsedAt })
      .from(schema.calendarFeeds)
      .where(eq(schema.calendarFeeds.tokenHash, hash))
      .get(),
  );
  if (!feed || feed.revokedAt !== null) throw notFound('That calendar');
  bindRequestTenant(feed.tenantId);
  assertLicensed(feed.tenantId, 'classes');

  const tenant = db.select({ name: schema.tenants.displayName }).from(schema.tenants).where(eq(schema.tenants.id, feed.tenantId)).get();
  const member = db.select({ id: schema.members.id }).from(schema.members).where(and(eq(schema.members.id, feed.memberId), eq(schema.members.tenantId, feed.tenantId))).get();
  if (!tenant || !member) throw notFound('That calendar');

  const atMs = now();
  const rows = db
    .select({
      bookingId: schema.bookings.id,
      startsAt: schema.classSessions.startsAt,
      endsAt: schema.classSessions.endsAt,
      className: schema.classTypes.name,
      roomName: schema.rooms.name,
      branchName: schema.branches.name,
    })
    .from(schema.bookings)
    .innerJoin(schema.classSessions, eq(schema.classSessions.id, schema.bookings.sessionId))
    .innerJoin(schema.classTypes, eq(schema.classTypes.id, schema.classSessions.classTypeId))
    .innerJoin(schema.branches, eq(schema.branches.id, schema.classSessions.branchId))
    .leftJoin(schema.rooms, eq(schema.rooms.id, schema.classSessions.roomId))
    .where(
      and(
        eq(schema.bookings.tenantId, feed.tenantId),
        eq(schema.bookings.memberId, feed.memberId),
        inArray(schema.bookings.state, ['confirmed', 'attended']),
        ne(schema.classSessions.state, 'cancelled'),
        gte(schema.classSessions.startsAt, atMs - PAST_DAYS * DAY),
        lte(schema.classSessions.startsAt, atMs + AHEAD_DAYS * DAY),
      ),
    )
    .orderBy(asc(schema.classSessions.startsAt))
    .limit(MAX_EVENTS)
    .all();

  if (feed.lastUsedAt === null || atMs - feed.lastUsedAt >= LAST_USED_RESOLUTION_MS) {
    db.update(schema.calendarFeeds).set({ lastUsedAt: atMs }).where(eq(schema.calendarFeeds.id, feed.id)).run();
  }

  return buildIcsCalendar({
    prodId: '-//Shark Fitness//Class bookings//EN',
    name: `${tenant.name} classes`,
    generatedAt: new Date(atMs),
    events: rows.map((row) => ({
      uid: `${row.bookingId}@classes.sharkfitness`,
      start: new Date(row.startsAt),
      end: new Date(row.endsAt),
      summary: row.className,
      location: row.roomName ? `${row.roomName}, ${row.branchName}` : row.branchName,
    })),
  });
}

/* ============================================================================
   Staff schedule and branch timetable feeds (S09). Managed in
   services/schedule-feeds.ts; answered here, where the token lookup may run
   above the tenant scope.

   - A staff feed: classes the person teaches, their PT sessions (as "PT
     session", no member named) and their shifts, 30 days back and 60 ahead.
     It stops answering when the person is no longer active staff.
   - A branch timetable: the branch's classes, a week back and 60 days ahead,
     class name, times, room and branch only. Cancelled classes drop out.
   ========================================================================= */

const STAFF_PAST_DAYS = 30;
const TIMETABLE_PAST_DAYS = 7;
const SCHEDULE_MAX_EVENTS = 400;

export function renderScheduleFeed(rawToken: string): { body: string; filename: string } {
  const raw = rawToken.endsWith('.ics') ? rawToken.slice(0, -4) : rawToken;
  if (!new RegExp(`^${SCHEDULE_FEED_PREFIX}[A-Za-z0-9_-]{20,80}$`).test(raw)) throw notFound('That calendar');
  const hash = hashToken(raw);
  const feed = asSystem('schedule feed: find the feed by its token hash', () =>
    db
      .select({ id: schema.scheduleFeeds.id, tenantId: schema.scheduleFeeds.tenantId, kind: schema.scheduleFeeds.kind, staffId: schema.scheduleFeeds.staffId, branchId: schema.scheduleFeeds.branchId, revokedAt: schema.scheduleFeeds.revokedAt, lastUsedAt: schema.scheduleFeeds.lastUsedAt })
      .from(schema.scheduleFeeds)
      .where(eq(schema.scheduleFeeds.tokenHash, hash))
      .get(),
  );
  if (!feed || feed.revokedAt !== null) throw notFound('That calendar');
  bindRequestTenant(feed.tenantId);
  assertLicensed(feed.tenantId, 'classes');
  const tenant = db.select({ name: schema.tenants.displayName }).from(schema.tenants).where(eq(schema.tenants.id, feed.tenantId)).get();
  if (!tenant) throw notFound('That calendar');
  const atMs = now();
  const events: Array<{ uid: string; start: Date; end: Date; summary: string; location: string }> = [];
  let name: string;
  let filename: string;

  if (feed.kind === 'staff' && feed.staffId) {
    const staff = db.select({ id: schema.staff.id, employmentStatus: schema.staff.employmentStatus }).from(schema.staff).where(and(eq(schema.staff.tenantId, feed.tenantId), eq(schema.staff.id, feed.staffId))).get();
    if (!staff || staff.employmentStatus !== 'active') throw notFound('That calendar');
    const from = atMs - STAFF_PAST_DAYS * DAY;
    const to = atMs + AHEAD_DAYS * DAY;
    const classes = db
      .select({ id: schema.classSessions.id, startsAt: schema.classSessions.startsAt, endsAt: schema.classSessions.endsAt, className: schema.classTypes.name, roomName: schema.rooms.name, branchName: schema.branches.name })
      .from(schema.classSessions)
      .innerJoin(schema.classTypes, eq(schema.classTypes.id, schema.classSessions.classTypeId))
      .innerJoin(schema.branches, eq(schema.branches.id, schema.classSessions.branchId))
      .leftJoin(schema.rooms, eq(schema.rooms.id, schema.classSessions.roomId))
      .where(and(eq(schema.classSessions.tenantId, feed.tenantId), eq(schema.classSessions.trainerId, feed.staffId), ne(schema.classSessions.state, 'cancelled'), gte(schema.classSessions.startsAt, from), lte(schema.classSessions.startsAt, to)))
      .orderBy(asc(schema.classSessions.startsAt))
      .limit(SCHEDULE_MAX_EVENTS)
      .all();
    for (const row of classes) events.push({ uid: `${row.id}@classes.sharkfitness`, start: new Date(row.startsAt), end: new Date(row.endsAt), summary: row.className, location: row.roomName ? `${row.roomName}, ${row.branchName}` : row.branchName });
    const sessions = db
      .select({ id: schema.appointments.id, startsAt: schema.appointments.startsAt, endsAt: schema.appointments.endsAt, branchName: schema.branches.name })
      .from(schema.appointments)
      .innerJoin(schema.branches, eq(schema.branches.id, schema.appointments.branchId))
      .where(and(eq(schema.appointments.tenantId, feed.tenantId), eq(schema.appointments.trainerId, feed.staffId), ne(schema.appointments.state, 'cancelled'), gte(schema.appointments.startsAt, from), lte(schema.appointments.startsAt, to)))
      .orderBy(asc(schema.appointments.startsAt))
      .limit(SCHEDULE_MAX_EVENTS)
      .all();
    for (const row of sessions) events.push({ uid: `${row.id}@pt.sharkfitness`, start: new Date(row.startsAt), end: new Date(row.endsAt), summary: 'PT session', location: row.branchName });
    const shifts = db
      .select({ id: schema.shifts.id, startsAt: schema.shifts.startsAt, endsAt: schema.shifts.endsAt, role: schema.shifts.role, branchName: schema.branches.name })
      .from(schema.shifts)
      .innerJoin(schema.branches, eq(schema.branches.id, schema.shifts.branchId))
      .where(and(eq(schema.shifts.tenantId, feed.tenantId), eq(schema.shifts.staffId, feed.staffId), ne(schema.shifts.state, 'cancelled'), gte(schema.shifts.startsAt, from), lte(schema.shifts.startsAt, to)))
      .orderBy(asc(schema.shifts.startsAt))
      .limit(SCHEDULE_MAX_EVENTS)
      .all();
    for (const row of shifts) events.push({ uid: `${row.id}@shifts.sharkfitness`, start: new Date(row.startsAt), end: new Date(row.endsAt), summary: `Shift: ${row.role}`, location: row.branchName });
    name = `${tenant.name} schedule`;
    filename = 'schedule.ics';
  } else if (feed.kind === 'branch' && feed.branchId) {
    const branch = db.select({ id: schema.branches.id, name: schema.branches.name }).from(schema.branches).where(and(eq(schema.branches.tenantId, feed.tenantId), eq(schema.branches.id, feed.branchId))).get();
    if (!branch) throw notFound('That calendar');
    const classes = db
      .select({ id: schema.classSessions.id, startsAt: schema.classSessions.startsAt, endsAt: schema.classSessions.endsAt, className: schema.classTypes.name, roomName: schema.rooms.name })
      .from(schema.classSessions)
      .innerJoin(schema.classTypes, eq(schema.classTypes.id, schema.classSessions.classTypeId))
      .leftJoin(schema.rooms, eq(schema.rooms.id, schema.classSessions.roomId))
      .where(and(eq(schema.classSessions.tenantId, feed.tenantId), eq(schema.classSessions.branchId, branch.id), ne(schema.classSessions.state, 'cancelled'), gte(schema.classSessions.startsAt, atMs - TIMETABLE_PAST_DAYS * DAY), lte(schema.classSessions.startsAt, atMs + AHEAD_DAYS * DAY)))
      .orderBy(asc(schema.classSessions.startsAt))
      .limit(SCHEDULE_MAX_EVENTS)
      .all();
    for (const row of classes) events.push({ uid: `${row.id}@timetable.sharkfitness`, start: new Date(row.startsAt), end: new Date(row.endsAt), summary: row.className, location: row.roomName ? `${row.roomName}, ${branch.name}` : branch.name });
    name = `${tenant.name} ${branch.name} timetable`;
    filename = 'timetable.ics';
  } else {
    throw notFound('That calendar');
  }

  if (feed.lastUsedAt === null || atMs - feed.lastUsedAt >= LAST_USED_RESOLUTION_MS) {
    db.update(schema.scheduleFeeds).set({ lastUsedAt: atMs }).where(eq(schema.scheduleFeeds.id, feed.id)).run();
  }
  events.sort((a, b) => a.start.getTime() - b.start.getTime());
  return {
    body: buildIcsCalendar({ prodId: '-//Shark Fitness//Schedule//EN', name, generatedAt: new Date(atMs), events: events.slice(0, SCHEDULE_MAX_EVENTS) }),
    filename,
  };
}
