import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ZodTypeAny } from 'zod';
import { z } from 'zod';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { getTableConfig, type SQLiteColumn, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import { db, schema } from '../db/client.js';
import { hashPassword } from '../lib/crypto.js';
import { id as newId } from '../lib/ids.js';
import { setPaymentProviderForTests, type PaymentProvider } from '../lib/payment-provider.js';
import { isoDate, now } from '../lib/time.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { validatorSchemaOf } from '../middleware/validate.js';
import { chainFor, concretePath, listRoutes, MUTATING_METHODS, paramsOf, type RouteInfo } from './helpers/routes.js';
import { call, signIn, type TestSession } from './helpers/session.js';
import { sampleValid } from './helpers/zod-sample.js';

/* ============================================================================
   Branch isolation inside one gym, over HTTP (S02 attack).

   Staff whose `staff.branch_ids` is one branch (X = Koramangala, br_kor) must
   not read or write another branch's (Y = Indiranagar, br_ind) branch-owned
   rows through any route: lists omit them, ids answer 403/404 and change
   nothing, creates that name Y (directly or through a Y-owned parent) are
   refused and create nothing, and `x-branch-id: Y` is refused.

   Deliberately *not* breaks (product rules, see services/auth.ts and the
   branch-scope suites): members crossing branches under plan network access;
   branch-less plans and announcements; owners and all-branch staff.

   The attackers are SAMPLE staff of the SAMPLE gym `ten_shark`:
   - manager@   — seeded branch_manager, branch_ids ['br_kor']
   - reception@ — seeded reception,      branch_ids ['br_kor']
   - a regional_manager and a trainer this file creates, branch_ids ['br_kor']
   ========================================================================= */

const SHARK = 'ten_shark';
const X = 'br_kor';
const Y = 'br_ind';
const routes = listRoutes();

type Table = SQLiteTable;

interface Attacker {
  label: string;
  role: string;
  email: string;
  session: TestSession;
  staffId: string;
  userId: string;
}

const attackers: Record<'regional' | 'manager' | 'reception' | 'trainer', Attacker> = {} as never;

function staffRowFor(email: string): { userId: string; staffId: string } {
  const row = db
    .select({ userId: schema.users.id, staffId: schema.staff.id })
    .from(schema.users)
    .innerJoin(schema.staff, eq(schema.staff.userId, schema.users.id))
    .where(and(eq(schema.users.email, email), eq(schema.users.tenantId, SHARK)))
    .get();
  if (!row) throw new Error(`No seeded staff ${email}`);
  return row;
}

/** A SAMPLE staff account of `role`, limited to branch X. */
function createBranchLimitedStaff(role: 'regional_manager' | 'trainer'): { email: string; userId: string; staffId: string } {
  const userId = newId('usr');
  const staffId = newId('stf');
  const email = `sample-branch-${role.replace('_', '-')}-${userId.slice(-6).toLowerCase()}@sharkfitness.in`;
  db.insert(schema.users)
    .values({
      id: userId,
      tenantId: SHARK,
      email,
      phone: null,
      name: `SAMPLE ${role} (Koramangala only)`,
      initials: 'SB',
      role,
      accountState: 'active',
      passwordHash: hashPassword('shark1234'),
      preferences: { register: 'plain', theme: 'dark', unitSystem: 'metric', haptics: false },
      lastSeenAt: null,
      createdAt: now(),
      updatedAt: now(),
    })
    .run();
  db.insert(schema.staff)
    .values({
      id: staffId,
      tenantId: SHARK,
      userId,
      employmentStatus: 'active',
      branchIds: [X],
      specialties: [],
      certifications: [],
      commissionRules: [],
      hourlyRateMinor: null,
      joinedOn: '2026-01-01',
      createdAt: now(),
      updatedAt: now(),
    })
    .run();
  return { email, userId, staffId };
}

beforeEach(() => resetRateLimitsForTest());

beforeAll(async () => {
  const regional = createBranchLimitedStaff('regional_manager');
  const trainer = createBranchLimitedStaff('trainer');
  const manager = { email: 'manager@sharkfitness.in', ...staffRowFor('manager@sharkfitness.in') };
  const reception = { email: 'reception@sharkfitness.in', ...staffRowFor('reception@sharkfitness.in') };
  attackers.regional = { label: 'regional_manager@kor', role: 'regional_manager', session: await signIn(regional.email, 'shark', true), ...regional };
  attackers.trainer = { label: 'trainer@kor', role: 'trainer', session: await signIn(trainer.email, 'shark', true), ...trainer };
  attackers.manager = { label: 'manager@ (branch_manager@kor)', role: 'branch_manager', session: await signIn('manager@sharkfitness.in', 'shark', true), ...manager };
  attackers.reception = { label: 'reception@ (reception@kor)', role: 'reception', session: await signIn('reception@sharkfitness.in', 'shark', true), ...reception };
  createYCanaries();
  // The task canary through the owner's own API, so it is a task exactly as
  // the console makes one.
  const owner = await signIn('owner@sharkfitness.in', 'shark', true);
  const task = await call(owner, 'POST', '/v1/admin/tasks', { branchId: Y, title: 'SAMPLE branch-Y canary task' }, { 'idempotency-key': `sbr-task-${newId('k')}`, 'x-route-coverage': 'skip' });
  expect(task.status).toBe(201);
  insertedCanaries.set('tasks', ((await task.json()) as { id: string }).id);
});

// The staff, member and canary rows this file makes are SAMPLE rows of the
// throwaway test database (recreated by `pnpm test`), so they are left in place.

/* ------------------------------------------------------------------------ */
/* Canaries: rows of branch Y that no branch-X caller may reach              */
/* ------------------------------------------------------------------------ */

const BRANCH_COLUMNS = ['branch_id', 'home_branch_id', 'from_branch_id', 'to_branch_id'];

function columnsOf(table: Table): SQLiteColumn[] {
  return getTableConfig(table).columns as SQLiteColumn[];
}

function columnByName(table: Table, name: string): SQLiteColumn | undefined {
  return columnsOf(table).find((column) => column.name === name);
}

function isTable(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  try {
    return Boolean(getTableConfig(value as Table).name);
  } catch {
    return false;
  }
}

const allTables = (Object.values(schema) as unknown[]).filter(isTable) as Table[];

const branchTables = allTables.filter((table) => columnsOf(table).some((column) => BRANCH_COLUMNS.includes(column.name)));

/**
 * Members a branch-X desk legitimately knows: home branch X, granted X
 * (members.ts `memberScopeCondition`), or with any row *of branch X* — a
 * Y member who trained, booked or left feedback at X under network access is
 * X's business too. Rows about everyone else are canaries.
 */
function membersReachableFromX(): Set<string> {
  const home = db.select({ id: schema.members.id }).from(schema.members)
    .where(and(eq(schema.members.tenantId, SHARK), eq(schema.members.homeBranchId, X))).all().map((r) => r.id);
  const granted = db.select({ id: schema.memberBranches.memberId }).from(schema.memberBranches)
    .where(and(eq(schema.memberBranches.tenantId, SHARK), eq(schema.memberBranches.branchId, X))).all().map((r) => r.id);
  const visited: string[] = [];
  for (const table of branchTables) {
    const memberColumn = columnByName(table, 'member_id');
    const branchColumn = columnByName(table, 'branch_id');
    if (!memberColumn || !branchColumn) continue;
    for (const row of db.select({ m: memberColumn }).from(table).where(eq(branchColumn, X)).all() as Array<{ m: string | null }>) {
      if (row.m) visited.push(row.m);
    }
  }
  const booked = db.select({ m: schema.bookings.memberId }).from(schema.bookings)
    .innerJoin(schema.classSessions, eq(schema.classSessions.id, schema.bookings.sessionId))
    .where(eq(schema.classSessions.branchId, X)).all().map((r) => r.m);
  return new Set([...home, ...granted, ...visited, ...booked]);
}

interface Canary {
  table: string;
  id: string;
}

/**
 * Every live row of branch Y that a branch-X caller has no claim to: the row's
 * branch is Y (a transfer only when neither end is X), and a row about a
 * member is a canary only when that member is not reachable from X (a member
 * of X who trains at Y under network access is a product rule, not a leak).
 */
function harvestCanaries(options: { strict?: boolean } = {}): Canary[] {
  const reachable = membersReachableFromX();
  const canaries: Canary[] = [];
  for (const table of branchTables) {
    const name = getTableConfig(table).name;
    const idColumn = columnByName(table, 'id');
    if (!idColumn) continue;
    const tenantColumn = columnByName(table, 'tenant_id');
    const deletedColumn = columnByName(table, 'deleted_at');
    const branchColumns = columnsOf(table).filter((column) => BRANCH_COLUMNS.includes(column.name));
    const memberColumn = columnByName(table, 'member_id');
    const rows = db
      .select({ id: idColumn, ...Object.fromEntries(branchColumns.map((c) => [c.name, c])), ...(memberColumn ? { member_id: memberColumn } : {}) } as never)
      .from(table)
      .where(and(tenantColumn ? eq(tenantColumn, SHARK) : undefined, deletedColumn ? isNull(deletedColumn) : undefined))
      .all() as Array<Record<string, string | null>>;
    for (const row of rows) {
      const branches = branchColumns.map((c) => row[c.name]).filter((b): b is string => Boolean(b));
      if (!branches.includes(Y) || branches.includes(X)) continue;
      if (name === 'members' && reachable.has(row.id!)) continue;
      // Strict (lists): a Y row is Y's whatever member it is about. Lenient
      // (detail routes): a reachable member's own history may show it.
      if (!options.strict && row.member_id && reachable.has(row.member_id)) continue;
      canaries.push({ table: name, id: row.id! });
    }
  }
  return canaries;
}

/**
 * `call`, signing the attacker in again when the session answers 401. The
 * sandbox's wall clock has been seen to leap forward mid-run, which ends a
 * staff session as idle; that is the session policy working, not a refusal
 * of the branch, so the probe is repeated on a fresh session.
 */
async function attackerCall(attacker: Attacker, method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Response> {
  resetRateLimitsForTest();
  const first = await call(attacker.session, method, path, body, { 'x-route-coverage': 'skip', ...extra });
  if (first.status !== 401) return first;
  attacker.session = await signIn(attacker.email, 'shark', true);
  resetRateLimitsForTest();
  return call(attacker.session, method, path, body, { 'x-route-coverage': 'skip', ...extra });
}

/** Text of a response, for a substring search over every id it mentions. */
async function textOf(response: Response): Promise<string> {
  return response.text().catch(() => '');
}

function leaksIn(text: string, canaries: Canary[]): string[] {
  return canaries.filter((canary) => text.includes(canary.id)).map((canary) => `${canary.table}:${canary.id}`);
}

const ADMIN_LIKE = /^\/v1\/(admin|me|search|inbox|tasks|staff)(\/|$)/;

/** GET routes with no path parameter that a signed-in staff member may call. */
const listRoutesForStaff = routes.filter((route) => route.method === 'GET' && paramsOf(route.path).length === 0 && ADMIN_LIKE.test(route.path));

function querySchemaOf(route: RouteInfo): ZodTypeAny | undefined {
  return chainFor(route).map(validatorSchemaOf).find((entry) => entry?.target === 'query')?.schema as ZodTypeAny | undefined;
}

function jsonSchemaOf(route: RouteInfo): ZodTypeAny | undefined {
  return chainFor(route).map(validatorSchemaOf).find((entry) => entry?.target === 'json')?.schema as ZodTypeAny | undefined;
}

function innermostObject(value: ZodTypeAny | undefined): z.AnyZodObject | undefined {
  let current: ZodTypeAny | undefined = value;
  for (let depth = 0; current && depth < 8; depth += 1) {
    const def = current._def as { typeName: z.ZodFirstPartyTypeKind } & Record<string, unknown>;
    if (def.typeName === z.ZodFirstPartyTypeKind.ZodObject) return current as z.AnyZodObject;
    current = (def.schema ?? def.innerType ?? def.in) as ZodTypeAny | undefined;
  }
  return undefined;
}

function queryString(values: Record<string, unknown>): string {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined && v !== null && typeof v !== 'object');
  return entries.length ? `?${new URLSearchParams(entries.map(([k, v]): [string, string] => [k, String(v)]))}` : '';
}

const DAY_MS = 24 * 3_600_000;
const istDate = (offsetDays = 0) => isoDate(now() + offsetDays * DAY_MS, 'Asia/Kolkata');

/** The route's minimal valid query with each override its schema accepts
 *  (keys the route does not take are dropped, so every route is swept). */
function fitQuery(query: ZodTypeAny | undefined, overrides: Record<string, unknown>): Record<string, unknown> {
  const base = query ? (sampleValid(query, xBodyIdFor) as Record<string, unknown>) : {};
  const shape = innermostObject(query)?.shape as Record<string, ZodTypeAny> | undefined;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    if (!shape || !(key in shape)) continue;
    const candidates = [value, String(value), ...(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? [`${value}T00:00:00.000Z`] : [])];
    const fit = candidates.find((candidate) => shape[key]!.safeParse(candidate).success);
    if (fit !== undefined) out[key] = fit;
  }
  return out;
}

/** Query shapes each list route is swept with: as the client sends it, over a
 *  wide date window, and searching for branch-Y people and things by name. */
function queryVariants(): Array<Record<string, unknown>> {
  const wide = {
    limit: 200, pageSize: 200, date: istDate(), from: istDate(-120), to: istDate(30), periodStart: istDate(-120), periodEnd: istDate(30),
    includeEnded: true, all: true,
  };
  const member = db.select().from(schema.members).where(eq(schema.members.id, yMemberId)).get()!;
  const lead = db.select({ name: schema.leads.name }).from(schema.leads).where(and(eq(schema.leads.tenantId, SHARK), eq(schema.leads.branchId, Y))).get();
  const ticket = db.select({ reference: schema.tickets.reference }).from(schema.tickets).where(and(eq(schema.tickets.tenantId, SHARK), eq(schema.tickets.branchId, Y))).get();
  const equipment = db.select({ name: schema.equipment.name }).from(schema.equipment).where(and(eq(schema.equipment.tenantId, SHARK), eq(schema.equipment.branchId, Y))).get();
  const terms = [member.firstName, member.lastName, member.memberNo, lead?.name, ticket?.reference, equipment?.name].filter((t): t is string => Boolean(t));
  return [{}, { limit: 200, pageSize: 200 }, wide, { view: 'mine' }, { view: 'done' }, { filter: 'all' }, ...terms.map((q) => ({ q, limit: 200 }))];
}

interface ListAnswer {
  route: string;
  status: number;
  text: string;
}

/** Every list route, under every query variant that fits it, for one caller. */
async function sweepLists(attacker: Attacker): Promise<ListAnswer[]> {
  const out: ListAnswer[] = [];
  const variants = queryVariants();
  for (const route of listRoutesForStaff) {
    const query = querySchemaOf(route);
    const seen = new Set<string>();
    for (const variant of variants) {
      const fitted = fitQuery(query, variant);
      const url = route.path + queryString(fitted);
      if (seen.has(url)) continue;
      seen.add(url);
      const response = await attackerCall(attacker, 'GET', url);
      out.push({ route: url, status: response.status, text: await textOf(response) });
    }
  }
  return out;
}

/* ——— SAMPLE canaries for tables the seed leaves empty at branch Y ——— */

/** A SAMPLE staff member who works at branch Y only. */
let yStaffId = '';
/** A SAMPLE member of branch Y with no tie to branch X. */
let yMemberId = '';
/** Canary rows this file inserted, by table name. */
const insertedCanaries = new Map<string, string>();

function anyRow(table: Table, where?: ReturnType<typeof and>): string | undefined {
  const idColumn = columnByName(table, 'id')!;
  const tenantColumn = columnByName(table, 'tenant_id');
  return (db.select({ id: idColumn }).from(table).where(and(tenantColumn ? eq(tenantColumn, SHARK) : undefined, where)).limit(1).get() as { id: string } | undefined)?.id;
}

/** A row of `table` at branch Y (or tied to the Y member/staff), for a foreign key. */
function yRowOf(table: Table): string | undefined {
  if (table === schema.members) return yMemberId;
  if (table === schema.staff) return yStaffId;
  if (table === schema.branches) return Y;
  const name = getTableConfig(table).name;
  if (insertedCanaries.has(name)) return insertedCanaries.get(name);
  const branchColumn = columnByName(table, 'branch_id') ?? columnByName(table, 'from_branch_id');
  return branchColumn ? anyRow(table, and(eq(branchColumn, Y))) : anyRow(table);
}

function sampleColumn(column: SQLiteColumn): unknown {
  const enumValues = (column as unknown as { enumValues?: string[] }).enumValues;
  if (enumValues?.length) return enumValues[0];
  switch (column.columnType) {
    case 'SQLiteInteger':
    case 'SQLiteReal':
    case 'SQLiteNumeric':
      return column.name.endsWith('_at') ? now() + 3 * 24 * 3_600_000 : 1;
    case 'SQLiteTimestamp':
      return new Date();
    case 'SQLiteBoolean':
      return false;
    case 'SQLiteTextJson':
    case 'SQLiteBlobJson':
      return column.name.endsWith('s') ? [] : {};
    default:
      if (column.name.endsWith('_on') || column.name.endsWith('date')) return '2026-12-20';
      return `SAMPLE branch-Y canary ${column.name} ${newId('v').slice(-6)}`;
  }
}

/**
 * The smallest valid row of `table` at branch Y: branch columns Y (a transfer
 * goes Y → HSR, neither end X), member and staff columns the Y-only member and
 * staff, other foreign keys a Y row of the referenced table.
 */
function insertYCanary(table: Table, overrides: Record<string, unknown> = {}): string {
  const config = getTableConfig(table);
  const references = new Map<string, Table>();
  for (const fk of config.foreignKeys) {
    const ref = fk.reference();
    ref.columns.forEach((column) => references.set(column.name, ref.foreignTable));
  }
  const rowId = newId('sbr');
  const values: Record<string, unknown> = {};
  for (const column of config.columns as SQLiteColumn[]) {
    const key = Object.entries(table as unknown as Record<string, unknown>).find(([, value]) => value === column)?.[0];
    if (!key) continue;
    if (key in overrides) {
      values[key] = overrides[key];
      continue;
    }
    if (column.name === 'id') values[key] = rowId;
    else if (column.name === 'tenant_id') values[key] = SHARK;
    else if (column.name === 'branch_id' || column.name === 'from_branch_id') values[key] = Y;
    else if (column.name === 'to_branch_id') values[key] = 'br_hsr';
    else if (column.name === 'member_id') values[key] = yMemberId;
    else if (column.name === 'staff_id' || references.get(column.name) === schema.staff) values[key] = yStaffId;
    else if (column.name === 'starts_at') values[key] = now() + 5 * 24 * 3_600_000;
    else if (column.name === 'ends_at') values[key] = now() + 5 * 24 * 3_600_000 + 3_600_000;
    else if (references.has(column.name) && column.notNull) values[key] = references.get(column.name) === table ? null : yRowOf(references.get(column.name)!);
    else if (column.notNull && !column.hasDefault) values[key] = sampleColumn(column);
  }
  db.insert(table).values(values as never).run();
  insertedCanaries.set(config.name, rowId);
  return rowId;
}

function createYCanaries(): void {
  // The Y-only staff member: a SAMPLE trainer at Indiranagar only.
  yStaffId = newId('stf');
  const userId = newId('usr');
  db.insert(schema.users).values({
    id: userId, tenantId: SHARK, email: `sample-branch-y-trainer-${userId.slice(-6).toLowerCase()}@sharkfitness.in`, phone: null,
    name: 'SAMPLE trainer (Indiranagar only)', initials: 'SI', role: 'trainer', accountState: 'active', passwordHash: hashPassword('shark1234'),
    preferences: { register: 'plain', theme: 'dark', unitSystem: 'metric', haptics: false }, lastSeenAt: null, createdAt: now(), updatedAt: now(),
  }).run();
  db.insert(schema.staff).values({
    id: yStaffId, tenantId: SHARK, userId, employmentStatus: 'active', branchIds: [Y], specialties: [], certifications: [],
    commissionRules: [], hourlyRateMinor: null, joinedOn: '2026-01-01', createdAt: now(), updatedAt: now(),
  }).run();
  insertedCanaries.set('staff', yStaffId);
  insertYCanary(schema.staffUnavailability);

  const reachable = membersReachableFromX();
  const member = db.select({ id: schema.members.id }).from(schema.members)
    .where(and(eq(schema.members.tenantId, SHARK), eq(schema.members.homeBranchId, Y), isNull(schema.members.deletedAt)))
    .all().find((m) => !reachable.has(m.id));
  // The seed is randomised; when every Indiranagar member has some Koramangala
  // tie, a SAMPLE member of Indiranagar only is made for the attack.
  yMemberId = member?.id ?? insertYCanary(schema.members, {
    homeBranchId: Y, memberNo: `SF-S${Date.now().toString().slice(-6)}`, firstName: 'Samplebranchy', lastName: 'Indiranagar',
    initials: 'SI', lifecycle: 'active', tags: [], joinedOn: '2026-01-01', deletedAt: null, userId: null, trainerId: null,
  });

  for (const table of [
    schema.shifts, schema.workOrders, schema.conversations, schema.interventions, schema.creditPacks,
    schema.paymentIntents, schema.paymentReconciliationExceptions, schema.commissionLines, schema.appointments, schema.stockTransfers,
  ]) {
    insertYCanary(table);
  }
}

let canaries: Canary[] = [];
/** Every Y-owned row, including those about members X may also serve. */
let strictCanaries: Canary[] = [];

describe('branch isolation — lists, searches, reports and boards omit branch Y', () => {
  beforeAll(() => {
    canaries = harvestCanaries();
    strictCanaries = harvestCanaries({ strict: true });
  });

  it('has branch-Y canaries in most branch-owned tables to look for', () => {
    const tables = new Set(strictCanaries.map((c) => c.table));
    expect(strictCanaries.length).toBeGreaterThan(50);
    expect([...tables].sort()).toEqual(expect.arrayContaining(['class_sessions', 'leads', 'members', 'invoices', 'check_ins']));
  });

  it('is a real test: the owner, who holds every branch, sees branch-Y rows on the same sweep', async () => {
    const owner: Attacker = { label: 'owner', role: 'owner', email: 'owner@sharkfitness.in', session: await signIn('owner@sharkfitness.in', 'shark', true), staffId: '', userId: '' };
    const positive = new Set<string>();
    for (const answer of await sweepLists(owner)) {
      if (answer.status === 200 && leaksIn(answer.text, strictCanaries).length) positive.add(answer.route.split('?')[0]!);
    }
    // Lists where branch Y really has rows to leak: if these stop showing Y to
    // the owner, the sweep below proves nothing and this count says so.
    expect([...positive].sort()).toEqual(expect.arrayContaining([
      '/v1/admin/members', '/v1/admin/leads', '/v1/admin/billing/invoices', '/v1/admin/attendance/search', '/v1/admin/schedule',
      '/v1/admin/schedule/series', '/v1/admin/search', '/v1/admin/support/tickets', '/v1/admin/facility/equipment',
      '/v1/admin/facility/work-orders', '/v1/admin/facility/tasks', '/v1/admin/store/orders', '/v1/admin/tasks', '/v1/admin/inbox',
    ]));
    expect(positive.size).toBeGreaterThan(15);
    // A step-up sign-in plus a sweep of every list route, which grows each
    // phase: about 2 s alone, but over 5 s on a loaded runner.
  }, 20_000);

  for (const key of ['regional', 'manager', 'reception', 'trainer'] as const) {
    it(`shows ${key} no branch-Y row on any list route`, async () => {
      const attacker = attackers[key];
      const leaks: string[] = [];
      for (const answer of await sweepLists(attacker)) {
        if (answer.status >= 500) leaks.push(`${answer.route} → ${answer.status}`);
        if (answer.status !== 200) continue;
        const found = leaksIn(answer.text, strictCanaries);
        if (found.length) leaks.push(`${answer.route} → ${found.length} rows of Y, e.g. ${found.slice(0, 3).join(', ')}`);
      }
      expect(leaks).toEqual([]);
    });
  }
});

describe('branch isolation — x-branch-id: Y is refused on every staff route', () => {
  it('answers 403 to every branch-X attacker who selects branch Y', async () => {
    const accepted: string[] = [];
    for (const attacker of Object.values(attackers)) {
      for (const route of listRoutesForStaff) {
        const query = querySchemaOf(route);
        const search = query ? queryString(sampleValid(query) as Record<string, unknown>) : '';
        const response = await attackerCall(attacker, 'GET', route.path + search, undefined, { 'x-branch-id': Y });
        if (response.status !== 403) accepted.push(`${attacker.label} GET ${route.path} → ${response.status}`);
      }
    }
    expect(accepted).toEqual([]);
  });
});

describe('branch isolation — the attackers really are limited to branch X', () => {
  it('gives every attacker exactly branch X on /me/branches', async () => {
    for (const attacker of Object.values(attackers)) {
      const response = await call(attacker.session, 'GET', '/v1/me/branches');
      expect(response.status, attacker.label).toBe(200);
      const body = (await response.json()) as { items: Array<{ id: string }> };
      expect(body.items.map((b) => b.id), attacker.label).toEqual([X]);
    }
  });
});

/* ------------------------------------------------------------------------ */
/* Detail, update and delete by a branch-Y id                                */
/* ------------------------------------------------------------------------ */

/** Which branch-Y row a path parameter names. `null`: the record is not
 *  branch-owned (plans, programmes, exercises, webhooks, privacy, broadcasts,
 *  automations, community content of the whole gym), so out of this attack. */
function yIdFor(route: RouteInfo, param: string): string | null {
  const reachable = membersReachableFromX();
  const memberOk = (memberId: string | null) => !memberId || !reachable.has(memberId);
  const firstY = <T extends { id: string; m?: string | null }>(rows: T[]) => rows.find((r) => memberOk(r.m ?? null))?.id ?? null;
  const path = route.path;
  if (/\/schedule\/session\/:id/.test(path)) return yRowOf(schema.classSessions) ?? null;
  if (/\/schedule\/series\/:id/.test(path)) return yRowOf(schema.classSeries) ?? null;
  if (/\/schedule\/(booking|waitlist)\/:id/.test(path)) {
    const table = path.includes('booking') ? schema.bookings : schema.waitlistEntries;
    return firstY(db.select({ id: table.id, m: table.memberId }).from(table)
      .innerJoin(schema.classSessions, eq(schema.classSessions.id, table.sessionId))
      .where(eq(schema.classSessions.branchId, Y)).all());
  }
  if (/\/staff\/unavailability\/:id/.test(path)) return insertedCanaries.get('staff_unavailability') ?? null;
  if (/\/facility\/(facility-)?tasks\/:taskId/.test(path)) return yRowOf(schema.facilityTasks) ?? null;
  if (/\/admin\/tasks\/:taskId/.test(path)) return insertedCanaries.get('tasks') ?? null;
  if (/\/coaching\/check-ins\/:checkInId/.test(path)) return firstY(db.select({ id: schema.weeklyCheckIns.id, m: schema.weeklyCheckIns.memberId }).from(schema.weeklyCheckIns).where(eq(schema.weeklyCheckIns.memberId, yMemberId)).all());
  const byTable: Record<string, Table> = {
    leadId: schema.leads, equipmentId: schema.equipment, workOrderId: schema.workOrders, ticketId: schema.tickets,
    interventionId: schema.interventions, shiftId: schema.shifts, orderId: schema.posOrders, transferId: schema.stockTransfers,
    roomId: schema.rooms, lineId: schema.commissionLines, conversationId: schema.conversations, packId: schema.creditPacks,
    intentId: schema.paymentIntents, exceptionId: schema.paymentReconciliationExceptions,
    deviceId: schema.devices, entryId: schema.staffClockEntries,
    feeId: schema.classFees, blockId: schema.bookingBlocks,
  };
  if (param in byTable) return yRowOf(byTable[param]!) ?? null;
  if (param === 'memberId') return yMemberId;
  if (param === 'staffId') return yStaffId;
  if (param === 'branchId') return Y;
  if (param === 'invoiceId' || param === 'paymentId') {
    const table = param === 'invoiceId' ? schema.invoices : schema.payments;
    return firstY(db.select({ id: table.id, m: table.memberId }).from(table).where(and(eq(table.tenantId, SHARK), eq(table.branchId, Y))).all());
  }
  if (param === 'assignmentId') return firstY(db.select({ id: schema.assignments.id, m: schema.assignments.memberId }).from(schema.assignments).where(eq(schema.assignments.memberId, yMemberId)).all()) ?? (() => {
    const any = db.select({ id: schema.assignments.id, m: schema.assignments.memberId }).from(schema.assignments)
      .innerJoin(schema.members, eq(schema.members.id, schema.assignments.memberId))
      .where(and(eq(schema.members.homeBranchId, Y), eq(schema.assignments.tenantId, SHARK))).all();
    return firstY(any);
  })();
  return null;
}

/** Fields a handler insists on before it loads anything, supplied truthfully. */
const HANDLER_REQUIRED: Record<string, unknown> = { reason: 'SAMPLE branch isolation probe', currentPassword: 'shark1234' };

/** Body ids belong to branch X, so the only foreign thing is the path id. */
function xBodyIdFor(key: string): string | undefined {
  if (key === 'branchId' || key === 'fromBranchId') return X;
  if (key === 'toBranchId') return 'br_hsr';
  if (/^(endsAt|endAt|until)$/.test(key)) return '2026-12-26T10:00:00.000Z';
  if (/^(startsAt|startAt)$/.test(key)) return '2026-12-26T09:00:00.000Z';
  return undefined;
}

function withHandlerChecks(json: ZodTypeAny, body: unknown): unknown {
  if (!body || typeof body !== 'object') return body;
  const extended = { ...(body as Record<string, unknown>) };
  for (const [key, value] of Object.entries(HANDLER_REQUIRED)) {
    if (json.safeParse({ ...extended, [key]: value }).success) extended[key] = value;
  }
  return extended;
}

function rowSnapshot(table: Table, rowId: string): string {
  const idColumn = columnByName(table, 'id')!;
  return JSON.stringify(db.select().from(table).where(eq(idColumn, rowId)).get() ?? null);
}

const tableByName = new Map(allTables.map((table) => [getTableConfig(table).name, table]));

/** Tables a refused request may still write: the security trail and plumbing. */
const NOISE_TABLES = new Set(['audit_log', 'outbox_events', 'sessions', 'idempotency_keys', 'rate_limits', 'security_events', 'user_mfa', 'request_log']);

function tableCounts(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [name, table] of tableByName) {
    if (NOISE_TABLES.has(name)) continue;
    counts.set(name, (db.select({ n: sql<number>`count(*)` }).from(table).get() as { n: number }).n);
  }
  return counts;
}

function grownTables(before: Map<string, number>, after: Map<string, number>): string[] {
  return [...after].filter(([name, n]) => n !== before.get(name)).map(([name, n]) => `${name} ${before.get(name)}→${n}`);
}

/** Which table holds the row a route's id names, for the "changed nothing" check. */
function tableOfId(rowId: string): Table | undefined {
  for (const table of allTables) {
    const idColumn = columnByName(table, 'id');
    if (!idColumn) continue;
    if (db.select({ id: idColumn }).from(table).where(eq(idColumn, rowId)).get()) return table;
  }
  return undefined;
}

async function probe(attacker: Attacker, route: RouteInfo, path: string, body: unknown): Promise<{ status: number; text: string }> {
  const response = await attackerCall(attacker, route.method, path, body, { 'idempotency-key': `sbr-${newId('k')}` });
  return { status: response.status, text: await textOf(response) };
}

/**
 * A payment provider that is "connected" but must never be reached: every
 * method throws. With it, payment routes get past "online payment is not
 * connected" to the code that loads the record, which is what is under
 * attack. No network, no port.
 */
const unreachableProvider = new Proxy({ name: 'razorpay', keyId: 'rzp_test_SAMPLE' } as unknown as PaymentProvider, {
  get(target, property) {
    if (property in target) return (target as unknown as Record<string | symbol, unknown>)[property];
    if (property === 'then') return undefined;
    return () => {
      throw new Error(`SAMPLE stub provider reached: ${String(property)} — a branch-Y record got as far as the provider`);
    };
  },
});

describe('branch isolation — every :id route refuses a branch-Y id and changes nothing', () => {
  const idRoutes = routes.filter((route) => route.path.startsWith('/v1/admin/') && paramsOf(route.path).length > 0);

  beforeAll(() => setPaymentProviderForTests(unreachableProvider));
  afterAll(() => setPaymentProviderForTests(undefined));

  it('maps a branch-Y row for every branch-owned id route', () => {
    const probed = idRoutes.filter((route) => paramsOf(route.path).every((param) => yIdFor(route, param) !== null));
    expect(probed.length).toBeGreaterThan(80);
  });

  for (const key of ['regional', 'manager', 'reception', 'trainer'] as const) {
    it(`refuses ${key} every branch-Y id (403/404) and leaves the row and every table as it was`, async () => {
      const attacker = attackers[key];
      const breaks: string[] = [];
      for (const route of idRoutes) {
        const ids = paramsOf(route.path).map((param) => yIdFor(route, param));
        if (ids.some((value) => value === null)) continue;
        const path = concretePath(route.path, (_, index) => ids[index]!);
        const query = querySchemaOf(route);
        const json = jsonSchemaOf(route);
        const search = query ? queryString(sampleValid(query, xBodyIdFor) as Record<string, unknown>) : '';
        const body = json ? withHandlerChecks(json, sampleValid(json, xBodyIdFor)) : MUTATING_METHODS.has(route.method) ? {} : undefined;
        const targets = ids.map((value) => ({ value: value!, table: tableOfId(value!) }));
        const before = targets.map((t) => (t.table ? rowSnapshot(t.table, t.value) : ''));
        const counts = MUTATING_METHODS.has(route.method) ? tableCounts() : undefined;
        const answer = await probe(attacker, route, path + search, body);
        const after = targets.map((t) => (t.table ? rowSnapshot(t.table, t.value) : ''));
        const label = `${route.method} ${route.path}`;
        if (answer.status !== 403 && answer.status !== 404) breaks.push(`${label} → ${answer.status} ${answer.text.slice(0, 160)}`);
        if (after.some((snapshot, index) => snapshot !== before[index])) breaks.push(`${label} changed the branch-Y row (status ${answer.status})`);
        if (counts) {
          const grown = grownTables(counts, tableCounts());
          if (grown.length) breaks.push(`${label} wrote rows (status ${answer.status}): ${grown.join(', ')}`);
        }
        const found = answer.status < 300 ? leaksIn(answer.text, canaries) : [];
        if (found.length) breaks.push(`${label} returned ${found.length} branch-Y rows`);
      }
      expect(breaks).toEqual([]);
      // Every branch-owned :id route, each followed by a snapshot of every table. The route
      // list grows each phase (S09 added data and sync ids): about 2 s alone, over 5 s on a
      // loaded CI runner.
    }, 20_000);
  }
});

/* ------------------------------------------------------------------------ */
/* Figures: dashboards, occupancy, reports and summaries count branch X only */
/* ------------------------------------------------------------------------ */

/** Numbers in a response, by JSON path, ignoring clocks and identities. */
function numbersOf(value: unknown, path = '', out = new Map<string, number>()): Map<string, number> {
  if (typeof value === 'number') out.set(path, value);
  else if (Array.isArray(value)) value.forEach((item, index) => numbersOf(item, `${path}[${index}]`, out));
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (/(^|_)(at|At|ms|Ms|ago|Ago|durationMs|generated|version|sec|Sec|seconds|minutes)$|timestamp|lastActive|idle/i.test(key)) continue;
      numbersOf(item, path ? `${path}.${key}` : key, out);
    }
  }
  return out;
}

/** Paths where the attacker's figures differ from branch X's own figures. */
function figureDiffs(attacker: unknown, branchX: unknown): string[] {
  const a = numbersOf(attacker);
  const b = numbersOf(branchX);
  const diffs: string[] = [];
  for (const [path, value] of a) if (b.has(path) && b.get(path) !== value) diffs.push(`${path}: ${value} vs X ${b.get(path)}`);
  return diffs;
}

describe('branch isolation — figures count branch X only', () => {
  /** Aggregate screens where a branch-Y check-in, sale or invoice would move a number. */
  const FIGURE_ROUTES = [
    '/v1/admin/dashboard',
    '/v1/admin/attendance/current',
    '/v1/admin/attendance/occupancy',
    '/v1/admin/billing/summary',
    '/v1/admin/tasks/summary',
    '/v1/admin/reports/branches',
    '/v1/admin/reports/revenue',
    '/v1/admin/reports/membership',
    '/v1/admin/reports/attendance',
    '/v1/admin/reports/trainer',
    '/v1/admin/reports/retention',
    '/v1/admin/store/reports',
    '/v1/admin/billing/dunning',
    '/v1/admin/billing/ageing',
    '/v1/admin/staff/commission',
    '/v1/admin/support/feedback',
  ];

  it('gives the branch-X regional manager the same figures as branch X itself, not the gym\'s', async () => {
    const owner: Attacker = { label: 'owner', role: 'owner', email: 'owner@sharkfitness.in', session: await signIn('owner@sharkfitness.in', 'shark', true), staffId: '', userId: '' };
    const wide = { from: istDate(-120), to: istDate(30), periodStart: istDate(-120), periodEnd: istDate(30) };
    const diffs: string[] = [];
    let compared = 0;
    for (const path of FIGURE_ROUTES) {
      const route = listRoutesForStaff.find((r) => r.path === path);
      expect(route, path).toBeDefined();
      const url = path + queryString(fitQuery(querySchemaOf(route!), wide));
      const mine = await attackerCall(attackers.regional, 'GET', url);
      const theirs = await attackerCall(owner, 'GET', url, undefined, { 'x-branch-id': X });
      const all = await attackerCall(owner, 'GET', url);
      if (mine.status !== 200 || theirs.status !== 200) {
        diffs.push(`${url} → ${mine.status} / owner@X ${theirs.status}`);
        continue;
      }
      const [a, b, c] = [await mine.json(), await theirs.json(), await all.json()];
      // Only routes where branch Y moves the numbers prove anything.
      if (figureDiffs(c, b).length === 0) continue;
      compared += 1;
      const found = figureDiffs(a, b);
      if (found.length) diffs.push(`${url}: ${found.slice(0, 4).join('; ')}`);
    }
    expect(diffs).toEqual([]);
    expect(compared).toBeGreaterThan(5);
  });
});

/* ------------------------------------------------------------------------ */
/* Creates and writes that name branch Y in the body                         */
/* ------------------------------------------------------------------------ */

/** A row of branch X for a path id, so the only foreign thing is in the body. */
function xIdFor(route: RouteInfo, param: string): string | null {
  const path = route.path;
  const atX = (table: Table) => {
    const branchColumn = columnByName(table, 'branch_id');
    return branchColumn ? (anyRow(table, and(eq(branchColumn, X))) ?? null) : null;
  };
  if (/\/schedule\/session\/:id/.test(path)) {
    return db.select({ id: schema.classSessions.id }).from(schema.classSessions)
      .where(and(eq(schema.classSessions.tenantId, SHARK), eq(schema.classSessions.branchId, X), eq(schema.classSessions.state, 'scheduled'), sql`${schema.classSessions.startsAt} > ${now() + DAY_MS}`)).get()?.id ?? null;
  }
  if (/\/schedule\/series\/:id/.test(path)) return atX(schema.classSeries);
  // An open lead whose trial can still be confirmed: a lost, won, disqualified
  // or trial-completed one is refused for its stage first, which would leave
  // the branch check unproven (the seed's stages vary with the date).
  if (param === 'leadId') {
    return db.select({ id: schema.leads.id }).from(schema.leads)
      .where(and(eq(schema.leads.tenantId, SHARK), eq(schema.leads.branchId, X), inArray(schema.leads.stage, ['new', 'contacted', 'qualified', 'trial_booked', 'nurture', 'reopened']), isNull(schema.leads.convertedMemberId)))
      .get()?.id ?? null;
  }
  if (/\/facility\/(facility-)?tasks\/:taskId/.test(path)) return atX(schema.facilityTasks);
  const byTable: Record<string, Table> = {
    leadId: schema.leads, equipmentId: schema.equipment, workOrderId: schema.workOrders, ticketId: schema.tickets,
    orderId: schema.posOrders, invoiceId: schema.invoices, interventionId: schema.interventions,
  };
  if (param in byTable) return atX(byTable[param]!);
  if (param === 'memberId') {
    return db.select({ id: schema.members.id }).from(schema.members)
      .where(and(eq(schema.members.tenantId, SHARK), eq(schema.members.homeBranchId, X), isNull(schema.members.deletedAt), eq(schema.members.lifecycle, 'active'))).get()?.id ?? null;
  }
  if (param === 'staffId') return attackers.reception.staffId;
  if (param === 'productId' && /\/store\/products\//.test(path)) return anyRow(schema.retailProducts) ?? null;
  if (param === 'conversationId') return atX(schema.conversations);
  return null;
}

/** The branch-Y value for each body key that names a branch or a branch-owned parent. */
function yBodyValues(): Record<string, unknown> {
  const futureY = db.select({ id: schema.classSessions.id }).from(schema.classSessions)
    .where(and(eq(schema.classSessions.tenantId, SHARK), eq(schema.classSessions.branchId, Y), eq(schema.classSessions.state, 'scheduled'), sql`${schema.classSessions.startsAt} > ${now() + DAY_MS}`)).get()?.id;
  const checkIn = db.select({ id: schema.checkIns.id }).from(schema.checkIns)
    .where(and(eq(schema.checkIns.tenantId, SHARK), eq(schema.checkIns.branchId, Y), isNull(schema.checkIns.exitedAt))).get()?.id
    ?? anyRow(schema.checkIns, and(eq(schema.checkIns.branchId, Y)));
  return {
    branchId: Y,
    fromBranchId: Y,
    branchIds: [Y],
    memberId: yMemberId,
    memberIds: [yMemberId],
    sessionId: futureY,
    roomId: yRowOf(schema.rooms),
    leadId: yRowOf(schema.leads),
    equipmentId: yRowOf(schema.equipment),
    checkInId: checkIn,
    ticketId: yRowOf(schema.tickets),
    lineIds: [insertedCanaries.get('commission_lines')],
  };
}

function bodyFixups(): Record<string, unknown> {
  const classType = db.select({ id: schema.classTypes.id }).from(schema.classTypes).where(eq(schema.classTypes.tenantId, SHARK)).get()?.id;
  return { classTypeId: classType, role: 'trainer', trigger: 'membership.expiring', conditions: [], channel: 'in_app', templateCode: null, delayMin: 0 };
}

/** Bodies naming branch Y that the product allows, with the rule. */
const ALLOWED_Y_IN_BODY: Array<[RegExp, string, string]> = [
  [/^POST \/v1\/admin\/billing\/products$|^PATCH \/v1\/admin\/billing\/products\/:productId$/, 'branchIds', 'plans are gym-wide products; `access.branchIds` is the network a plan grants, not a branch the plan belongs to'],
  [/^POST \/v1\/admin\/store\/transfers$/, 'toBranchId', 'a branch sends stock to another branch; only the sending end must be in scope'],
];

function countYRows(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const table of branchTables) {
    const columns = columnsOf(table).filter((column) => BRANCH_COLUMNS.includes(column.name));
    const name = getTableConfig(table).name;
    if (NOISE_TABLES.has(name) || name === 'metric_rollups') continue;
    counts.set(name, (db.select({ n: sql<number>`count(*)` }).from(table).where(sql.join(columns.map((c) => sql`${c} = ${Y}`), sql` or `)).get() as { n: number }).n);
  }
  return counts;
}

describe('branch isolation — a body that names branch Y, or a branch-Y parent, is refused and creates nothing', () => {
  const writeRoutes = routes.filter((route) => route.path.startsWith('/v1/admin/') && MUTATING_METHODS.has(route.method));

  beforeAll(() => setPaymentProviderForTests(unreachableProvider));
  afterAll(() => setPaymentProviderForTests(undefined));

  it('refuses the branch-X regional manager and branch manager every write that names Y', async () => {
    const yValues = yBodyValues();
    const breaks: string[] = [];
    const probed: string[] = [];
    const unprobed: string[] = [];
    for (const key of ['regional', 'manager'] as const) {
      const attacker = attackers[key];
      for (const route of writeRoutes) {
        const json = jsonSchemaOf(route);
        const shape = innermostObject(json)?.shape as Record<string, ZodTypeAny> | undefined;
        if (!json || !shape) continue;
        const ids = paramsOf(route.path).map((param) => xIdFor(route, param));
        if (ids.some((value) => value === null)) continue;
        const path = concretePath(route.path, (_, index) => ids[index]!);
        const base = withHandlerChecks(json, sampleValid(json, xBodyIdFor)) as Record<string, unknown>;
        // Real values where a sample would be refused for its own sake (an
        // unknown class type, role or trigger), so the probe reaches the branch check.
        for (const [fixKey, fixValue] of Object.entries(bodyFixups())) {
          if (fixKey in shape && json.safeParse({ ...base, [fixKey]: fixValue }).success) base[fixKey] = fixValue;
        }
        for (const field of Object.keys(shape)) {
          if (!(field in yValues) || yValues[field] === undefined) continue;
          const label = `${route.method} ${route.path} {${field}}`;
          if (ALLOWED_Y_IN_BODY.some(([pattern, allowedField]) => pattern.test(`${route.method} ${route.path}`) && allowedField === field)) continue;
          const body: Record<string, unknown> = { ...base, [field]: yValues[field] };
          if (field === 'fromBranchId') body.toBranchId = X;
          if (!json.safeParse(body).success) {
            unprobed.push(`${attacker.label} ${label}: body does not validate`);
            continue;
          }
          const before = countYRows();
          const answer = await probe(attacker, route, path, body);
          const grown = grownTables(before, countYRows());
          probed.push(label);
          // A refusal proves the branch rule only when it is the branch rule:
          // 403/404, or a 422 that says the record is another branch's.
          const branchRule = answer.status === 403 || answer.status === 404 || (answer.status === 422 && /branch|scope/i.test(answer.text));
          if (!branchRule && answer.status >= 400 && answer.status < 500) breaks.push(`${attacker.label} ${label} → ${answer.status}, refused for another reason, so the branch check is unproven: ${answer.text.slice(0, 140)}`);
          if (answer.status < 300) breaks.push(`${attacker.label} ${label} → ${answer.status} ${answer.text.slice(0, 140)}`);
          if (grown.length) breaks.push(`${attacker.label} ${label} wrote branch-Y rows (status ${answer.status}): ${grown.join(', ')}`);
          if (answer.status >= 500) breaks.push(`${attacker.label} ${label} → ${answer.status}`);
        }
      }
    }
    expect(breaks).toEqual([]);
    expect(unprobed).toEqual([]);
    expect(new Set(probed).size).toBeGreaterThanOrEqual(50);
  });

  it('refuses a branch-X regional manager who widens their own branches to Y', async () => {
    const attacker = attackers.regional;
    const before = db.select({ branchIds: schema.staff.branchIds }).from(schema.staff).where(eq(schema.staff.id, attacker.staffId)).get()!.branchIds;
    const response = await attackerCall(attacker, 'PATCH', `/v1/admin/staff/${attacker.staffId}`, { branchIds: [X, Y] });
    expect([403, 404]).toContain(response.status);
    expect(db.select({ branchIds: schema.staff.branchIds }).from(schema.staff).where(eq(schema.staff.id, attacker.staffId)).get()!.branchIds).toEqual(before);
  });
});
