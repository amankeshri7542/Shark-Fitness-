import { createHash } from 'node:crypto';
import { and, desc, eq, gte } from 'drizzle-orm';
import { aggregateDays, planDayWrite, type WearableSample, type WearableSource } from '@shark/domain';
import type { WearableImportResult, WearableImportView, WearablesView } from '@shark/contracts/community';
import { db, schema, transact } from '../../db/client.js';
import { audit } from '../../lib/audit.js';
import type { RequestContext } from '../../lib/context.js';
import { AppError, forbidden, notFound } from '../../lib/errors.js';
import { id } from '../../lib/ids.js';
import { DAY, addDays, isoDate, now } from '../../lib/time.js';
import { branchTimeZone } from '../../lib/branch-time.js';
import { parseAppleHealth, type ParseLimits } from './apple-health.js';
import { parseHealthConnect } from './health-connect.js';
import { WearableFileError } from './zip.js';

/**
 * Wearable imports (S08): a member uploads the file their phone exports and
 * the server reads steps and sleep out of it. No paid API, no account linking,
 * nothing that runs on its own.
 *
 * The file adapters are pluggable: each turns bytes into samples
 * (`WearableSample`), and everything after that — the per-day figures, the
 * collision rules with what the member typed, the import record — is shared.
 * Adding a source is one entry in ADAPTERS.
 *
 * Rules that hold whatever the adapter:
 * - Nothing is read without the member's `health_data` consent.
 * - The same file twice is one import: its checksum finds the earlier result.
 * - Only steps and sleep are written, and only for the last WINDOW_DAYS days
 *   up to today; a figure the member typed is never overwritten.
 * - A refused file is still recorded (with a stable code), so the member can
 *   see what happened to it.
 */

type Adapter = (bytes: Buffer, limits: ParseLimits) => Promise<WearableSample[]>;

const ADAPTERS: Record<WearableSource, Adapter> = {
  health_connect: parseHealthConnect,
  apple_health: parseAppleHealth,
};

export const HEALTH_CONSENT_PURPOSE = 'health_data';
export const MAX_WEARABLE_UPLOAD_BYTES = 20 * 1024 * 1024;
export const WINDOW_DAYS = 365;
const MAX_SAMPLES = 1_000_000;
const RECENT_IMPORTS = 10;
const RECENT_DAYS = 14;

type ImportRow = typeof schema.wearableImports.$inferSelect;
type Member = typeof schema.members.$inferSelect;

function memberOf(ctx: RequestContext): Member {
  if (!ctx.memberId) throw forbidden('This is for members.');
  const member = db
    .select()
    .from(schema.members)
    .where(and(eq(schema.members.id, ctx.memberId), eq(schema.members.tenantId, ctx.tenantId)))
    .get();
  if (!member) throw notFound('Your membership');
  return member;
}

function healthConsent(ctx: RequestContext): boolean {
  const row = db
    .select({ granted: schema.consents.granted })
    .from(schema.consents)
    .where(
      and(
        eq(schema.consents.tenantId, ctx.tenantId),
        eq(schema.consents.userId, ctx.userId),
        eq(schema.consents.purpose, HEALTH_CONSENT_PURPOSE),
      ),
    )
    .get();
  return row?.granted === true;
}

function importView(row: ImportRow): WearableImportView {
  return {
    id: row.id,
    source: row.source as WearableSource,
    state: row.state as 'completed' | 'failed',
    errorCode: row.errorCode,
    createdAt: new Date(row.createdAt).toISOString(),
    daysFound: row.daysFound,
    created: row.created,
    updated: row.updated,
    unchanged: row.unchanged,
    kept: row.kept,
    rejected: row.rejected,
    outOfRange: row.outOfRange,
    firstDate: row.firstDate,
    lastDate: row.lastDate,
  };
}

export function wearablesView(ctx: RequestContext): WearablesView {
  const member = memberOf(ctx);
  const today = isoDate(now(), branchTimeZone(ctx.tenantId, member.homeBranchId));
  const imports = db
    .select()
    .from(schema.wearableImports)
    .where(and(eq(schema.wearableImports.tenantId, ctx.tenantId), eq(schema.wearableImports.memberId, member.id)))
    .orderBy(desc(schema.wearableImports.createdAt))
    .limit(RECENT_IMPORTS)
    .all();
  const days = db
    .select()
    .from(schema.dailyMetrics)
    .where(
      and(
        eq(schema.dailyMetrics.tenantId, ctx.tenantId),
        eq(schema.dailyMetrics.memberId, member.id),
        gte(schema.dailyMetrics.onDate, addDays(today, -(RECENT_DAYS - 1))),
      ),
    )
    .orderBy(desc(schema.dailyMetrics.onDate))
    .all()
    .filter((row) => row.steps !== null || row.sleepMin !== null)
    .map((row) => ({ date: row.onDate, steps: row.steps, sleepMin: row.sleepMin, source: row.lastSource }));

  return {
    consentGranted: healthConsent(ctx),
    maxUploadBytes: MAX_WEARABLE_UPLOAD_BYTES,
    windowDays: WINDOW_DAYS,
    imports: imports.map(importView),
    days,
  };
}

export async function importWearableFile(
  ctx: RequestContext,
  input: { source: WearableSource; bytes: Buffer },
): Promise<WearableImportResult> {
  const member = memberOf(ctx);
  if (!healthConsent(ctx)) {
    throw new AppError('PRECONDITION_FAILED', 'Turn on “Import steps and sleep from your phone” in your privacy settings first.', {
      details: { code: 'HEALTH_CONSENT_REQUIRED' },
    });
  }
  if (input.bytes.length > MAX_WEARABLE_UPLOAD_BYTES) {
    throw new AppError('PAYLOAD_TOO_LARGE', 'That file is over 20 MB.');
  }

  const sha = createHash('sha256').update(input.bytes).digest('hex');
  const earlierImport = (): ImportRow | undefined =>
    db
      .select()
      .from(schema.wearableImports)
      .where(
        and(
          eq(schema.wearableImports.tenantId, ctx.tenantId),
          eq(schema.wearableImports.memberId, member.id),
          eq(schema.wearableImports.source, input.source),
          eq(schema.wearableImports.fileSha256, sha),
          eq(schema.wearableImports.state, 'completed'),
        ),
      )
      .get();
  const earlier = earlierImport();
  if (earlier) return { import: importView(earlier), repeated: true, collisions: 0 };

  const atMs = now();
  const today = isoDate(atMs, branchTimeZone(ctx.tenantId, member.homeBranchId));
  const firstDay = addDays(today, -(WINDOW_DAYS - 1));
  // Two days of slack either side: a sample's own offset decides its day, and
  // the window is applied to days, below.
  const limits: ParseLimits = { fromMs: atMs - (WINDOW_DAYS + 2) * DAY, toMs: atMs + 2 * DAY, maxSamples: MAX_SAMPLES };

  let samples: WearableSample[];
  try {
    samples = await ADAPTERS[input.source](input.bytes, limits);
  } catch (error) {
    const code = error instanceof WearableFileError ? error.code : 'UNREADABLE';
    const message = error instanceof WearableFileError ? error.message : 'That file could not be read.';
    const row = recordImport(ctx, member.id, input, sha, atMs, { state: 'failed', errorCode: code });
    audit(ctx, {
      action: 'wearables.import_refused',
      entityType: 'wearable_import',
      entityId: row.id,
      after: { source: input.source, code, byteSize: input.bytes.length },
    });
    throw new AppError('VALIDATION_FAILED', message, { details: { code, importId: row.id } });
  }

  const { days, rejected } = aggregateDays(samples);
  const inWindow = days.filter((day) => day.date >= firstDay && day.date <= today);
  const outOfRange = days.length - inWindow.length;

  if (inWindow.length === 0) {
    const row = recordImport(ctx, member.id, input, sha, atMs, {
      state: 'failed',
      errorCode: 'NO_DATA',
      rejected: rejected.length,
      outOfRange,
      daysFound: days.length,
    });
    audit(ctx, {
      action: 'wearables.import_refused',
      entityType: 'wearable_import',
      entityId: row.id,
      after: { source: input.source, code: 'NO_DATA', byteSize: input.bytes.length },
    });
    throw new AppError('VALIDATION_FAILED', `That file has no steps or sleep from the last ${WINDOW_DAYS} days.`, {
      details: { code: 'NO_DATA', importId: row.id },
    });
  }

  const counts = { created: 0, updated: 0, unchanged: 0, kept: 0 };
  let collisions = 0;
  const outcome = transact((): { row: ImportRow; repeated: boolean } => {
    // The same file sent twice at once: whichever finishes parsing second
    // finds the first one's record here, inside the write lock, and writes
    // nothing.
    const raced = earlierImport();
    if (raced) return { row: raced, repeated: true };
    for (const day of inWindow) {
      const existing = db
        .select()
        .from(schema.dailyMetrics)
        .where(
          and(
            eq(schema.dailyMetrics.tenantId, ctx.tenantId),
            eq(schema.dailyMetrics.memberId, member.id),
            eq(schema.dailyMetrics.onDate, day.date),
          ),
        )
        .get();
      const plan = planDayWrite(existing ?? null, day, input.source);
      counts[plan.outcome] += 1;
      if (plan.collision) collisions += 1;
      if (!existing) {
        db.insert(schema.dailyMetrics)
          .values({
            id: id('dmt'),
            tenantId: ctx.tenantId,
            memberId: member.id,
            onDate: day.date,
            steps: plan.steps,
            sleepMin: plan.sleepMin,
            lastSource: input.source,
            duplicateSource: null,
            updatedAt: atMs,
          })
          .run();
        continue;
      }
      if (plan.outcome === 'unchanged' && !plan.collision) continue;
      const sameSource = existing.lastSource === input.source;
      db.update(schema.dailyMetrics)
        .set({
          steps: plan.steps,
          sleepMin: plan.sleepMin,
          // The row's author stays whoever wrote it first; this file only
          // filled its gaps. A clash with another app is flagged, as the
          // manual metrics route does.
          lastSource: sameSource || existing.lastSource === null ? input.source : existing.lastSource,
          duplicateSource: plan.collision ? input.source : existing.duplicateSource,
          updatedAt: atMs,
        })
        .where(and(eq(schema.dailyMetrics.id, existing.id), eq(schema.dailyMetrics.tenantId, ctx.tenantId)))
        .run();
    }
    const dates = inWindow.map((day) => day.date);
    const record = recordImport(ctx, member.id, input, sha, atMs, {
      state: 'completed',
      errorCode: null,
      daysFound: days.length,
      ...counts,
      rejected: rejected.length,
      outOfRange,
      firstDate: dates[0] ?? null,
      lastDate: dates[dates.length - 1] ?? null,
    });
    audit(ctx, {
      action: 'wearables.imported',
      entityType: 'wearable_import',
      entityId: record.id,
      after: { source: input.source, byteSize: input.bytes.length, ...counts, collisions, rejected: rejected.length, outOfRange },
    });
    return { row: record, repeated: false };
  });

  return { import: importView(outcome.row), repeated: outcome.repeated, collisions: outcome.repeated ? 0 : collisions };
}

function recordImport(
  ctx: RequestContext,
  memberId: string,
  input: { source: WearableSource; bytes: Buffer },
  sha: string,
  atMs: number,
  values: Partial<Omit<ImportRow, 'id' | 'tenantId' | 'memberId' | 'source' | 'fileSha256' | 'byteSize' | 'createdAt'>> & {
    state: 'completed' | 'failed';
  },
): ImportRow {
  const row = {
    id: id('wim'),
    tenantId: ctx.tenantId,
    memberId,
    source: input.source,
    fileSha256: sha,
    byteSize: input.bytes.length,
    errorCode: null,
    daysFound: 0,
    created: 0,
    updated: 0,
    unchanged: 0,
    kept: 0,
    rejected: 0,
    outOfRange: 0,
    firstDate: null,
    lastDate: null,
    createdAt: atMs,
    ...values,
  } satisfies ImportRow;
  db.insert(schema.wearableImports).values(row).run();
  return row;
}
