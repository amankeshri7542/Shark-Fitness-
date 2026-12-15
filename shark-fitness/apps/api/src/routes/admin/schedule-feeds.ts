import { Hono } from 'hono';
import { ctxOf, rateLimit } from '../../middleware/index.js';
import { resetBranchFeed, resetMyScheduleFeed, revokeBranchFeed, revokeMyScheduleFeed, scheduleFeeds } from '../../services/schedule-feeds.js';

/**
 * Calendar feeds for staff (S09), mounted at `/v1/admin/schedule/feeds`
 * (licensed with classes, like the schedule). A new address is shown once,
 * in the answer that made it, and is never cached.
 */
export const scheduleFeedRoutes = new Hono();

scheduleFeedRoutes.get('/', (c) => c.json(scheduleFeeds(ctxOf(c))));

scheduleFeedRoutes.post('/mine/reset', rateLimit(10, 60_000, { identity: 'actor', bucket: 'schedule-feed-reset' }), (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json(resetMyScheduleFeed(ctxOf(c)));
});
scheduleFeedRoutes.delete('/mine', (c) => c.json(revokeMyScheduleFeed(ctxOf(c))));

scheduleFeedRoutes.post('/branches/:branchId/reset', rateLimit(10, 60_000, { identity: 'actor', bucket: 'schedule-feed-reset' }), (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json(resetBranchFeed(ctxOf(c), c.req.param('branchId')));
});
scheduleFeedRoutes.delete('/branches/:branchId', (c) => c.json(revokeBranchFeed(ctxOf(c), c.req.param('branchId'))));
