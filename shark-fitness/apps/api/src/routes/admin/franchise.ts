import { Hono } from 'hono';
import {
  EndRoyaltyRuleInput,
  ReportDownloadInput,
  RoyaltyLinesQuery,
  RoyaltyReportQuery,
  RoyaltyRuleInput,
  SetBranchOwnershipInput,
  SettlementNetQuery,
  WithdrawRoyaltyRuleInput,
} from '@shark/contracts/franchise';
import { ctxOf, rateLimit } from '../../middleware/index.js';
import { validate } from '../../middleware/validate.js';
import {
  createRoyaltyRule,
  endRoyaltyRule,
  listBranchOwnership,
  listRoyaltyRules,
  setBranchOwnership,
  withdrawRoyaltyRule,
} from '../../services/franchise.js';
import { analyticsDownload } from '../../services/analytics-export.js';
import { reportDownload, royaltyLines, royaltyReport, settlementNetReport } from '../../services/royalty.js';

/**
 * Branch ownership, franchisees and royalty rules (S10). Mounted by `app.ts`
 * at `/v1/admin/franchise`, licensed with Reports (`ADMIN_MOUNT_MODULES`).
 * Permission, branch scope and the step-up are decided in the service.
 */
export const franchiseRoutes = new Hono();

franchiseRoutes.get('/branches', (c) => c.json({ items: listBranchOwnership(ctxOf(c)) }));

franchiseRoutes.put('/branches/:branchId', validate('json', SetBranchOwnershipInput), (c) =>
  c.json(setBranchOwnership(ctxOf(c), c.req.param('branchId'), c.req.valid('json'))),
);

franchiseRoutes.get('/branches/:branchId/royalty-rules', (c) => c.json(listRoyaltyRules(ctxOf(c), c.req.param('branchId'))));

franchiseRoutes.post('/branches/:branchId/royalty-rules', validate('json', RoyaltyRuleInput), (c) =>
  c.json(createRoyaltyRule(ctxOf(c), c.req.param('branchId'), c.req.valid('json')), 201),
);

franchiseRoutes.post('/royalty-rules/:ruleId/end', validate('json', EndRoyaltyRuleInput), (c) =>
  c.json(endRoyaltyRule(ctxOf(c), c.req.param('ruleId'), c.req.valid('json'))),
);

franchiseRoutes.post('/royalty-rules/:ruleId/withdraw', validate('json', WithdrawRoyaltyRuleInput), (c) =>
  c.json(withdrawRoyaltyRule(ctxOf(c), c.req.param('ruleId'), c.req.valid('json'))),
);

/**
 * The royalty and settlement statements and the file downloads, mounted at
 * `/v1/admin/reports` beside the other reports (same licence). Kept in this
 * file so the reports router stays as it was.
 */
export const franchiseReportRoutes = new Hono();
franchiseReportRoutes.use(
  '*',
  rateLimit(600, 60_000, { identity: 'tenant', bucket: 'report-computation-tenant' }),
  rateLimit(90, 60_000, { identity: 'actor', bucket: 'report-computation-actor' }),
);

franchiseReportRoutes.get('/royalty', validate('query', RoyaltyReportQuery), (c) => c.json(royaltyReport(ctxOf(c), c.req.valid('query'))));

franchiseReportRoutes.get('/royalty/:branchId/:month/lines', validate('query', RoyaltyLinesQuery), (c) =>
  c.json(royaltyLines(ctxOf(c), c.req.param('branchId'), c.req.param('month'), c.req.valid('query'))),
);

franchiseReportRoutes.get('/settlement', validate('query', SettlementNetQuery), (c) => c.json(settlementNetReport(ctxOf(c), c.req.valid('query'))));

/**
 * POST because a download is an act with a record (audited with its filters,
 * like `/export`). The answer is the file itself, so the browser saves it with
 * its name; a refusal is still the JSON error envelope.
 */
franchiseReportRoutes.post(
  '/download',
  rateLimit(20, 60_000, { identity: 'actor', bucket: 'report-export' }),
  validate('json', ReportDownloadInput),
  (c) => {
    const input = c.req.valid('json');
    // An owner-analytics report goes out through the same route, with the analytics export's own checks.
    const file = input.kind === 'analytics' ? analyticsDownload(ctxOf(c), input) : reportDownload(ctxOf(c), input);
    return c.body(new Uint8Array(file.bytes), 200, {
      'content-type': file.contentType,
      'content-disposition': `attachment; filename="${file.filename}"`,
      'cache-control': 'no-store',
      'x-report-rows': String(file.rows),
      'x-content-type-options': 'nosniff',
    });
  },
);
