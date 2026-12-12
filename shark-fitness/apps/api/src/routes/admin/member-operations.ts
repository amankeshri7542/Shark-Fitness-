import { Hono } from 'hono';
import { CommitRoster, CorrectMemberIdentity, CorrectMemberProfile, RosterInput } from '@shark/contracts';
import { ctxOf, rateLimit } from '../../middleware/index.js';
import { streamedBodyLimit } from '../../middleware/body-limit.js';
import { validate } from '../../middleware/validate.js';
import { correctIdentity, correctProfile } from '../../services/member-operations.js';
import { commitRoster, previewRoster } from '../../services/roster-import.js';

export const memberOperationsRoutes = new Hono();
// A roster import is the largest JSON body (~300 KB). Over it is a 413, however the body is
// read (middleware/body-limit.ts): Hono's own bodyLimit error reached errorHandler as a 500.
memberOperationsRoutes.use('*', streamedBodyLimit({ maxSize: 300_000, message: 'That import is too large. Split the roster into smaller files and import each one.' }));
memberOperationsRoutes.patch('/:memberId/profile', validate('json', CorrectMemberProfile), (c) => c.json(correctProfile(ctxOf(c), c.req.param('memberId'), c.req.valid('json'))));
memberOperationsRoutes.patch('/:memberId/identity', rateLimit(5, 60_000, { identity: 'actor', bucket: 'member-identity-correction' }), validate('json', CorrectMemberIdentity), (c) => c.json(correctIdentity(ctxOf(c), c.req.param('memberId'), c.req.valid('json'))));
memberOperationsRoutes.post('/imports/preview', rateLimit(20, 60_000, { identity: 'actor', bucket: 'roster-preview' }), validate('json', RosterInput), (c) => c.json(previewRoster(ctxOf(c), c.req.valid('json'))));
memberOperationsRoutes.post('/imports/commit', rateLimit(10, 60_000, { identity: 'actor', bucket: 'roster-commit' }), validate('json', CommitRoster), (c) => c.json(commitRoster(ctxOf(c), c.req.valid('json'), c.req.header('idempotency-key'))));
