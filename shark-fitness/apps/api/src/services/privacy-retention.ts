import { and, desc, eq, isNull, ne, or } from 'drizzle-orm';
import { RETENTION_CATEGORIES, isoDayPlusDays, retentionElapsed, type RetentionCategory } from '@shark/domain';
import type { RetentionPreviewView } from '@shark/contracts/privacy';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { requirePermission, type RequestContext } from '../lib/context.js';
import { id } from '../lib/ids.js';
import { now } from '../lib/time.js';
import { anonymisationPlan, pseudonymFor } from './privacy.js';
import { erasePhotosOf } from './progress-photos.js';
import { retentionDaysFor } from './privacy-rights.js';

/**
 * Personal-data retention (S11).
 *
 * Each category has a period the owner sets (privacy_settings.retention_days),
 * and every period is null — keep — until they do. The product never chooses
 * one: how long a gym must or may keep records is a legal and business
 * decision (docs/phases/S11/PHASE-NOTES-privacy.md, "to confirm with counsel").
 *
 * The same function previews (dry run: counts only) and applies. Both are
 * recorded in `retention_runs` and the audit trail. A person under a legal
 * hold, or with an open privacy request, is always skipped and counted as
 * skipped, so the preview says why a record stays.
 *
 * What "former member" means: a member whose memberships have all ended (none
 * active or frozen), counted from the last end date, the same rule erasure
 * uses (services/privacy.ts evaluateRetention).
 */

type Mode = 'dry_run' | 'applied';
type MemberRow = typeof schema.members.$inferSelect;

interface CategoryResult {
  category: RetentionCategory;
  days: number | null;
  notSet: boolean;
  eligible: number;
  skippedForLegalHold: number;
  skippedForOpenRequest: number;
  applied: number;
}

const LIVE_STATES = ['active', 'frozen'];

function formerMembers(tenantId: string): Array<{ member: MemberRow; endedOn: string }> {
  const members = db
    .select()
    .from(schema.members)
    .where(and(eq(schema.members.tenantId, tenantId), isNull(schema.members.deletedAt)))
    .all();
  const memberships = db
    .select({ memberId: schema.memberships.memberId, state: schema.memberships.state, endsOn: schema.memberships.endsOn })
    .from(schema.memberships)
    .where(eq(schema.memberships.tenantId, tenantId))
    .all();
  const byMember = new Map<string, typeof memberships>();
  for (const row of memberships) {
    const list = byMember.get(row.memberId) ?? [];
    list.push(row);
    byMember.set(row.memberId, list);
  }
  const out: Array<{ member: MemberRow; endedOn: string }> = [];
  for (const member of members) {
    const rows = byMember.get(member.id) ?? [];
    if (rows.length === 0 || rows.some((row) => LIVE_STATES.includes(row.state))) continue;
    const endedOn = rows.map((row) => row.endsOn).filter((value): value is string => Boolean(value)).sort().at(-1);
    if (endedOn) out.push({ member, endedOn });
  }
  return out;
}

function onLegalHold(tenantId: string, member: Pick<MemberRow, 'id' | 'userId'>): boolean {
  return Boolean(
    db
      .select({ id: schema.legalHolds.id })
      .from(schema.legalHolds)
      .where(
        and(
          eq(schema.legalHolds.tenantId, tenantId),
          isNull(schema.legalHolds.releasedAt),
          member.userId
            ? or(eq(schema.legalHolds.subjectMemberId, member.id), eq(schema.legalHolds.subjectUserId, member.userId))
            : eq(schema.legalHolds.subjectMemberId, member.id),
        ),
      )
      .get(),
  );
}

function hasOpenRequest(tenantId: string, userId: string | null): boolean {
  if (!userId) return false;
  return Boolean(
    db
      .select({ id: schema.privacyRequests.id })
      .from(schema.privacyRequests)
      .where(
        and(
          eq(schema.privacyRequests.tenantId, tenantId),
          eq(schema.privacyRequests.subjectUserId, userId),
          ne(schema.privacyRequests.state, 'completed'),
          ne(schema.privacyRequests.state, 'refused'),
        ),
      )
      .get(),
  );
}

function alreadyPseudonymised(member: MemberRow): boolean {
  return member.firstName.startsWith('Former member');
}

function countRows(tenantId: string, memberId: string): number {
  const measurements = db.select({ id: schema.measurements.id }).from(schema.measurements).where(and(eq(schema.measurements.tenantId, tenantId), eq(schema.measurements.memberId, memberId))).all().length;
  const metrics = db.select({ id: schema.dailyMetrics.id }).from(schema.dailyMetrics).where(and(eq(schema.dailyMetrics.tenantId, tenantId), eq(schema.dailyMetrics.memberId, memberId))).all().length;
  const notes = db.select({ id: schema.healthNotes.id }).from(schema.healthNotes).where(and(eq(schema.healthNotes.tenantId, tenantId), eq(schema.healthNotes.memberId, memberId))).all().length;
  return measurements + metrics + notes;
}

function livePhotos(tenantId: string, memberId: string): number {
  return db
    .select({ id: schema.progressPhotos.id })
    .from(schema.progressPhotos)
    .where(and(eq(schema.progressPhotos.tenantId, tenantId), eq(schema.progressPhotos.memberId, memberId), isNull(schema.progressPhotos.deletedAt)))
    .all().length;
}

/** Overwrite a former member's identity in place, as erasure does; their books and visits stay. */
function pseudonymiseMember(tenantId: string, member: MemberRow, atMs: number): void {
  const subject = member.userId ?? `member:${member.id}`;
  const plan = anonymisationPlan(tenantId, subject, member.id);
  const memberPatch: Record<string, unknown> = { updatedAt: atMs };
  const userPatch: Record<string, unknown> = { updatedAt: atMs };
  for (const overwrite of plan.overwrites) {
    if (overwrite.table === 'members') memberPatch[overwrite.field] = overwrite.to;
    if (overwrite.table === 'users') userPatch[overwrite.field] = overwrite.to;
  }
  db.update(schema.members).set(memberPatch).where(eq(schema.members.id, member.id)).run();
  if (member.userId) {
    db.update(schema.users).set({ ...userPatch, accountState: 'erased' }).where(and(eq(schema.users.id, member.userId), eq(schema.users.tenantId, tenantId))).run();
    db.update(schema.sessions).set({ revokedAt: atMs }).where(and(eq(schema.sessions.userId, member.userId), isNull(schema.sessions.revokedAt))).run();
  }
  db.update(schema.guardianConsents)
    .set({ guardianName: pseudonymFor(subject), contact: null })
    .where(and(eq(schema.guardianConsents.tenantId, tenantId), eq(schema.guardianConsents.memberId, member.id)))
    .run();
}

function deleteHealth(tenantId: string, memberId: string): void {
  db.delete(schema.measurements).where(and(eq(schema.measurements.tenantId, tenantId), eq(schema.measurements.memberId, memberId))).run();
  db.delete(schema.dailyMetrics).where(and(eq(schema.dailyMetrics.tenantId, tenantId), eq(schema.dailyMetrics.memberId, memberId))).run();
  db.delete(schema.healthNotes).where(and(eq(schema.healthNotes.tenantId, tenantId), eq(schema.healthNotes.memberId, memberId))).run();
}

function formerMemberCategory(
  tenantId: string,
  category: 'former_member_profile' | 'former_member_health' | 'former_member_photos',
  days: number | null,
  mode: Mode,
  atMs: number,
): CategoryResult {
  const result: CategoryResult = { category, days, notSet: days === null, eligible: 0, skippedForLegalHold: 0, skippedForOpenRequest: 0, applied: 0 };
  if (days === null) return result;
  for (const { member, endedOn } of formerMembers(tenantId)) {
    if (!retentionElapsed(isoDayPlusDays(endedOn, 0), days, atMs)) continue;
    const hasData =
      category === 'former_member_profile'
        ? !alreadyPseudonymised(member)
        : category === 'former_member_health'
          ? countRows(tenantId, member.id) > 0
          : livePhotos(tenantId, member.id) > 0;
    if (!hasData) continue;
    if (onLegalHold(tenantId, member)) {
      result.skippedForLegalHold += 1;
      continue;
    }
    if (hasOpenRequest(tenantId, member.userId)) {
      result.skippedForOpenRequest += 1;
      continue;
    }
    result.eligible += 1;
    if (mode === 'applied') {
      if (category === 'former_member_profile') pseudonymiseMember(tenantId, member, atMs);
      else if (category === 'former_member_health') deleteHealth(tenantId, member.id);
      else erasePhotosOf(member.id, atMs);
      result.applied += 1;
    }
  }
  return result;
}

function leadsCategory(tenantId: string, days: number | null, mode: Mode, atMs: number): CategoryResult {
  const result: CategoryResult = { category: 'unconverted_leads', days, notSet: days === null, eligible: 0, skippedForLegalHold: 0, skippedForOpenRequest: 0, applied: 0 };
  if (days === null) return result;
  const leads = db
    .select()
    .from(schema.leads)
    .where(and(eq(schema.leads.tenantId, tenantId), isNull(schema.leads.convertedMemberId), isNull(schema.leads.memberId)))
    .all();
  for (const lead of leads) {
    if (lead.name.startsWith('Former lead')) continue;
    const last = Math.max(lead.updatedAt, lead.lastTouchedAt ?? 0);
    if (!retentionElapsed(last, days, atMs)) continue;
    result.eligible += 1;
    if (mode === 'applied') {
      db.update(schema.leads)
        .set({
          name: `Former lead ${lead.id.slice(-4)}`,
          phone: null,
          email: null,
          phoneNormalized: null,
          emailNormalized: null,
          goal: null,
          preferredTime: null,
          trialPreferredTime: null,
          nextActionLabel: null,
          updatedAt: atMs,
        })
        .where(eq(schema.leads.id, lead.id))
        .run();
      result.applied += 1;
    }
  }
  return result;
}

function packagesCategory(tenantId: string, days: number | null, mode: Mode, atMs: number): CategoryResult {
  const result: CategoryResult = { category: 'privacy_packages', days, notSet: days === null, eligible: 0, skippedForLegalHold: 0, skippedForOpenRequest: 0, applied: 0 };
  if (days === null) return result;
  const artifacts = db.select().from(schema.privacyArtifacts).where(eq(schema.privacyArtifacts.tenantId, tenantId)).all();
  for (const artifact of artifacts) {
    if ((artifact.payload as { removed?: boolean } | null)?.removed) continue;
    if (!retentionElapsed(artifact.generatedAt, days, atMs)) continue;
    result.eligible += 1;
    if (mode === 'applied') {
      // The record that a package was built, its checksum and size stay; the data in it goes.
      db.update(schema.privacyArtifacts)
        .set({ payload: { removed: true, removedAt: new Date(atMs).toISOString(), reason: 'retention' } })
        .where(eq(schema.privacyArtifacts.id, artifact.id))
        .run();
      db.update(schema.privacyDownloadGrants)
        .set({ usedAt: atMs })
        .where(and(eq(schema.privacyDownloadGrants.artifactId, artifact.id), isNull(schema.privacyDownloadGrants.usedAt)))
        .run();
      result.applied += 1;
    }
  }
  return result;
}

/**
 * Run (or preview) every category for one gym. `ctx` is the owner for a
 * preview or a manual run, or the scheduler's system context.
 */
export function runRetention(ctx: RequestContext, mode: Mode, atMs = now()): RetentionPreviewView {
  const days = retentionDaysFor(ctx.tenantId);
  const runId = id('rtn');
  let categories: CategoryResult[] = [];
  transact(() => {
    categories = RETENTION_CATEGORIES.map((category) => {
      const d = days[category] ?? null;
      if (category === 'unconverted_leads') return leadsCategory(ctx.tenantId, d, mode, atMs);
      if (category === 'privacy_packages') return packagesCategory(ctx.tenantId, d, mode, atMs);
      return formerMemberCategory(ctx.tenantId, category, d, mode, atMs);
    });
    db.insert(schema.retentionRuns)
      .values({ id: runId, tenantId: ctx.tenantId, mode, result: categories, runByUserId: ctx.userId === 'system' ? null : ctx.userId, at: atMs })
      .run();
    audit(ctx, {
      action: mode === 'applied' ? 'privacy.retention_applied' : 'privacy.retention_previewed',
      entityType: 'retention_run',
      entityId: runId,
      entityLabel: mode === 'applied' ? 'Retention run' : 'Retention preview',
      after: Object.fromEntries(categories.map((row) => [row.category, row.notSet ? 'not set' : `${mode === 'applied' ? row.applied : row.eligible}`])),
    });
  });
  return { runId, mode, at: new Date(atMs).toISOString(), categories };
}

export function previewRetention(ctx: RequestContext): RetentionPreviewView {
  requirePermission(ctx, 'settings.manage');
  return runRetention(ctx, 'dry_run');
}

export function listRetentionRuns(ctx: RequestContext): { runs: RetentionPreviewView[] } {
  requirePermission(ctx, 'settings.manage');
  const rows = db
    .select()
    .from(schema.retentionRuns)
    .where(eq(schema.retentionRuns.tenantId, ctx.tenantId))
    .orderBy(desc(schema.retentionRuns.at))
    .limit(20)
    .all();
  return {
    runs: rows.map((row) => ({ runId: row.id, mode: row.mode as Mode, at: new Date(row.at).toISOString(), categories: row.result as CategoryResult[] })),
  };
}

/** Gyms where the owner has set at least one period: the only ones the daily job touches. */
export function tenantsWithRetention(): string[] {
  return db
    .select({ tenantId: schema.privacySettings.tenantId, retentionDays: schema.privacySettings.retentionDays })
    .from(schema.privacySettings)
    .all()
    .filter((row) => Object.values(row.retentionDays ?? {}).some((value) => value !== null))
    .map((row) => row.tenantId);
}
