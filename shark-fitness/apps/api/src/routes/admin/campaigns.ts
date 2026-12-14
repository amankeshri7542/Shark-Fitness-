import { Hono } from 'hono';
import { z } from 'zod';
import { LeadStage } from '@shark/contracts';
import { CAMPAIGN_CODE_PATTERN, NOTIFICATION_CHANNELS } from '@shark/domain';
import { ctxOf, rateLimit } from '../../middleware/index.js';
import { validate } from '../../middleware/validate.js';
import { runIdempotently } from '../../lib/idempotency.js';
import { BROADCAST_STATUSES } from '../../services/broadcasts.js';
import {
  approveCampaign,
  campaignDetail,
  campaignSettings,
  cancelCampaign,
  createCampaign,
  dryRunCampaign,
  guardCampaignSend,
  listCampaigns,
  previewCampaignDraft,
  sendCampaign,
  updateCampaign,
} from '../../services/campaigns.js';
import { updateMessagingSettings } from '../../services/messaging-policy.js';

/**
 * Campaigns (S06, Marketing). Thin adapter over services/campaigns.ts.
 * Mounted by `app.ts` at `/v1/admin/campaigns`; licensed with `messaging`
 * (ADMIN_MOUNT_MODULES). Every write is rate-limited per person.
 */
export const campaignRoutes = new Hono();
const campaignLimit = rateLimit(60, 60_000, { identity: 'actor', bucket: 'admin-campaigns' });

const Days = z.number().int().min(0).max(3650);
const Ids = z.array(z.string().min(1).max(80)).max(50);

const Audience = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('members'),
      segment: z
        .object({
          statuses: z.array(z.enum(BROADCAST_STATUSES)).max(6).optional(),
          branchIds: Ids.optional(),
          tags: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
          notVisitedForDays: Days.optional(),
          visitedWithinDays: Days.optional(),
          membershipEndsWithinDays: Days.optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('leads'),
      stages: z.array(LeadStage).max(10).optional(),
      sources: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
      campaigns: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
      branchIds: Ids.optional(),
    })
    .strict(),
]);

const CampaignBody = z
  .object({
    name: z.string().trim().min(3).max(80),
    code: z
      .string()
      .trim()
      .toLowerCase()
      .regex(CAMPAIGN_CODE_PATTERN, 'lowercase letters, numbers, dots, dashes and underscores (2 to 60)'),
    channel: z.enum(NOTIFICATION_CHANNELS),
    purpose: z.enum(['promotional', 'operational']),
    templateId: z.string().min(1).max(80),
    title: z.string().trim().min(3).max(80),
    audience: Audience,
  })
  .strict();

const SendBody = z.object({ scheduledAt: z.string().datetime({ offset: true }).nullable().optional() }).strict();

campaignRoutes.get('/', (c) => c.json(listCampaigns(ctxOf(c))));
campaignRoutes.get('/settings', (c) => c.json(campaignSettings(ctxOf(c))));
campaignRoutes.put('/settings', campaignLimit, validate('json', z.object({ requireDltForSms: z.boolean() }).strict()), (c) =>
  c.json({ settings: updateMessagingSettings(ctxOf(c), c.req.valid('json')) }),
);
campaignRoutes.post('/preview', campaignLimit, validate('json', CampaignBody), (c) => c.json(previewCampaignDraft(ctxOf(c), c.req.valid('json'))));
campaignRoutes.post('/', campaignLimit, validate('json', CampaignBody), (c) => {
  const ctx = ctxOf(c);
  const body = c.req.valid('json');
  return c.json(runIdempotently(ctx, '/admin/campaigns', c.req.header('idempotency-key'), body, () => createCampaign(ctx, body)), 201);
});
campaignRoutes.get('/:campaignId', (c) => c.json(campaignDetail(ctxOf(c), c.req.param('campaignId'))));
campaignRoutes.patch('/:campaignId', campaignLimit, validate('json', CampaignBody), (c) =>
  c.json(updateCampaign(ctxOf(c), c.req.param('campaignId'), c.req.valid('json'))),
);
campaignRoutes.post('/:campaignId/dry-run', campaignLimit, (c) => c.json(dryRunCampaign(ctxOf(c), c.req.param('campaignId'))));
campaignRoutes.post('/:campaignId/approve', campaignLimit, (c) => c.json(approveCampaign(ctxOf(c), c.req.param('campaignId'))));
campaignRoutes.post('/:campaignId/send', campaignLimit, validate('json', SendBody), (c) => {
  const ctx = ctxOf(c);
  const campaignId = c.req.param('campaignId');
  const body = c.req.valid('json');
  // Outside the idempotent transaction: DLT, the SMS allowance and approval
  // refuse first, and "needs an owner's approval" stays recorded.
  guardCampaignSend(ctx, campaignId);
  return c.json(runIdempotently(ctx, `/admin/campaigns/${campaignId}/send`, c.req.header('idempotency-key'), body, () => sendCampaign(ctx, campaignId, body)));
});
campaignRoutes.post('/:campaignId/cancel', campaignLimit, (c) => c.json(cancelCampaign(ctxOf(c), c.req.param('campaignId'))));
