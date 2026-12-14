import { and, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import type {
  CreateTenantInput,
  CreateTenantResult,
  EntitlementsInput,
  LicenceInput,
  TenantLicence,
  TenantLicencesInput,
  TenantUsage,
  ImpersonateInput,
  ImpersonationSession,
  PlatformHealth,
  TenantDetail,
  TenantMeter,
  TenantStatus,
  TenantStatusInput,
  TenantSummary,
} from '@shark/contracts';
import {
  IMPERSONATION_MINUTES,
  TENANT_STATUSES,
  archiveBlockers,
  canImpersonate,
  canTransitionTenant,
  impersonationRemaining,
  meterHealth,
  meterPercent,
  nextTenantStatuses,
  suspensionNotice,
  LIMIT_KEYS,
  MODULES,
  SELLABLE_MODULES,
  isModuleKey,
  licenceState,
  missingDependencies,
  type ModuleKey,
} from '@shark/domain';
import { insertGym, type GymLicence } from '../db/bootstrap.js';
import { hashToken } from '../lib/crypto.js';
import { id, token } from '../lib/ids.js';
import { DAY, isValidTimeZone } from '../lib/time.js';
import { invalid } from '../lib/errors.js';
import { licenceRecords, quotaOf, usageOf } from './licences.js';
import { db, schema, transact } from '../db/client.js';
import { asSystem, withTenant } from '../db/tenant-scope.js';
import { audit } from '../lib/audit.js';
import { conflict, forbidden, notFound, precondition } from '../lib/errors.js';
import { now } from '../lib/time.js';
import { scheduledJobs } from '../jobs/scheduler.js';
import { createSession, revokeSession } from './auth.js';
import type { RequestContext } from '../lib/context.js';

/**
 * Platform administration (PF-PLAT-001…006).
 *
 * **This module is the only place in the product that reads across tenants.**
 * Every other service filters on `ctx.tenantId` and there is no code path
 * through them that does not. That is a property worth being able to state
 * plainly, so the cross-tenant reads are confined here, behind the
 * `platformOnly` middleware, and nothing outside imports from this file.
 *
 * Three rules run through it.
 *
 * **Support access is borrowed, never held.** An impersonated session carries
 * the target's authority and none of the operator's: it cannot reach this
 * module, cannot start a second impersonation, and expires on a clock it
 * cannot extend. The permissions are stripped in `resolveSession` as well as
 * refused at the door, because a route that forgets its guard should still
 * find nothing to use.
 *
 * **Every action here is audited into the tenant it acted on**, not into a
 * private platform log. The gym can read what support did to it, under the
 * operator's own name, with the reason they gave. A support tool whose
 * activity only the vendor can see is a tool nobody should agree to.
 *
 * **Immutability is not a permission** (PF-PLAT-006). There is no path here to
 * edit an invoice, a ledger row or an audit entry. The append-only triggers do
 * not check who is asking, and this module deliberately offers nothing that
 * would want them to.
 */

/* ——— Reading ————————————————————————————————————————————— */

const iso = (ms: number): string => new Date(ms).toISOString();

const one = (v: number | undefined): number => v ?? 0;

function metersFor(tenantId: string): TenantMeter[] {
  const period = new Date(now()).toISOString().slice(0, 7);
  return db
    .select()
    .from(schema.usageMeters)
    .where(and(eq(schema.usageMeters.tenantId, tenantId), eq(schema.usageMeters.period, period)))
    .all()
    .map((row) => ({
      meter: row.meter,
      period: row.period,
      used: row.used,
      limit: row.limitValue,
      health: meterHealth(row.used, row.limitValue),
      percent: meterPercent(row.used, row.limitValue),
    }));
}

function countsFor(tenantId: string) {
  const branches = db.select({ state: schema.branches.state }).from(schema.branches).where(eq(schema.branches.tenantId, tenantId)).all();
  return {
    branches: branches.length,
    activeBranches: branches.filter((b) => b.state === 'active').length,
    members: one(
      db.select({ n: sql<number>`count(*)` }).from(schema.members)
        .where(and(eq(schema.members.tenantId, tenantId), isNull(schema.members.deletedAt))).get()?.n,
    ),
    staff: one(
      db.select({ n: sql<number>`count(*)` }).from(schema.staff)
        .where(and(eq(schema.staff.tenantId, tenantId), ne(schema.staff.employmentStatus, 'former'))).get()?.n,
    ),
    checkIns30d: one(
      db.select({ n: sql<number>`count(*)` }).from(schema.checkIns)
        .where(and(eq(schema.checkIns.tenantId, tenantId), gt(schema.checkIns.enteredAt, now() - 30 * 86_400_000))).get()?.n,
    ),
  };
}

function toSummary(row: typeof schema.tenants.$inferSelect): TenantSummary {
  const status = row.status as TenantStatus;
  const rules = TENANT_STATUSES[status];
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.displayName,
    legalName: row.legalName,
    plan: row.plan,
    status,
    statusMeaning: rules.meaning,
    operational: rules.operational,
    billable: rules.billable,
    currency: row.currency,
    createdAt: iso(row.createdAt),
    counts: countsFor(row.id),
    metersNeedingAttention: metersFor(row.id).filter((m) => m.health === 'approaching' || m.health === 'exceeded'),
  };
}

/**
 * Every customer.
 *
 * The operator's own tenant is excluded: it holds the platform staff, has no
 * gyms, and showing an operator its own record in a list titled "customers" is
 * a confusion with no upside. `kind` marks it explicitly rather than the list
 * inferring it from a slug.
 */
export function listTenants(_ctx: RequestContext): { items: TenantSummary[] } {
  const rows = db
    .select()
    .from(schema.tenants)
    .where(eq(schema.tenants.kind, 'customer'))
    .orderBy(schema.tenants.displayName)
    .all();
  return { items: rows.map(toSummary) };
}

function tenantRow(tenantId: string) {
  const row = db.select().from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get();
  if (!row) throw notFound('That gym');
  if (row.kind !== 'customer') throw notFound('That gym');
  return row;
}

function archiveFacts(tenantId: string, atMs = now()): {
  legalHolds: number;
  liveClassesNow: number;
  unpaidMinor: number;
} {
  return {
    legalHolds: one(
      db.select({ n: sql<number>`count(*)` }).from(schema.users)
        .where(and(eq(schema.users.tenantId, tenantId), eq(schema.users.accountState, 'legal_hold'))).get()?.n,
    ),
    liveClassesNow: one(
      db.select({ n: sql<number>`count(*)` }).from(schema.classSessions)
        .where(and(
          eq(schema.classSessions.tenantId, tenantId),
          eq(schema.classSessions.state, 'scheduled'),
          sql`${schema.classSessions.startsAt} <= ${atMs}`,
          sql`${schema.classSessions.endsAt} >= ${atMs}`,
        )).get()?.n,
    ),
    // Receivables are immutable accounting history, not a reason to leave a
    // customer tenant operational forever. Return the actual balance in the
    // refusal details so offboarding can resolve it deliberately.
    unpaidMinor: one(
      db.select({ n: sql<number>`coalesce(sum(${schema.invoices.totalMinor} - ${schema.invoices.paidMinor}), 0)` })
        .from(schema.invoices)
        .where(and(
          eq(schema.invoices.tenantId, tenantId),
          eq(schema.invoices.voided, false),
          sql`${schema.invoices.voided} = 0 and ${schema.invoices.totalMinor} > ${schema.invoices.paidMinor}`,
        )).get()?.n,
    ),
  };
}

export function tenantDetail(_ctx: RequestContext, tenantId: string): TenantDetail {
  const row = tenantRow(tenantId);
  const status = row.status as TenantStatus;

  const insideNow = one(
    db.select({ n: sql<number>`count(*)` }).from(schema.checkIns)
      .where(and(eq(schema.checkIns.tenantId, tenantId), eq(schema.checkIns.decision, 'granted'), isNull(schema.checkIns.exitedAt))).get()?.n,
  );
  const liveClasses = one(
    db.select({ n: sql<number>`count(*)` }).from(schema.classSessions)
      .where(and(
        eq(schema.classSessions.tenantId, tenantId),
        eq(schema.classSessions.state, 'scheduled'),
        sql`${schema.classSessions.startsAt} <= ${now()}`,
        sql`${schema.classSessions.endsAt} >= ${now()}`,
      )).get()?.n,
  );

  return {
    ...toSummary(row),
    licences: licencesFor(tenantId),
    usage: usageFor(tenantId),
    timezone: row.timezone,
    locale: row.locale,
    featureFlags: row.featureFlags ?? {},
    quotas: row.quotas ?? {},
    meters: metersFor(tenantId),
    nextStatuses: nextTenantStatuses(status),
    legalHolds: one(
      db.select({ n: sql<number>`count(*)` }).from(schema.users)
        .where(and(eq(schema.users.tenantId, tenantId), eq(schema.users.accountState, 'legal_hold'))).get()?.n,
    ),
    suspensionNotice: suspensionNotice(liveClasses, insideNow),
    owners: db
      .select({ id: schema.users.id, name: schema.users.name, email: schema.users.email, role: schema.users.role, accountState: schema.users.accountState })
      .from(schema.users)
      .where(and(eq(schema.users.tenantId, tenantId), inArray(schema.users.role, ['owner', 'regional_manager'])))
      .all(),
    recentActions: db
      .select({ at: schema.auditLog.at, actorName: schema.auditLog.actorName, action: schema.auditLog.action, reason: schema.auditLog.reason })
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.tenantId, tenantId), sql`(${schema.auditLog.action} like 'platform.%' or ${schema.auditLog.action} like 'support.%')`))
      .orderBy(desc(schema.auditLog.at))
      .limit(20)
      .all()
      .map((r) => ({ at: iso(r.at), actorName: r.actorName, action: r.action, reason: r.reason })),
  };
}

export function platformHealth(_ctx: RequestContext): PlatformHealth {
  const tenants = db.select({ status: schema.tenants.status }).from(schema.tenants).where(eq(schema.tenants.kind, 'customer')).all();
  const byStatus = (status: string): number => tenants.filter((t) => t.status === status).length;

  const attention: PlatformHealth['metersNeedingAttention'] = [];
  for (const row of db.select().from(schema.tenants).where(eq(schema.tenants.kind, 'customer')).all()) {
    for (const meter of metersFor(row.id)) {
      if (meter.health === 'approaching' || meter.health === 'exceeded') {
        attention.push({ ...meter, tenantId: row.id, tenantName: row.displayName });
      }
    }
  }

  return {
    computedAt: iso(now()),
    tenants: {
      total: tenants.length,
      active: byStatus('active'),
      trial: byStatus('trial'),
      suspended: byStatus('suspended'),
      archived: byStatus('archived'),
    },
    members: one(db.select({ n: sql<number>`count(*)` }).from(schema.members).where(isNull(schema.members.deletedAt)).get()?.n),
    checkIns24h: one(
      db.select({ n: sql<number>`count(*)` }).from(schema.checkIns).where(gt(schema.checkIns.enteredAt, now() - 86_400_000)).get()?.n,
    ),
    jobs: scheduledJobs(),
    outboxPending: one(
      db.select({ n: sql<number>`count(*)` }).from(schema.outboxEvents).where(isNull(schema.outboxEvents.deliveredAt)).get()?.n,
    ),
    activeSupportSessions: one(
      db.select({ n: sql<number>`count(*)` }).from(schema.sessions)
        .where(and(
          sql`${schema.sessions.impersonatorId} is not null`,
          isNull(schema.sessions.revokedAt),
          gt(schema.sessions.impersonationExpiresAt, now()),
        )).get()?.n,
    ),
    metersNeedingAttention: attention,
  };
}

/* ——— Writing ————————————————————————————————————————— */

export function setTenantStatus(ctx: RequestContext, tenantId: string, input: TenantStatusInput): TenantDetail {
  const row = tenantRow(tenantId);
  const from = row.status as TenantStatus;

  const transition = canTransitionTenant(from, input.status);
  if (!transition.ok) throw precondition(transition.message);

  if (input.status === 'archived') {
    const facts = archiveFacts(tenantId);
    const blockers = archiveBlockers(facts);
    // A hold is placed by somebody outside this product. Support clearing it by
    // offboarding the tenant is the exact failure PF-PLAT-005 names, so this
    // refusal has no acknowledgement path at all.
    if (!blockers.ok) throw conflict(blockers.message, facts);
  }

  transact(() => {
    db.update(schema.tenants).set({ status: input.status, updatedAt: now() }).where(eq(schema.tenants.id, tenantId)).run();

    // Suspension and offboarding end every live session in that gym. Leaving
    // them signed in would make "suspended" mean "suspended at next login",
    // which is not what anybody suspending a tenant intends.
    if (!TENANT_STATUSES[input.status].operational) {
      db.update(schema.sessions).set({ revokedAt: now() })
        .where(and(eq(schema.sessions.tenantId, tenantId), isNull(schema.sessions.revokedAt))).run();
    }

    auditIntoTenant(ctx, tenantId, {
      action: `platform.tenant.${input.status}`,
      entityType: 'tenant',
      entityId: tenantId,
      entityLabel: row.displayName,
      reason: input.reason,
      before: { status: from },
      after: { status: input.status, approvedBy: input.approvedBy ?? null },
    });
  });

  return tenantDetail(ctx, tenantId);
}

export function setEntitlements(ctx: RequestContext, tenantId: string, input: EntitlementsInput): TenantDetail {
  const row = tenantRow(tenantId);

  const nextFlags = { ...(row.featureFlags ?? {}), ...(input.featureFlags ?? {}) };
  const nextQuotas = { ...(row.quotas ?? {}), ...(input.quotas ?? {}) };

  transact(() => {
    db.update(schema.tenants)
      .set({ plan: input.plan ?? row.plan, featureFlags: nextFlags, quotas: nextQuotas, updatedAt: now() })
      .where(eq(schema.tenants.id, tenantId))
      .run();

    // Quotas are what the meters are read against, so raising one has to reach
    // the meter rows or the console keeps reporting the old ceiling.
    for (const [meter, limitValue] of Object.entries(input.quotas ?? {})) {
      const key = METER_FOR_QUOTA[meter];
      if (!key) continue;
      db.update(schema.usageMeters).set({ limitValue, updatedAt: now() })
        .where(and(eq(schema.usageMeters.tenantId, tenantId), eq(schema.usageMeters.meter, key))).run();
    }

    auditIntoTenant(ctx, tenantId, {
      action: 'platform.entitlements.updated',
      entityType: 'tenant',
      entityId: tenantId,
      entityLabel: row.displayName,
      reason: input.reason,
      before: { plan: row.plan, featureFlags: row.featureFlags ?? {}, quotas: row.quotas ?? {} },
      after: { plan: input.plan ?? row.plan, featureFlags: nextFlags, quotas: nextQuotas },
    });
  });

  return tenantDetail(ctx, tenantId);
}

/** Quota keys are what a contract is written in; meter keys are what the
 *  product counts. They are not the same words and never have been. */
const METER_FOR_QUOTA: Record<string, string> = {
  smsPerMonth: 'sms',
  videoMinutesPerMonth: 'video_minutes',
  aiCallsPerMonth: 'ai_calls',
};

/* ——— Module licences, limits and new gyms (S03) ———————————————— */

const LIMIT_LABELS: Record<TenantUsage['key'], string> = {
  branches: 'Branches',
  staffSeats: 'Staff seats',
  activeMembers: 'Active members',
};

function licencesFor(tenantId: string): TenantLicence[] {
  const records = new Map(licenceRecords(tenantId).map((r) => [r.module, r]));
  const at = now();
  return SELLABLE_MODULES.map((module) => {
    const record = records.get(module);
    return {
      module,
      label: MODULES[module].label,
      status: record?.status ?? null,
      state: record ? licenceState(record, at) : 'none',
      trialEndsAt: record?.trialEndsAt ? iso(record.trialEndsAt) : null,
      expiresAt: record?.expiresAt ? iso(record.expiresAt) : null,
      dependsOn: MODULES[module].dependsOn.filter((d) => d !== 'core'),
    };
  });
}

function usageFor(tenantId: string): TenantUsage[] {
  const used = usageOf(tenantId);
  return LIMIT_KEYS.map((key) => ({ key, label: LIMIT_LABELS[key], used: used[key], max: quotaOf(tenantId, key) || null }));
}

/** Checks a whole licence set before it is written. Picking which modules a
 *  gym gets, and for how long, is the operator's decision: nothing is filled
 *  in on their behalf, so a trial must carry its own end date. */
function parseLicences(input: LicenceInput[], at = now()): GymLicence[] {
  const seen = new Set<string>();
  const out: GymLicence[] = [];
  for (const licence of input) {
    if (!isModuleKey(licence.module) || licence.module === 'core') throw invalid(`${licence.module} is not a module that can be licensed.`);
    if (seen.has(licence.module)) throw invalid(`${MODULES[licence.module].label} is listed twice.`);
    seen.add(licence.module);
    const trialEndsAt = licence.trialEndsAt ? Date.parse(licence.trialEndsAt) : null;
    const expiresAt = licence.expiresAt ? Date.parse(licence.expiresAt) : null;
    if (licence.status === 'trial' && (trialEndsAt === null || trialEndsAt <= at)) {
      throw invalid(`${MODULES[licence.module].label} is on trial, so it needs a trial end date in the future.`);
    }
    out.push({ module: licence.module, status: licence.status, trialEndsAt: licence.status === 'trial' ? trialEndsAt : null, expiresAt });
  }
  const missing = missingDependencies([...seen] as ModuleKey[]);
  if (missing.length) {
    throw invalid(`Some modules need others to work. Add: ${missing.map((m) => MODULES[m].label).join(', ')}.`);
  }
  return out;
}

export function setLicences(ctx: RequestContext, tenantId: string, input: TenantLicencesInput): TenantDetail {
  const row = tenantRow(tenantId);
  const before = licencesFor(tenantId);
  const next = parseLicences(input.licences);
  const at = now();
  transact(() => {
    withTenant(tenantId, () => {
      db.delete(schema.tenantModuleLicences).where(eq(schema.tenantModuleLicences.tenantId, tenantId)).run();
      for (const licence of next) {
        db.insert(schema.tenantModuleLicences)
          .values({ id: `lic_${tenantId}_${licence.module}`, tenantId, ...licence, createdAt: at, updatedAt: at })
          .run();
      }
    }, 'platform: set licences');
    auditIntoTenant(ctx, tenantId, {
      action: 'platform.licences.updated',
      entityType: 'tenant',
      entityId: tenantId,
      entityLabel: row.displayName,
      reason: input.reason,
      before: { licences: before.filter((l) => l.status).map((l) => `${l.module}:${l.status}`) },
      after: { licences: next.map((l) => `${l.module}:${l.status}`) },
    });
  });
  return tenantDetail(ctx, tenantId);
}

const clockMinutes = (value: string): number => {
  const [h, m] = value.split(':').map(Number);
  return h! * 60 + m!;
};

/**
 * Opens a new gym from the platform console. The owner is created *invited*,
 * with no password: the operator gets a one-day activation link to hand over,
 * and the owner sets their own password (and two-step sign-in) on first use.
 * Nobody at the platform ever knows a gym owner's password.
 */
export function createTenant(ctx: RequestContext, input: CreateTenantInput): CreateTenantResult {
  if (!isValidTimeZone(input.timezone)) throw invalid('Use an IANA time zone, such as Asia/Kolkata.');
  const opensMinutes = clockMinutes(input.branch.opensAt);
  const closesMinutes = clockMinutes(input.branch.closesAt);
  if (closesMinutes <= opensMinutes) throw invalid('The branch closes after it opens. For a site open past midnight, close at 24:00.');
  const slugTaken = db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.slug, input.slug)).get();
  if (slugTaken) throw conflict('Another gym already uses that web address name.');
  const licences = parseLicences(input.licences);
  const limits = Object.fromEntries(Object.entries(input.limits).filter((entry): entry is [string, number] => entry[1] !== undefined));

  const gym = insertGym({
    slug: input.slug, legalName: input.legalName, displayName: input.displayName, timezone: input.timezone,
    status: input.status,
    owner: { name: input.owner.name, email: input.owner.email, passwordHash: null },
    branch: {
      name: input.branch.name, slug: input.branch.slug, addressLine: input.branch.addressLine,
      city: input.branch.city, capacity: input.branch.capacity, opensMinutes, closesMinutes,
    },
    licences, limits,
    audit: { actorId: ctx.userId, actorName: ctx.name, actorRole: ctx.role, reason: input.reason },
  });

  const activationId = id('otp');
  const raw = token(32);
  const at = now();
  withTenant(gym.tenantId, () => {
    db.insert(schema.otpChallenges).values({
      id: activationId, tenantId: gym.tenantId, identifier: `activation:${gym.ownerId}`,
      codeHash: hashToken(`${activationId}:${raw}`), attempts: 0, createdAt: at, expiresAt: at + DAY, consumedAt: null,
    }).run();
  }, 'platform: owner activation');
  auditIntoTenant(ctx, gym.tenantId, {
    action: 'account.activation_issued', entityType: 'user', entityId: gym.ownerId, entityLabel: input.owner.name,
    reason: 'New gym: owner activation link',
  });

  return {
    tenant: tenantDetail(ctx, gym.tenantId),
    activation: { activationId, token: raw, expiresAt: iso(at + DAY), tenantSlug: gym.tenantSlug, email: input.owner.email.trim().toLowerCase() },
  };
}

/* ——— Support access (PF-PLAT-004) ————————————————————————— */

export function startImpersonation(
  ctx: RequestContext,
  input: ImpersonateInput,
  ip: string,
  userAgent: string,
): { session: ImpersonationSession; token: string } {
  const target = db.select().from(schema.users).where(eq(schema.users.id, input.userId)).get();
  if (!target) throw notFound('That account');

  const tenant = db.select().from(schema.tenants).where(eq(schema.tenants.id, target.tenantId)).get();
  if (!tenant) throw notFound('That gym');

  const outcome = canImpersonate({
    actorRole: ctx.role,
    actorIsImpersonating: ctx.impersonatorId !== null,
    targetRole: target.role,
    targetTenantStatus: tenant.status as TenantStatus,
    targetAccountState: target.accountState,
    reason: input.reason,
  });
  if (!outcome.ok) throw forbidden(outcome.message);

  // The support session belongs to the gym, so it is written in the gym's scope.
  const created = withTenant(target.tenantId, () => createSession(target.id, target.tenantId, ip, userAgent, ctx.userId), 'impersonation session');
  const expiresAt = now() + IMPERSONATION_MINUTES * 60_000;

  // Into the gym's own audit log, under the operator's name, with the stated
  // reason. A support tool whose activity only the vendor can see is a tool
  // nobody should agree to.
  auditIntoTenant(ctx, target.tenantId, {
    action: 'support.impersonation.started',
    entityType: 'user',
    entityId: target.id,
    entityLabel: target.name,
    reason: input.reason,
    after: { operator: ctx.name, operatorId: ctx.userId, expiresAt: iso(expiresAt), minutes: IMPERSONATION_MINUTES },
  });

  return {
    token: created.token,
    session: {
      tenantId: tenant.id,
      tenantName: tenant.displayName,
      userId: target.id,
      userName: target.name,
      role: target.role,
      expiresAt: iso(expiresAt),
      minutesRemaining: IMPERSONATION_MINUTES,
    },
  };
}

/**
 * Ends a support session.
 *
 * Called *by the impersonated session itself* — the banner's exit button — so
 * this is the one platform-adjacent operation an impersonated caller may
 * perform. It revokes their own session and nothing else, which is why it does
 * not sit behind `platformOnly`.
 */
export function endImpersonation(ctx: RequestContext): { ok: true } {
  if (!ctx.impersonatorId) throw precondition('This is not a support session.');

  const operator = operatorName(ctx.impersonatorId);

  auditIntoTenant(ctx, ctx.tenantId, {
    action: 'support.impersonation.ended',
    entityType: 'user',
    entityId: ctx.userId,
    entityLabel: ctx.name,
    after: { operator: operator ?? ctx.impersonatorId, operatorId: ctx.impersonatorId },
  });

  revokeSession(ctx.sessionId);
  return { ok: true };
}

/** The banner's contents, or null when this is an ordinary session. */
export function impersonationBanner(ctx: RequestContext) {
  if (!ctx.impersonatorId) return null;
  const session = db.select().from(schema.sessions).where(eq(schema.sessions.id, ctx.sessionId)).get();
  const operator = operatorName(ctx.impersonatorId);
  const tenant = db.select({ displayName: schema.tenants.displayName }).from(schema.tenants).where(eq(schema.tenants.id, ctx.tenantId)).get();
  const expiresAt = session?.impersonationExpiresAt ?? null;

  return {
    active: true as const,
    operatorName: operator ?? 'Platform support',
    tenantName: tenant?.displayName ?? '',
    userName: ctx.name,
    minutesRemaining: impersonationRemaining(expiresAt, now()),
    expiresAt: expiresAt ? iso(expiresAt) : iso(now()),
  };
}

/**
 * The operator behind a support session lives in the platform's own tenant,
 * which the impersonated (gym-scoped) session cannot see. Their display name
 * is the one fact the gym is owed about them, read by id and nothing else.
 */
function operatorName(operatorId: string): string | null {
  return (
    asSystem('support session: operator name from the platform tenant', () =>
      db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, operatorId)).get(),
    )?.name ?? null
  );
}

/* ——— Audit ————————————————————————————————————————————— */

/**
 * Writes into the tenant that was acted on, not the operator's own.
 *
 * `audit()` records `ctx.tenantId`, which for a platform operator is the
 * platform's tenant — exactly the wrong place. The gym has to be able to read
 * what was done to it.
 */
function auditIntoTenant(
  ctx: RequestContext,
  tenantId: string,
  input: Parameters<typeof audit>[1],
): void {
  withTenant(tenantId, () => audit({ ...ctx, tenantId, activeBranchId: null }, input), 'platform audit into gym');
}
