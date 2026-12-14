import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DunningSchedule } from '@shark/contracts';
import {
  DEFAULT_DUNNING_OFFSETS_DAYS,
  DUNNING_SCHEDULE_MAX_OFFSET_DAYS,
  DUNNING_SCHEDULE_MAX_STEPS,
  currentDunningSchedule,
  dunningScheduleAt,
  recordDunningSchedule,
  validateDunningOffsets,
  type DunningScheduleVersion,
} from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { requirePermission, type RequestContext } from '../lib/context.js';
import { invalid, notFound } from '../lib/errors.js';
import { now } from '../lib/time.js';

/**
 * The gym's dunning schedule (S04): which days after a failed collection the
 * member is reminded. A business number, so it is the owner's: stored in
 * `tenants.policy` beside the other gym-wide promises (`graceDays`), edited
 * only with `settings.manage`, audited, and the shipped [0, 3, 7, 14] until
 * the owner saves something else.
 *
 * **A change applies to new cases only.** The policy keeps the schedule as a
 * short history of versions (`dunningSchedule`), and a case follows the
 * version in force when its first step was written. A member already two
 * reminders into a debt is not moved onto a different timetable by an edit
 * they never saw (domain `dunningScheduleAt`).
 */

const POLICY_KEY = 'dunningSchedule';

function tenantPolicy(tenantId: string): Record<string, unknown> {
  const tenant = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get();
  if (!tenant) throw notFound('That gym');
  return (tenant.policy ?? {}) as Record<string, unknown>;
}

function historyOf(policy: Record<string, unknown>): DunningScheduleVersion[] {
  const raw = policy[POLICY_KEY];
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (entry): entry is DunningScheduleVersion =>
      typeof entry === 'object' && entry !== null && Array.isArray((entry as DunningScheduleVersion).offsetsDays) &&
      typeof (entry as DunningScheduleVersion).from === 'number',
  );
}

/** When each still-running case started: its first step's creation time. */
function openCaseStarts(tenantId: string): number[] {
  const open = db
    .selectDistinct({ invoiceId: schema.dunningAttempts.invoiceId })
    .from(schema.dunningAttempts)
    .where(
      and(
        eq(schema.dunningAttempts.tenantId, tenantId),
        inArray(schema.dunningAttempts.state, ['scheduled', 'deferred']),
      ),
    )
    .all()
    .map((row) => row.invoiceId);
  if (open.length === 0) return [];
  return db
    .select({ startedAt: sql<number>`min(${schema.dunningAttempts.createdAt})` })
    .from(schema.dunningAttempts)
    .where(and(eq(schema.dunningAttempts.tenantId, tenantId), inArray(schema.dunningAttempts.invoiceId, open)))
    .groupBy(schema.dunningAttempts.invoiceId)
    .all()
    .map((row) => Number(row.startedAt));
}

/** The schedule a new case opened now would follow. */
export function currentDunningOffsets(tenantId: string): number[] {
  return currentDunningSchedule(historyOf(tenantPolicy(tenantId)));
}

/** The schedule an existing case follows: the version in force when it opened. */
export function caseDunningOffsets(tenantId: string, invoiceId: string): number[] {
  const startedAt = db
    .select({ startedAt: sql<number | null>`min(${schema.dunningAttempts.createdAt})` })
    .from(schema.dunningAttempts)
    .where(and(eq(schema.dunningAttempts.tenantId, tenantId), eq(schema.dunningAttempts.invoiceId, invoiceId)))
    .get()?.startedAt;
  const history = historyOf(tenantPolicy(tenantId));
  return startedAt === null || startedAt === undefined ? currentDunningSchedule(history) : dunningScheduleAt(history, Number(startedAt));
}

export function dunningSchedule(ctx: RequestContext): DunningSchedule {
  requirePermission(ctx, 'billing.view');
  const history = historyOf(tenantPolicy(ctx.tenantId));
  return {
    offsetsDays: currentDunningSchedule(history),
    source: history.length > 0 ? 'tenant' : 'default',
    defaultOffsetsDays: [...DEFAULT_DUNNING_OFFSETS_DAYS],
    maxSteps: DUNNING_SCHEDULE_MAX_STEPS,
    maxOffsetDays: DUNNING_SCHEDULE_MAX_OFFSET_DAYS,
    openCases: openCaseStarts(ctx.tenantId).length,
  };
}

export function updateDunningSchedule(ctx: RequestContext, input: { offsetsDays: number[] }): DunningSchedule {
  requirePermission(ctx, 'settings.manage');
  const checked = validateDunningOffsets(input.offsetsDays);
  if (!checked.ok) throw invalid(checked.message);

  const atMs = now();
  const policy = tenantPolicy(ctx.tenantId);
  const before = currentDunningSchedule(historyOf(policy));
  const nextHistory = recordDunningSchedule(historyOf(policy), checked.offsets, atMs, openCaseStarts(ctx.tenantId));

  transact(() => {
    db.update(schema.tenants)
      .set({ policy: { ...policy, [POLICY_KEY]: nextHistory } as never, updatedAt: atMs })
      .where(eq(schema.tenants.id, ctx.tenantId))
      .run();
    audit(ctx, {
      action: 'tenant.dunning_schedule_updated',
      entityType: 'tenant',
      entityId: ctx.tenantId,
      entityLabel: 'Dunning schedule',
      before: { offsetsDays: before },
      after: { offsetsDays: checked.offsets, appliesTo: 'cases opened from now on' },
    });
  });
  return dunningSchedule(ctx);
}
