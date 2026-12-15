import { Hono } from 'hono';
import { z } from 'zod';
import { AnnouncementInput, PollInput } from '@shark/contracts/community';
import { ctxOf, rateLimit } from '../../middleware/index.js';
import { validate } from '../../middleware/validate.js';
import { runIdempotently } from '../../lib/idempotency.js';
import { createPoll, postAnnouncement, staffAnnouncements, staffPolls, withdrawPoll } from '../../services/member-community.js';

/**
 * Gym announcements and polls from the console (S08). Every verb needs
 * `community.announce` (checked in the service); the whole gym is an audience
 * only for someone who covers every branch. Mounted at `/v1/admin/community`
 * before the moderation routes, under the `engagement` licence by prefix.
 */
export const adminCommunityBoardRoutes = new Hono();
const writeLimit = rateLimit(30, 60_000, { identity: 'actor', bucket: 'admin-community-board' });

adminCommunityBoardRoutes.get('/announcements', (c) => c.json(staffAnnouncements(ctxOf(c))));

adminCommunityBoardRoutes.post('/announcements', writeLimit, validate('json', AnnouncementInput), (c) => {
  const ctx = ctxOf(c);
  const body = c.req.valid('json');
  const response = runIdempotently(ctx, '/admin/community/announcements', c.req.header('idempotency-key'), body, () => postAnnouncement(ctx, body));
  return c.json(response, 201);
});

adminCommunityBoardRoutes.get('/polls', (c) => c.json(staffPolls(ctxOf(c))));

adminCommunityBoardRoutes.post('/polls', writeLimit, validate('json', PollInput), (c) => {
  const ctx = ctxOf(c);
  const body = c.req.valid('json');
  const response = runIdempotently(ctx, '/admin/community/polls', c.req.header('idempotency-key'), body, () => createPoll(ctx, body));
  return c.json(response, 201);
});

adminCommunityBoardRoutes.post(
  '/polls/:pollId/withdraw',
  writeLimit,
  validate('param', z.object({ pollId: z.string().min(1).max(64) })),
  validate('json', z.object({ reason: z.string().trim().min(3).max(500) }).strict()),
  (c) => c.json(withdrawPoll(ctxOf(c), c.req.valid('param').pollId, c.req.valid('json').reason)),
);
