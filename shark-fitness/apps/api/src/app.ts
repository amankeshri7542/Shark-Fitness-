import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { runtimeConfig } from './lib/config.js';
import { readinessCheck } from './lib/readiness.js';
import { authenticate, errorHandler, logger, memberOnly, rateLimit, requestId, requireHeldSession, sessionIfAny, staffOnly, tenantScope } from './middleware/index.js';
import { streamedBodyLimit } from './middleware/body-limit.js';
import { allowedOrigins, csrfProtection, securityHeaders } from './lib/security.js';

import { accountRecoveryRoutes } from './routes/account-recovery.js';
import { clientErrorRoutes } from './routes/client-errors.js';
import { cspReportRoutes } from './routes/csp-reports.js';
import { metricsRoutes } from './routes/metrics.js';
import { webhookRoutes } from './routes/webhooks.js';
import { authRoutes } from './routes/auth.js';
import { authStabilizationRoutes } from './routes/auth-stabilization.js';
import { mfaRoutes } from './routes/mfa.js';
import { meRoutes } from './routes/me.js';
import { pushSubscriptionRoutes } from './routes/push-subscriptions.js';
import { assetLinksRoutes } from './routes/asset-links.js';
import { doorRoutes } from './routes/door.js';
import { kioskRoutes } from './routes/kiosk.js';
import { publicApiRoutes } from './routes/public-api.js';
import { deviceIntakeRoutes } from './routes/device-intake.js';
import { publicRoutes } from './routes/public.js';

import { homeRoutes } from './routes/member/home.js';
import { passRoutes } from './routes/member/pass.js';
import { scheduleRoutes as memberScheduleRoutes } from './routes/member/schedule.js';
import { trainingRoutes as memberTrainingRoutes } from './routes/member/training.js';
import { progressRoutes } from './routes/member/progress.js';
import { habitsRoutes } from './routes/member/habits.js';
import { engagementRoutes } from './routes/member/engagement.js';
import { memberCommunityBoardRoutes } from './routes/member/community-board.js';
import { memberWearableRoutes } from './routes/member/wearables.js';
import { mePrivacyRoutes } from './routes/me-privacy.js';
import { notificationPreferenceRoutes } from './routes/notification-preferences.js';
import { adminEngagementRoutes } from './routes/admin/engagement.js';
import { commissionRoutes } from './routes/admin/commission.js';
import { privacyRoutes } from './routes/admin/privacy.js';
import { messagesRoutes } from './routes/member/messages.js';
import { billingRoutes as memberBillingRoutes } from './routes/member/billing.js';
import { memberFamilyAutopayRoutes } from './routes/member/family-autopay.js';
import { memberMembershipRoutes } from './routes/member/membership.js';
import { mediaRoutes } from './routes/member/media.js';
import { photoRoutes, uploadRoutes } from './routes/member/photos.js';
import { fileRoutes } from './routes/files.js';
import { memberPhotoRoutes } from './routes/admin/member-photos.js';
import { memberReferralRoutes } from './routes/admin/member-referrals.js';
import { memberPtRoutes } from './routes/member/pt.js';
import { memberDietPlanRoutes } from './routes/member/diet-plan.js';
import { ptRoutes } from './routes/admin/pt.js';
import { trainerRoutes } from './routes/admin/trainer.js';

import { dashboardRoutes } from './routes/admin/dashboard.js';
import { memberOperationsRoutes } from './routes/admin/member-operations.js';
import { membersRoutes } from './routes/admin/members.js';
import { leadsRoutes } from './routes/admin/leads.js';
import { renewalsRoutes } from './routes/admin/renewals.js';
import { referralsRoutes } from './routes/admin/referrals.js';
import { billingStabilizationRoutes } from './routes/admin/billing-stabilization.js';
import { membershipChangeRoutes } from './routes/admin/membership-changes.js';
import { paymentAdminRoutes } from './routes/admin/payments.js';
import { billingRoutes as adminBillingRoutes } from './routes/admin/billing.js';
import { billingDuesRoutes } from './routes/admin/billing-dues.js';
import { familySettlementAutopayRoutes } from './routes/admin/family-settlement-autopay.js';
import { productWebsiteRoutes } from './routes/admin/product-website.js';
import { attendanceRoutes } from './routes/admin/attendance.js';
import { accessRoutes } from './routes/admin/access.js';
import { scheduleRoutes as adminScheduleRoutes } from './routes/admin/schedule.js';
import { trainingRoutes as adminTrainingRoutes } from './routes/admin/training.js';
import { staffRoutes } from './routes/admin/staff.js';
import { storeRoutes } from './routes/admin/store.js';
import { facilityRoutes } from './routes/admin/facility.js';
import { reportsRoutes } from './routes/admin/reports.js';
import { analyticsRoutes } from './routes/admin/analytics.js';
import { franchiseReportRoutes, franchiseRoutes } from './routes/admin/franchise.js';
import { settingsRoutes } from './routes/admin/settings.js';
import { automationRoutes } from './routes/admin/automations.js';
import { platformRoutes } from './routes/platform.js';
import { supportRoutes } from './routes/admin/support.js';
import { securityRoutes } from './routes/admin/security.js';
import { integrationRoutes } from './routes/admin/integrations.js';
import { dataRoutes } from './routes/admin/data.js';
import { scheduleFeedRoutes } from './routes/admin/schedule-feeds.js';
import { attachmentRoutes } from './routes/attachments.js';
import { inboxRoutes } from './routes/admin/inbox.js';
import { communityRoutes } from './routes/admin/community.js';
import { adminCommunityBoardRoutes } from './routes/admin/community-board.js';
import { taskRoutes } from './routes/admin/tasks.js';
import { coachingRoutes } from './routes/admin/coaching.js';
import { broadcastRoutes } from './routes/admin/broadcasts.js';
import { campaignRoutes } from './routes/admin/campaigns.js';
import { searchRoutes } from './routes/admin/search.js';
import { quickAddRoutes } from './routes/admin/quick-add.js';
import { calendarFeedRoutes } from './routes/calendar.js';
import { adminModuleGuard, memberModuleGuard, requireModule } from './services/licences.js';

export const app = new Hono();
export const PROTECTED_API_IP_MAX = 2_000;
/**
 * The per-address budget on protected routes counts only requests that carry
 * no live session (junk tokens, signed-out browsers): the session is resolved
 * first (`sessionIfAny`), and a signed-in request is counted as its person and
 * its gym below. Run before `authenticate`, it let session-less junk from the
 * gym Wi-Fi, or a busy floor's own traffic, refuse every signed-in member and
 * desk behind that one address for the rest of the minute (S01).
 */
const protectedApiIpLimit = rateLimit(PROTECTED_API_IP_MAX, 60_000, {
  identity: 'ip',
  bucket: 'protected-api-edge',
  appliesTo: 'anonymous',
});
const sessionFirst = sessionIfAny(authenticate);
const authenticatedTenantLimit = rateLimit(5_000, 60_000, {
  identity: 'tenant',
  bucket: 'authenticated-tenant-api',
});
/** Razorpay retries with backoff; a burst far above that is not Razorpay. */
const webhookIpLimit = rateLimit(300, 60_000, { identity: 'ip', bucket: 'provider-webhooks' });
const authenticatedApiLimit = rateLimit(600, 60_000, {
  identity: 'actor',
  bucket: 'authenticated-api',
});

app.use('*', tenantScope);
app.use('*', requestId);
app.use('*', logger);
app.use('*', securityHeaders);
// CORS is an API concern. Applied to static files it replaced their
// `Vary: Accept-Encoding` with `Vary: Origin` and, on precompressed responses,
// dropped the Content-Type, so a browser showed the website's HTML as text.
app.use(
  '/v1/*',
  cors({
    origin: (origin) => (allowedOrigins().has(origin.replace(/\/$/, '')) ? origin : undefined),
    credentials: true,
    allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: [
      'content-type',
      'x-branch-id',
      'x-request-id',
      'x-csrf-token',
      'idempotency-key',
      'x-reader-id',
      'x-reader-key',
      'x-kiosk-token',
    ],
    exposeHeaders: ['x-request-id'],
    maxAge: 600,
  }),
);
app.use('/v1/*', csrfProtection);

/**
 * Every request body is capped while it streams in, before any handler reads
 * it (P09-SEC-02). Without this a chunked request with no Content-Length made
 * `c.req.text()`/`json()` buffer whatever it was sent — on routes reachable
 * without signing in. The largest JSON body (a roster import) is ~300 KB; the
 * two file-upload routes carry their own 10 MB limit and are skipped here.
 * The refusal is a 413 however the body is read (middleware/body-limit.ts).
 */
export const DEFAULT_BODY_LIMIT_BYTES = 1024 * 1024;
const UPLOAD_PATHS = [
  /^\/v1\/member\/media\/uploads\/?$/,
  /^\/v1\/member\/messages\/[^/]+\/attachments\/?$/,
  // S08: a wearable export carries its own 20 MB limit (routes/member/wearables.ts).
  /^\/v1\/member\/progress\/wearables\/imports\/?$/,
];
const defaultBodyLimit = streamedBodyLimit({ maxSize: DEFAULT_BODY_LIMIT_BYTES, message: 'That request is too large.' });
app.use('/v1/*', (c, next) => (UPLOAD_PATHS.some((path) => path.test(c.req.path)) ? next() : defaultBodyLimit(c, next)));

app.onError(errorHandler);
app.notFound((c) =>
  c.json(
    { error: { code: 'NOT_FOUND', message: 'That endpoint does not exist.', requestId: c.get('requestId') ?? 'unknown' } },
    404,
  ),
);

app.get('/health', (c) => c.json({ ok: true, status: 'alive', at: new Date().toISOString() }));
app.get('/ready', (c) => {
  const readiness = readinessCheck();
  const body = {
    ...readiness,
    status: readiness.ok ? 'ready' : 'not_ready',
    release: runtimeConfig.release,
    configuration: 'ready' as const,
    scheduler: runtimeConfig.disableJobs ? 'disabled' as const : 'enabled' as const,
  };
  return readiness.ok ? c.json(body) : c.json(body, 503);
});

app.route('/metrics', metricsRoutes);
// Digital Asset Links for the Android Trusted Web Activity (ADR-002).
app.route('/.well-known/assetlinks.json', assetLinksRoutes);
app.route('/v1/client-errors', clientErrorRoutes);
app.use('/v1/webhooks/*', webhookIpLimit);
app.route('/v1/webhooks', webhookRoutes);
app.route('/v1/csp-reports', cspReportRoutes);

app.route('/v1/auth/mfa', mfaRoutes);
app.route('/v1/auth', authStabilizationRoutes);
app.route('/v1/auth', accountRecoveryRoutes);
app.route('/v1/auth', authRoutes);
app.route('/v1/door', doorRoutes);
// The self-scan kiosk (S05): its own credential, no session (routes/kiosk.ts).
app.route('/v1/kiosk', kioskRoutes);
// The public REST API (S09): an API key, no session; its own chain (routes/public-api.ts).
app.route('/v1/api', publicApiRoutes);
// S05: punch intake for door and biometric devices (per-device key, ADR 0008).
app.route('/v1/devices', deviceIntakeRoutes);
// The public website (PF-CRM-001). No session; see routes/public.ts.
app.route('/v1/public/:tenantSlug', publicRoutes);
// A member's class calendar feed (S07): the secret address is the credential.
app.route('/v1/calendar', calendarFeedRoutes);

app.use('/v1/me/*', sessionFirst, protectedApiIpLimit, requireHeldSession, authenticatedTenantLimit, authenticatedApiLimit);
app.route('/v1/me/push-subscriptions', pushSubscriptionRoutes);
// S08: the member's privacy centre and notification preferences (core, no module guard).
app.route('/v1/me/privacy', mePrivacyRoutes);
app.route('/v1/me/notification-preferences', notificationPreferenceRoutes);
app.route('/v1/me', meRoutes);

/* Message attachments: members and staff, each re-checked per file (P07). */
app.use('/v1/attachments/*', sessionFirst, protectedApiIpLimit, requireHeldSession, authenticatedTenantLimit, authenticatedApiLimit, requireModule('messaging'));
app.route('/v1/attachments', attachmentRoutes);

app.use('/v1/member/*', sessionFirst, protectedApiIpLimit, requireHeldSession, authenticatedTenantLimit, authenticatedApiLimit, memberOnly);
// Module licences (S03): the member app, and the area's own module.
app.use('/v1/member/*', memberModuleGuard);
app.route('/v1/member/home', homeRoutes);
app.route('/v1/member/pass', passRoutes);
app.route('/v1/member/schedule', memberScheduleRoutes);
// S07: the coach's diet plan (training licence by prefix), before the training router.
app.route('/v1/member/training/diet-plan', memberDietPlanRoutes);
app.route('/v1/member/training', memberTrainingRoutes);
app.route('/v1/member/progress/photos', photoRoutes);
// S08: wearable exports (training licence, like the rest of /progress).
app.route('/v1/member/progress/wearables', memberWearableRoutes);
app.route('/v1/member/progress', progressRoutes);
app.route('/v1/member/habits', habitsRoutes);
// S08: announcements, polls, opt-in leaderboards and the PR board (engagement licence).
app.route('/v1/member/engagement', memberCommunityBoardRoutes);
app.route('/v1/member/engagement', engagementRoutes);
app.route('/v1/member/messages', messagesRoutes);
app.route('/v1/member/billing/membership', memberMembershipRoutes);
app.route('/v1/member/billing', memberFamilyAutopayRoutes);
app.route('/v1/member/billing', memberBillingRoutes);
app.route('/v1/member/media/uploads', uploadRoutes);
app.route('/v1/member/media', mediaRoutes);
// S07: PT availability and bookings (pt licence).
app.route('/v1/member/pt', memberPtRoutes);

app.use('/v1/admin/*', sessionFirst, protectedApiIpLimit, requireHeldSession, authenticatedTenantLimit, authenticatedApiLimit, staffOnly);
// Module licences (S03): each area's module, from ADMIN_MOUNT_MODULES.
app.use('/v1/admin/*', adminModuleGuard);
app.route('/v1/admin/dashboard', dashboardRoutes);
app.route('/v1/admin/members/quick-add', quickAddRoutes);
app.route('/v1/admin/members', memberOperationsRoutes);
app.route('/v1/admin/members', membersRoutes);
app.route('/v1/admin/members', memberPhotoRoutes);
app.route('/v1/admin/members', memberReferralRoutes);
app.route('/v1/admin/leads', leadsRoutes);
// S06: the renewal desk and referrals, licensed under `crm` by mount.
app.route('/v1/admin/renewals', renewalsRoutes);
app.route('/v1/admin/referrals', referralsRoutes);
app.route('/v1/admin/billing/products', productWebsiteRoutes);
app.route('/v1/admin/billing', billingDuesRoutes);
app.route('/v1/admin/billing', billingStabilizationRoutes);
app.route('/v1/admin/billing', membershipChangeRoutes);
app.route('/v1/admin/billing', familySettlementAutopayRoutes);
app.route('/v1/admin/billing', paymentAdminRoutes);
app.route('/v1/admin/billing', adminBillingRoutes);
app.route('/v1/admin/attendance', attendanceRoutes);
app.route('/v1/admin/access', accessRoutes);
// Before the schedule routes, whose `/:id` patterns would take `/feeds`.
app.route('/v1/admin/schedule/feeds', scheduleFeedRoutes);
app.route('/v1/admin/schedule', adminScheduleRoutes);
app.route('/v1/admin/training', adminTrainingRoutes);
// Before `/v1/admin/staff`: the staff detail route is `GET /:staffId`, which
// would otherwise match `/commission` and answer "that member of staff was not
// found" for every commission read.
app.route('/v1/admin/staff/commission', commissionRoutes);
app.route('/v1/admin/staff', staffRoutes);
app.route('/v1/admin/store', storeRoutes);
app.route('/v1/admin/facility', facilityRoutes);
// Before `/v1/admin/reports`, so the reports' rate limits do not count an
// analytics read twice (S10); both sit under the reports licence.
app.route('/v1/admin/reports/analytics', analyticsRoutes);
// S10: royalty and settlement statements and CSV/XLSX downloads, then branch ownership and royalty rules.
app.route('/v1/admin/reports', franchiseReportRoutes);
app.route('/v1/admin/reports', reportsRoutes);
app.route('/v1/admin/franchise', franchiseRoutes);
app.route('/v1/admin/settings', settingsRoutes);
app.route('/v1/admin/support', supportRoutes);
app.route('/v1/admin/automations', automationRoutes);
app.route('/v1/admin/engagement', adminEngagementRoutes);
app.route('/v1/admin/privacy', privacyRoutes);
app.route('/v1/admin/security', securityRoutes);
app.route('/v1/admin/integrations', integrationRoutes);
app.route('/v1/admin/data', dataRoutes);
app.route('/v1/admin/inbox', inboxRoutes);
// S08: announcements with read counts, and polls (engagement licence).
app.route('/v1/admin/community', adminCommunityBoardRoutes);
app.route('/v1/admin/community', communityRoutes);
app.route('/v1/admin/tasks', taskRoutes);
app.route('/v1/admin/coaching', coachingRoutes);
// S07: PT bookings and availability (pt licence), and the trainer's console (training licence).
app.route('/v1/admin/pt', ptRoutes);
app.route('/v1/admin/trainer', trainerRoutes);
app.route('/v1/admin/broadcasts', broadcastRoutes);
// S06: campaigns to members or leads (messaging licence).
app.route('/v1/admin/campaigns', campaignRoutes);
app.route('/v1/admin/search', searchRoutes);

/* Platform administration (PF-PLAT). `staffOnly` is not enough here and is not
   used: each route carries `platformOnly`, which refuses an impersonated
   session before it refuses a wrong role. This is the only mount in the app
   whose handlers read across tenants. */
/* Private files (P05): signed, short-lived, re-authorised per request. */
app.use('/v1/files/*', sessionFirst, protectedApiIpLimit, requireHeldSession, authenticatedTenantLimit, authenticatedApiLimit);
app.route('/v1/files', fileRoutes);

app.use('/v1/platform/*', sessionFirst, protectedApiIpLimit, requireHeldSession, authenticatedTenantLimit, authenticatedApiLimit);
app.route('/v1/platform', platformRoutes);
