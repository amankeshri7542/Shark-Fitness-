import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import {
  ADMIN_MOUNT_MODULES,
  CORE_ADMIN_MOUNTS,
  CORE_MEMBER_MOUNTS,
  MEMBER_MOUNT_MODULES,
  SELLABLE_MODULES,
  moduleForAdminPath,
  moduleForMemberPath,
} from '@shark/domain';
import { app } from '../app.js';
import { bootstrapGym } from '../db/bootstrap.js';
import { db, schema } from '../db/client.js';
import { withTenant } from '../db/tenant-scope.js';
import { hashPassword } from '../lib/crypto.js';
import { HOUR, DAY, now } from '../lib/time.js';
import { issuePassBatch } from '../lib/pass-token.js';
import { runtimeConfig } from '../lib/config.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { totpCodeFor } from '../services/mfa.js';
import { licenceCheckerFor, isLicensed } from '../services/licences.js';
import { recomputeRegionalReach } from '../services/regions.js';
import { Browser, ORIGIN, addStaff } from './helpers/browser.js';
import { concretePath, listRoutes } from './helpers/routes.js';
import { call, signIn } from './helpers/session.js';

/**
 * S03 — SaaS platform: module licences, plan limits, regions, new-gym
 * onboarding and the removal of the public gym list (K-02).
 *
 * The bypass sweep reads the live route table, so a route added later under a
 * licensed area is swept without anybody remembering to add it here.
 */

const PASSWORD = 'owner-password-for-tests';

interface Gym { slug: string; tenantId: string; branchId: string; ownerEmail: string }

function gym(label: string, extra: Record<string, unknown> = {}): Gym {
  const slug = `${label}-${randomUUID().slice(0, 8)}`;
  const ownerEmail = `owner@${slug}.test`;
  const made = bootstrapGym({
    slug, legalName: `${label} gym`, displayName: `${label} gym`, timezone: 'Asia/Kolkata',
    owner: { name: 'Test Owner', email: ownerEmail, password: PASSWORD },
    branch: { name: 'Main', slug: 'main', addressLine: '1 Test Road', city: 'Test', capacity: 80, opensMinutes: 0, closesMinutes: 1440 },
    ...extra,
  });
  return { slug, tenantId: made.tenantId, branchId: made.branchId, ownerEmail };
}

async function ownerOf(g: Gym): Promise<Browser> {
  const browser = new Browser();
  const signed = await browser.signIn(g.slug, g.ownerEmail, PASSWORD);
  expect(signed.status).toBe(200);
  const started = await browser.json<{ secret: string }>('/auth/mfa/enrol/start', { method: 'POST' });
  expect((await browser.request('/auth/mfa/enrol/confirm', { body: { code: totpCodeFor(started.body.secret) } })).status).toBe(200);
  return browser;
}

/** A member with a password, written straight in (members are core). */
function memberOf(g: Gym): { email: string; memberId: string } {
  const email = `member-${randomUUID().slice(0, 8)}@${g.slug}.test`;
  const userId = `usr_${randomUUID()}`;
  const memberId = `mbr_${randomUUID()}`;
  const at = now();
  withTenant(g.tenantId, () => {
    db.insert(schema.users).values({
      id: userId, tenantId: g.tenantId, email, name: 'Test Member', initials: 'TM', role: 'member',
      accountState: 'active', passwordHash: hashPassword(PASSWORD), preferences: {}, createdAt: at, updatedAt: at,
    }).run();
    db.insert(schema.members).values({
      id: memberId, tenantId: g.tenantId, userId, homeBranchId: g.branchId, memberNo: `SF-${Math.floor(Math.random() * 1e6)}`,
      firstName: 'Test', lastName: 'Member', initials: 'TM', email, phone: null, emailNormalized: email, phoneNormalized: null,
      lifecycle: 'active', tags: [], joinedOn: '2026-01-01', version: 1, createdAt: at, updatedAt: at,
    } as typeof schema.members.$inferInsert).run();
  }, 'test: member');
  return { email, memberId };
}

const routes = listRoutes();
const adminRoutes = routes.filter((r) => r.path.startsWith('/v1/admin/'));
const memberRoutes = routes.filter((r) => r.path.startsWith('/v1/member/'));
const fill = (path: string) => concretePath(path, () => 'probe_missing');
const within = (path: string, mounts: readonly string[]) => mounts.some((m) => path === m || path.startsWith(`${m}/`));
/** Every path must be classified on purpose: in a licensed mount or a core one. */
const unclassified = (paths: string[], licensed: readonly string[], core: readonly string[]) =>
  [...new Set(paths.filter((p) => !within(p, licensed) && !within(p, core)))];

beforeEach(() => resetRateLimitsForTest());

describe('S03 — every area belongs to a module', () => {
  it('maps every admin mount to a module or to the core', () => {
    const paths = adminRoutes.map((r) => r.path.slice('/v1/admin'.length));
    expect(unclassified(paths, Object.keys(ADMIN_MOUNT_MODULES), CORE_ADMIN_MOUNTS)).toEqual([]);
  });

  it('maps every member mount to a module or to the core', () => {
    const paths = memberRoutes.map((r) => r.path.slice('/v1/member'.length));
    expect(unclassified(paths, Object.keys(MEMBER_MOUNT_MODULES), CORE_MEMBER_MOUNTS)).toEqual([]);
    // Every member area also needs the member app itself.
    expect(paths.every((p) => moduleForMemberPath(p) !== undefined)).toBe(true);
  });

  it('names no mount that no route uses (a typo would guard nothing)', () => {
    const adminPaths = adminRoutes.map((r) => r.path.slice('/v1/admin'.length));
    for (const mount of Object.keys(ADMIN_MOUNT_MODULES)) {
      expect(adminPaths.some((p) => p === mount || p.startsWith(`${mount}/`)), mount).toBe(true);
    }
    const memberPaths = memberRoutes.map((r) => r.path.slice('/v1/member'.length));
    for (const mount of Object.keys(MEMBER_MOUNT_MODULES)) {
      expect(memberPaths.some((p) => p === mount || p.startsWith(`${mount}/`)), mount).toBe(true);
    }
  });
});

describe('S03 — a gym with only the core cannot reach a licensed area by direct API call', () => {
  let coreOnly: Gym;
  let owner: Browser;

  beforeAll(async () => {
    coreOnly = gym('core-only', { modules: [] });
    owner = await ownerOf(coreOnly);
  });

  it('refuses every route of every licensed admin area with MODULE_NOT_LICENSED', async () => {
    const licensed = adminRoutes.filter((r) => moduleForAdminPath(r.path.slice('/v1/admin'.length)) !== 'core');
    expect(licensed.length).toBeGreaterThan(100);
    const leaks: string[] = [];
    for (const route of licensed) {
      resetRateLimitsForTest();
      const response = await owner.request(fill(route.path).slice('/v1'.length), {
        method: route.method,
        ...(route.method === 'GET' || route.method === 'DELETE' ? {} : { body: {} }),
      });
      const body = (await response.json().catch(() => ({}))) as { error?: { code?: string } };
      if (response.status !== 403 || body.error?.code !== 'MODULE_NOT_LICENSED') leaks.push(`${route.method} ${route.path} → ${response.status} ${body.error?.code ?? ''}`);
    }
    expect(leaks).toEqual([]);
  });

  it('names the module in the refusal so the console can say what is missing', async () => {
    const response = await owner.json<{ error: { code: string; message: string; details: { module: string } } }>('/admin/leads');
    expect(response.status).toBe(403);
    expect(response.body.error.details.module).toBe('crm');
    expect(response.body.error.message).toMatch(/not included in this gym’s plan/);
  });

  it('refuses a member photo read without the training module (the one route-level guard)', async () => {
    const response = await owner.json<{ error: { code: string } }>('/admin/members/probe_missing/progress-photos');
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('MODULE_NOT_LICENSED');
  });

  it('keeps the core open: dashboard, members, staff and settings answer', async () => {
    for (const path of ['/admin/dashboard', '/admin/members', '/admin/staff', '/admin/settings/branches']) {
      expect((await owner.request(path)).status, path).toBe(200);
    }
  });

  it('tells the console which modules the gym has, and only the core', async () => {
    const me = await owner.json<{ viewer: { modules: string[] } }>('/me');
    expect(me.body.viewer.modules).toEqual(['core']);
  });

  it('refuses every member route when the gym has no member app', async () => {
    const member = memberOf(coreOnly);
    const browser = new Browser();
    expect((await browser.signIn(coreOnly.slug, member.email, PASSWORD)).status).toBe(200);
    const leaks: string[] = [];
    for (const route of memberRoutes.filter((r) => r.method === 'GET')) {
      const response = await browser.request(fill(route.path).slice('/v1'.length));
      if (response.status !== 403) leaks.push(`${route.path} → ${response.status}`);
    }
    expect(leaks).toEqual([]);
  });

  it('hides the public website: unknown and unlicensed gyms look the same', async () => {
    const unlicensed = await app.request(`/v1/public/${coreOnly.slug}/site`);
    const unknown = await app.request('/v1/public/no-such-gym-anywhere/site');
    expect(unlicensed.status).toBe(404);
    type ErrorBody = { error: { code: string; message: string } };
    const strip = (body: unknown) => {
      const { error } = body as ErrorBody;
      return { code: error.code, message: error.message };
    };
    expect(strip(await unlicensed.json())).toEqual(strip(await unknown.json()));
  });

  it('keeps the door shut and says why, without recording a visit', async () => {
    const member = memberOf(coreOnly);
    const [pass] = issuePassBatch(coreOnly.tenantId, member.memberId);
    const response = await app.request('/v1/door/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-reader-id': 'demo-reader', 'x-reader-key': runtimeConfig.demoReaderKey },
      body: JSON.stringify({ token: pass!.token, branchId: coreOnly.branchId }),
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('MODULE_NOT_LICENSED');
    const visits = withTenant(coreOnly.tenantId, () => db.select().from(schema.checkIns).where(eq(schema.checkIns.tenantId, coreOnly.tenantId)).all(), 'test');
    expect(visits).toEqual([]);
  });
});

describe('S03 — licence states', () => {
  it('treats an ended trial as not licensed, the instant it ends', () => {
    const at = now();
    const g = gym('trial', { modules: [{ module: 'crm', status: 'trial', trialEndsAt: at + HOUR }] });
    expect(isLicensed(g.tenantId, 'crm', at)).toBe(true);
    expect(isLicensed(g.tenantId, 'crm', at + HOUR)).toBe(false);
  });

  it('treats a suspended licence as not licensed', () => {
    const g = gym('suspended', { modules: [{ module: 'crm', status: 'suspended' }] });
    expect(isLicensed(g.tenantId, 'crm')).toBe(false);
  });

  it('drops a module whose dependency is missing (store needs billing)', () => {
    const g = gym('deps', { modules: [{ module: 'billing', status: 'active' }, { module: 'store', status: 'active' }] });
    expect(isLicensed(g.tenantId, 'store')).toBe(true);
    withTenant(g.tenantId, () => db.update(schema.tenantModuleLicences).set({ status: 'suspended' })
      .where(and(eq(schema.tenantModuleLicences.tenantId, g.tenantId), eq(schema.tenantModuleLicences.module, 'billing'))).run(), 'test');
    expect(isLicensed(g.tenantId, 'store')).toBe(false);
  });

  it('refuses a bootstrap with a trial and no end, or a module without what it needs', () => {
    expect(() => gym('bad-trial', { modules: [{ module: 'crm', status: 'trial' }] })).toThrow(/trial end/);
    expect(() => gym('bad-deps', { modules: [{ module: 'store', status: 'active' }] })).toThrow(/billing/);
  });

  it('lets background jobs skip a gym that is not licensed, and only that gym', () => {
    const without = gym('job-skip', { modules: [] });
    const withIt = gym('job-run');
    const check = licenceCheckerFor('messaging');
    expect(check(without.tenantId)).toBe(false);
    expect(check(withIt.tenantId)).toBe(true);
  });

  it('keeps every existing gym on every module (migration backfill and seed)', () => {
    for (const module of SELLABLE_MODULES) {
      expect(isLicensed('ten_shark', module), module).toBe(true);
      expect(isLicensed('ten_reef', module), module).toBe(true);
    }
  });
});

describe('S03 — plan limits', () => {
  it('refuses a branch, a staff seat or a member past the plan limit, with numbers', async () => {
    const g = gym('limits', { limits: { branches: 1, staffSeats: 1, activeMembers: 1 } });
    const owner = await ownerOf(g);

    const branch = await owner.json<{ error: { code: string; details: { limit: string; used: number; max: number } } }>('/admin/settings/branches', {
      body: { name: 'Second', slug: 'second', addressLine: '2 Test Road', city: 'Test', timezone: 'Asia/Kolkata', capacity: 50, opensAt: '06:00', closesAt: '22:00' },
    });
    expect(branch.status).toBe(409);
    expect(branch.body.error).toMatchObject({ code: 'LIMIT_REACHED', details: { limit: 'branches', used: 1, max: 1 } });

    const staff = await owner.json<{ error: { code: string } }>('/admin/staff', {
      body: { name: 'Second Trainer', email: `t-${randomUUID().slice(0, 6)}@limits.test`, role: 'trainer', branchIds: [g.branchId] },
    });
    expect(staff.status).toBe(409);
    expect(staff.body.error.code).toBe('LIMIT_REACHED');

    const first = await owner.request('/admin/members/quick-add', {
      body: { name: 'First Member', phone: '+919800000001', branchId: g.branchId },
      headers: { 'idempotency-key': randomUUID() },
    });
    expect(first.status, await first.clone().text()).toBeLessThan(300);
    const second = await owner.json<{ error: { code: string } }>('/admin/members/quick-add', {
      body: { name: 'Second Member', phone: '+919800000002', branchId: g.branchId },
      headers: { 'idempotency-key': randomUUID() },
    });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('LIMIT_REACHED');
  });

  it('treats a missing limit as no limit', async () => {
    const g = gym('no-limits');
    const owner = await ownerOf(g);
    const branch = await owner.request('/admin/settings/branches', {
      body: { name: 'Second', slug: 'second', addressLine: '2 Test Road', city: 'Test', timezone: 'Asia/Kolkata', capacity: 50, opensAt: '06:00', closesAt: '22:00' },
    });
    expect(branch.status).toBe(201);
  });
});

describe('S03 — regions', () => {
  it('gives a region-scoped manager every branch of the region, follows changes, and refuses to strand anyone', async () => {
    const g = gym('regions');
    const owner = await ownerOf(g);
    const created = await owner.json<{ id: string }>('/admin/settings/regions', { body: { name: 'North' } });
    expect(created.status).toBe(201);
    const regionId = created.body.id;
    expect((await owner.json('/admin/settings/regions', { body: { name: 'north' } })).status).toBe(409);

    // Rename: the name is trimmed, a clash with another region is refused.
    const south = await owner.json<{ id: string }>('/admin/settings/regions', { body: { name: 'South' } });
    expect(south.status).toBe(201);
    expect((await owner.request(`/admin/settings/regions/${south.body.id}`, { method: 'PATCH', body: { name: 'NORTH' } })).status).toBe(409);
    const renamed = await owner.json<{ name: string }>(`/admin/settings/regions/${south.body.id}`, { method: 'PATCH', body: { name: '  Southside ' } });
    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe('Southside');
    expect((await owner.request(`/admin/settings/regions/${south.body.id}`, { method: 'DELETE' })).status).toBe(200);

    const second = await owner.json<{ id: string }>('/admin/settings/branches', {
      body: { name: 'Second', slug: 'second', addressLine: '2 Test Road', city: 'Test', timezone: 'Asia/Kolkata', capacity: 50, opensAt: '06:00', closesAt: '22:00' },
    });
    expect(second.status).toBe(201);
    const secondId = second.body.id ?? (second.body as unknown as { branch: { id: string } }).branch.id;

    // A region with no branches cannot hold anyone yet.
    const manager = addStaff(g.tenantId, [g.branchId], 'regional_manager');
    expect((await owner.request(`/admin/settings/staff/${manager.staffId}/regions`, { method: 'PUT', body: { regionIds: [regionId] } })).status).toBe(422);

    expect((await owner.request(`/admin/settings/branches/${g.branchId}/region`, { method: 'PUT', body: { regionId } })).status).toBe(200);
    const assigned = await owner.json<{ branchIds: string[] }>(`/admin/settings/staff/${manager.staffId}/regions`, { method: 'PUT', body: { regionIds: [regionId] } });
    expect(assigned.status).toBe(200);
    expect(assigned.body.branchIds).toEqual([g.branchId]);
    // The staff profile says so, for the console's regions panel.
    const profile = await owner.json<{ staff: { regionIds: string[] } }>(`/admin/staff/${manager.staffId}`);
    expect(profile.body.staff.regionIds).toEqual([regionId]);

    // A branch moved into the region is reached at once.
    expect((await owner.request(`/admin/settings/branches/${secondId}/region`, { method: 'PUT', body: { regionId } })).status).toBe(200);
    const staffRow = () => withTenant(g.tenantId, () => db.select().from(schema.staff).where(eq(schema.staff.id, manager.staffId)).get()!, 'test');
    expect(staffRow().branchIds.sort()).toEqual([g.branchId, secondId].sort());

    // Branches can no longer be set one by one for this person.
    const patch = await owner.request(`/admin/staff/${manager.staffId}`, { method: 'PATCH', body: { branchIds: [g.branchId] } });
    expect(patch.status).toBe(422);

    // Taking the last branches away would strand them: refused.
    expect((await owner.request(`/admin/settings/branches/${secondId}/region`, { method: 'PUT', body: { regionId: null } })).status).toBe(200);
    const strand = await owner.json<{ error: { code: string } }>(`/admin/settings/branches/${g.branchId}/region`, { method: 'PUT', body: { regionId: null } });
    expect(strand.status).toBe(409);
    expect((await owner.request(`/admin/settings/regions/${regionId}`, { method: 'DELETE' })).status).toBe(409);
    expect(staffRow().branchIds).toEqual([g.branchId]);

    // Cleared regions: back to branch-by-branch, then the region can go.
    expect((await owner.request(`/admin/settings/staff/${manager.staffId}/regions`, { method: 'PUT', body: { regionIds: [] } })).status).toBe(200);
    expect((await owner.request(`/admin/settings/regions/${regionId}`, { method: 'DELETE' })).status).toBe(200);
    expect(withTenant(g.tenantId, () => recomputeRegionalReach(g.tenantId), 'test')).toBe(0);
  });

  it('keeps region changes with the owner: a regional manager cannot widen their own reach', async () => {
    const g = gym('region-auth');
    const manager = addStaff(g.tenantId, [g.branchId], 'regional_manager');
    const browser = new Browser();
    const signed = await browser.signIn(g.slug, manager.email, manager.password);
    expect(signed.status).toBe(200);
    if (signed.body.mfa?.state !== 'full') {
      const started = await browser.json<{ secret: string }>('/auth/mfa/enrol/start', { method: 'POST' });
      await browser.request('/auth/mfa/enrol/confirm', { body: { code: totpCodeFor(started.body.secret) } });
    }
    expect((await browser.request('/admin/settings/regions', { body: { name: 'Mine' } })).status).toBe(403);
  });
});

describe('S03 — platform: licences, usage and a new gym', () => {
  let admin: Awaited<ReturnType<typeof signIn>>;
  beforeAll(async () => {
    admin = await signIn('platform@sharkfitness.io', 'platform');
  });

  const newGymBody = (slug: string) => ({
    slug, legalName: 'Fresh Fitness Pvt Ltd', displayName: 'Fresh Fitness', timezone: 'Asia/Kolkata',
    owner: { name: 'Fresh Owner', email: `owner@${slug}.test` },
    branch: { name: 'Main', slug: 'main', addressLine: '1 MG Road', city: 'Pune', capacity: 120, opensAt: '05:30', closesAt: '22:30' },
    status: 'trial',
    licences: [
      { module: 'crm', status: 'trial', trialEndsAt: new Date(now() + 14 * DAY).toISOString() },
      { module: 'billing', status: 'active' },
      { module: 'access', status: 'active' },
    ],
    limits: { branches: 2, staffSeats: 10, activeMembers: 500 },
    reason: 'Signed pilot agreement',
  });

  it('opens a gym whose owner sets their own password through a one-day link', async () => {
    const slug = `fresh-${randomUUID().slice(0, 8)}`;
    const response = await call(admin, 'POST', '/v1/platform/tenants', newGymBody(slug));
    expect(response.status, await response.clone().text()).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = (await response.json()) as {
      tenant: { id: string; status: string; licences: Array<{ module: string; state: string }>; usage: Array<{ key: string; used: number; max: number | null }> };
      activation: { activationId: string; token: string; email: string; tenantSlug: string };
    };
    expect(body.tenant.status).toBe('trial');
    expect(body.tenant.licences.find((l) => l.module === 'crm')!.state).toBe('trial');
    expect(body.tenant.licences.find((l) => l.module === 'store')!.state).toBe('none');
    expect(body.tenant.usage).toEqual(expect.arrayContaining([{ key: 'branches', label: 'Branches', used: 1, max: 2 }]));
    expect(body.activation.tenantSlug).toBe(slug);

    // Nobody knows the owner's password: they cannot sign in until they set one.
    const owner = withTenant(body.tenant.id, () => db.select().from(schema.users).where(eq(schema.users.tenantId, body.tenant.id)).get()!, 'test');
    expect(owner.passwordHash).toBeNull();
    expect(owner.accountState).toBe('invited');

    const redeemed = await app.request('/v1/auth/activation/redeem', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ activationId: body.activation.activationId, token: body.activation.token, password: 'fresh-owner-own-password' }),
    });
    expect(redeemed.status).toBe(200);
    const browser = new Browser();
    expect((await browser.signIn(slug, `owner@${slug}.test`, 'fresh-owner-own-password')).status).toBe(200);

    const audit = withTenant(body.tenant.id, () => db.select().from(schema.auditLog).where(eq(schema.auditLog.tenantId, body.tenant.id)).all(), 'test');
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['tenant.provisioned', 'account.activation_issued']));
    expect(audit.find((a) => a.action === 'tenant.provisioned')!.actorName).not.toBe('Operator bootstrap');
  });

  it('refuses a trial with no end date: the trial length is the operator’s decision', async () => {
    const body = newGymBody(`fresh-${randomUUID().slice(0, 8)}`);
    body.licences[0] = { module: 'crm', status: 'trial' } as never;
    const response = await call(admin, 'POST', '/v1/platform/tenants', body);
    expect(response.status).toBe(422);
  });

  it('refuses a taken web address name and a module missing what it needs', async () => {
    expect((await call(admin, 'POST', '/v1/platform/tenants', newGymBody('shark'))).status).toBe(409);
    const body = newGymBody(`fresh-${randomUUID().slice(0, 8)}`);
    body.licences = [{ module: 'store', status: 'active' }] as never;
    expect((await call(admin, 'POST', '/v1/platform/tenants', body)).status).toBe(422);
  });

  it('replaces a gym’s licences, audits it into the gym, and the gym feels it at once', async () => {
    const g = gym('relicence');
    const owner = await ownerOf(g);
    expect((await owner.request('/admin/leads')).status).toBe(200);
    const response = await call(admin, 'PUT', `/v1/platform/tenants/${g.tenantId}/licences`, {
      licences: [{ module: 'billing', status: 'active' }], reason: 'Moved to the starter plan',
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect((await owner.request('/admin/leads')).status).toBe(403);
    expect((await owner.request('/admin/billing/invoices')).status).not.toBe(403);
    const actions = withTenant(g.tenantId, () => db.select({ action: schema.auditLog.action }).from(schema.auditLog).where(eq(schema.auditLog.tenantId, g.tenantId)).all(), 'test');
    expect(actions.map((a) => a.action)).toContain('platform.licences.updated');
  });

  it('keeps licences and new gyms away from gym owners and platform support', async () => {
    const owner = await signIn('owner@sharkfitness.in');
    const support = await signIn('support@sharkfitness.io', 'platform');
    for (const session of [owner, support]) {
      expect((await call(session, 'PUT', '/v1/platform/tenants/ten_reef/licences', { licences: [], reason: 'take it all' })).status).toBe(403);
      expect((await call(session, 'POST', '/v1/platform/tenants', newGymBody(`x-${randomUUID().slice(0, 8)}`))).status).toBe(403);
    }
  });
});

describe('S03 — K-02: no public list of gyms', () => {
  it('answers the old gym-list address with not found', async () => {
    expect((await app.request('/v1/auth/tenants')).status).toBe(404);
  });
});
