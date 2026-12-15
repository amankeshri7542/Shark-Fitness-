import { expireWaitlistOffers as expireOffersAndAdvance } from '../services/waitlist.js';
import { purgeWithdrawnPhotos } from '../services/progress-photos.js';
import { runRetention } from '../services/privacy-retention.js';
import { retentionDaysFor } from '../services/privacy-rights.js';
import { reconcileMembershipDates } from '../services/membership-dates.js';
import { and, eq, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { channels } from '@shark/contracts';
import { DAY_KEYS, hoursFor } from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { asSystem, withTenant } from '../db/tenant-scope.js';
import { runtimeConfig } from '../lib/config.js';
import { emit } from '../lib/events.js';
import { processDueDeliveries, runDueAutomations } from '../services/automations.js';
import { pruneOperationalData } from '../services/maintenance.js';
import { runWebhookDispatch } from '../services/webhooks.js';
import { processNotificationQueue } from '../services/notifications/service.js';
import { generateTasks } from '../services/tasks.js';
import { expireChallengeInvitations } from '../services/engagement-admin.js';
import { extendActiveSeries } from '../services/schedule-series.js';
import { runDueDunning } from '../services/dunning.js';
import { runAutopay } from '../services/autopay.js';
import { syncDevice } from '../services/devices/service.js';
import { runConnection } from '../services/sync/service.js';
import { isLicensed } from '../services/licences.js';
import { systemContext } from '../services/membership-pauses.js';
import { startDuePauses } from '../services/membership-pauses.js';
import { reconcilePayments } from '../services/payments/reconciliation.js';
import { deliverDuePushes } from '../services/notifications.js';
import { pushConfigured } from '../services/push.js';
import { rollUpCompletedDays } from '../services/reports.js';
import { DAY, HOUR, MINUTE, addDays, isoDate, localClockOnDay, localDayIndex, now, startOfLocalDay } from '../lib/time.js';
import { id } from '../lib/ids.js';
import { log, reportException } from '../lib/observability.js';
import { recordJobRun } from '../lib/metrics.js';
import { redactSensitiveText } from '../lib/redaction.js';

/**
 * Cron-equivalent jobs (Engineering PRD §"Background processing").
 *
 * Every job is idempotent — running it twice must produce the same state as
 * running it once, because that is the only assumption that survives a restart
 * mid-run.
 */

export type Job = { name: string; everyMs: number; run: () => unknown };
type JobSummary = Record<string, string | number | boolean | null>;

/** Memberships move to grace, then expire, on their dates rather than whenever
 *  someone next opens a screen. */
/* — Per-gym sweeps (K-12, S11) ————————————————————————————————————————

   A job that touches member data runs once per gym, inside that gym's own
   tenant scope (ADR 0006), instead of once across every gym in the system
   scope. The scoped compiler then adds the gym's predicate to every query and
   refuses an insert for another gym, so a bug in a sweep can at worst act on
   the gym it is running for. One gym failing is reported and counted
   (`gymsFailed`, `firstGymError`) and does not stop the others, as
   close-stale-check-ins already did per branch; the run is then recorded as
   failed once every gym has been swept (`GymSweepError`), so a gym that fails
   every tick still shows in job history and alerts. Numeric summary fields are
   added up across gyms. */

/** A run in which at least one gym's sweep failed; the other gyms' work stands. */
export class GymSweepError extends Error {
  override name = 'GymSweepError';
  constructor(job: string, readonly summary: JobSummary) {
    super(`${job}: ${String(summary.gymsFailed)} of ${Number(summary.gymsSwept) + Number(summary.gymsFailed)} gyms failed (first: ${String(summary.firstGymError ?? 'unknown')})`);
  }
}

function gymSweepFailure(job: string, value: unknown): GymSweepError | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const summary = value as JobSummary;
  return typeof summary.gymsFailed === 'number' && summary.gymsFailed > 0 ? new GymSweepError(job, summary) : null;
}

function gymIds(): string[] {
  // The tenants table itself is not tenant-owned; this read runs in the job's system scope.
  return db.select({ id: schema.tenants.id }).from(schema.tenants).all().map((row) => row.id);
}

function addSummary(total: JobSummary, part: JobSummary): void {
  for (const [key, value] of Object.entries(part)) {
    const current = total[key];
    if (typeof value === 'number' && (typeof current === 'number' || current === undefined)) total[key] = (current ?? 0) + value;
    else if (typeof value === 'boolean' && (typeof current === 'boolean' || current === undefined)) total[key] = Boolean(current) || value;
    else if (current === undefined) total[key] = value;
  }
}

export function eachGym(job: string, sweep: (tenantId: string) => JobSummary): JobSummary {
  const total: JobSummary = { gymsSwept: 0, gymsFailed: 0 };
  for (const tenantId of gymIds()) {
    try {
      addSummary(total, withTenant(tenantId, () => sweep(tenantId), `scheduled job ${job}`));
      total.gymsSwept = Number(total.gymsSwept) + 1;
    } catch (error) {
      total.gymsFailed = Number(total.gymsFailed) + 1;
      total.firstGymError ??= safeErrorMessage(error).slice(0, 200);
      reportException(error, { job, tenantId });
    }
  }
  return total;
}

export async function eachGymAsync(job: string, sweep: (tenantId: string) => Promise<JobSummary>): Promise<JobSummary> {
  const total: JobSummary = { gymsSwept: 0, gymsFailed: 0 };
  for (const tenantId of gymIds()) {
    try {
      addSummary(total, await withTenant(tenantId, () => sweep(tenantId), `scheduled job ${job}`));
      total.gymsSwept = Number(total.gymsSwept) + 1;
    } catch (error) {
      total.gymsFailed = Number(total.gymsFailed) + 1;
      total.firstGymError ??= safeErrorMessage(error).slice(0, 200);
      reportException(error, { job, tenantId });
    }
  }
  return total;
}

function expireMemberships(): JobSummary {
  return eachGym('expire-memberships', () => ({ membershipsTransitioned: reconcileMembershipDates() }));
}

/** Nobody stays "inside" overnight. Sessions still open past closing are
 *  closed and flagged, so occupancy is not quietly wrong forever. */
function closingInstant(
  branch: typeof schema.branches.$inferSelect,
  enteredAt: number,
): number {
  const localDay = isoDate(enteredAt, branch.timezone);
  const day = DAY_KEYS[localDayIndex(enteredAt, branch.timezone)]!;
  const hours = hoursFor(branch.hours, day, {
    open: branch.opensMinutes,
    close: branch.closesMinutes,
  }).value;

  // 24:00 is a valid configured close but is not a JavaScript wall-clock
  // value. It is exactly the start of the following local calendar day.
  if (hours.closed || hours.close === 1440) {
    return startOfLocalDay(addDays(localDay, 1), branch.timezone);
  }
  const hour = Math.floor(hours.close / 60);
  const minute = hours.close % 60;
  return localClockOnDay(localDay, `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`, branch.timezone);
}

function closeStaleCheckIns(atMs = now()): JobSummary {
  const branches = db.select().from(schema.branches).all();
  let checkInsClosed = 0;
  let branchesFailed = 0;

  for (const branch of branches) {
    // One branch at a time, inside its own gym's scope (ADR 0006): a branch
    // whose stored hours are not a clock must not stop the sweep for every
    // gym after it (S02 hardening). Its failure is reported and counted.
    try {
      checkInsClosed += withTenant(branch.tenantId, () => closeBranchStaleCheckIns(branch, atMs), 'close-stale-check-ins');
    } catch (error) {
      branchesFailed += 1;
      reportException(error, { job: 'close-stale-check-ins', tenantId: branch.tenantId, branchId: branch.id });
    }
  }
  return { checkInsClosed, branchesFailed };
}

function closeBranchStaleCheckIns(branch: typeof schema.branches.$inferSelect, atMs: number): number {
  const open = db
    .select()
    .from(schema.checkIns)
    .where(
      and(
        eq(schema.checkIns.branchId, branch.id),
        isNull(schema.checkIns.exitedAt),
        eq(schema.checkIns.decision, 'granted'),
      ),
    )
    .all()
    .filter((row) => closingInstant(branch, row.enteredAt) <= atMs);

  for (const row of open) {
    db.update(schema.checkIns)
      .set({ exitedAt: atMs, autoClosed: true })
      .where(eq(schema.checkIns.id, row.id))
      .run();
  }

  if (open.length > 0) {
    emit({
      tenantId: branch.tenantId,
      branchId: branch.id,
      channel: channels.branch(branch.id),
      topic: 'occupancy.changed',
      payload: { branchId: branch.id, autoClosed: open.length },
    });
  }
  return open.length;
}

/** A waitlist offer that is not taken up inside its window passes on: the
 *  held seat is released and offered to the next eligible member. */
function expireWaitlistOffers(): JobSummary {
  return eachGym('expire-waitlist-offers', () => expireOffersAndAdvance());
}

/** Holds do not occupy a seat once they lapse. */
function releaseExpiredHolds(): JobSummary {
  return eachGym('release-expired-holds', releaseGymExpiredHolds);
}

function releaseGymExpiredHolds(): JobSummary {
  const stale = db
    .select()
    .from(schema.bookings)
    .where(and(eq(schema.bookings.state, 'held'), isNotNull(schema.bookings.heldUntil), lt(schema.bookings.heldUntil, now())))
    .all();

  for (const booking of stale) {
    transact(() => {
      db.update(schema.bookings)
        .set({ state: 'cancelled', cancelledAt: now() })
        .where(eq(schema.bookings.id, booking.id))
        .run();
      db.update(schema.classSessions)
        .set({ booked: sql`max(0, ${schema.classSessions.booked} - 1)` })
        .where(eq(schema.classSessions.id, booking.sessionId))
        .run();
    });
  }
  return { holdsReleased: stale.length };
}

/**
 * Keep the report rollups warm (PF-RPT-006).
 *
 * Reports materialise any day they need on demand, so this is not what makes
 * them correct — it is what stops the first person to open Reports on a Monday
 * paying for a whole quarter's scan. The last few days are recomputed rather
 * than only the newest, because a day can still gain a late refund or a
 * corrected booking after it has ended.
 */
function rollUpMetrics(): JobSummary {
  const total = eachGym('roll-up-metrics', (tenantId) => {
    rollUpCompletedDays(tenantId, 3);
    return { tenantsRolledUp: 1 };
  });
  return total;
}

/**
 * Fire the automations that are due (PF-COMM-004).
 *
 * On the existing scheduler rather than a timer of its own. A second scheduler
 * is a second thing to reason about when a member is messaged twice, and the
 * answer to "which one fired?" should never be "both".
 *
 * Hourly, not by the minute: every trigger this product has is a daily or
 * per-occurrence event, and the suppression that matters — quiet hours — is
 * measured in hours. A minute-by-minute sweep would scan every member sixty
 * times an hour to change nothing.
 */
function runAutomations(): JobSummary {
  return eachGym('run-automations', () => {
    const { ran, sent } = runDueAutomations();
    if (ran > 0) log('info', 'scheduler_automations_completed', { ran, sent });
    return { ran, sent };
  });
}

function deliverQueuedAutomations(): JobSummary {
  const total = eachGym('deliver-automation-queue', () => {
    const result = processDueDeliveries();
    if (result.processed > 0) {
      log('info', 'scheduler_automation_delivery_completed', result);
    }
    return safeSummary(result);
  });
  // A failed attempt still fails the run, as before the per-gym split.
  const failed = Number(total.failed ?? 0);
  if (failed > 0) {
    throw new Error(`${failed} automation delivery attempt${failed === 1 ? '' : 's'} failed.`);
  }
  return total;
}

/** Sends due push notifications (quiet-hours deferrals, retries, anything a
 *  restart interrupted). New pushes are also sent the moment they are queued.
 *  Sending is network I/O, so it runs after this tick returns; a failure is
 *  reported under this job's name. */
function sweepPushQueue(): { configured: boolean } {
  if (!pushConfigured()) return { configured: false };
  void deliverDuePushes().catch((err: unknown) => reportException(err, { job: 'deliver-push-queue', source: 'scheduler' }));
  return { configured: true };
}

/** Advance every dunning step that is due.
 *
 *  Re-entrant: each step is claimed by a conditional update before any work
 *  happens, so a second worker finds it taken and moves on. That matters more
 *  here than in the other jobs because the work sends a message to a member. */
function advanceDunning(): JobSummary {
  return eachGym('run-dunning', () => {
    const result = runDueDunning();
    if (result.sent + result.escalated + result.recovered > 0) {
      log('info', 'scheduler_dunning_completed', { ...result });
    }
    return safeSummary(result);
  });
}

/** Autopay renewals (test mode). Claims each debit before it is bought and
 *  keys the provider by the debit, so overlapping ticks cannot charge twice. */
async function renewByAutopay(): Promise<JobSummary> {
  return eachGymAsync('run-autopay', async () => {
    const result = await runAutopay();
    if (result.notified + result.debited + result.failed + result.skipped + result.errors > 0) {
      log('info', 'scheduler_autopay_completed', { ...result });
    }
    return safeSummary(result);
  });
}

/** Roll every active recurring class forward to the horizon.
 *
 *  Idempotent by construction — occurrence identity is a unique index — so a
 *  second instance running this costs a wasted read rather than a duplicated
 *  timetable. That is deliberate: of the eight jobs here it is the one most
 *  likely to be running when somebody scales out by accident. */
function extendSeriesHorizon(): JobSummary {
  return eachGym('extend-class-series', () => {
    const result = extendActiveSeries();
    if (result.created > 0) {
      log('info', 'scheduler_series_extended', result);
    }
    return safeSummary(result);
  });
}

/** Ask Razorpay about payments whose webhook never came (P02). A no-op
 *  summary when no provider is configured. */
async function reconcileProviderPayments(): Promise<JobSummary> {
  return safeSummary(await reconcilePayments());
}

function pruneOperationalRows(): JobSummary {
  const result = pruneOperationalData();
  const removed = Object.values(result).reduce((total, count) => total + count, 0);
  if (removed > 0) log('info', 'scheduler_operational_data_pruned', { removed });

  // Bookkeeping, not enforcement: every read path already treats a lapsed
  // invitation as unusable, so this only stops the stored state column from
  // saying `pending` about something nobody can accept.
  const expired = expireChallengeInvitations();
  if (expired > 0) log('info', 'scheduler_challenge_invitations_expired', { expired });
  return { ...result, challengeInvitationsExpired: expired };
}

async function deliverNotifications(): Promise<JobSummary> {
  return eachGymAsync('deliver-notifications', async () => {
    const result = await processNotificationQueue();
    if (result.processed > 0) log('info', 'scheduler_notifications_completed', { ...result });
    return safeSummary(result);
  });
}

/** Every active device of every gym, each in its own gym's scope (ADR 0006).
 *  One device failing does not stop the others. */
async function syncAllDevices(): Promise<JobSummary> {
  const active = db.select().from(schema.devices).where(eq(schema.devices.state, 'active')).all();
  let devicesSynced = 0;
  let devicesUnreachable = 0;
  let devicesFailed = 0;
  for (const device of active) {
    try {
      const summary = await withTenant(device.tenantId, () => syncDevice(systemContext(device.tenantId, 'Device sync'), device), 'device sync');
      if (summary.error) devicesUnreachable += 1;
      else devicesSynced += 1;
    } catch (error) {
      devicesFailed += 1;
      reportException(error, { job: 'sync-devices', deviceId: device.id });
    }
  }
  return { devicesSynced, devicesUnreachable, devicesFailed };
}

/** Gym software connections whose owner turned the schedule on (S09; off by
 *  default), each in its own gym's scope. A gym without the integrations
 *  licence is skipped; one connection failing does not stop the others. */
async function syncGymSoftware(): Promise<JobSummary> {
  const due = db
    .select()
    .from(schema.syncConnections)
    .where(and(eq(schema.syncConnections.scheduleEnabled, true), eq(schema.syncConnections.state, 'active')))
    .all();
  let connectionsSynced = 0;
  let connectionsFailed = 0;
  for (const connection of due) {
    if (!isLicensed(connection.tenantId, 'integrations')) continue;
    try {
      const run = await withTenant(connection.tenantId, () => runConnection(systemContext(connection.tenantId, 'Scheduled sync'), connection, 'schedule'), 'gym software sync');
      if (run.state === 'succeeded') connectionsSynced += 1;
      else connectionsFailed += 1;
    } catch (error) {
      connectionsFailed += 1;
      reportException(error, { job: 'sync-gym-software', connectionId: connection.id });
    }
  }
  return { connectionsSynced, connectionsFailed };
}

/** Personal-data retention (S11): once per gym, inside that gym's own scope
 *  like the other member-data jobs (`eachGym`, K-12). A gym whose owner has
 *  set no period is counted and left alone; every period left unset keeps its
 *  data. A person under a legal hold or with an open request is skipped. A gym
 *  whose run fails is reported and the run recorded as failed
 *  (`GymSweepError`) once the other gyms have been swept. */
function applyPrivacyRetention(): JobSummary {
  return eachGym('apply-privacy-retention', (tenantId): JobSummary => {
    if (!Object.values(retentionDaysFor(tenantId)).some((value) => value !== null)) return { gymsWithoutPeriods: 1 };
    const run = runRetention(systemContext(tenantId, 'Retention'), 'applied');
    return { gymsApplied: 1, applied: run.categories.reduce((sum, row) => sum + row.applied, 0) };
  });
}

const JOBS: Job[] = [
  { name: 'deliver-automation-queue', everyMs: MINUTE, run: deliverQueuedAutomations },
  { name: 'deliver-push-queue', everyMs: MINUTE, run: sweepPushQueue },
  { name: 'run-automations', everyMs: HOUR, run: runAutomations },
  { name: 'expire-memberships', everyMs: 6 * HOUR, run: expireMemberships },
  // A pause chosen "from" a day starts at that branch's midnight; a quarter hour late at most.
  { name: 'start-scheduled-pauses', everyMs: 15 * MINUTE, run: () => eachGym('start-scheduled-pauses', () => ({ pausesStarted: startDuePauses() })) },
  { name: 'roll-up-metrics', everyMs: 6 * HOUR, run: rollUpMetrics },
  { name: 'close-stale-check-ins', everyMs: 30 * MINUTE, run: closeStaleCheckIns },
  { name: 'expire-waitlist-offers', everyMs: MINUTE, run: expireWaitlistOffers },
  { name: 'release-expired-holds', everyMs: MINUTE, run: releaseExpiredHolds },
  { name: 'run-dunning', everyMs: 15 * MINUTE, run: advanceDunning },
  /* UPI autopay, test mode only (S04 round 2, ADR 0007): the pre-debit notice
     a day ahead, then the renewal debit through the mock provider. A no-op
     unless a gym turned autopay on, and in production (no mandate provider). */
  { name: 'run-autopay', everyMs: 15 * MINUTE, run: renewByAutopay },
  /* Door and biometric devices (S05, ADR 0008): each active device's user list
     brought to the members its branch allows, and its logged punches
     collected. Mock adapters only; a device that does not answer changes nothing. */
  { name: 'sync-devices', everyMs: 15 * MINUTE, run: syncAllDevices },
  /* Other gym software (S09): only connections whose owner switched the
     schedule on, which none is by default. Mock adapter only. */
  { name: 'sync-gym-software', everyMs: HOUR, run: syncGymSoftware },
  { name: 'extend-class-series', everyMs: 6 * HOUR, run: extendSeriesHorizon },
  { name: 'prune-operational-data', everyMs: DAY, run: pruneOperationalRows },
  { name: 'reconcile-payments', everyMs: 6 * HOUR, run: reconcileProviderPayments },
  /* Outbound webhooks (PF-INT-003): fan out new integration events, then send
     what is due. Asynchronous — it waits on receivers — and never overlaps
     itself; a slow receiver delays the next tick rather than doubling up. */
  { name: 'deliver-webhooks', everyMs: 30_000, run: () => runWebhookDispatch() },
  { name: 'purge-withdrawn-photos', everyMs: HOUR, run: () => purgeWithdrawnPhotos() },
  { name: 'apply-privacy-retention', everyMs: DAY, run: applyPrivacyRetention },
  /* Member notifications on push, email, SMS and WhatsApp (P07). Consent and
     quiet hours are checked again at send time inside the service. */
  { name: 'deliver-notifications', everyMs: MINUTE, run: deliverNotifications },
  /* Turn operational alerts into named tasks (P07). Idempotent through the
     unique generation key, so overlapping ticks cannot duplicate one. */
  { name: 'generate-tasks', everyMs: 15 * MINUTE, run: () => eachGym('generate-tasks', () => safeSummary(generateTasks())) },
];

/** The fixed job names: the only values the `job` metric label takes. */
export const SCHEDULED_JOB_NAMES: readonly string[] = JOBS.map((job) => job.name);

/**
 * Runs one job and records it in `job_runs`. Synchronous jobs finish before
 * this returns, as they always have. A job may return a promise (one that
 * talks to a provider, like `reconcile-payments`, or the webhook dispatcher
 * waiting on receivers); the run is then recorded when it settles, and the
 * returned promise rejects if the job did.
 */
export function executeJob(job: Job, clock: () => number = now): void | Promise<void> {
  const runId = id('jobr');
  const startedAt = clock();
  db.insert(schema.jobRuns)
    .values({
      id: runId,
      job: job.name,
      startedAt,
      finishedAt: null,
      status: 'running',
      durationMs: null,
      error: null,
      summary: null,
      errorCategory: null,
      buildId: runtimeConfig.release,
    })
    .run();

  const succeed = (value: unknown): void => {
    const summary = safeSummary(value);
    const finishedAt = clock();
    db.update(schema.jobRuns)
      .set({
        status: 'succeeded',
        finishedAt,
        durationMs: Math.max(0, finishedAt - startedAt),
        error: null,
        errorCategory: null,
        summary,
      })
      .where(eq(schema.jobRuns.id, runId))
      .run();
    recordJobRun(job.name, 'success');
    log('info', 'scheduler_job_finished', {
      job: job.name,
      runId,
      outcome: 'succeeded',
      durationMs: Math.max(0, finishedAt - startedAt),
      summary,
    });
  };

  const fail = (error: unknown): never => {
    const finishedAt = clock();
    // A partly failed per-gym run keeps the summary of what it did.
    const partial = error instanceof GymSweepError ? safeSummary(error.summary) : {};
    const errorCategory = categoryFor(error);
    const errorMessage = safeErrorMessage(error);
    db.update(schema.jobRuns)
      .set({
        status: 'failed',
        finishedAt,
        durationMs: Math.max(0, finishedAt - startedAt),
        error: errorMessage,
        errorCategory,
        summary: partial,
      })
      .where(eq(schema.jobRuns.id, runId))
      .run();
    recordJobRun(job.name, 'failure');
    log('error', 'scheduler_job_finished', {
      job: job.name,
      runId,
      outcome: 'failed',
      durationMs: Math.max(0, finishedAt - startedAt),
      errorCategory,
      errorMessage,
    });
    throw error;
  };

  // Recording success can itself fail (a full disk, a constraint); that is a
  // failed run too, and must land in job_runs as one.
  const settle = (value: unknown): void => {
    const gymFailure = gymSweepFailure(job.name, value);
    if (gymFailure) fail(gymFailure);
    try {
      succeed(value);
    } catch (error) {
      fail(error);
    }
  };

  let result: unknown;
  try {
    // A job opens in the system scope (ADR 0006) so it can list the gyms;
    // since S11 (K-12) every job that touches member data then runs each gym
    // inside that gym's own scope through `eachGym`. The jobs left sweeping
    // in the system scope (provider reconciliation, webhook dispatch, the push
    // sender, photo purge and retention pruning) keep explicit tenant
    // predicates, and the cross-tenant reference triggers still refuse a row
    // pointing at another gym's data. An async job keeps its scope across awaits.
    result = asSystem(`scheduled job ${job.name}`, () => job.run());
  } catch (error) {
    fail(error);
  }
  if (result && typeof (result as Promise<unknown>).then === 'function') {
    return (result as Promise<unknown>).then(settle, fail);
  }
  settle(result);
}

function safeSummary(value: unknown): JobSummary {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const summary: JobSummary = {};
  for (const [key, item] of Object.entries(value).slice(0, 24)) {
    if (item === null || typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      summary[key.slice(0, 80)] = typeof item === 'string' ? redactSensitiveText(item, 200) : item;
    } else if (Array.isArray(item)) {
      summary[`${key.slice(0, 70)}Count`] = item.length;
    }
  }
  return summary;
}

function categoryFor(error: unknown): string {
  return (error instanceof Error ? error.name : 'UnknownError').slice(0, 120);
}

function safeErrorMessage(error: unknown): string {
  return redactSensitiveText(error instanceof Error ? error.message : String(error));
}

/** One scheduled tick: run the job, and report a failure once, tagged with
 *  the job's name. executeJob has already recorded it in job_runs. */
const inFlight = new Set<string>();

export function runScheduledJob(job: Job, clock: () => number = now): void {
  // An async job still running from the previous tick is left to finish.
  if (inFlight.has(job.name)) return;
  try {
    const pending = executeJob(job, clock);
    if (pending) {
      inFlight.add(job.name);
      pending
        .catch((err: unknown) => reportException(err, { job: job.name, source: 'scheduler' }))
        .finally(() => inFlight.delete(job.name));
    }
  } catch (err) {
    reportException(err, { job: job.name, source: 'scheduler' });
  }
}

export function startScheduler(): void {
  if (runtimeConfig.disableJobs) {
    log('info', 'scheduler_disabled');
    return;
  }

  for (const job of JOBS) {
    const tick = () => runScheduledJob(job);
    tick();
    setInterval(tick, job.everyMs).unref();
  }
  log('info', 'scheduler_started', { jobCount: JOBS.length });
}

/** What is scheduled, for the platform health surface (PF-PLAT-003). A job
 *  list nobody can see is a job list nobody notices has stopped. */
export const scheduledJobs = (
  atMs = now(),
  disabled = runtimeConfig.disableJobs,
): Array<{
  name: string;
  everyMinutes: number;
  lastRunAt: string | null;
  status: 'running' | 'succeeded' | 'failed' | 'overdue' | 'disabled' | null;
  durationMs: number | null;
  error: string | null;
  summary: JobSummary;
  buildId: string | null;
  lastSuccessfulRunAt: string | null;
  lastFailedRunAt: string | null;
  lastFailureCategory: string | null;
  lastFailureMessage: string | null;
  nextExpectedAt: string | null;
  health: 'healthy' | 'stale' | 'failing' | 'never' | 'disabled';
}> => JOBS.map((job) => {
  const latest = db
    .select()
    .from(schema.jobRuns)
    .where(eq(schema.jobRuns.job, job.name))
    .orderBy(sql`${schema.jobRuns.startedAt} desc`)
    .limit(1)
    .get();
  const latestSuccess = db
    .select()
    .from(schema.jobRuns)
    .where(and(eq(schema.jobRuns.job, job.name), eq(schema.jobRuns.status, 'succeeded')))
    .orderBy(sql`${schema.jobRuns.startedAt} desc`)
    .limit(1)
    .get();
  const latestFailure = db
    .select()
    .from(schema.jobRuns)
    .where(and(eq(schema.jobRuns.job, job.name), eq(schema.jobRuns.status, 'failed')))
    .orderBy(sql`${schema.jobRuns.startedAt} desc`)
    .limit(1)
    .get();
  const overdueAfterMs = Math.max(5 * MINUTE, 2 * job.everyMs);
  const overdue = latest !== undefined && latest.status !== 'failed' && atMs - latest.startedAt > overdueAfterMs;
  const health = disabled
    ? 'disabled'
    : !latest
      ? 'never'
      : latest.status === 'failed'
        ? 'failing'
        : overdue
          ? 'stale'
          : 'healthy';
  return {
    name: job.name,
    everyMinutes: Math.round(job.everyMs / MINUTE),
    lastRunAt: latest ? new Date(latest.startedAt).toISOString() : null,
    status: disabled
      ? 'disabled'
      : overdue
        ? 'overdue'
        : latest
          ? (latest.status as 'running' | 'succeeded' | 'failed')
          : null,
    durationMs: latest?.durationMs ?? null,
    summary: latest?.summary ?? {},
    buildId: latest?.buildId ?? null,
    lastSuccessfulRunAt: latestSuccess ? new Date(latestSuccess.finishedAt ?? latestSuccess.startedAt).toISOString() : null,
    lastFailedRunAt: latestFailure ? new Date(latestFailure.finishedAt ?? latestFailure.startedAt).toISOString() : null,
    lastFailureCategory: latestFailure?.errorCategory ?? null,
    lastFailureMessage: latestFailure?.error ?? null,
    nextExpectedAt: !disabled && latest ? new Date(latest.startedAt + job.everyMs).toISOString() : null,
    health,
    error: overdue
      ? `No run observed within ${Math.round(overdueAfterMs / MINUTE)} minutes.`
      : latest?.error ?? null,
  };
});

export const jobsForTest = {
  expireMemberships,
  closeStaleCheckIns,
  closingInstant,
  expireWaitlistOffers,
  releaseExpiredHolds,
  deliverQueuedAutomations,
  pruneOperationalRows,
  applyPrivacyRetention,
  execute: (name: string, clock?: () => number): void | Promise<void> => {
    const job = JOBS.find((candidate) => candidate.name === name);
    if (!job) throw new Error(`Unknown scheduled job: ${name}`);
    return executeJob(job, clock);
  },
};
