import { and, asc, desc, eq, inArray, isNull, max, ne, sql } from 'drizzle-orm';
import {
  EMPTY_RETENTION,
  EMPTY_SLA,
  PRIVACY_REQUEST_KINDS,
  RETENTION_CATEGORIES,
  childConsentVerdict,
  isChild,
  isOpenRequest,
  requestDueAt,
  requestOverdue,
  type ChildConsentVerdict,
} from '@shark/domain';
import type {
  DownloadLinkView,
  GuardianConsentInput,
  GuardianStatusView,
  IdentityCheckInput,
  MemberRequestInput,
  NoticeDraftInput,
  NoticeStatusView,
  PrivacyNoticeView,
  PrivacySettingsInput,
  PrivacySettingsView,
  RequestResponseInput,
} from '@shark/contracts/privacy';
import { createHash } from 'node:crypto';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';

type MemberScopedTable = SQLiteTable & { tenantId: SQLiteColumn; memberId: SQLiteColumn };
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { requirePermission, type RequestContext } from '../lib/context.js';
import { constantTimeEqual } from '../lib/crypto.js';
import { forbidden, invalid, notFound, precondition } from '../lib/errors.js';
import { id, token } from '../lib/ids.js';
import { MINUTE, now } from '../lib/time.js';
import { loadMemberInScope } from './members.js';
import { queueNotification } from './notifications/service.js';
import { submitPrivacyRequest, type PrivacyRequestRow } from './privacy.js';

/**
 * S11 data-subject rights on top of the S08 privacy centre and the PF-COMP
 * request queue (services/privacy.ts):
 *
 * - the owner's settings (timers per request kind, retention per category),
 *   every value null until the owner sets it — the product does not choose a
 *   legal period;
 * - the gym's privacy notice as versions, and who accepted which;
 * - the consent ledger: one event per change, with the notice version and the
 *   channel;
 * - children (under 18, DPDP Act 2023 s. 2(f)) and their guardian's verified
 *   consent (s. 9(1));
 * - request timers, identity checks before anything is released, member
 *   notifications, and one-time download links.
 */

const DEFAULT_DOWNLOAD_MINUTES = 15;

/* ============================================================================
   Owner settings
   ========================================================================= */

type SettingsRow = typeof schema.privacySettings.$inferSelect;

function settingsRow(tenantId: string): SettingsRow | undefined {
  return db.select().from(schema.privacySettings).where(eq(schema.privacySettings.tenantId, tenantId)).get();
}

/** Timers per kind, null where the owner set none. */
export function slaDaysFor(tenantId: string): Record<string, number | null> {
  return { ...EMPTY_SLA, ...(settingsRow(tenantId)?.slaDays ?? {}) };
}

export function retentionDaysFor(tenantId: string): Record<string, number | null> {
  return { ...EMPTY_RETENTION, ...(settingsRow(tenantId)?.retentionDays ?? {}) };
}

function settingsView(tenantId: string): PrivacySettingsView {
  const row = settingsRow(tenantId);
  const slaDays = slaDaysFor(tenantId) as PrivacySettingsView['slaDays'];
  const retentionDays = retentionDaysFor(tenantId) as PrivacySettingsView['retentionDays'];
  const unset = [
    ...PRIVACY_REQUEST_KINDS.filter((kind) => slaDays[kind] === null).map((kind) => `sla.${kind}`),
    ...RETENTION_CATEGORIES.filter((category) => retentionDays[category] === null).map((category) => `retention.${category}`),
  ];
  return {
    slaDays,
    retentionDays,
    downloadLinkMinutes: row?.downloadLinkMinutes ?? DEFAULT_DOWNLOAD_MINUTES,
    unset,
    updatedAt: row ? new Date(row.updatedAt).toISOString() : null,
  };
}

export function getPrivacySettings(ctx: RequestContext): PrivacySettingsView {
  requirePermission(ctx, 'settings.manage');
  return settingsView(ctx.tenantId);
}

export function updatePrivacySettings(ctx: RequestContext, input: PrivacySettingsInput): PrivacySettingsView {
  requirePermission(ctx, 'settings.manage');
  const atMs = now();
  const before = settingsView(ctx.tenantId);
  const slaDays = { ...before.slaDays, ...(input.slaDays ?? {}) };
  const retentionDays = { ...before.retentionDays, ...(input.retentionDays ?? {}) };
  const existing = settingsRow(ctx.tenantId);
  const downloadLinkMinutes = input.downloadLinkMinutes === undefined ? (existing?.downloadLinkMinutes ?? null) : input.downloadLinkMinutes;
  transact(() => {
    if (existing) {
      db.update(schema.privacySettings)
        .set({ slaDays, retentionDays, downloadLinkMinutes, updatedByUserId: ctx.userId, updatedAt: atMs })
        .where(eq(schema.privacySettings.id, existing.id))
        .run();
    } else {
      db.insert(schema.privacySettings)
        .values({ id: id('pst'), tenantId: ctx.tenantId, slaDays, retentionDays, downloadLinkMinutes, updatedByUserId: ctx.userId, updatedAt: atMs })
        .run();
    }
    audit(ctx, {
      action: 'privacy.settings_updated',
      entityType: 'privacy_settings',
      entityId: ctx.tenantId,
      entityLabel: 'Privacy settings',
      before: { slaDays: JSON.stringify(before.slaDays), retentionDays: JSON.stringify(before.retentionDays) },
      after: { slaDays: JSON.stringify(slaDays), retentionDays: JSON.stringify(retentionDays), downloadLinkMinutes },
    });
  });
  return settingsView(ctx.tenantId);
}

/* ============================================================================
   Privacy notices
   ========================================================================= */

type NoticeRow = typeof schema.privacyNotices.$inferSelect;

function noticeView(row: NoticeRow, acceptedCount?: number): PrivacyNoticeView {
  return {
    id: row.id,
    version: row.version,
    state: row.state as PrivacyNoticeView['state'],
    title: row.title,
    body: row.body,
    titleHi: row.titleHi,
    bodyHi: row.bodyHi,
    publishedAt: row.publishedAt ? new Date(row.publishedAt).toISOString() : null,
    ...(acceptedCount === undefined ? {} : { acceptedCount }),
  };
}

export function currentNotice(tenantId: string): NoticeRow | undefined {
  return db
    .select()
    .from(schema.privacyNotices)
    .where(and(eq(schema.privacyNotices.tenantId, tenantId), eq(schema.privacyNotices.state, 'published')))
    .orderBy(desc(schema.privacyNotices.version))
    .get();
}

function loadNotice(ctx: RequestContext, noticeId: string): NoticeRow {
  const row = db
    .select()
    .from(schema.privacyNotices)
    .where(and(eq(schema.privacyNotices.id, noticeId), eq(schema.privacyNotices.tenantId, ctx.tenantId)))
    .get();
  if (!row) throw notFound('That notice');
  return row;
}

export function listNotices(ctx: RequestContext): { notices: PrivacyNoticeView[] } {
  requirePermission(ctx, 'settings.manage');
  const rows = db
    .select()
    .from(schema.privacyNotices)
    .where(eq(schema.privacyNotices.tenantId, ctx.tenantId))
    .orderBy(desc(schema.privacyNotices.version))
    .all();
  const counts = new Map(
    db
      .select({ noticeId: schema.noticeAcceptances.noticeId, n: sql<number>`count(*)` })
      .from(schema.noticeAcceptances)
      .where(eq(schema.noticeAcceptances.tenantId, ctx.tenantId))
      .groupBy(schema.noticeAcceptances.noticeId)
      .all()
      .map((row) => [row.noticeId, Number(row.n)]),
  );
  return { notices: rows.map((row) => noticeView(row, counts.get(row.id) ?? 0)) };
}

export function createNoticeDraft(ctx: RequestContext, input: NoticeDraftInput): PrivacyNoticeView {
  requirePermission(ctx, 'settings.manage');
  const open = db
    .select({ id: schema.privacyNotices.id })
    .from(schema.privacyNotices)
    .where(and(eq(schema.privacyNotices.tenantId, ctx.tenantId), eq(schema.privacyNotices.state, 'draft')))
    .get();
  if (open) throw precondition('There is already a draft notice. Edit or publish it first.');
  const atMs = now();
  const top = db
    .select({ v: max(schema.privacyNotices.version) })
    .from(schema.privacyNotices)
    .where(eq(schema.privacyNotices.tenantId, ctx.tenantId))
    .get();
  const row: NoticeRow = {
    id: id('pnt'),
    tenantId: ctx.tenantId,
    version: (top?.v ?? 0) + 1,
    state: 'draft',
    title: input.title,
    body: input.body,
    titleHi: input.titleHi ?? null,
    bodyHi: input.bodyHi ?? null,
    publishedAt: null,
    publishedByUserId: null,
    retiredAt: null,
    createdByUserId: ctx.userId,
    createdAt: atMs,
    updatedAt: atMs,
  };
  transact(() => {
    db.insert(schema.privacyNotices).values(row).run();
    audit(ctx, { action: 'privacy.notice_drafted', entityType: 'privacy_notice', entityId: row.id, entityLabel: `Version ${row.version}`, after: { version: row.version } });
  });
  return noticeView(row);
}

export function updateNoticeDraft(ctx: RequestContext, noticeId: string, input: NoticeDraftInput): PrivacyNoticeView {
  requirePermission(ctx, 'settings.manage');
  const row = loadNotice(ctx, noticeId);
  if (row.state !== 'draft') throw precondition('A published notice cannot be changed. Write a new version instead.');
  const patch = { title: input.title, body: input.body, titleHi: input.titleHi ?? null, bodyHi: input.bodyHi ?? null, updatedAt: now() };
  transact(() => {
    db.update(schema.privacyNotices).set(patch).where(eq(schema.privacyNotices.id, row.id)).run();
    audit(ctx, { action: 'privacy.notice_edited', entityType: 'privacy_notice', entityId: row.id, entityLabel: `Version ${row.version}` });
  });
  return noticeView({ ...row, ...patch });
}

/** Publishing makes this version the one people are asked to accept; the one before is retired. */
export function publishNotice(ctx: RequestContext, noticeId: string): PrivacyNoticeView {
  requirePermission(ctx, 'settings.manage');
  const row = loadNotice(ctx, noticeId);
  if (row.state !== 'draft') throw precondition('Only a draft can be published.');
  const atMs = now();
  const previous = currentNotice(ctx.tenantId);
  transact(() => {
    if (previous) {
      db.update(schema.privacyNotices).set({ state: 'retired', retiredAt: atMs, updatedAt: atMs }).where(eq(schema.privacyNotices.id, previous.id)).run();
    }
    db.update(schema.privacyNotices)
      .set({ state: 'published', publishedAt: atMs, publishedByUserId: ctx.userId, updatedAt: atMs })
      .where(eq(schema.privacyNotices.id, row.id))
      .run();
    audit(ctx, {
      action: 'privacy.notice_published',
      entityType: 'privacy_notice',
      entityId: row.id,
      entityLabel: `Version ${row.version}`,
      before: { published: previous ? previous.version : null },
      after: { published: row.version },
    });
  });
  return noticeView({ ...row, state: 'published', publishedAt: atMs, publishedByUserId: ctx.userId });
}

export function noticeStatus(tenantId: string, userId: string): NoticeStatusView {
  const notice = currentNotice(tenantId);
  const last = db
    .select()
    .from(schema.noticeAcceptances)
    .where(and(eq(schema.noticeAcceptances.tenantId, tenantId), eq(schema.noticeAcceptances.userId, userId)))
    .orderBy(desc(schema.noticeAcceptances.version))
    .get();
  return {
    current: notice ? noticeView(notice) : null,
    acceptedVersion: last?.version ?? null,
    acceptedAt: last ? new Date(last.acceptedAt).toISOString() : null,
    needsAcceptance: Boolean(notice && (!last || last.version < notice.version)),
  };
}

export function acceptNotice(ctx: RequestContext, version: number, channel: 'app' | 'console'): NoticeStatusView {
  // Accepting a notice speaks for the person; support cannot do it for them.
  if (ctx.impersonatorId) throw forbidden('A support session cannot accept the privacy notice for the account it is using.');
  const notice = currentNotice(ctx.tenantId);
  if (!notice || notice.version !== version) {
    throw precondition('That is not the notice in force. Read the current notice and accept that one.');
  }
  const already = db
    .select({ id: schema.noticeAcceptances.id })
    .from(schema.noticeAcceptances)
    .where(
      and(
        eq(schema.noticeAcceptances.tenantId, ctx.tenantId),
        eq(schema.noticeAcceptances.userId, ctx.userId),
        eq(schema.noticeAcceptances.version, version),
      ),
    )
    .get();
  if (!already) {
    const atMs = now();
    transact(() => {
      db.insert(schema.noticeAcceptances)
        .values({ id: id('nac'), tenantId: ctx.tenantId, userId: ctx.userId, noticeId: notice.id, version, channel, acceptedAt: atMs })
        .run();
      audit(ctx, {
        action: 'privacy.notice_accepted',
        entityType: 'privacy_notice',
        entityId: notice.id,
        entityLabel: `Version ${version}`,
        after: { version, channel },
      });
    });
  }
  return noticeStatus(ctx.tenantId, ctx.userId);
}

/* ============================================================================
   Consent ledger
   ========================================================================= */

export type ConsentChannel = 'app' | 'console' | 'desk' | 'guardian' | 'system';

/** One event per change, written alongside the current-state row in `consents`. */
export function recordConsentEvent(
  ctx: { tenantId: string; userId: string },
  input: { subjectUserId: string; purpose: string; granted: boolean; consentVersion: string; channel: ConsentChannel },
  atMs = now(),
): { noticeVersion: number | null } {
  const noticeVersion = currentNotice(ctx.tenantId)?.version ?? null;
  db.insert(schema.consentEvents)
    .values({
      id: id('cev'),
      tenantId: ctx.tenantId,
      userId: input.subjectUserId,
      purpose: input.purpose,
      granted: input.granted,
      consentVersion: input.consentVersion,
      noticeVersion,
      channel: input.channel,
      actorUserId: ctx.userId,
      at: atMs,
    })
    .run();
  return { noticeVersion };
}

export function consentLedger(tenantId: string, userId: string, limit = 50) {
  return db
    .select()
    .from(schema.consentEvents)
    .where(and(eq(schema.consentEvents.tenantId, tenantId), eq(schema.consentEvents.userId, userId)))
    .orderBy(desc(schema.consentEvents.at))
    .limit(limit)
    .all();
}

/* ============================================================================
   Children and guardians
   ========================================================================= */

type MemberRow = typeof schema.members.$inferSelect;

function today(atMs = now()): string {
  return new Date(atMs).toISOString().slice(0, 10);
}

export function activeGuardianConsent(tenantId: string, memberId: string) {
  return db
    .select()
    .from(schema.guardianConsents)
    .where(
      and(
        eq(schema.guardianConsents.tenantId, tenantId),
        eq(schema.guardianConsents.memberId, memberId),
        eq(schema.guardianConsents.state, 'active'),
      ),
    )
    .orderBy(desc(schema.guardianConsents.recordedAt))
    .get();
}

function memberOfUser(tenantId: string, userId: string): MemberRow | undefined {
  return db
    .select()
    .from(schema.members)
    .where(and(eq(schema.members.tenantId, tenantId), eq(schema.members.userId, userId), isNull(schema.members.deletedAt)))
    .get();
}

export function memberIsChild(member: Pick<MemberRow, 'dob' | 'minorFlag'>, atMs = now()): boolean {
  return isChild({ dob: member.dob, minorFlag: member.minorFlag }, today(atMs));
}

/**
 * Whether this person may give this consent now. Staff and the person alike go
 * through it: a child's optional consent needs a verified guardian on record,
 * and marketing or public visibility is never switched on for a child.
 */
export function consentVerdictFor(tenantId: string, userId: string, purpose: string, granting: boolean): ChildConsentVerdict {
  const member = memberOfUser(tenantId, userId);
  if (!member || !memberIsChild(member)) return 'allowed';
  return childConsentVerdict(purpose, granting, Boolean(activeGuardianConsent(tenantId, member.id)));
}

function guardianView(tenantId: string, member: MemberRow): GuardianStatusView {
  const consent = activeGuardianConsent(tenantId, member.id);
  return {
    isChild: memberIsChild(member),
    basis: member.dob ? 'dob' : member.minorFlag ? 'flag' : 'none',
    minorFlag: member.minorFlag,
    consent: consent
      ? {
          id: consent.id,
          guardianName: consent.guardianName,
          relationship: consent.relationship,
          method: consent.verificationMethod,
          recordedAt: new Date(consent.recordedAt).toISOString(),
        }
      : null,
  };
}

export function guardianStatus(ctx: RequestContext, memberId: string): GuardianStatusView {
  requirePermission(ctx, 'member.view');
  return guardianView(ctx.tenantId, loadMemberInScope(ctx, memberId));
}

export function ownGuardianStatus(tenantId: string, userId: string): { isChild: boolean; consentRecorded: boolean; guardianName: string | null } {
  const member = memberOfUser(tenantId, userId);
  if (!member) return { isChild: false, consentRecorded: false, guardianName: null };
  const consent = activeGuardianConsent(tenantId, member.id);
  return { isChild: memberIsChild(member), consentRecorded: Boolean(consent), guardianName: consent?.guardianName ?? null };
}

export function recordGuardianConsent(ctx: RequestContext, memberId: string, input: GuardianConsentInput): GuardianStatusView {
  requirePermission(ctx, 'member.edit');
  const member = loadMemberInScope(ctx, memberId);
  if (!memberIsChild(member)) throw precondition('This member is not under 18. A guardian’s consent is recorded only for a child.');
  if (activeGuardianConsent(ctx.tenantId, member.id)) throw precondition('A guardian’s consent is already on record. Withdraw it first to record another.');
  const atMs = now();
  const rowId = id('gdc');
  transact(() => {
    db.insert(schema.guardianConsents)
      .values({
        id: rowId,
        tenantId: ctx.tenantId,
        memberId: member.id,
        guardianName: input.guardianName,
        relationship: input.relationship,
        contact: input.contact,
        verificationMethod: input.method,
        verificationNote: input.note,
        state: 'active',
        recordedByUserId: ctx.userId,
        recordedAt: atMs,
        withdrawnAt: null,
        withdrawnByUserId: null,
      })
      .run();
    audit(ctx, {
      action: 'privacy.guardian_consent_recorded',
      entityType: 'member',
      entityId: member.id,
      entityLabel: `${member.firstName} ${member.lastName}`.trim(),
      reason: input.note,
      // The method, never the guardian's contact details.
      after: { method: input.method, relationship: input.relationship },
    });
  });
  return guardianView(ctx.tenantId, member);
}

/**
 * Withdrawing the guardian's consent also withdraws every optional consent the
 * child holds that needed it: the processing those allowed has lost its basis.
 */
export function withdrawGuardianConsent(ctx: RequestContext, memberId: string, note: string): GuardianStatusView & { consentsWithdrawn: string[] } {
  requirePermission(ctx, 'member.edit');
  const member = loadMemberInScope(ctx, memberId);
  const consent = activeGuardianConsent(ctx.tenantId, member.id);
  if (!consent) throw notFound('A guardian’s consent for this member');
  const atMs = now();
  const withdrawn: string[] = [];
  transact(() => {
    db.update(schema.guardianConsents)
      .set({ state: 'withdrawn', withdrawnAt: atMs, withdrawnByUserId: ctx.userId })
      .where(eq(schema.guardianConsents.id, consent.id))
      .run();
    if (member.userId && memberIsChild(member)) withdrawn.push(...withdrawChildOptionalConsents(ctx, member.userId, 'guardian', atMs));
    audit(ctx, {
      action: 'privacy.guardian_consent_withdrawn',
      entityType: 'member',
      entityId: member.id,
      entityLabel: `${member.firstName} ${member.lastName}`.trim(),
      reason: note,
      after: { consentsWithdrawn: withdrawn.join(', ') || 'none' },
    });
  });
  return { ...guardianView(ctx.tenantId, member), consentsWithdrawn: withdrawn };
}

/** Switch off every granted consent a child may not hold without a guardian. */
function withdrawChildOptionalConsents(ctx: RequestContext, userId: string, channel: ConsentChannel, atMs: number): string[] {
  const rows = db
    .select()
    .from(schema.consents)
    .where(and(eq(schema.consents.tenantId, ctx.tenantId), eq(schema.consents.userId, userId), eq(schema.consents.granted, true)))
    .all();
  const off: string[] = [];
  for (const row of rows) {
    if (childConsentVerdict(row.purpose, true, false) === 'allowed') continue;
    const { noticeVersion } = recordConsentEvent(ctx, { subjectUserId: userId, purpose: row.purpose, granted: false, consentVersion: row.version, channel }, atMs);
    db.update(schema.consents).set({ granted: false, updatedAt: atMs, channel, noticeVersion }).where(eq(schema.consents.id, row.id)).run();
    off.push(row.purpose);
  }
  return off;
}

/**
 * Staff mark a member as under 18 when no date of birth is on file. Marking
 * them withdraws marketing and anything else a child may not hold without a
 * guardian, at once (K-141 records that consents given before are not
 * otherwise revisited).
 */
export function setMinorFlag(ctx: RequestContext, memberId: string, input: { minor: boolean; note: string }): GuardianStatusView & { consentsWithdrawn: string[] } {
  requirePermission(ctx, 'member.edit');
  const member = loadMemberInScope(ctx, memberId);
  const atMs = now();
  const withdrawn: string[] = [];
  transact(() => {
    db.update(schema.members).set({ minorFlag: input.minor, updatedAt: atMs }).where(eq(schema.members.id, member.id)).run();
    const updated = { ...member, minorFlag: input.minor };
    if (member.userId && memberIsChild(updated)) {
      const guardian = activeGuardianConsent(ctx.tenantId, member.id);
      // With a guardian on record only what is never allowed for a child goes.
      const rows = db
        .select()
        .from(schema.consents)
        .where(and(eq(schema.consents.tenantId, ctx.tenantId), eq(schema.consents.userId, member.userId), eq(schema.consents.granted, true)))
        .all();
      for (const row of rows) {
        if (childConsentVerdict(row.purpose, true, Boolean(guardian)) === 'allowed') continue;
        const { noticeVersion } = recordConsentEvent(ctx, { subjectUserId: member.userId, purpose: row.purpose, granted: false, consentVersion: row.version, channel: 'console' }, atMs);
        db.update(schema.consents).set({ granted: false, updatedAt: atMs, channel: 'console', noticeVersion }).where(eq(schema.consents.id, row.id)).run();
        withdrawn.push(row.purpose);
      }
    }
    audit(ctx, {
      action: 'privacy.minor_flag_set',
      entityType: 'member',
      entityId: member.id,
      entityLabel: `${member.firstName} ${member.lastName}`.trim(),
      reason: input.note,
      before: { minorFlag: member.minorFlag },
      after: { minorFlag: input.minor, consentsWithdrawn: withdrawn.join(', ') || 'none' },
    });
  });
  const fresh = loadMemberInScope(ctx, memberId);
  return { ...guardianView(ctx.tenantId, fresh), consentsWithdrawn: withdrawn };
}

/* ============================================================================
   Requests: timers, identity, answers, notifications
   ========================================================================= */

export function requestTiming(tenantId: string, row: Pick<PrivacyRequestRow, 'kind' | 'state' | 'submittedAt'>, atMs = now(), sla = slaDaysFor(tenantId)) {
  const dueAt = requestDueAt(row.kind, row.submittedAt, sla);
  return { dueAt, overdue: requestOverdue(row.state, dueAt, atMs) };
}

/** A request the person filed while signed in is verified by that sign-in; one staff raised is not until checked. */
export function identityConfirmed(row: Pick<PrivacyRequestRow, 'requestedByUserId' | 'subjectUserId' | 'identityVerifiedAt'>): boolean {
  return row.requestedByUserId === row.subjectUserId || row.identityVerifiedAt !== null;
}

export function requireIdentityConfirmed(row: PrivacyRequestRow): void {
  if (!identityConfirmed(row)) {
    throw precondition('This request was raised on the person’s behalf. Record how you checked who asked before releasing anything.');
  }
}

function loadRequest(ctx: RequestContext, requestId: string): PrivacyRequestRow {
  const row = db
    .select()
    .from(schema.privacyRequests)
    .where(and(eq(schema.privacyRequests.id, requestId), eq(schema.privacyRequests.tenantId, ctx.tenantId)))
    .get();
  if (!row) throw notFound('That request');
  return row;
}

export function verifyRequestIdentity(ctx: RequestContext, requestId: string, input: IdentityCheckInput) {
  requirePermission(ctx, 'settings.manage');
  const row = loadRequest(ctx, requestId);
  if (!isOpenRequest(row.state)) throw precondition('That request is already closed.');
  const atMs = now();
  transact(() => {
    db.update(schema.privacyRequests)
      .set({ identityVerifiedAt: atMs, identityMethod: input.method, identityNote: input.note, updatedAt: atMs })
      .where(eq(schema.privacyRequests.id, row.id))
      .run();
    audit(ctx, {
      action: 'privacy.identity_verified',
      entityType: 'privacy_request',
      entityId: row.id,
      reason: input.note,
      after: { method: input.method },
    });
  });
  return { identityVerifiedAt: new Date(atMs).toISOString(), method: input.method };
}

const MEMBER_NOTICE: Record<string, { title: string; body: string }> = {
  ready: { title: 'Your data is ready', body: 'The data you asked for is ready in your privacy centre. Confirm it’s you to download it.' },
  completed: { title: 'Your privacy request is complete', body: 'Your gym has answered your privacy request. See the outcome in your privacy centre.' },
  refused: { title: 'Your privacy request was answered', body: 'Your gym has answered your privacy request and could not do what you asked. The reason is in your privacy centre.' },
  in_review: { title: 'Your privacy request is being looked at', body: 'Your gym has started on your privacy request. You can follow it in your privacy centre.' },
};

/**
 * Tell the person, in the app, that their request moved. In-app only: it
 * needs no consent and sends nothing outside the product, and the message
 * says no more than that something changed.
 */
export function notifyRequestUpdate(tenantId: string, requestId: string, event: keyof typeof MEMBER_NOTICE): void {
  const row = db
    .select()
    .from(schema.privacyRequests)
    .where(and(eq(schema.privacyRequests.id, requestId), eq(schema.privacyRequests.tenantId, tenantId)))
    .get();
  if (!row) return;
  const text = MEMBER_NOTICE[event]!;
  queueNotification({
    tenantId,
    userId: row.subjectUserId,
    memberId: row.subjectMemberId,
    channel: 'in_app',
    purpose: 'transactional',
    source: 'system',
    sourceId: row.id,
    dedupeKey: `privacy:${row.id}:${event}`,
    kind: 'privacy',
    title: text.title,
    body: text.body,
    link: '/privacy',
  });
}

/** What a member files from the privacy centre: an access summary, an export, a grievance or a nomination. */
export function submitMemberRequest(ctx: RequestContext, input: MemberRequestInput) {
  if (ctx.impersonatorId) throw forbidden('A support session cannot file a privacy request for the account it is using.');
  const result = submitPrivacyRequest(ctx, {
    subjectUserId: ctx.userId,
    kind: input.kind,
    reason: 'reason' in input ? (input.reason ?? null) : null,
    ...(input.kind === 'nomination'
      ? { nominee: { name: input.nomineeName, contact: input.nomineeContact, relationship: input.nomineeRelationship } }
      : {}),
  });
  if (result.created) {
    audit(ctx, {
      action: `privacy.${input.kind}_requested`,
      entityType: 'privacy_request',
      entityId: result.requestId,
      entityLabel: ctx.name,
      // The kind, never a grievance's text or a nominee's details.
      after: { kind: input.kind },
    });
  }
  return result;
}

/**
 * Close an access, grievance or nomination request with a written answer the
 * member reads. Exports, deletions and corrections keep their own endpoints,
 * which do the work as well as closing.
 */
export function respondToRequest(ctx: RequestContext, requestId: string, input: RequestResponseInput) {
  requirePermission(ctx, 'settings.manage');
  const row = loadRequest(ctx, requestId);
  if (!['access', 'grievance', 'nomination'].includes(row.kind)) {
    throw invalid('Answer this kind of request from its own action (build the export, erase, or decide the correction).');
  }
  if (!isOpenRequest(row.state)) throw precondition('That request is already closed.');
  if (row.state === 'on_hold') throw precondition('That request is blocked by a legal hold. Release the hold before answering it.');
  if (row.kind === 'access' && input.decision === 'completed' && !row.artifactId) {
    throw precondition('Build the summary before closing an access request.');
  }
  const atMs = now();
  transact(() => {
    db.update(schema.privacyRequests)
      .set({
        state: input.decision,
        reviewedAt: row.reviewedAt ?? atMs,
        reviewedByUserId: row.reviewedByUserId ?? ctx.userId,
        completedAt: atMs,
        completedByUserId: ctx.userId,
        outcomeNote: input.note,
        updatedAt: atMs,
      })
      .where(eq(schema.privacyRequests.id, row.id))
      .run();
    audit(ctx, {
      action: input.decision === 'completed' ? 'privacy.request_completed' : 'privacy.request_refused',
      entityType: 'privacy_request',
      entityId: row.id,
      reason: input.note,
      before: { state: row.state },
      after: { state: input.decision, kind: row.kind },
    });
  });
  notifyRequestUpdate(ctx.tenantId, row.id, input.decision);
  return { state: input.decision };
}

/**
 * The access summary (DPDP Act s. 11): what is held about the person, by
 * category, how many records, what it is used for, and who it is shared with.
 * Counts and purposes, not the records themselves: the export is the copy.
 */
export function buildAccessSummary(ctx: RequestContext, requestId: string) {
  requirePermission(ctx, 'settings.manage');
  const row = loadRequest(ctx, requestId);
  if (row.kind !== 'access') throw invalid('That request is not an access request.');
  if (!isOpenRequest(row.state)) throw precondition('That request is already closed.');
  requireIdentityConfirmed(row);
  const atMs = now();
  const memberId = row.subjectMemberId;
  // Every table counted here has tenant_id and member_id columns.
  const count = (table: MemberScopedTable): number =>
    memberId
      ? Number(
          db
            .select({ n: sql<number>`count(*)` })
            .from(table)
            .where(and(eq(table.tenantId, ctx.tenantId), eq(table.memberId, memberId)))
            .get()?.n ?? 0,
        )
      : 0;
  const { checkIns, bookings, invoices, payments, measurements, dailyMetrics, workouts, progressPhotos, healthNotes } = schema;
  const consents = db
    .select({ purpose: schema.consents.purpose, granted: schema.consents.granted })
    .from(schema.consents)
    .where(and(eq(schema.consents.tenantId, ctx.tenantId), eq(schema.consents.userId, row.subjectUserId)))
    .all();
  const payload = {
    kind: 'access_summary',
    generatedAt: new Date(atMs).toISOString(),
    categories: [
      { category: 'Identity and contact', records: 1, purpose: 'Running your membership and reaching you about it.' },
      { category: 'Memberships, invoices and payments', records: count(invoices) + count(payments), purpose: 'Billing, receipts and the gym’s accounts.' },
      { category: 'Visits and bookings', records: count(checkIns) + count(bookings), purpose: 'Letting you in, booking classes and keeping the floor safe.' },
      { category: 'Training', records: count(workouts), purpose: 'Your programme and progress.' },
      { category: 'Health', records: count(measurements) + count(dailyMetrics) + count(healthNotes) + count(progressPhotos), purpose: 'Coaching you safely. Seen only by you, your assigned trainer and the owner.' },
    ],
    consents,
    sharedWith: [
      'Payment providers, for payments you make.',
      'Message providers (SMS, email, WhatsApp), only for messages you have agreed to or that your membership needs.',
    ],
    notice: 'This summary lists what the gym holds about you and why. Ask for an export to get a copy of the records themselves.',
  };
  const serialised = JSON.stringify(payload);
  const checksum = createHash('sha256').update(serialised).digest('hex');
  const artifactId = id('pka');
  transact(() => {
    db.insert(schema.privacyArtifacts)
      .values({ id: artifactId, tenantId: ctx.tenantId, requestId: row.id, format: 'summary', payload, byteSize: Buffer.byteLength(serialised, 'utf8'), checksum, generatedByUserId: ctx.userId, generatedAt: atMs })
      .run();
    db.update(schema.privacyRequests)
      .set({ artifactId, state: 'in_review', reviewedAt: row.reviewedAt ?? atMs, reviewedByUserId: row.reviewedByUserId ?? ctx.userId, updatedAt: atMs })
      .where(eq(schema.privacyRequests.id, row.id))
      .run();
    audit(ctx, { action: 'privacy.summary_generated', entityType: 'privacy_request', entityId: row.id, after: { artifactId, checksum } });
  });
  notifyRequestUpdate(ctx.tenantId, row.id, 'ready');
  return { artifactId, checksum };
}

/* ============================================================================
   One-time downloads
   ========================================================================= */

function hashGrantToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/**
 * A link the person can use once, for a few minutes, to download their own
 * package. Issued only to the person the data is about, only in a session
 * that proved who it is recently (`requireFreshAuth` at the route), never in a
 * support session.
 */
export function issueDownloadLink(ctx: RequestContext, requestId: string, proveIdentity: () => void): DownloadLinkView {
  if (ctx.impersonatorId) throw forbidden('A support session cannot download the data package of the account it is using.');
  const row = db
    .select()
    .from(schema.privacyRequests)
    .where(
      and(
        eq(schema.privacyRequests.id, requestId),
        eq(schema.privacyRequests.tenantId, ctx.tenantId),
        eq(schema.privacyRequests.subjectUserId, ctx.userId),
        inArray(schema.privacyRequests.kind, ['export', 'access']),
      ),
    )
    .get();
  if (!row || !row.artifactId || row.state === 'refused') throw notFound('A data package for that request');
  const artifact = db
    .select({ id: schema.privacyArtifacts.id, payload: schema.privacyArtifacts.payload })
    .from(schema.privacyArtifacts)
    .where(and(eq(schema.privacyArtifacts.id, row.artifactId), eq(schema.privacyArtifacts.tenantId, ctx.tenantId), eq(schema.privacyArtifacts.requestId, row.id)))
    .get();
  if (!artifact) throw notFound('A data package for that request');
  if ((artifact.payload as { removed?: boolean } | null)?.removed) {
    throw precondition('That package was removed under the gym’s retention policy. Ask for a new export.');
  }
  proveIdentity();
  const atMs = now();
  const minutes = settingsRow(ctx.tenantId)?.downloadLinkMinutes ?? DEFAULT_DOWNLOAD_MINUTES;
  const raw = token(32);
  const grantId = id('pdg');
  const expiresAt = atMs + minutes * MINUTE;
  transact(() => {
    db.insert(schema.privacyDownloadGrants)
      .values({ id: grantId, tenantId: ctx.tenantId, requestId: row.id, artifactId: artifact.id, userId: ctx.userId, tokenHash: hashGrantToken(raw), expiresAt, usedAt: null, createdAt: atMs })
      .run();
    audit(ctx, { action: 'privacy.download_link_issued', entityType: 'privacy_request', entityId: row.id, entityLabel: ctx.name, after: { grantId, expiresAt: new Date(expiresAt).toISOString() } });
  });
  return { grantId, url: `/v1/me/privacy/downloads/${grantId}?token=${raw}`, expiresAt: new Date(expiresAt).toISOString() };
}

/**
 * Redeem a link. Someone else's link is "not found" (so ids cannot be
 * probed), a wrong token is refused, and a used or expired one is gone.
 */
export function redeemDownloadLink(ctx: RequestContext, grantId: string, rawToken: string) {
  if (ctx.impersonatorId) throw forbidden('A support session cannot download the data package of the account it is using.');
  const grant = db
    .select()
    .from(schema.privacyDownloadGrants)
    .where(and(eq(schema.privacyDownloadGrants.id, grantId), eq(schema.privacyDownloadGrants.tenantId, ctx.tenantId)))
    .get();
  if (!grant || grant.userId !== ctx.userId) throw notFound('That download');
  if (!constantTimeEqual(hashGrantToken(rawToken), grant.tokenHash)) {
    audit(ctx, { action: 'privacy.download_refused', entityType: 'privacy_request', entityId: grant.requestId, reason: 'Wrong download token' });
    throw forbidden('That download link is not valid.');
  }
  const atMs = now();
  if (grant.usedAt !== null) throw precondition('That download link has been used. Ask for a new one.');
  if (atMs > grant.expiresAt) throw precondition('That download link has expired. Ask for a new one.');
  const artifact = db
    .select()
    .from(schema.privacyArtifacts)
    .where(and(eq(schema.privacyArtifacts.id, grant.artifactId), eq(schema.privacyArtifacts.tenantId, ctx.tenantId)))
    .get();
  if (!artifact || (artifact.payload as { removed?: boolean } | null)?.removed) throw notFound('That download');
  // Spend the link first, in one statement that only succeeds once, so two
  // presses at the same moment cannot both download.
  const spent = db
    .update(schema.privacyDownloadGrants)
    .set({ usedAt: atMs })
    .where(and(eq(schema.privacyDownloadGrants.id, grant.id), isNull(schema.privacyDownloadGrants.usedAt)))
    .run();
  if (spent.changes !== 1) throw precondition('That download link has been used. Ask for a new one.');
  audit(ctx, {
    action: 'privacy.export_downloaded',
    entityType: 'privacy_request',
    entityId: grant.requestId,
    entityLabel: ctx.name,
    after: { artifactId: artifact.id, checksum: artifact.checksum, grantId: grant.id },
  });
  const kind = artifact.format === 'summary' ? 'summary' : 'data';
  return {
    fileName: `shark-fitness-${kind}-${new Date(artifact.generatedAt).toISOString().slice(0, 10)}.json`,
    checksum: artifact.checksum,
    body: JSON.stringify(artifact.payload, null, 2),
  };
}

/* ============================================================================
   The console's queue, with timers
   ========================================================================= */

export function requestQueueExtras(tenantId: string, rows: PrivacyRequestRow[], atMs = now()) {
  const sla = slaDaysFor(tenantId);
  return new Map(
    rows.map((row) => {
      const timing = requestTiming(tenantId, row, atMs, sla);
      return [
        row.id,
        {
          dueAt: timing.dueAt ? new Date(timing.dueAt).toISOString() : null,
          overdue: timing.overdue,
          timerSet: sla[row.kind] !== null && sla[row.kind] !== undefined,
          identityConfirmed: identityConfirmed(row),
        },
      ] as const;
    }),
  );
}

/** Open requests that are overdue, oldest first: the owner's "late" list. */
export function overdueRequests(tenantId: string, atMs = now()) {
  const rows = db
    .select()
    .from(schema.privacyRequests)
    .where(and(eq(schema.privacyRequests.tenantId, tenantId), ne(schema.privacyRequests.state, 'completed'), ne(schema.privacyRequests.state, 'refused')))
    .orderBy(asc(schema.privacyRequests.submittedAt))
    .all();
  const sla = slaDaysFor(tenantId);
  return rows.filter((row) => requestTiming(tenantId, row, atMs, sla).overdue);
}
