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
