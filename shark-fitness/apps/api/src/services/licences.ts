import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { MiddlewareHandler } from 'hono';
import {
  MODULES,
  checkLimit,
  isModuleKey,
  licensedModules,
  moduleForAdminPath,
  moduleForMemberPath,
  type LicenceRecord,
  type LimitKey,
  type ModuleKey,
} from '@shark/domain';
import { db, schema } from '../db/client.js';
import { withTenant } from '../db/tenant-scope.js';
import { AppError } from '../lib/errors.js';
import { now } from '../lib/time.js';
import { ctxOf } from '../middleware/index.js';

/**
 * Module licences (S03, PRD-v3 §4).
 *
 * The server is the only judge of what a gym may use: a route, a job, the door
 * and the public website all ask here, and the screens only reflect the answer
 * they get from `/v1/me`. Reads are one indexed query per question; a request
 * that asks more than once (a guard plus `/v1/me`) pays a second one, which is
 * cheaper than a cache that could outlive a licence change.
 */

/** The stored licences of one gym, read in that gym's scope. */
export function licenceRecords(tenantId: string): LicenceRecord[] {
  const rows = withTenant(tenantId, () =>
    db
      .select({
        module: schema.tenantModuleLicences.module,
        status: schema.tenantModuleLicences.status,
        trialEndsAt: schema.tenantModuleLicences.trialEndsAt,
        expiresAt: schema.tenantModuleLicences.expiresAt,
      })
      .from(schema.tenantModuleLicences)
      .where(eq(schema.tenantModuleLicences.tenantId, tenantId))
      .all(),
    'licences: read',
  );
  const records: LicenceRecord[] = [];
  for (const row of rows) {
    // A row with an unknown module or status is ignored, never honoured: the
    // safe reading of a value nobody can explain is "not licensed".
    if (!isModuleKey(row.module) || row.module === 'core') continue;
    if (row.status !== 'active' && row.status !== 'trial' && row.status !== 'suspended') continue;
    records.push({ module: row.module, status: row.status, trialEndsAt: row.trialEndsAt, expiresAt: row.expiresAt });
  }
  return records;
}

/** The modules a gym may use at `at`. Core is always included. */
export function modulesFor(tenantId: string, at = now()): ModuleKey[] {
  return licensedModules(licenceRecords(tenantId), at);
}

export function isLicensed(tenantId: string, module: ModuleKey, at = now()): boolean {
  return module === 'core' || modulesFor(tenantId, at).includes(module);
}

export function notLicensed(module: ModuleKey): AppError {
  return new AppError(
    'MODULE_NOT_LICENSED',
    `${MODULES[module].label} is not included in this gym’s plan. The gym owner can ask Shark Fitness to add it.`,
    { details: { module } },
  );
}

/** Throws `MODULE_NOT_LICENSED` unless the gym holds every module named. */
export function assertLicensed(tenantId: string, ...modules: ModuleKey[]): void {
  const held = modulesFor(tenantId);
  const missing = modules.find((module) => !held.includes(module));
  if (missing) throw notLicensed(missing);
}

/**
 * Route guard. Mounted after `authenticate`, so the caller's gym is known; an
 * impersonating operator is held to the gym's licence like everyone in it.
 * It runs before the handler looks anything up, so the refusal is the same for
 * every id and says nothing about which records exist.
 */
export function requireModule(...modules: ModuleKey[]): MiddlewareHandler {
  return async (c, next) => {
    assertLicensed(ctxOf(c).tenantId, ...modules);
    await next();
  };
}

/* ---------------------------------------------------------------------------
   Usage limits (S03): branches, staff seats and active members
   ------------------------------------------------------------------------- */

const LIMIT_LABEL: Record<LimitKey, string> = {
  branches: 'branches',
  staffSeats: 'staff accounts',
  activeMembers: 'active members',
};

export function quotaOf(tenantId: string, key: LimitKey): number | undefined {
  const tenant = withTenant(tenantId, () =>
    db.select({ quotas: schema.tenants.quotas }).from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get(),
    'licences: quota',
  );
  const value = tenant?.quotas?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Live counts, from the rows themselves rather than a counter that can drift. */
export function usageOf(tenantId: string): Record<LimitKey, number> {
  return withTenant(tenantId, () => {
    const count = sql<number>`count(*)`;
    const branches = db
      .select({ n: count })
      .from(schema.branches)
      .where(and(eq(schema.branches.tenantId, tenantId), ne(schema.branches.state, 'archived')))
      .get()?.n ?? 0;
    const staffSeats = db
      .select({ n: count })
      .from(schema.staff)
      .where(and(eq(schema.staff.tenantId, tenantId), eq(schema.staff.employmentStatus, 'active')))
      .get()?.n ?? 0;
    const activeMembers = db
      .select({ n: count })
      .from(schema.members)
      .where(and(eq(schema.members.tenantId, tenantId), isNull(schema.members.deletedAt), inArray(schema.members.lifecycle, ACTIVE_MEMBER_LIFECYCLES)))
      .get()?.n ?? 0;
    return { branches, staffSeats, activeMembers };
  }, 'licences: usage');
}

/**
 * Lifecycles that hold a seat: everyone the gym is serving now, a paused or
 * late member included. Expired, suspended and former members do not; a
 * branch counts until it is archived.
 */
const ACTIVE_MEMBER_LIFECYCLES = ['trial', 'active', 'frozen', 'grace', 'corporate', 'dependent', 'digital_only'];

/** Throws `LIMIT_REACHED` when adding `adding` would pass the gym's limit. */
export function assertWithinLimit(tenantId: string, key: LimitKey, adding = 1): void {
  const used = usageOf(tenantId)[key];
  const result = checkLimit(used, quotaOf(tenantId, key), adding);
  if (!result.allowed) {
    throw new AppError(
      'LIMIT_REACHED',
      `This gym’s plan allows ${result.limit} ${LIMIT_LABEL[key]} and ${used} are in use. The gym owner can ask Shark Fitness to raise the limit.`,
      { details: { limit: key, used, max: result.limit } },
    );
  }
}

/* ---------------------------------------------------------------------------
   Mount guards: one per API surface, driven by the catalogue in @shark/domain
   ------------------------------------------------------------------------- */

const ADMIN_PREFIX = '/v1/admin';
const MEMBER_PREFIX = '/v1/member';

/**
 * Every `/v1/admin/*` request: the module its area belongs to
 * (`ADMIN_MOUNT_MODULES`). Path-driven, so a route added to a licensed area is
 * guarded without anyone remembering to add a guard to it.
 */
export const adminModuleGuard: MiddlewareHandler = async (c, next) => {
  const module = moduleForAdminPath(c.req.path.slice(ADMIN_PREFIX.length));
  if (module !== 'core') assertLicensed(ctxOf(c).tenantId, module);
  await next();
};

/** Every `/v1/member/*` request: the member app itself, plus the area's module. */
export const memberModuleGuard: MiddlewareHandler = async (c, next) => {
  const module = moduleForMemberPath(c.req.path.slice(MEMBER_PREFIX.length));
  assertLicensed(ctxOf(c).tenantId, 'member_app', ...(module === 'core' ? [] : [module]));
  await next();
};

/**
 * For a job that sweeps every gym: answers "may this gym's work run?" once per
 * gym per tick. Jobs that start new activity (automations, dunning, new class
 * occurrences, outbound webhooks) skip an unlicensed gym; jobs that finish or
 * clean up state already there (expiry, holds, pruning, deliveries already
 * queued) keep running, so a lapsed licence never leaves data half-done.
 */
export function licenceCheckerFor(module: ModuleKey, at = now()): (tenantId: string) => boolean {
  const seen = new Map<string, boolean>();
  return (tenantId) => {
    let answer = seen.get(tenantId);
    if (answer === undefined) {
      answer = isLicensed(tenantId, module, at);
      seen.set(tenantId, answer);
    }
    return answer;
  };
}
