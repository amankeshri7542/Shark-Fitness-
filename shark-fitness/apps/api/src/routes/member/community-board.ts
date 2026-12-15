import { Hono } from 'hono';
import { z } from 'zod';
import { LEADERBOARD_METRICS } from '@shark/domain';
import { PollVoteInput } from '@shark/contracts/community';
import { ctxOf, rateLimit } from '../../middleware/index.js';
import { validate } from '../../middleware/validate.js';
import {
  highFive,
  leaderboard,
  markAnnouncementRead,
  memberAnnouncements,
  memberPolls,
  prBoard,
  votePoll,
} from '../../services/member-community.js';

/**
 * The member's gym board (S08): announcements with read tracking, polls, the
 * opt-in leaderboards and the PR board. A thin adapter over
 * services/member-community.ts.
 *
 * Mounted at `/v1/member/engagement`, beside the Pack routes, so the
 * `engagement` licence covers it by prefix (MEMBER_MOUNT_MODULES).
 */
export const memberCommunityBoardRoutes = new Hono();
const writeLimit = rateLimit(60, 60_000, { identity: 'actor', bucket: 'member-community-board' });
const Scope = z.enum(['branch', 'gym']).default('branch');

memberCommunityBoardRoutes.get('/announcements', (c) => c.json(memberAnnouncements(ctxOf(c))));

memberCommunityBoardRoutes.post(
  '/announcements/:postId/read',
  writeLimit,
  validate('param', z.object({ postId: z.string().min(1).max(64) })),
  (c) => c.json(markAnnouncementRead(ctxOf(c), c.req.valid('param').postId)),
);

memberCommunityBoardRoutes.get('/polls', (c) => c.json(memberPolls(ctxOf(c))));

memberCommunityBoardRoutes.post(
  '/polls/:pollId/vote',
  writeLimit,
  validate('param', z.object({ pollId: z.string().min(1).max(64) })),
  validate('json', PollVoteInput),
  (c) => c.json(votePoll(ctxOf(c), c.req.valid('param').pollId, c.req.valid('json').optionId)),
);

memberCommunityBoardRoutes.get(
  '/leaderboards',
  validate('query', z.object({ metric: z.enum(LEADERBOARD_METRICS).default('visits'), scope: Scope })),
  (c) => {
    const { metric, scope } = c.req.valid('query');
    return c.json(leaderboard(ctxOf(c), metric, scope));
  },
);

memberCommunityBoardRoutes.get(
  '/pr-board',
  validate('query', z.object({ scope: Scope, exerciseId: z.string().min(1).max(64).optional() })),
  (c) => {
    const { scope, exerciseId } = c.req.valid('query');
    return c.json(prBoard(ctxOf(c), scope, exerciseId ?? null));
  },
);

const RecordParam = validate('param', z.object({ recordId: z.string().min(1).max(64) }));

memberCommunityBoardRoutes.post('/pr-board/:recordId/high-five', writeLimit, RecordParam, (c) =>
  c.json(highFive(ctxOf(c), c.req.valid('param').recordId, true)),
);

memberCommunityBoardRoutes.delete('/pr-board/:recordId/high-five', writeLimit, RecordParam, (c) =>
  c.json(highFive(ctxOf(c), c.req.valid('param').recordId, false)),
);
