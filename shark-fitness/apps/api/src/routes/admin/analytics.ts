import { Hono } from 'hono';
import { AnalyticsExportBody, AnalyticsMemberListQuery, AnalyticsQuery, AnalyticsStaffQuery } from '@shark/contracts/analytics';
import { ctxOf, rateLimit } from '../../middleware/index.js';
import { validate } from '../../middleware/validate.js';
import {
  analyticsScopes,
  cohortAnalytics,
  duesAnalytics,
  leadsAnalytics,
  memberListAnalytics,
  membersAnalytics,
  overviewAnalytics,
  peakHoursAnalytics,
  revenueAnalytics,
  staffAnalytics,
  storeAnalytics,
  utilisationAnalytics,
} from '../../services/analytics.js';
import { exportAnalytics } from '../../services/analytics-export.js';

/**
 * Owner analytics (S10): the roll-up from the gym to a region to a branch.
 * A thin adapter; scope, permissions and withheld money are decided in
 * services/analytics.ts.
 *
 * Mounted by `app.ts` at `/v1/admin/reports/analytics`, under the reports
 * module's licence guard, with the same computation limits as the reports.
 * Query strings are strict: an unknown parameter (a sort, a filter) is
 * refused, and ids must look like ids before they reach a query.
 */
export const analyticsRoutes = new Hono();
analyticsRoutes.use(
  '*',
  rateLimit(600, 60_000, { identity: 'tenant', bucket: 'report-computation-tenant' }),
  rateLimit(90, 60_000, { identity: 'actor', bucket: 'report-computation-actor' }),
);

analyticsRoutes.get('/scopes', (c) => c.json(analyticsScopes(ctxOf(c))));
analyticsRoutes.get('/overview', validate('query', AnalyticsQuery), (c) => c.json(overviewAnalytics(ctxOf(c), c.req.valid('query'))));
analyticsRoutes.get('/revenue', validate('query', AnalyticsQuery), (c) => c.json(revenueAnalytics(ctxOf(c), c.req.valid('query'))));
analyticsRoutes.get('/members', validate('query', AnalyticsQuery), (c) => c.json(membersAnalytics(ctxOf(c), c.req.valid('query'))));
analyticsRoutes.get('/members/list', validate('query', AnalyticsMemberListQuery), (c) => c.json(memberListAnalytics(ctxOf(c), c.req.valid('query'))));
analyticsRoutes.get('/cohorts', validate('query', AnalyticsQuery), (c) => c.json(cohortAnalytics(ctxOf(c), c.req.valid('query'))));
analyticsRoutes.get('/peak-hours', validate('query', AnalyticsQuery), (c) => c.json(peakHoursAnalytics(ctxOf(c), c.req.valid('query'))));
analyticsRoutes.get('/utilisation', validate('query', AnalyticsQuery), (c) => c.json(utilisationAnalytics(ctxOf(c), c.req.valid('query'))));
analyticsRoutes.get('/leads', validate('query', AnalyticsQuery), (c) => c.json(leadsAnalytics(ctxOf(c), c.req.valid('query'))));
analyticsRoutes.get('/staff', validate('query', AnalyticsStaffQuery), (c) => c.json(staffAnalytics(ctxOf(c), c.req.valid('query'))));
analyticsRoutes.get('/dues', validate('query', AnalyticsQuery), (c) => c.json(duesAnalytics(ctxOf(c), c.req.valid('query'))));
analyticsRoutes.get('/store', validate('query', AnalyticsQuery), (c) => c.json(storeAnalytics(ctxOf(c), c.req.valid('query'))));

/** Audited, fresh sign-in, the reports' export limit (services/analytics-export.ts). */
analyticsRoutes.post('/export', rateLimit(20, 60_000, { identity: 'actor', bucket: 'report-export' }), validate('json', AnalyticsExportBody), (c) =>
  c.json(exportAnalytics(ctxOf(c), c.req.valid('json'))),
);
