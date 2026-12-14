import { Hono } from 'hono';
import { rateLimit } from '../middleware/index.js';
import { renderCalendarFeed } from '../services/calendar-feed.js';

/**
 * The member's class calendar feed (S07), for calendar apps. No session: the
 * secret in the address is the credential (services/calendar-feed.ts). Each
 * address is limited per caller address before anything is looked up.
 */
export const calendarFeedRoutes = new Hono();

calendarFeedRoutes.use('*', rateLimit(30, 60_000, { identity: 'ip', bucket: 'calendar-feed' }));

calendarFeedRoutes.get('/:token', (c) => {
  const body = renderCalendarFeed(c.req.param('token'));
  return c.body(body, 200, {
    'content-type': 'text/calendar; charset=utf-8',
    'content-disposition': 'inline; filename="classes.ics"',
    'cache-control': 'private, max-age=300',
    'x-robots-tag': 'noindex, nofollow',
    'referrer-policy': 'no-referrer',
  });
});
