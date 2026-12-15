import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

/**
 * S11, K-12: scheduled jobs that touch member data run once per gym, each
 * inside that gym's own tenant scope (`eachGym` in jobs/scheduler.ts). The
 * proof here is behavioural: a sweep running for gym A that names gym B's row
 * changes nothing, one that inserts a row for gym B is refused (and counted,
 * without stopping the other gyms), and every converted job reports that it
 * swept the gyms with none failing.
 *
 * Runs on its own copy of the test database (opened at module level, see
 * tenant-scope.test.ts for why): it changes bookings.
 */

const shared = process.env.SHARK_DB!;
const copyDir = mkdtempSync(join(tmpdir(), 'shark-s11-jobs-'));
const copy = join(copyDir, 'shark.db');
const source = new Database(shared, { readonly: true });
source.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
source.close();
process.env.SHARK_DB = copy;
const { db, schema, sqlite } = await import('../db/client.js');
const { currentTenantId } = await import('../db/tenant-scope.js');
const { eachGym, GymSweepError, jobsForTest } = await import('../jobs/scheduler.js');
const { eq } = await import('drizzle-orm');
process.env.SHARK_DB = shared;

const SHARK = 'ten_shark';
const REEF = 'ten_reef';

/** The jobs converted in S11. Each must sweep per gym, with no gym failing. */
const PER_GYM_JOBS = [
  'expire-memberships',
  'start-scheduled-pauses',
  'release-expired-holds',
  'expire-waitlist-offers',
  'run-dunning',
  'run-autopay',
  'run-automations',
  'deliver-automation-queue',
  'deliver-notifications',
  'roll-up-metrics',
  'extend-class-series',
  'generate-tasks',
  'apply-privacy-retention',
] as const;

function gymCount(): number {
  return db.select({ id: schema.tenants.id }).from(schema.tenants).all().length;
}

describe('S11 K-12: member-data jobs run per gym', () => {
  it('runs a sweep once for every gym, each inside that gym’s scope', () => {
    const seen: Array<[string, string | null]> = [];
    const summary = eachGym('s11-scope-probe', (tenantId) => {
      seen.push([tenantId, currentTenantId()]);
      return { probed: 1 };
    });
    expect(seen.length).toBe(gymCount());
    for (const [tenantId, inScope] of seen) expect(inScope).toBe(tenantId);
    expect(summary).toMatchObject({ gymsSwept: gymCount(), gymsFailed: 0, probed: gymCount() });
  });

  it('a sweep for gym A that names gym B’s row by id changes nothing', () => {
    const reefMember = db.select().from(schema.members).where(eq(schema.members.tenantId, REEF)).get()!;
    expect(reefMember).toBeTruthy();
    let updated = -1;
    eachGym('s11-cross-gym-update', (tenantId) => {
      if (tenantId !== SHARK) return {};
      updated = db.update(schema.members).set({ lastName: 'ZQX-S11-CROSS' }).where(eq(schema.members.id, reefMember.id)).run().changes;
      return {};
    });
    expect(updated).toBe(0);
    expect(db.select({ lastName: schema.members.lastName }).from(schema.members).where(eq(schema.members.id, reefMember.id)).get()?.lastName).toBe(reefMember.lastName);
  });

  it('a sweep for gym A that inserts a row for gym B is refused, counted, and does not stop the other gyms', () => {
    const reefMember = db.select().from(schema.members).where(eq(schema.members.tenantId, REEF)).get()!;
    const summary = eachGym('s11-cross-gym-insert', (tenantId) => {
      if (tenantId === SHARK) {
        db.insert(schema.members).values({ ...reefMember, id: 'mem_s11_cross_gym', memberNo: 'S11-CROSS' }).run();
      }
      return { ran: 1 };
    });
    expect(summary.gymsFailed).toBe(1);
    expect(summary.gymsSwept).toBe(gymCount() - 1);
    expect(db.select().from(schema.members).where(eq(schema.members.id, 'mem_s11_cross_gym')).get()).toBeUndefined();
  });

  it('release-expired-holds still frees a lapsed hold, now from inside the hold’s own gym', () => {
    const booking = db.select().from(schema.bookings).where(eq(schema.bookings.tenantId, SHARK)).get()!;
    db.update(schema.bookings).set({ state: 'held', heldUntil: Date.now() - 60_000, spotId: null }).where(eq(schema.bookings.id, booking.id)).run();
    const summary = jobsForTest.releaseExpiredHolds();
    expect(summary).toMatchObject({ gymsSwept: gymCount(), gymsFailed: 0 });
    expect(Number(summary.holdsReleased)).toBeGreaterThanOrEqual(1);
    expect(db.select({ state: schema.bookings.state }).from(schema.bookings).where(eq(schema.bookings.id, booking.id)).get()?.state).toBe('cancelled');
  });

  it('apply-privacy-retention acts only for a gym with a period set, and records the run under that gym', () => {
    db.delete(schema.privacySettings).where(eq(schema.privacySettings.tenantId, SHARK)).run();
    // A period long enough that nothing in the fixture is old enough to act on.
    db.insert(schema.privacySettings)
      .values({ id: 'pst_s11_jobs', tenantId: SHARK, slaDays: {}, retentionDays: { privacy_packages: 36_500 }, updatedAt: Date.now() })
      .run();
    const before = db.select({ id: schema.retentionRuns.id }).from(schema.retentionRuns).all().length;
    const summary = jobsForTest.applyPrivacyRetention();
    const withPeriods = db.select({ tenantId: schema.privacySettings.tenantId, retentionDays: schema.privacySettings.retentionDays }).from(schema.privacySettings).all()
      .filter((row) => Object.values(row.retentionDays ?? {}).some((value) => value !== null)).length;
    expect(summary).toMatchObject({ gymsSwept: gymCount(), gymsFailed: 0, gymsApplied: withPeriods, applied: 0 });
    expect(Number(summary.gymsWithoutPeriods ?? 0)).toBe(gymCount() - withPeriods);
    const runs = db.select({ tenantId: schema.retentionRuns.tenantId, mode: schema.retentionRuns.mode, runByUserId: schema.retentionRuns.runByUserId }).from(schema.retentionRuns).all();
    expect(runs.length).toBe(before + withPeriods);
    expect(runs.filter((run) => run.tenantId === SHARK && run.mode === 'applied' && run.runByUserId === null).length).toBeGreaterThanOrEqual(1);
  });

  it('apply-privacy-retention: one gym failing is reported as a GymSweepError and the other gym’s run stands', () => {
    db.delete(schema.privacySettings).where(eq(schema.privacySettings.tenantId, REEF)).run();
    db.insert(schema.privacySettings)
      .values({ id: 'pst_s11_jobs_reef', tenantId: REEF, slaDays: {}, retentionDays: { privacy_packages: 36_500 }, updatedAt: Date.now() })
      .run();
    sqlite.exec(`CREATE TRIGGER s11_fail_reef_retention BEFORE INSERT ON retention_runs WHEN NEW.tenant_id = '${REEF}' BEGIN SELECT RAISE(ABORT, 'retention probe'); END`);
    try {
      const sharkBefore = db.select({ id: schema.retentionRuns.id }).from(schema.retentionRuns).where(eq(schema.retentionRuns.tenantId, SHARK)).all().length;
      // The run is recorded as failed and the error is raised to the scheduler.
      expect(() => jobsForTest.execute('apply-privacy-retention')).toThrow(GymSweepError);
      const last = db
        .select({ status: schema.jobRuns.status, error: schema.jobRuns.error, summary: schema.jobRuns.summary })
        .from(schema.jobRuns)
        .where(eq(schema.jobRuns.job, 'apply-privacy-retention'))
        .orderBy(schema.jobRuns.startedAt)
        .all()
        .at(-1);
      expect(last?.status).toBe('failed');
      expect(last?.error).toContain('1 of');
      expect(last?.summary).toMatchObject({ gymsFailed: 1, gymsSwept: gymCount() - 1 });
      expect(db.select({ id: schema.retentionRuns.id }).from(schema.retentionRuns).where(eq(schema.retentionRuns.tenantId, SHARK)).all().length).toBe(sharkBefore + 1);
      expect(db.select({ id: schema.retentionRuns.id }).from(schema.retentionRuns).where(eq(schema.retentionRuns.tenantId, REEF)).all()).toHaveLength(0);
    } finally {
      sqlite.exec('DROP TRIGGER IF EXISTS s11_fail_reef_retention');
      db.delete(schema.privacySettings).where(eq(schema.privacySettings.id, 'pst_s11_jobs_reef')).run();
    }
  });

  it.each(PER_GYM_JOBS.map((name) => [name]))('%s sweeps every gym and none fails', async (name) => {
    await jobsForTest.execute(name);
    const last = db
      .select({ status: schema.jobRuns.status, summary: schema.jobRuns.summary })
      .from(schema.jobRuns)
      .where(eq(schema.jobRuns.job, name))
      .orderBy(schema.jobRuns.startedAt)
      .all()
      .at(-1);
    expect(last?.status).toBe('succeeded');
    expect(last?.summary).toMatchObject({ gymsSwept: gymCount(), gymsFailed: 0 });
  });
});
