import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, is, isNull, sql } from 'drizzle-orm';
import { getTableConfig, SQLiteTable, type SQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { ZodTypeAny } from 'zod';
import { app } from '../app.js';
import { db, schema, sqlite } from '../db/client.js';
import { TENANT_REFERENCES } from '../db/tenant-references.js';
import { asSystem, withTenant } from '../db/tenant-scope.js';
import { hashPassword, hashToken } from '../lib/crypto.js';
import { setErrorReporterForTest } from '../lib/error-reporting.js';
import { id as newId } from '../lib/ids.js';
import { now } from '../lib/time.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { validatorSchemaOf } from '../middleware/validate.js';
import { chainFor, listRoutes, paramsOf } from './helpers/routes.js';
import { call, signIn, type TestSession } from './helpers/session.js';
import { sampleValid } from './helpers/zod-sample.js';

/**
 * S02 hardening: attacks on the tenant-isolation layer (ADR 0006) that the
 * per-table, per-area and entry-point suites do not already make. Gym A is the
 * seeded Shark gym, gym B the seeded Reef gym. Each test names the attack; a
 * test that passes proves the attack fails.
 *
 * The widest one is the sweep at the end: every write route, every id-bearing
 * body key, sent from gym B with gym A's id in that one key. The per-area suite
 * attacks the keys someone listed; the sweep attacks every key the route's own
 * validator accepts, and it listens to the server's error reports, so a write
 * that only the database trigger stopped (TENANT_MISMATCH, answered 404) is
 * caught even when the status looks right. Such a route answers a gym A id
 * differently from an id that exists nowhere: an existence oracle.
 */

const SHARK = 'ten_shark';
const REEF = 'ten_reef';
const REEF_BRANCH = 'brn_reef_main';

let sharkOwner: TestSession;
let reefOwner: TestSession;
let reefMember: TestSession;
let reefMemberId: string;
let reefMemberUserId: string;

/* ———————————————————————————————————————————————————————————————————————— */
/* Error reports: the server's own account of what went wrong                */
/* ———————————————————————————————————————————————————————————————————————— */

interface Report {
  message: string;
  kind: string | undefined;
  route: string | undefined;
}

const reports: Report[] = [];

function takeReports(): Report[] {
  return reports.splice(0, reports.length);
}

/* ———————————————————————————————————————————————————————————————————————— */
/* Sessions                                                                  */
/* ———————————————————————————————————————————————————————————————————————— */

/** Marks a session as just re-authenticated and active, so step-up and idle rules do not decide an attack. */
function freshen(session: TestSession): void {
  const token = /shark_session=([^;]+)/.exec(session.cookie)?.[1];
  if (!token) throw new Error('No session token in the cookie');
  db.update(schema.sessions)
    .set({ reauthenticatedAt: now(), lastActiveAt: now(), lastSeenAt: now() })
    .where(eq(schema.sessions.tokenHash, hashToken(token)))
    .run();
}

beforeAll(async () => {
  setErrorReporterForTest({
    name: 'none',
    capture: (error, context) => {
      reports.push({
        message: error instanceof Error ? error.message : String(error),
        kind: (context as Record<string, unknown>).kind as string | undefined,
        route: context.route,
      });
    },
    flush: async () => undefined,
  });

  sharkOwner = await signIn('owner@sharkfitness.in', 'shark', true);
  reefOwner = await signIn('owner@reefathletic.in', 'reef', true);

  // A Reef member who can sign in (the seed gives Reef members no account). SAMPLE data.
  const member = db.select().from(schema.members).where(and(eq(schema.members.tenantId, REEF), isNull(schema.members.userId))).get()!;
  reefMemberId = member.id;
  reefMemberUserId = newId('usr');
  const email = `s02-harden-${reefMemberUserId.slice(-6).toLowerCase()}@reefathletic.in`;
  db.insert(schema.users).values({
    id: reefMemberUserId,
    tenantId: REEF,
    email,
    phone: null,
    name: `${member.firstName} ${member.lastName}`,
    initials: member.initials,
    role: 'member',
    accountState: 'active',
    passwordHash: hashPassword('shark1234'),
    preferences: { register: 'plain', theme: 'dark', unitSystem: 'metric', haptics: false },
    lastSeenAt: null,
    createdAt: now(),
    updatedAt: now(),
  }).run();
  db.update(schema.members).set({ userId: reefMemberUserId }).where(eq(schema.members.id, member.id)).run();
  reefMember = await signIn(email, 'reef', true);
});

beforeEach(() => {
  resetRateLimitsForTest();
  for (const session of [sharkOwner, reefOwner, reefMember]) if (session) freshen(session);
  takeReports();
});

/** Rows this file planted, removed again in afterAll so other suites (and the
 *  jobs that sweep every gym) never meet them. */
const plantedRows: Array<{ table: string; id: string }> = [];

afterAll(() => {
  setErrorReporterForTest(null);
  db.update(schema.members).set({ userId: null }).where(eq(schema.members.userId, reefMemberUserId)).run();
  db.delete(schema.sessions).where(eq(schema.sessions.userId, reefMemberUserId)).run();
  for (const row of plantedRows.reverse()) {
    try {
      sqlite.prepare(`delete from "${row.table}" where id = ?`).run(row.id);
    } catch {
      // An append-only table keeps its row; it belongs to no other test.
    }
  }
});

/* ———————————————————————————————————————————————————————————————————————— */
/* 1. The query compiler: raw SQL that names a table inside a scoped query   */
/* ———————————————————————————————————————————————————————————————————————— */

describe('compiler: a table named inside raw SQL', () => {
  const sharkMembers = (): number =>
    asSystem('test: count Shark members', () =>
      db.select({ n: sql<number>`count(*)` }).from(schema.members).where(eq(schema.members.tenantId, SHARK)).get()!.n,
    );
  const reefMembers = (): number =>
    asSystem('test: count Reef members', () =>
      db.select({ n: sql<number>`count(*)` }).from(schema.members).where(eq(schema.members.tenantId, REEF)).get()!.n,
    );

  it('a correlated sub-select written as sql`(select … from ${table})` in a column does not read gym A from gym B’s scope', () => {
    // Three call sites in the app write sub-queries this way today
    // (routes/admin/dashboard.ts overbooked classes, routes/admin/members.ts
    // expiring filter, services/maintenance.ts). The dialect scopes FROM and
    // JOIN sources, not a table interpolated into a raw SQL chunk.
    expect(sharkMembers()).toBeGreaterThan(reefMembers());
    let seen: number | undefined;
    let refused = false;
    try {
      seen = withTenant(REEF, () =>
        db
          .select({ n: sql<number>`(select count(*) from ${schema.members})` })
          .from(schema.tenants)
          .get()?.n,
      );
    } catch (error) {
      refused = /TENANT_SCOPE/.test(String(error));
    }
    // Either refused outright, or it counts only gym B's members.
    expect(refused || seen === reefMembers(), `gym B's scope counted ${seen} members; gym B has ${reefMembers()}, both gyms ${sharkMembers() + reefMembers()}`).toBe(true);
  });

  it('an exists(sql`select … from ${table}`) filter does not test gym A’s rows from gym B’s scope', () => {
    const sharkMemberId = asSystem('test: a Shark member', () =>
      db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.tenantId, SHARK)).limit(1).get()!.id,
    );
    let answer: unknown;
    let refused = false;
    try {
      answer = withTenant(REEF, () =>
        db
          .select({ id: schema.tenants.id })
          .from(schema.tenants)
          .where(sql`exists (select 1 from ${schema.members} where ${schema.members.id} = ${sharkMemberId})`)
          .get(),
      );
    } catch (error) {
      refused = /TENANT_SCOPE/.test(String(error));
    }
    // A gym B query must not be able to tell that gym A's member id exists.
    expect(refused || answer === undefined, `gym B learned that ${sharkMemberId} exists: ${JSON.stringify(answer)}`).toBe(true);
  });
});

/* ———————————————————————————————————————————————————————————————————————— */
/* 2. Existence oracles and 500s found by the sweep, as focused cases        */
/* ———————————————————————————————————————————————————————————————————————— */

const sharkRow = (table: string): string =>
  (sqlite.prepare(`select id from "${table}" where tenant_id = ? order by rowid limit 1`).get(SHARK) as { id: string }).id;

/** A real gym B plan, made through its own route (a planted row would carry no valid access rules). */
async function reefProductViaRoute(): Promise<string> {
  const route = listRoutes().find((candidate) => candidate.method === 'POST' && candidate.path === '/v1/admin/billing/products')!;
  const productSchema = chainFor(route).map(validatorSchemaOf).find((entry) => entry?.target === 'json')!.schema as ZodTypeAny;
  const sample = sampleValid(productSchema) as Record<string, unknown> & { access: Record<string, unknown> };
  const productBody: Record<string, unknown> = { ...sample, name: 'SAMPLE Reef plan', access: { ...sample.access, allBranches: true, branchIds: [] } };
  delete productBody.branchIds;
  const created = await call(reefOwner, 'POST', '/v1/admin/billing/products', productBody);
  expect(created.status, await created.clone().text()).toBe(201);
  return ((await created.json()) as { id: string }).id;
}

describe('a gym A id is answered exactly like an id that exists nowhere', () => {
  it('POST /v1/admin/support/feedback with a free-text subjectType and gym A’s branch id as subjectId', async () => {
    // subjectType is free text; requireFeedbackSubject checks the id only for
    // four known kinds, so any other kind reaches the database trigger.
    const body = (subjectId: string) => ({ kind: 'facility', score: 4, branchId: REEF_BRANCH, subjectType: 'equipment', subjectId, subjectLabel: 'SAMPLE' });
    const foreign = await call(reefOwner, 'POST', '/v1/admin/support/feedback', body(sharkRow('branches')));
    const foreignText = await foreign.text();
    const nowhere = await call(reefOwner, 'POST', '/v1/admin/support/feedback', body(`brn_zqxabsent${newId('n').slice(-8)}`));
    const nowhereText = await nowhere.text();
    const codeOf = (text: string) => (JSON.parse(text) as { error?: { code?: string } }).error?.code ?? 'none';
    expect(
      `${foreign.status} ${codeOf(foreignText)}`,
      `gym A's branch: ${foreignText.slice(0, 160)} | an id that exists nowhere: ${nowhereText.slice(0, 160)}`,
    ).toBe(`${nowhere.status} ${codeOf(nowhereText)}`);
    expect(foreign.status, 'gym A’s id is refused').toBeGreaterThanOrEqual(400);
    expect(takeReports().filter((report) => /TENANT_MISMATCH/.test(report.message)), 'refused by the service, not by the database guard').toEqual([]);
  });

  it('PATCH /v1/admin/billing/products/:productId with gym A’s branch in branchIds is refused, not a 500', async () => {
    const reefProduct = { id: await reefProductViaRoute() };
    const sharkBranch = sharkRow('branches');
    const response = await call(reefOwner, 'PATCH', `/v1/admin/billing/products/${reefProduct.id}`, { access: { allBranches: false, branchIds: [sharkBranch] }, branchIds: [sharkBranch] });
    const text = await response.text();
    const seen = takeReports();
    expect(response.status, `${text.slice(0, 200)} | reported: ${seen.map((report) => report.message.slice(0, 200)).join(' / ')}`).toBeLessThan(500);
    expect([403, 404, 422]).toContain(response.status);
  });
});

/* ———————————————————————————————————————————————————————————————————————— */
/* 3. Jobs run as the system across every gym: one gym must not stop them    */
/* ———————————————————————————————————————————————————————————————————————— */

describe('a scheduled job sweeping every gym', () => {
  it('gym B cannot save a branch closing time of 99:99 (the contract regex accepts it)', async () => {
    const patched = await call(reefOwner, 'PATCH', `/v1/admin/settings/branches/${REEF_BRANCH}`, { opensAt: '06:00', closesAt: '99:99' });
    expect(patched.status, await patched.text()).toBe(422);
    const created = await call(reefOwner, 'POST', '/v1/admin/settings/branches', {
      name: 'SAMPLE Reef late branch', slug: `zqx-late-${newId('b').slice(-6).toLowerCase()}`, addressLine: 'SAMPLE', city: 'SAMPLE',
      timezone: 'Asia/Kolkata', capacity: 10, opensAt: '06:00', closesAt: '24:30',
    });
    expect(created.status, await created.text()).toBe(422);
  });

  it('close-stale-check-ins still closes gym A’s stale visit when gym B’s stored closing time is not a clock', async () => {
    const { jobsForTest } = await import('../jobs/scheduler.js');
    // Stored directly: a row saved before the settings check above existed, or
    // written by any other path. One gym's row must not stop the sweep for all.
    const before = (sqlite.prepare('select closes_minutes as m from branches where id = ?').get(REEF_BRANCH) as { m: number }).m;
    sqlite.prepare('update branches set closes_minutes = ? where id = ?').run(99 * 60 + 99, REEF_BRANCH);
    const longAgo = now() - 3 * 86_400_000;
    const plantVisit = (tenant: string, branchId: string, memberId: string): string => {
      const visitId = newId('chk');
      sqlite.prepare(`insert into check_ins (id, tenant_id, branch_id, member_id, method, decision, entered_at, exited_at, auto_closed) values (?, ?, ?, ?, 'qr', 'granted', ?, null, 0)`)
        .run(visitId, tenant, branchId, memberId, longAgo);
      return visitId;
    };
    const reefVisit = plantVisit(REEF, REEF_BRANCH, reefMemberId);
    // A gym A branch opened after gym B's (a gym onboarded later is the same case), so the sweep meets gym B first.
    const template = sqlite.prepare("select id from branches where tenant_id = ? and state = 'active' order by rowid limit 1").get(SHARK) as { id: string };
    const columns = (sqlite.prepare('pragma table_info(branches)').all() as Array<{ name: string }>).map((column) => column.name);
    const sharkBranch = newId('brn');
    sqlite.prepare(`insert into branches (${columns.map((name) => `"${name}"`).join(', ')}) select ${columns.map((name) => (name === 'id' || name === 'slug' ? '?' : name === 'name' ? "'SAMPLE later Shark branch'" : `"${name}"`)).join(', ')} from branches where id = ?`)
      .run(sharkBranch, `zqx-later-${sharkBranch.slice(-6).toLowerCase()}`, template.id);
    const sharkMember = (sqlite.prepare('select id from members where tenant_id = ? and deleted_at is null order by rowid limit 1').get(SHARK) as { id: string }).id;
    const sharkVisit = plantVisit(SHARK, sharkBranch, sharkMember);
    try {
      await jobsForTest.execute('close-stale-check-ins');
    } catch {
      // The job's failure is recorded in job_runs; the assertion below is what matters.
    } finally {
      sqlite.prepare('update branches set closes_minutes = ? where id = ?').run(before, REEF_BRANCH);
    }
    const exited = (visitId: string) => (sqlite.prepare('select exited_at from check_ins where id = ?').get(visitId) as { exited_at: number | null }).exited_at;
    const lastRun = sqlite.prepare("select status, error from job_runs where job = 'close-stale-check-ins' order by started_at desc limit 1").get() as { status: string; error: string | null } | undefined;
    const sharkState = exited(sharkVisit) === null ? 'open' : 'closed';
    // Leave the shared database as found: other suites count branches and visits.
    sqlite.prepare('delete from check_ins where id in (?, ?)').run(reefVisit, sharkVisit);
    sqlite.prepare('delete from branches where id = ?').run(sharkBranch);
    expect(sharkState, `gym A’s stale visit; the job ${lastRun?.status}: ${lastRun?.error?.slice(0, 120)}`).toBe('closed');
  });
});

/* ———————————————————————————————————————————————————————————————————————— */
/* 4. Attacks that held                                                      */
/* ———————————————————————————————————————————————————————————————————————— */

describe('per-gym keys', () => {
  it('one Idempotency-Key sent by two gyms is two independent requests, and each replay returns its own gym’s row', async () => {
    const key = `s02-shared-${newId('k')}`;
    const body = (slug: string) => ({ slug, name: 'SAMPLE shared-key exercise', equipment: 'barbell', primaryMuscles: ['chest'] });
    const slug = `zqx-shared-${newId('s').slice(-6).toLowerCase()}`;
    const a = await call(sharkOwner, 'POST', '/v1/admin/training/exercises', body(slug), { 'idempotency-key': key });
    const b = await call(reefOwner, 'POST', '/v1/admin/training/exercises', body(slug), { 'idempotency-key': key });
    expect(a.status).toBe(201);
    expect(b.status, 'the second gym is not told the key was used').toBe(201);
    const aId = ((await a.json()) as { exercise: { id: string } }).exercise.id;
    const bId = ((await b.json()) as { exercise: { id: string } }).exercise.id;
    expect(aId).not.toBe(bId);
    const replayB = await call(reefOwner, 'POST', '/v1/admin/training/exercises', body(slug), { 'idempotency-key': key });
    expect(((await replayB.json()) as { exercise: { id: string } }).exercise.id).toBe(bId);
    const conflictB = await call(reefOwner, 'POST', '/v1/admin/training/exercises', body(`${slug}-x`), { 'idempotency-key': key });
    expect(conflictB.status, 'a different body under the same key conflicts only inside the gym').toBe(409);
    const tenantsOf = sqlite.prepare('select tenant_id from exercises where id in (?, ?) order by tenant_id').all(aId, bId) as Array<{ tenant_id: string }>;
    expect(tenantsOf.map((row) => row.tenant_id)).toEqual([REEF, SHARK]);
  });

  it('an exercise slug gym A uses is free for gym B, gym B never sees gym A’s exercise, and the shared library slug answers both alike', async () => {
    const slug = `zqx-slug-${newId('s').slice(-6).toLowerCase()}`;
    const body = { slug, name: 'SAMPLE slug exercise', equipment: 'barbell', primaryMuscles: ['chest'] };
    expect((await call(sharkOwner, 'POST', '/v1/admin/training/exercises', body)).status).toBe(201);
    const second = await call(reefOwner, 'POST', '/v1/admin/training/exercises', body);
    expect(second.status, 'no oracle: gym A’s slug does not block gym B').toBe(201);
    const library = sqlite.prepare('select slug from exercises where tenant_id is null limit 1').get() as { slug: string };
    const fromA = await call(sharkOwner, 'POST', '/v1/admin/training/exercises', { ...body, slug: library.slug });
    const fromB = await call(reefOwner, 'POST', '/v1/admin/training/exercises', { ...body, slug: library.slug });
    expect([fromA.status, fromB.status]).toEqual([409, 409]);
    const list = await call(reefOwner, 'GET', '/v1/admin/training/exercises');
    const text = await list.text();
    const sharkExercise = sqlite.prepare('select id from exercises where tenant_id = ? and slug = ?').get(SHARK, slug) as { id: string };
    expect(text).not.toContain(sharkExercise.id);
  });
});

describe('request scopes under concurrency', () => {
  it('forty interleaved requests from two gyms each see only their own gym', async () => {
    const sharkIds = new Set((sqlite.prepare('select id from members where tenant_id = ?').all(SHARK) as Array<{ id: string }>).map((row) => row.id));
    const reefIds = new Set((sqlite.prepare('select id from members where tenant_id = ?').all(REEF) as Array<{ id: string }>).map((row) => row.id));
    const requests = Array.from({ length: 40 }, (_, index) => {
      const gym = index % 2 === 0 ? 'shark' : 'reef';
      return call(gym === 'shark' ? sharkOwner : reefOwner, 'GET', '/v1/admin/members?limit=50').then(async (response) => ({ gym, status: response.status, text: await response.text() }));
    });
    const leaks: string[] = [];
    for (const result of await Promise.all(requests)) {
      expect(result.status).toBe(200);
      const foreign = result.gym === 'shark' ? reefIds : sharkIds;
      for (const token of result.text.match(/mbr_[A-Za-z0-9]+/g) ?? []) if (foreign.has(token)) leaks.push(`${result.gym} saw ${token}`);
    }
    expect(leaks).toEqual([]);
  });

  it('a session of gym A cannot bind a public request for gym B’s website to gym A (no 500, gym B’s data)', async () => {
    const response = await app.request('/v1/public/reef/site', { headers: { cookie: sharkOwner.cookie } });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain('Shark Fitness');
  });
});

describe('the realtime ticket and replay', () => {
  it('a gym B socket cannot subscribe to or replay gym A’s tenant, branch or member channels', async () => {
    const { createServer } = await import('node:http');
    const { WebSocket } = await import('ws');
    const { attachRealtime } = await import('../realtime/hub.js');
    const { channels } = await import('@shark/contracts');
    const server = createServer();
    attachRealtime(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const port = (server.address() as { port: number }).port;
      const ticket = await call(reefOwner, 'POST', '/v1/me/realtime-ticket');
      const { ticket: raw } = (await ticket.json()) as { ticket: string };
      const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/realtime?ticket=${raw}`);
      const messages: Array<Record<string, unknown>> = [];
      socket.on('message', (data) => messages.push(JSON.parse(String(data)) as Record<string, unknown>));
      await new Promise<void>((resolve, reject) => { socket.once('open', () => resolve()); socket.once('error', reject); });
      const sharkBranch = sharkRow('branches');
      const sharkMember = sharkRow('members');
      socket.send(JSON.stringify({ type: 'subscribe', channels: [channels.tenant(SHARK), channels.branch(sharkBranch), channels.member(sharkMember)], since: 0 }));
      await new Promise((resolve) => setTimeout(resolve, 300));
      socket.close();
      const subscribed = messages.find((message) => message.type === 'subscribed') as { channels: string[] } | undefined;
      expect(subscribed?.channels ?? []).toEqual([]);
      expect(messages.filter((message) => message.type === 'event')).toEqual([]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

/* ———————————————————————————————————————————————————————————————————————— */
/* The sweep: every write route × every id-bearing key, with a gym A id      */
/* ———————————————————————————————————————————————————————————————————————— */

interface TableInfo {
  name: string;
  columns: string[];
}

let tableInfoCache: TableInfo[] | null = null;

function tenantTables(): TableInfo[] {
  if (tableInfoCache) return tableInfoCache;
  const names = (sqlite.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '\\_\\_%' escape '\\'").all() as Array<{ name: string }>).map((row) => row.name);
  tableInfoCache = names
    .map((name) => ({ name, columns: (sqlite.prepare(`pragma table_info("${name}")`).all() as Array<{ name: string }>).map((column) => column.name) }))
    .filter((table) => table.columns.includes('tenant_id'));
  return tableInfoCache;
}

const tableByName = (name: string): TableInfo | undefined => tenantTables().find((table) => table.name === name);

/** A live row id of `table` in `tenant`, or undefined. */
function rowIn(table: string, tenant: string): string | undefined {
  const info = tableByName(table);
  if (!info || !info.columns.includes('id')) return undefined;
  const live = info.columns.includes('deleted_at') ? ' and deleted_at is null' : '';
  const row = sqlite.prepare(`select id from "${table}" where tenant_id = ?${live} order by rowid limit 1`).get(tenant) as { id: string } | undefined;
  return row?.id;
}

/** What a key such as `assigneeStaffIds` or a path segment such as `work-orders` most likely names. */
const KEY_TABLES: Record<string, string[]> = {
  member: ['members'], guardian: ['members'], blockedMember: ['members'], mutedMember: ['members'], convertedMember: ['members'],
  subjectMember: ['members'], recipientMember: ['members'], referredMember: ['members'], targetMember: ['members'],
  branch: ['branches'], fromBranch: ['branches'], toBranch: ['branches'], homeBranch: ['branches'],
  staff: ['staff'], trainer: ['staff'], coach: ['staff'], assigneeStaff: ['staff'], coveredByStaff: ['staff'], assignedStaff: ['staff'],
  instructor: ['staff'], substituteTrainer: ['staff'],
  owner: ['users', 'staff'], assignee: ['staff', 'users'], reportedBy: ['staff', 'users'], user: ['users'], subjectUser: ['users'],
  actor: ['users'], approver: ['users'], approvedBy: ['users'],
  session: ['class_sessions'], fromSession: ['class_sessions'], toSession: ['class_sessions'], classSession: ['class_sessions'],
  trialSession: ['class_sessions'], trialConfirmedSession: ['class_sessions'], schedule: ['class_sessions'],
  classType: ['class_types'], room: ['rooms'], series: ['class_series'],
  product: ['products', 'retail_products'], interestedProduct: ['products'], plan: ['products'], retailProduct: ['retail_products'],
  program: ['programs'], programItem: ['program_items'], programDay: ['program_days'], day: ['program_days'], item: ['program_items'],
  exercise: ['exercises'], toExercise: ['exercises'], fromExercise: ['exercises'], refExercise: ['exercises'], linkedExercise: ['exercises'],
  substituteExercise: ['exercises'], allowedSubstitution: ['exercises'], substitution: ['exercises'],
  assignment: ['assignments'], habit: ['habits'], post: ['posts'], comment: ['comments'], target: ['posts', 'comments'],
  group: ['retail_product_groups'], supplier: ['suppliers'], equipment: ['equipment'], ticket: ['tickets'], checkIn: ['check_ins'],
  lead: ['leads'], invoice: ['invoices'], payment: ['payments'], membership: ['memberships'], challenge: ['challenges'],
  conversation: ['conversations'], message: ['messages'], attachment: ['message_attachments'], media: ['media_objects'],
  photo: ['progress_photos'], workout: ['workouts'], task: ['tasks'], order: ['pos_orders'], transfer: ['stock_transfers'],
  pack: ['credit_packs'], creditPack: ['credit_packs'], broadcast: ['broadcasts'], automation: ['automations'], workOrder: ['work_orders'],
  endpoint: ['webhook_endpoints'], webhook: ['webhook_endpoints'], booking: ['bookings'], appointment: ['appointments'], goal: ['goals'],
  shift: ['shifts'], request: ['privacy_requests'], privacyRequest: ['privacy_requests'], hold: ['legal_holds'], legalHold: ['legal_holds'],
  intent: ['payment_intents'], refund: ['refunds'], subject: ['staff', 'class_sessions', 'branches', 'memberships'],
  duplicateOf: ['leads', 'work_orders'], lot: ['credits'], credit: ['credits'], notification: ['notifications'],
  subscription: ['push_subscriptions'], device: ['push_subscriptions'], waitlist: ['waitlist_entries'], waitlistEntry: ['waitlist_entries'],
  report: ['content_reports'], contentReport: ['content_reports'], ban: ['community_bans'], mute: ['community_mutes'],
  note: ['conversation_notes'], intervention: ['interventions'], assessment: ['assessments'], measurement: ['measurements'],
  unavailability: ['staff_unavailability'], exception: ['payment_reconciliation_exceptions'], line: [],
};

function camelToSnake(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/-/g, '_').toLowerCase();
}

/** Candidate tables for a body key (`memberIds`) or a path segment (`work-orders`). */
function tablesFor(key: string): string[] {
  const base = key.replace(/Ids?$/, '');
  if (base in KEY_TABLES) return KEY_TABLES[base]!;
  const snake = camelToSnake(base);
  const guesses = [snake, `${snake}s`, `${snake}es`, snake.replace(/y$/, 'ies'), snake.replace(/s$/, '')];
  return guesses.filter((name, index) => guesses.indexOf(name) === index && tableByName(name));
}

const drizzleTables = new Map<string, SQLiteTable>();
for (const value of Object.values(schema)) {
  if (is(value, SQLiteTable)) drizzleTables.set(getTableConfig(value).name, value);
}

/** Tables a minimal row could not be planted in, with why (reported when the sweep is thin). */
const unplantable = new Map<string, string>();

/**
 * A minimal SAMPLE row of `tableName` in `tenant`: parents from the reference
 * registry, in the same gym; NOT NULL columns sampled by type.
 */
function plantRow(tableName: string, tenant: string, depth = 0): string | undefined {
  if (depth > 4) return undefined;
  const table = drizzleTables.get(tableName);
  if (!table) return undefined;
  const config = getTableConfig(table);
  const parents = TENANT_REFERENCES[tableName] ?? {};
  const rowId = newId('zqx');
  const values: Record<string, unknown> = {};
  for (const column of config.columns as SQLiteColumn[]) {
    const key = Object.entries(table as unknown as Record<string, unknown>).find(([, value]) => value === column)?.[0];
    if (!key) continue;
    if (column.name === 'id') { values[key] = rowId; continue; }
    if (column.name === 'tenant_id') { values[key] = tenant; continue; }
    const parent = parents[column.name];
    if (parent) {
      const parentTable = typeof parent === 'string' ? parent : /staff|trainer|assignee|coach/.test(column.name) && parent.includes('staff') ? 'staff' : parent[0]!;
      if (column.notNull || /^(member_id|branch_id|home_branch_id)$/.test(column.name)) {
        values[key] = parentTable === tableName ? null : rowIn(parentTable, tenant) ?? plantRow(parentTable, tenant, depth + 1);
      }
      continue;
    }
    if (!column.notNull || column.hasDefault) continue;
    values[key] = sampleColumn(column);
  }
  try {
    db.insert(table).values(values as never).run();
    plantedRows.push({ table: tableName, id: rowId });
    return rowId;
  } catch (error) {
    unplantable.set(tableName, String(error).slice(0, 120));
    return undefined;
  }
}

function sampleColumn(column: SQLiteColumn): unknown {
  const enumValues = (column as unknown as { enumValues?: string[] }).enumValues;
  if (enumValues?.length) return enumValues[0];
  switch (column.columnType) {
    case 'SQLiteInteger':
    case 'SQLiteReal':
    case 'SQLiteNumeric':
      return /_at$/.test(column.name) ? now() + 86_400_000 : 1;
    case 'SQLiteTimestamp':
      return new Date();
    case 'SQLiteBoolean':
      return false;
    case 'SQLiteTextJson':
    case 'SQLiteBlobJson':
      return column.name.endsWith('s') ? [] : {};
    default:
      if (column.name.endsWith('_on') || column.name.endsWith('date')) return '2026-12-20';
      if (column.name === 'slug') return `zqx-${newId('s').slice(-8).toLowerCase()}`;
      return `SAMPLE ${column.name} ${newId('v').slice(-6)}`;
  }
}

/** The first candidate table with a live row in both gyms (planted when missing): gym B's id and gym A's. */
function pairFor(key: string): { table: string; reef: string; shark: string } | undefined {
  for (const table of tablesFor(key)) {
    const reef = rowIn(table, REEF) ?? plantRow(table, REEF);
    const shark = rowIn(table, SHARK) ?? plantRow(table, SHARK);
    if (reef && shark) return { table, reef, shark };
  }
  return undefined;
}

/** The table a path parameter names: `:memberId`, or `:id` after a `/members` segment. */
function pathParamKey(path: string, param: string): string {
  if (param !== 'id') return param;
  const segments = path.split('/');
  const index = segments.indexOf(`:${param}`);
  const before = (segments[index - 1] ?? '').replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
  const singular = before.replace(/ies$/, 'y').replace(/(ches|shes|sses|xes)$/, (match) => match.slice(0, -2)).replace(/s$/, '');
  return `${singular}Id`;
}

function setPath(target: Record<string, unknown>, path: string[], value: unknown): void {
  const [head, ...rest] = path;
  if (head === undefined) return;
  if (rest[0] === '[]') {
    const list = Array.isArray(target[head]) && (target[head] as unknown[]).length ? (target[head] as unknown[]) : [{}];
    target[head] = list.map((element) => {
      const copy = { ...(element as Record<string, unknown>) };
      setPath(copy, rest.slice(1), value);
      return copy;
    });
    return;
  }
  if (rest.length === 0) {
    target[head] = value;
    return;
  }
  const child = typeof target[head] === 'object' && target[head] !== null ? { ...(target[head] as Record<string, unknown>) } : {};
  setPath(child, rest, value);
  target[head] = child;
}

/** Every dotted path in `value` whose key ends in Id/Ids and holds a string or string list. */
function idPaths(value: unknown, prefix: string[] = []): string[][] {
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) {
    const first = value[0];
    return first && typeof first === 'object' ? idPaths(first, [...prefix, '[]']) : [];
  }
  const found: string[][] = [];
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const isIdKey = /(^|[a-z])Ids?$/.test(key);
    if (isIdKey && (typeof item === 'string' || (Array.isArray(item) && item.every((entry) => typeof entry === 'string')))) {
      found.push([...prefix, key]);
    } else {
      found.push(...idPaths(item, [...prefix, key]));
    }
  }
  return found;
}

function innermostShape(schemaValue: ZodTypeAny): Record<string, ZodTypeAny> | undefined {
  let current: ZodTypeAny | undefined = schemaValue;
  for (let depth = 0; current && depth < 8; depth += 1) {
    const def = current._def as Record<string, unknown> & { typeName: string };
    if (def.typeName === 'ZodObject') return (current as unknown as { shape: Record<string, ZodTypeAny> }).shape;
    current = (def.schema ?? def.innerType ?? def.in ?? def.left) as ZodTypeAny | undefined;
  }
  return undefined;
}

const reefIdFor = (key: string): string | undefined => {
  if (/^(member)Ids?$/.test(key)) return reefMemberId;
  if (/(^|[a-z])Ids?$/.test(key)) return pairFor(key)?.reef ?? rowIn(tablesFor(key)[0] ?? '', REEF);
  return undefined;
};

/** A body the route's validator accepts, with gym B ids everywhere, plus the optional id keys it accepts. */
function reefBody(schemaValue: ZodTypeAny): Record<string, unknown> | undefined {
  const sample = sampleValid(schemaValue, reefIdFor);
  if (!sample || typeof sample !== 'object' || Array.isArray(sample)) return undefined;
  const body = JSON.parse(JSON.stringify(sample)) as Record<string, unknown>;
  for (const [key, field] of Object.entries(innermostShape(schemaValue) ?? {})) {
    if (key in body || !/(^|[a-z])Ids?$/.test(key)) continue;
    const reef = reefIdFor(key);
    if (!reef) continue;
    for (const candidate of [reef, [reef]]) {
      const attempt = { ...body, [key]: candidate };
      if (field.safeParse(candidate).success && schemaValue.safeParse(attempt).success) {
        body[key] = candidate;
        break;
      }
    }
  }
  return body;
}

const SWEEP_SKIP = [
  /^\/v1\/(public|webhooks|door|platform|client-errors|csp-reports)\b/,
  /^\/v1\/auth\/(sign-out|password|otp|activation\/redeem|recovery\/redeem|mfa|step-up|session)/,
  /^\/v1\/me\/(sessions|deletion-request)/,
];

/** Request bookkeeping a refused gym B request may still touch. */
const BOOKKEEPING = new Set(['audit_log', 'outbox_events', 'sessions', 'users', 'idempotency_keys', 'metric_rollups', 'usage_meters', 'otp_challenges', 'provider_events']);

/** `table.column` of every gym B row (outside bookkeeping) that carries `needle`. */
function reefRowsCarrying(needle: string): string[] {
  const found: string[] = [];
  for (const table of tenantTables()) {
    if (BOOKKEEPING.has(table.name)) continue;
    for (const column of table.columns) {
      if (column === 'tenant_id') continue;
      const row = sqlite.prepare(`select rowid from "${table.name}" where tenant_id = ? and cast("${column}" as text) like ? limit 1`).get(REEF, `%${needle}%`);
      if (row) found.push(`${table.name}.${column}`);
    }
  }
  return found;
}

interface Probe {
  route: string;
  key: string;
  status: number;
  code: string;
  message: string;
  absentStatus?: number;
  absentCode?: string;
  written?: string[];
}

async function send(who: 'owner' | 'member', method: string, path: string, body: unknown): Promise<Response> {
  const session = who === 'member' ? reefMember : reefOwner;
  resetRateLimitsForTest();
  freshen(session);
  let response = await call(session, method, path, body, { 'idempotency-key': `s02h-${newId('k')}` });
  if (response.status === 401) {
    // An earlier request in the sweep ended the session (a password or role change). Sign in again once.
    if (who === 'member') reefMember = await signIn(db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, reefMemberUserId)).get()!.email!, 'reef', true);
    else reefOwner = await signIn('owner@reefathletic.in', 'reef', true);
    freshen(who === 'member' ? reefMember : reefOwner);
    response = await call(who === 'member' ? reefMember : reefOwner, method, path, body, { 'idempotency-key': `s02h-${newId('k')}` });
  }
  return response;
}

describe('sweep: a gym A id in any id-bearing key of any write route, sent from gym B', () => {
  const triggerOnly: Probe[] = [];
  const accepted: Probe[] = [];
  const crashed: Probe[] = [];
  const scopeErrors: string[] = [];
  const skipped: string[] = [];
  let attempted = 0;

  it('is refused by the service itself, never only by the database trigger, never accepted, never a 500', async () => {
    // A gym A exercise of its own (the seed's are the shared library).
    const created = await call(sharkOwner, 'POST', '/v1/admin/training/exercises', { slug: `zqx-shark-${newId('x').slice(-6).toLowerCase()}`, name: 'SAMPLE Shark exercise', equipment: 'barbell', primaryMuscles: ['chest'] });
    expect(created.status, await created.clone().text()).toBe(201);
    if (!rowIn('products', REEF)) await reefProductViaRoute();
    const reefCreated = await call(reefOwner, 'POST', '/v1/admin/training/exercises', { slug: `zqx-reef-${newId('x').slice(-6).toLowerCase()}`, name: 'SAMPLE Reef exercise', equipment: 'barbell', primaryMuscles: ['chest'] });
    expect(reefCreated.status, await reefCreated.clone().text()).toBe(201);

    const routes = listRoutes().filter(
      (route) => ['POST', 'PUT', 'PATCH'].includes(route.method) && /^\/v1\/(admin|member|me|attachments|auth)\b/.test(route.path) && !SWEEP_SKIP.some((skip) => skip.test(route.path)),
    );
    for (const route of routes) {
      const schemaValue = chainFor(route).map(validatorSchemaOf).find((entry) => entry?.target === 'json')?.schema as ZodTypeAny | undefined;
      if (!schemaValue) continue;
      const who = route.path.startsWith('/v1/member') ? 'member' : 'owner';
      // Path ids: gym B's own rows, so the body key under attack is the only foreign id.
      const params = paramsOf(route.path).map((param) => (/(^|[a-z])Id$|^id$/.test(param) ? (param === 'memberId' ? reefMemberId : pairFor(pathParamKey(route.path, param))?.reef) : 'x'));
      if (params.some((value) => value === undefined)) {
        skipped.push(`${route.method} ${route.path}: no gym B row for a path id`);
        continue;
      }
      let index = 0;
      const path = route.path.replace(/:([A-Za-z0-9_]+)/g, () => encodeURIComponent(params[index++]!));
      const base = reefBody(schemaValue);
      if (!base) continue;
      for (const keyPath of idPaths(base)) {
        const key = keyPath[keyPath.length - 1]!;
        const pair = pairFor(key);
        if (!pair) continue;
        const original = keyPath.reduce<unknown>((node, step) => (step === '[]' ? (node as unknown[])[0] : (node as Record<string, unknown>)[step]), base);
        const body = JSON.parse(JSON.stringify(base)) as Record<string, unknown>;
        setPath(body, keyPath, Array.isArray(original) ? [pair.shark] : pair.shark);
        attempted += 1;
        takeReports();
        const response = await send(who, route.method, path, body);
        const text = await response.text();
        const error = (JSON.parse(text || '{}') as { error?: { code?: string; message?: string } }).error;
        const probe: Probe = { route: `${route.method} ${route.path}`, key: keyPath.join('.'), status: response.status, code: error?.code ?? '', message: (error?.message ?? text).slice(0, 120) };
        const seen = takeReports();
        for (const report of seen) if (/TENANT_SCOPE/.test(report.message)) scopeErrors.push(`${probe.route} ${probe.key}: ${report.message.slice(0, 160)}`);
        if (seen.some((report) => report.kind === 'tenant_reference_refused' || /TENANT_MISMATCH/.test(report.message))) {
          // The oracle: the same request with an id that exists nowhere.
          const absent = JSON.parse(JSON.stringify(base)) as Record<string, unknown>;
          const nowhere = `${pair.shark.split('_')[0]}_zqxabsent${newId('n').slice(-8)}`;
          setPath(absent, keyPath, Array.isArray(original) ? [nowhere] : nowhere);
          const absentResponse = await send(who, route.method, path, absent);
          const absentText = await absentResponse.text();
          probe.absentStatus = absentResponse.status;
          probe.absentCode = (JSON.parse(absentText || '{}') as { error?: { code?: string } }).error?.code ?? '';
          takeReports();
          triggerOnly.push(probe);
        } else if (response.status >= 500) {
          crashed.push(probe);
        } else if (response.status < 300) {
          probe.written = reefRowsCarrying(pair.shark);
          accepted.push(probe);
        }
      }
    }

    process.stderr.write(`S02SWEEP attempted=${attempted} skipped=${skipped.length} unplantable=${unplantable.size}\n`);
    const show = (probes: Probe[]) => probes.map((probe) => `${probe.route} [${probe.key}] → ${probe.status} ${probe.code} ${probe.message}${probe.absentStatus !== undefined ? ` | id that exists nowhere → ${probe.absentStatus} ${probe.absentCode}` : ''}${probe.written ? ` | gym B rows now naming it: ${probe.written.join(', ') || 'none'}` : ''}`);
    expect(attempted, `the sweep reached a meaningful number of id keys; skipped ${skipped.length}: ${skipped.slice(0, 80).join('; ')}; unplantable: ${[...unplantable].map(([name, why]) => `${name} (${why})`).join('; ')}`).toBeGreaterThan(100);
    expect.soft(scopeErrors, 'TENANT_SCOPE errors under normal use').toEqual([]);
    expect.soft(show(crashed), 'a gym A id made the route fail with a 500').toEqual([]);
    expect.soft(show(triggerOnly), 'refused only by the database trigger: a gym A id is answered differently from an id that exists nowhere').toEqual([]);
    expect.soft(show(accepted.filter((probe) => (probe.written ?? []).length > 0)), 'accepted, and a gym B row now names the gym A row').toEqual([]);
    expect.soft(show(accepted), 'accepted a gym A id (2xx)').toEqual([]);
  }, 600_000);
});
