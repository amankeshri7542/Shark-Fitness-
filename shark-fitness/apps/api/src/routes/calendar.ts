import { Hono } from 'hono';
import { rateLimit } from '../middleware/index.js';
import { SCHEDULE_FEED_PREFIX, renderCalendarFeed, renderScheduleFeed } from '../services/calendar-feed.js';

/**
 * The member's class calendar feed (S07), and the staff schedule and branch
 * timetable feeds (S09, `scf_` addresses), for calendar apps. No session: the
 * secret in the address is the credential (services/calendar-feed.ts). Each
 * address is limited per caller address before anything is looked up.
 */
export const calendarFeedRoutes = new Hono();

calendarFeedRoutes.use('*', rateLimit(30, 60_000, { identity: 'ip', bucket: 'calendar-feed' }));

calendarFeedRoutes.get('/:token', (c) => {
  const raw = c.req.param('token');
  const { body, filename } = raw.startsWith(SCHEDULE_FEED_PREFIX) ? renderScheduleFeed(raw) : { body: renderCalendarFeed(raw), filename: 'classes.ics' };
  return c.body(body, 200, {
    'content-type': 'text/calendar; charset=utf-8',
    'content-disposition': `inline; filename="${filename}"`,
    'cache-control': 'private, max-age=300',
    'x-robots-tag': 'noindex, nofollow',
    'referrer-policy': 'no-referrer',
  });
});
