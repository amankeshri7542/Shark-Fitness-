import { Hono } from 'hono';
import { PHOTO_CONSENT_PURPOSE, PHOTO_CONSENT_TEXT, PHOTO_CONSENT_VERSION, onPhotoConsentChanged } from '../services/progress-photos.js';
import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { SavedLocale } from '@shark/contracts';
import { validate } from '../middleware/validate.js';
import { db, schema, transact } from '../db/client.js';
import { ctxOf } from '../middleware/index.js';
import { deviceLabel, listSessions, revokeOtherSessions, revokeSession, viewerFor } from '../services/auth.js';
import { audit } from '../lib/audit.js';
import { id } from '../lib/ids.js';
import { now, relativeTime } from '../lib/time.js';
import { branchTimeZone } from '../lib/branch-time.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { issueRealtimeTicket } from '../lib/realtime-ticket.js';
import { impersonationBanner } from '../services/platform.js';
import { submitPrivacyRequest } from '../services/privacy.js';
import { consentVerdictFor, recordConsentEvent } from '../services/privacy-rights.js';

export const meRoutes = new Hono();

meRoutes.get('/', (c) => {
  const ctx = ctxOf(c);
  // The impersonation banner rides on the call the console already makes at
  // boot. A separate endpoint would mean a window between sign-in and the
  // banner appearing, and a support session that looks like an ordinary one —
  // even for a second — is the failure PF-PLAT-004 is written against.
  const impersonation = impersonationBanner(ctx);
  return c.json({ viewer: viewerFor(ctx.userId), ...(impersonation ? { impersonation } : {}) });
});

meRoutes.get('/branches', (c) => {
  const ctx = ctxOf(c);
  const rows = db
    .select()
    .from(schema.branches)
    .where(eq(schema.branches.tenantId, ctx.tenantId))
    .all()
    .filter((b) => ctx.branchIds.includes(b.id))
    .map((b) => ({
      id: b.id,
      tenantId: b.tenantId,
      name: b.name,
      slug: b.slug,
      addressLine: b.addressLine,
      city: b.city,
      timezone: b.timezone,
      capacity: b.capacity,
      opensAt: minutesToClock(b.opensMinutes),
      closesAt: minutesToClock(b.closesMinutes),
      state: b.state,
      amenities: b.amenities,
      phone: b.phone,
    }));
  return c.json({ items: rows, activeBranchId: ctx.activeBranchId });
});

/** One-use, short-lived ticket. Session credentials never appear in a WebSocket URL. */
meRoutes.post('/realtime-ticket', (c) => c.json(issueRealtimeTicket(ctxOf(c))));

const PreferencesInput = z.object({
  register: z.enum(['predator', 'plain']).optional(),
  unitSystem: z.enum(['metric', 'imperial']).optional(),
  theme: z.enum(['dark', 'light', 'system']).optional(),
  haptics: z.boolean().optional(),
  reducedMotion: z.boolean().optional(),
  /** S08: the member app's language. Null clears a saved choice. Unknown codes are refused. */
  locale: SavedLocale.nullable().optional(),
});

meRoutes.patch('/preferences', validate('json', PreferencesInput), (c) => {
  const ctx = ctxOf(c);
  const patch = c.req.valid('json');
  const user = db
    .select()
    .from(schema.users)
    .where(and(eq(schema.users.id, ctx.userId), eq(schema.users.tenantId, ctx.tenantId)))
    .get();
  if (!user) throw notFound('Your account');

  const merged = { ...(user.preferences ?? {}), ...patch };
  db.update(schema.users)
    .set({ preferences: merged, updatedAt: now() })
    .where(and(eq(schema.users.id, ctx.userId), eq(schema.users.tenantId, ctx.tenantId)))
    .run();

  return c.json({ viewer: viewerFor(ctx.userId) });
});

/** The consent text a member agrees to has a version; most are 1.0. */
function currentVersion(purpose: string): string {
  return purpose === PHOTO_CONSENT_PURPOSE ? PHOTO_CONSENT_VERSION : '1.0';
}

const CONSENT_CATALOGUE = [
  { purpose: 'terms', required: true, description: 'Terms of membership' },
  { purpose: 'privacy', required: true, description: 'How your data is handled' },
  { purpose: 'marketing_email', required: false, description: 'Offers and news by email' },
  { purpose: 'marketing_sms', required: false, description: 'Offers and news by SMS' },
  { purpose: 'marketing_whatsapp', required: false, description: 'Offers and news on WhatsApp' },
  { purpose: 'progress_photos', required: false, description: PHOTO_CONSENT_TEXT },
  { purpose: 'health_data', required: false, description: 'Import steps and sleep from your phone' },
  { purpose: 'community_visibility', required: false, description: 'Show your name on gym leaderboards' },
  { purpose: 'push_notifications', required: false, description: 'Notifications on your phone about classes, bookings, messages and payments' },
  // On unless switched off (P07). Receipts and payment problems are part of the
  // membership and are not switchable; offers above need a yes per channel.
  { purpose: 'notifications_operational', required: false, defaultGranted: true, description: 'Class changes, booking updates and replies from the desk' },
  { purpose: 'notifications_coaching', required: false, defaultGranted: true, description: 'Check-in feedback and nudges from your coach' },
] as const;

meRoutes.get('/consents', (c) => {
  const ctx = ctxOf(c);
  const stored = db
    .select()
    .from(schema.consents)
    .where(and(eq(schema.consents.tenantId, ctx.tenantId), eq(schema.consents.userId, ctx.userId)))
    .all();

  const items = CONSENT_CATALOGUE.map((entry) => {
    const row = stored.find((s) => s.purpose === entry.purpose);
    return {
      purpose: entry.purpose,
      granted: row?.granted ?? ('defaultGranted' in entry ? entry.defaultGranted : false),
      version: row?.version ?? currentVersion(entry.purpose),
      currentVersion: currentVersion(entry.purpose),
      updatedAt: new Date(row?.updatedAt ?? Date.now()).toISOString(),
      required: entry.required,
      description: entry.description,
    };
  });
  return c.json({ items });
});

const ConsentInput = z.object({
  purpose: z.enum(CONSENT_CATALOGUE.map((entry) => entry.purpose) as [string, ...string[]]),
  granted: z.boolean(),
});

meRoutes.put('/consents', validate('json', ConsentInput), (c) => {
  const ctx = ctxOf(c);
  const { purpose, granted } = c.req.valid('json');
  // S11: a child (under 18, DPDP Act 2023 s. 2(f)) needs a verified guardian
  // on record for anything optional (s. 9(1)), and is never opted into
  // marketing or public visibility (s. 9(3)). Withdrawing is always allowed.
  const verdict = consentVerdictFor(ctx.tenantId, ctx.userId, purpose, granted);
  if (verdict === 'never_for_children') {
    throw forbidden('This is not available to members under 18.');
  }
  if (verdict === 'needs_guardian') {
    throw forbidden('Members under 18 need a parent or guardian’s consent, recorded at the desk, before this can be switched on.');
  }
  return transact(() => {
    const existing = db
      .select()
      .from(schema.consents)
      .where(
        and(
          eq(schema.consents.tenantId, ctx.tenantId),
          eq(schema.consents.userId, ctx.userId),
          eq(schema.consents.purpose, purpose),
        ),
      )
      .get();

    // Agreeing records the version agreed to; withdrawing keeps the version
    // that was withdrawn.
    const version = granted ? currentVersion(purpose) : (existing?.version ?? currentVersion(purpose));
    // S11: the ledger keeps every change with the notice in force and the channel.
    const channel = ctx.impersonatorId ? 'console' : 'app';
    const { noticeVersion } = recordConsentEvent(ctx, { subjectUserId: ctx.userId, purpose, granted, consentVersion: version, channel });
    if (existing) {
      db.update(schema.consents)
        .set({ granted, version, updatedAt: now(), ip: ctx.ip, channel, noticeVersion })
        .where(eq(schema.consents.id, existing.id))
        .run();
    } else {
      db.insert(schema.consents)
        .values({
          id: id('con'),
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          purpose,
          granted,
          version,
          updatedAt: now(),
          ip: ctx.ip,
          channel,
          noticeVersion,
        })
        .run();
    }

    // Photo consent changes what coaches can see at once, and when photos go.
    const photos = purpose === PHOTO_CONSENT_PURPOSE ? onPhotoConsentChanged(ctx, granted) : null;

    audit(ctx, {
      action: granted ? 'consent.granted' : 'consent.withdrawn',
      entityType: 'consent',
      entityId: `${ctx.userId}:${purpose}`,
      entityLabel: purpose,
      before: { granted: existing?.granted ?? false, version: existing?.version ?? null },
      after: { granted, version },
    });
    return c.json({ ok: true, version, ...(photos ? { photos } : {}) });
  });
});

meRoutes.get('/sessions', (c) => {
  const ctx = ctxOf(c);
  return c.json({ items: listSessions(ctx.userId, ctx.sessionId) });
});

meRoutes.delete('/sessions/:id', (c) => {
  const ctx = ctxOf(c);
  // Same rule as "sign out everywhere else": the devices belong to the account holder.
  if (ctx.impersonatorId) throw forbidden('A support session cannot sign the account holder out of their devices.');
  const sessionId = c.req.param('id');
  const session = db.select().from(schema.sessions).where(eq(schema.sessions.id, sessionId)).get();
  if (!session || session.userId !== ctx.userId || session.tenantId !== ctx.tenantId) throw notFound('That session');

  revokeSession(sessionId);
  audit(ctx, {
    action: 'session.revoked',
    entityType: 'session',
    entityId: sessionId,
    entityLabel: deviceLabel(session.userAgent),
  });
  return c.json({ ok: true });
});

/** "Sign out everywhere else": ends every other session, keeps this one. */
meRoutes.post('/sessions/sign-out-others', (c) => {
  const ctx = ctxOf(c);
  if (ctx.impersonatorId) throw forbidden('A support session cannot sign the account holder out of their devices.');
  const revoked = revokeOtherSessions(ctx.userId, ctx.tenantId, ctx.sessionId);
  audit(ctx, {
    action: 'session.revoked_all_others',
    entityType: 'user',
    entityId: ctx.userId,
    entityLabel: ctx.name,
    after: { sessionsEnded: revoked },
  });
  return c.json({ ok: true, revoked });
});

meRoutes.get('/notifications', (c) => {
  const ctx = ctxOf(c);
  const tz = branchTimeZone(ctx.tenantId, ctx.activeBranchId);
  const at = now();
  const items = db
    .select()
    .from(schema.notifications)
    .where(and(
      eq(schema.notifications.tenantId, ctx.tenantId),
      eq(schema.notifications.userId, ctx.userId),
      eq(schema.notifications.state, 'sent'),
    ))
    .orderBy(desc(schema.notifications.createdAt))
    .limit(50)
    .all()
    .map((n) => ({
      id: n.id,
      channel: n.channel,
      title: n.title,
      body: n.body,
      createdAt: new Date(n.createdAt).toISOString(),
      relativeTime: relativeTime(n.createdAt, at, tz),
      readAt: n.readAt ? new Date(n.readAt).toISOString() : null,
      link: n.link,
      kind: n.kind,
    }));

  return c.json({ items, unread: items.filter((notification) => !notification.readAt).length });
});

meRoutes.post('/notifications/read', validate('json', z.object({ ids: z.array(z.string()).optional() })), (c) => {
  const ctx = ctxOf(c);
  const { ids } = c.req.valid('json');
  const targets = ids?.length
    ? ids
    : db
        .select({ id: schema.notifications.id })
        .from(schema.notifications)
        .where(
          and(
            eq(schema.notifications.tenantId, ctx.tenantId),
            eq(schema.notifications.userId, ctx.userId),
            eq(schema.notifications.state, 'sent'),
            isNull(schema.notifications.readAt),
          ),
        )
        .all()
        .map((row) => row.id);

  for (const notificationId of targets) {
    db.update(schema.notifications)
      .set({ readAt: now() })
      .where(
        and(
          eq(schema.notifications.id, notificationId),
          eq(schema.notifications.tenantId, ctx.tenantId),
          eq(schema.notifications.userId, ctx.userId),
        ),
      )
      .run();
  }
  return c.json({ ok: true, marked: targets.length });
});

meRoutes.post('/data-export', (c) => {
  const ctx = ctxOf(c);
  const tenant = db
    .select({ dataProcessing: schema.tenants.dataProcessing })
    .from(schema.tenants)
    .where(eq(schema.tenants.id, ctx.tenantId))
    .get();
  const privacyContact = String(tenant?.dataProcessing?.privacyContact ?? 'your gym privacy contact');

  // The request is now a row in a queue with a state, rather than only an
  // audit line nobody works from. What it is *not* is a delivery: there is no
  // email provider and no object storage, so the message below stays exactly
  // as honest as it was.
  const request = submitPrivacyRequest(ctx, { subjectUserId: ctx.userId, kind: 'export', reason: null });

  audit(ctx, {
    action: 'data.export_requested',
    entityType: 'user',
    entityId: ctx.userId,
    entityLabel: ctx.name,
    after: { requestId: request.requestId },
  });
  return c.json({
    ok: true,
    // S11: the package is prepared by the gym and downloaded by the member in
    // the privacy centre; nothing is emailed.
    status: 'recorded_in_app',
    requestId: request.requestId,
    requestState: request.state,
    message:
      `Your request is recorded. ${privacyContact} prepares your data; when it is ready you will be told in the app ` +
      `and can download it from your privacy centre.`,
  });
});

meRoutes.post('/deletion-request', validate('json', z.object({ reason: z.string().max(500).optional() })), (c) => {
  const ctx = ctxOf(c);
  const { reason } = c.req.valid('json');

  // A deletion request locks the account at once, and an owner reviews it. A
  // support session must never file one for the owner whose authority it
  // borrows, and the gym's last owner filing one would lock out the only
  // person who can review it or run the gym, with nobody able to undo it.
  if (ctx.impersonatorId) {
    throw forbidden('A support session cannot request deletion of the account it is using.');
  }
  if (ctx.role === 'owner') {
    const otherOwners = db
      .select({ n: sql<number>`count(*)` })
      .from(schema.users)
      .where(
        and(
          eq(schema.users.tenantId, ctx.tenantId),
          eq(schema.users.role, 'owner'),
          eq(schema.users.accountState, 'active'),
          isNull(schema.users.deletedAt),
          ne(schema.users.id, ctx.userId),
        ),
      )
      .get();
    if (!otherOwners?.n) {
      throw conflict('You are this gym’s only owner. Add another owner before closing your account: nobody else could review the request or run the gym.');
    }
  }
  db.update(schema.users)
    .set({ accountState: 'deletion_requested', updatedAt: now() })
    .where(and(eq(schema.users.id, ctx.userId), eq(schema.users.tenantId, ctx.tenantId)))
    .run();
  db.update(schema.sessions)
    .set({ revokedAt: now() })
    .where(and(eq(schema.sessions.userId, ctx.userId), eq(schema.sessions.tenantId, ctx.tenantId), isNull(schema.sessions.revokedAt)))
    .run();

  const tenant = db
    .select({ dataProcessing: schema.tenants.dataProcessing })
    .from(schema.tenants)
    .where(eq(schema.tenants.id, ctx.tenantId))
    .get();
  const privacyContact = String(tenant?.dataProcessing?.privacyContact ?? 'your gym privacy contact');

  // Raised into the review queue. A legal hold on this member lands the
  // request in `on_hold` rather than `submitted`, so the queue shows a blocked
  // request as blocked rather than as merely slow.
  const request = submitPrivacyRequest(ctx, {
    subjectUserId: ctx.userId,
    kind: 'deletion',
    reason: reason ?? null,
  });

  audit(ctx, {
    action: 'account.deletion_requested',
    entityType: 'user',
    entityId: ctx.userId,
    entityLabel: ctx.name,
    reason: reason ?? null,
    after: { requestId: request.requestId },
  });

  return c.json({
    ok: true,
    status: 'recorded_manual',
    requestId: request.requestId,
    requestState: request.state,
    message:
      `Your request is recorded and this account has been signed out. This release does not erase data automatically; ` +
      `${privacyContact} must review the request, apply the gym’s retention policy, and contact you about the outcome.`,
  });
});

function minutesToClock(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}
