import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { getTableConfig, SQLiteTable, type SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { is } from 'drizzle-orm';
import type { ZodTypeAny } from 'zod';
import { app } from '../app.js';
import { db, schema, sqlite } from '../db/client.js';
import { TENANT_REFERENCES } from '../db/tenant-references.js';
import { runtimeConfig } from '../lib/config.js';
import { hashToken } from '../lib/crypto.js';
import { hashPassword } from '../lib/crypto.js';
import { id as newId } from '../lib/ids.js';
import { issuePassBatch } from '../lib/pass-token.js';
import { now } from '../lib/time.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { validatorSchemaOf } from '../middleware/validate.js';
import { signMediaUrl } from '../services/media.js';
import { attachmentPath } from '../services/messaging.js';
import { signMediaPath } from '../lib/media-storage.js';
import { chainFor, listRoutes, paramsOf } from './helpers/routes.js';
import { call, signIn, type TestSession } from './helpers/session.js';
import { sampleValid } from './helpers/zod-sample.js';

/**
 * S02: tenant isolation proved through the HTTP API, one repository area at a
 * time. Tenant A is the seeded Shark gym, tenant B the seeded Reef gym.
 *
 * Every area checks the same four things:
 *  1. Lists, searches and exports in B never carry an A row: no A id and no A
 *     canary text anywhere in the response body.
 *  2. Reading, changing or deleting an A row by id from B answers 404, and the
 *     A row is byte-for-byte unchanged afterwards (read back from the database).
 *  3. Creating or changing a B row with a body that names an A parent (member,
 *     branch, plan, class, trainer, invoice…) is refused (404/422/403), and no
 *     row of B anywhere refers to an A row afterwards — including JSON id
 *     arrays and polymorphic columns that the database triggers do not cover.
 *  4. The member-facing variant, where one exists: a Reef member naming Shark ids.
 *
 * `security-route-enumeration` already proves "every :id route answers 404";
 * this suite adds the body ids, the "nothing changed" half and the aggregates.
 */

const SHARK = 'ten_shark';
const REEF = 'ten_reef';
const REEF_BRANCH = 'brn_reef_main';
/** A token no seeded row contains, put into every A canary's text. */
const CANARY = 'Zqxcanary';

beforeEach(() => {
  resetRateLimitsForTest();
  for (const session of [reefOwner, reefMember, sharkOwner]) if (session) freshen(session);
});

/* ———————————————————————————————————————————————————————————————————————— */
/* Database inspection (raw, as the database administrator)                  */
/* ———————————————————————————————————————————————————————————————————————— */

interface TableInfo {
  name: string;
  columns: string[];
}

let tableInfoCache: TableInfo[] | null = null;

/** Every table with a `tenant_id` column, read from SQLite itself. */
function tenantTables(): TableInfo[] {
  if (tableInfoCache) return tableInfoCache;
  const names = (sqlite.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '\\_\\_%' escape '\\'").all() as Array<{ name: string }>).map((row) => row.name);
  tableInfoCache = names
    .map((name) => ({ name, columns: (sqlite.prepare(`pragma table_info("${name}")`).all() as Array<{ name: string }>).map((column) => column.name) }))
    .filter((table) => table.columns.includes('tenant_id'));
  return tableInfoCache;
}

/** Every row id that belongs to the Shark gym, plus the gym's own id. */
function sharkIds(): Set<string> {
  const ids = new Set<string>([SHARK]);
  for (const table of tenantTables()) {
    if (!table.columns.includes('id')) continue;
    for (const row of sqlite.prepare(`select id from "${table.name}" where tenant_id = ?`).iterate(SHARK) as Iterable<{ id: unknown }>) {
      if (typeof row.id === 'string') ids.add(row.id);
    }
  }
  return ids;
}

const TOKEN = /[A-Za-z0-9_]+/g;

/** Shark ids (and the canary token) found anywhere in a piece of text. */
function sharkTokensIn(text: string, ids = sharkIds()): string[] {
  const found = new Set<string>();
  for (const token of text.match(TOKEN) ?? []) {
    if (ids.has(token)) found.add(token);
  }
  if (text.includes(CANARY)) found.add(CANARY);
  return [...found];
}

/**
 * Tables whose Reef rows may legitimately carry an id the Reef caller typed:
 * the audit trail records what was attempted, the outbox records events, and
 * request bookkeeping is not data. Everything else is scanned, every column.
 */
const REF_SCAN_SKIP = new Set(['audit_log', 'outbox_events', 'sessions', 'otp_challenges']);

/** `table.column → shark id` for every Reef row that names a Shark row, in any column. */
function reefRowsNamingShark(): string[] {
  const ids = sharkIds();
  const found: string[] = [];
  for (const table of tenantTables()) {
    if (REF_SCAN_SKIP.has(table.name)) continue;
    for (const row of sqlite.prepare(`select * from "${table.name}" where tenant_id = ?`).iterate(REEF) as Iterable<Record<string, unknown>>) {
      for (const [column, value] of Object.entries(row)) {
        if (typeof value !== 'string' || column === 'tenant_id') continue;
        for (const token of value.match(TOKEN) ?? []) {
          if (ids.has(token)) found.push(`${table.name}.${column} → ${token} (row ${String(row.id ?? '?')})`);
        }
      }
    }
  }
  return found;
}

/** Row count and `updated_at` total per table, for one gym. */
function fingerprint(tenant: string, skip: ReadonlySet<string> = new Set()): Record<string, string> {
  const result: Record<string, string> = {};
  for (const table of tenantTables()) {
    if (skip.has(table.name)) continue;
    const updated = table.columns.includes('updated_at') ? 'total(updated_at)' : '0';
    const row = sqlite.prepare(`select count(*) as n, ${updated} as u from "${table.name}" where tenant_id = ?`).get(tenant) as { n: number; u: number };
    result[table.name] = `${row.n}/${row.u}`;
  }
  return result;
}

function changedTables(before: Record<string, string>, after: Record<string, string>): string[] {
  return Object.keys(after).filter((name) => before[name] !== after[name]).map((name) => `${name}: ${before[name]} → ${after[name]}`);
}

/** Request bookkeeping that a refused Reef request may still touch in Reef. */
const REEF_BOOKKEEPING = new Set(['audit_log', 'outbox_events', 'sessions', 'users', 'idempotency_keys', 'metric_rollups', 'usage_meters']);

function rowById(tableName: string, rowId: string): Record<string, unknown> | undefined {
  return sqlite.prepare(`select * from "${tableName}" where id = ?`).get(rowId) as Record<string, unknown> | undefined;
}

/* ———————————————————————————————————————————————————————————————————————— */
/* Fixture rows built from the schema and the tenant-reference registry      */
/* ———————————————————————————————————————————————————————————————————————— */

const drizzleTables = new Map<string, SQLiteTable>();
for (const value of Object.values(schema)) {
  if (is(value, SQLiteTable)) drizzleTables.set(getTableConfig(value).name, value);
}

function tableNamed(name: string): SQLiteTable {
  const table = drizzleTables.get(name);
  if (!table) throw new Error(`No table ${name}`);
  return table;
}

/** Rows this file inserted directly, removed again in afterAll. */
const inserted: Array<{ table: string; id: string }> = [];

/** A live row of `tableName` in `tenant`, or a minimal new one. */
function rowOf(tableName: string, tenant: string, where?: (table: SQLiteTable) => unknown): string {
  const table = tableNamed(tableName);
  const config = getTableConfig(table);
  const column = (name: string) => (config.columns as SQLiteColumn[]).find((candidate) => candidate.name === name);
  const tenantColumn = column('tenant_id')!;
  const deleted = column('deleted_at');
  const found = db
    .select({ id: column('id')! })
    .from(table)
    .where(and(eq(tenantColumn, tenant), deleted ? isNull(deleted) : undefined, where ? (where(table) as never) : undefined))
    .limit(1)
    .get() as { id: string } | undefined;
  return found?.id ?? minimalRow(tableName, tenant);
}

/** Text columns that carry a person-readable label, so a canary is findable by text. */
const LABEL_COLUMNS = /^(name|title|body|notes?|description|subject|first_name|last_name|label|summary|message|text|reason|caption|content|preview)$/;

/**
 * The smallest valid row of `tableName` for `tenant`: parents from the
 * registry, in the same tenant (the database refuses anything else); NOT NULL
 * columns sampled by type; label columns carry the canary token.
 */
function minimalRow(tableName: string, tenant: string, overrides: Record<string, unknown> = {}, depth = 0): string {
  if (depth > 5) throw new Error(`Fixture chain too deep at ${tableName}`);
  const table = tableNamed(tableName);
  const config = getTableConfig(table);
  const parents = TENANT_REFERENCES[tableName] ?? {};
  const rowId = newId('zqx');
  const values: Record<string, unknown> = {};
  for (const column of config.columns as SQLiteColumn[]) {
    const key = Object.entries(table as unknown as Record<string, unknown>).find(([, value]) => value === column)?.[0];
    if (!key) continue;
    if (key in overrides) {
      values[key] = overrides[key];
      continue;
    }
    if (column.name === 'id') {
      values[key] = rowId;
      continue;
    }
    if (column.name === 'tenant_id') {
      values[key] = tenant;
      continue;
    }
    const parent = parents[column.name];
    if (parent) {
      const parentTable = typeof parent === 'string' ? parent : parent.includes('staff') && /staff|trainer|assignee|coach/.test(column.name) ? 'staff' : parent[0]!;
      if (column.notNull || /^(member_id|branch_id|home_branch_id)$/.test(column.name)) {
        values[key] = parentTable === tableName ? null : rowOf(parentTable, tenant);
      }
      continue;
    }
    const isText = !['SQLiteInteger', 'SQLiteReal', 'SQLiteNumeric', 'SQLiteTimestamp', 'SQLiteBoolean', 'SQLiteTextJson', 'SQLiteBlobJson'].includes(column.columnType);
    const enumValues = (column as unknown as { enumValues?: string[] }).enumValues;
    if (isText && !enumValues?.length && LABEL_COLUMNS.test(column.name)) {
      values[key] = `SAMPLE ${markerFor(tenant)} ${column.name}`;
      continue;
    }
    if (!column.notNull || column.hasDefault) continue;
    values[key] = sampleColumn(column, tenant);
  }
  db.insert(table).values(values as never).run();
  inserted.push({ table: tableName, id: rowId });
  return rowId;
}

/** Only gym A's rows carry the canary; gym B's own rows are marked differently,
 *  so a canary found in a gym B response can only have come from gym A. */
const markerFor = (tenant: string): string => (tenant === SHARK ? CANARY : 'Reefmark');

function sampleColumn(column: SQLiteColumn, tenant: string): unknown {
  const enumValues = (column as unknown as { enumValues?: string[] }).enumValues;
  if (enumValues?.length) return enumValues[0];
  switch (column.columnType) {
    case 'SQLiteInteger':
    case 'SQLiteReal':
    case 'SQLiteNumeric':
      return /_at$/.test(column.name) ? now() : 1;
    case 'SQLiteTimestamp':
      return new Date();
    case 'SQLiteBoolean':
      return false;
    case 'SQLiteTextJson':
    case 'SQLiteBlobJson':
      return column.name.endsWith('s') ? [] : {};
    default:
      if (column.name.endsWith('_on') || column.name.endsWith('date')) return '2026-12-01';
      if (column.name === 'slug') return `zqx-${newId('s').slice(-8).toLowerCase()}`;
      return `SAMPLE ${markerFor(tenant)} ${column.name} ${newId('v').slice(-6)}`;
  }
}

/* ———————————————————————————————————————————————————————————————————————— */
/* Requests                                                                  */
/* ———————————————————————————————————————————————————————————————————————— */

let sharkOwner: TestSession;
let reefOwner: TestSession;
let reefMember: TestSession;
let reefMemberId: string;
let reefMemberUserId: string;

const routes = listRoutes();

function schemaOf(method: string, path: string, target: 'json' | 'query'): ZodTypeAny | undefined {
  const route = routes.find((candidate) => candidate.method === method && candidate.path === path);
  if (!route) throw new Error(`No route ${method} ${path}`);
  return chainFor(route).map(validatorSchemaOf).find((entry) => entry?.target === target)?.schema as ZodTypeAny | undefined;
}

/** `/v1/x/:a/y/:b` filled in order with `values`. */
function fill(template: string, values: Array<string | undefined>): string {
  let index = 0;
  return template.replace(/:([A-Za-z0-9_]+)/g, () => encodeURIComponent(values[index++] ?? 'missing'));
}

/** Sets `value` at a dotted path; `[]` walks (or creates) every array element. */
function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const [head, ...rest] = path.split('.');
  if (head === undefined) return;
  if (rest[0] === '[]') {
    const tail = rest.slice(1).join('.');
    const list = Array.isArray(target[head]) && (target[head] as unknown[]).length ? (target[head] as unknown[]) : [{}];
    target[head] = list.map((element) => {
      const copy = { ...(element as Record<string, unknown>) };
      setPath(copy, tail, value);
      return copy;
    });
    return;
  }
  if (rest.length === 0) {
    target[head] = value;
    return;
  }
  const child = typeof target[head] === 'object' && target[head] !== null ? { ...(target[head] as Record<string, unknown>) } : {};
  setPath(child, rest.join('.'), value);
  target[head] = child;
}

/** Ids of the Reef gym's own rows, so that the attacked key is the only foreign thing in a body. */
const R: Record<string, string> = {};
/** Ids of the Shark gym's rows (tenant A). */
const S: Record<string, string> = {};

function reefIdFor(key: string): string | undefined {
  const name = key.replace(/Ids?$/, 'Id');
  const map: Record<string, string | undefined> = {
    memberId: R.member,
    branchId: R.branch,
    fromBranchId: R.branch,
    toBranchId: R.branch2,
    trainerId: R.staff,
    staffId: R.staff,
    ownerId: R.ownerUser,
    assigneeId: R.staff,
    assigneeStaffId: R.staff,
    reportedById: R.staff,
    coveredByStaffId: R.staff,
    sessionId: R.session,
    fromSessionId: R.session,
    classTypeId: R.classType,
    roomId: R.room,
    productId: R.plan,
    programId: R.program,
    programItemId: R.item,
    programDayId: R.day,
    exerciseId: R.exercise,
    toExerciseId: R.exercise,
    fromExerciseId: R.exercise,
    refExerciseId: R.exercise,
    linkedExerciseId: R.exercise,
    allowedSubstitutionId: R.exercise,
    assignmentId: R.assignment,
    habitId: R.habit,
    targetId: R.post,
    attachmentId: undefined,
    groupId: R.group,
    supplierId: R.supplier,
    equipmentId: R.equipment,
    ticketId: R.ticket,
    checkInId: R.checkIn,
    subjectUserId: R.memberUser,
    leadId: R.lead,
    lineId: undefined,
    subjectId: R.staff,
  };
  if (name in map) return map[name];
  return undefined;
}

/** A body the route's own validator accepts, with Reef ids, then `overrides` at dotted paths. */
function bodyFor(method: string, template: string, overrides: Record<string, unknown> = {}): Record<string, unknown> | undefined {
  const json = schemaOf(method, template, 'json');
  if (!json && Object.keys(overrides).length === 0) return method === 'GET' || method === 'DELETE' ? undefined : {};
  const body = (json ? sampleValid(json, (key) => reefIdFor(key) ?? (/(^|[a-z])Id$/.test(key) ? undefined : undefined)) : {}) as Record<string, unknown>;
  const copy = JSON.parse(JSON.stringify(body ?? {})) as Record<string, unknown>;
  for (const [path, value] of Object.entries(overrides)) setPath(copy, path, value);
  return copy;
}

function queryFor(template: string, overrides: Record<string, string> = {}): string {
  const query = schemaOf('GET', template, 'query');
  const sample = query ? (sampleValid(query, (key) => reefIdFor(key)) as Record<string, unknown>) : {};
  const entries: Array<[string, string]> = Object.entries(sample)
    .filter(([, value]) => value !== undefined && value !== null && typeof value !== 'object')
    .map(([key, value]) => [key, /^(q|search|query|term)$/.test(key) ? CANARY : String(value)]);
  for (const [key, value] of Object.entries(overrides)) {
    const existing = entries.findIndex(([name]) => name === key);
    if (existing >= 0) entries[existing] = [key, value];
    else entries.push([key, value]);
  }
  return entries.length ? `?${new URLSearchParams(entries)}` : '';
}

async function bodyText(response: Response): Promise<string> {
  return response.text();
}

/* ———————————————————————————————————————————————————————————————————————— */
/* The attack runner                                                         */
/* ———————————————————————————————————————————————————————————————————————— */

type Who = 'reefOwner' | 'reefMember';

interface Attack {
  /** What the request tries, for the test name. */
  name: string;
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Route template, exactly as registered. */
  route: string;
  /** Path parameter values, in order. */
  params?: () => Array<string | undefined>;
  /** Body overrides at dotted paths; values are resolved when the test runs. */
  body?: () => Record<string, unknown>;
  who?: Who;
  /** A Shark row that must be unchanged afterwards. */
  sharkRow?: () => [string, string | undefined];
}

const REFUSED = [403, 404, 409, 412, 422];

function sessionOf(who: Who = 'reefOwner'): TestSession {
  return who === 'reefMember' ? reefMember : reefOwner;
}

/**
 * Sends the attack as a Reef user and proves: refused (never 2xx, never 500),
 * no Shark row changed, no Reef data row created or changed, and no Reef row
 * anywhere names a Shark row afterwards.
 */
/**
 * Marks a session as just re-authenticated, so a step-up route answers on its
 * isolation rather than with STEP_UP_REQUIRED (which the runner would count as
 * a failure, never as a pass).
 */
function freshen(session: TestSession): void {
  const token = /shark_session=([^;]+)/.exec(session.cookie)?.[1];
  if (!token) throw new Error('No session token in the cookie');
  // Also counts as activity: the box this runs on is suspended at times, and a
  // 30-minute staff idle timeout must not decide an isolation test.
  db.update(schema.sessions)
    .set({ reauthenticatedAt: now(), lastActiveAt: now(), lastSeenAt: now() })
    .where(eq(schema.sessions.tokenHash, hashToken(token)))
    .run();
}

async function expectRefused(attack: Attack): Promise<void> {
  freshen(sessionOf(attack.who));
  const shark = fingerprint(SHARK);
  const reef = fingerprint(REEF, REEF_BOOKKEEPING);
  const named = attack.sharkRow?.();
  if (named) expect(named[1], `${named[0]}: the fixture has a Shark row to watch`).toBeDefined();
  const watched = named ? ([named[0], named[1]!] as const) : undefined;
  const watchedBefore = watched ? rowById(watched[0], watched[1]) : undefined;
  if (watched) expect(watchedBefore, `${watched[0]} ${watched[1]} exists before the attack`).toBeDefined();
  const params = attack.params?.() ?? [];
  const overrides = attack.body?.() ?? {};
  // An attack whose foreign id is still undefined would send no foreign id at
  // all and "pass" on a validation error. Refuse to run it.
  expect(params.some((value) => value === undefined), `${attack.name}: every path id is defined`).toBe(false);
  expect(hasUndefined(overrides), `${attack.name}: every body id is defined`).toBe(false);
  const path = fill(attack.route, params);
  const body = bodyFor(attack.method, attack.route, overrides);
  const response = await call(sessionOf(attack.who), attack.method, path, body, { 'idempotency-key': `s02-${newId('k')}` });
  const text = await bodyText(response);
  expect(REFUSED, `${attack.method} ${path} ${JSON.stringify(body)} → ${response.status} ${text.slice(0, 300)}`).toContain(response.status);
  expect(sharkTokensIn(text), 'the refusal names no Shark row').toEqual([]);
  // The database's reference guard answers with this generic 404. Reaching it
  // means the service let the foreign id through to the write: the guard held,
  // but the service must refuse first, in its own words.
  expect(text, 'refused by the service, not only by the database guard').not.toContain('That record was not found.');
  expect(changedTables(shark, fingerprint(SHARK)), 'Shark rows changed').toEqual([]);
  expect(changedTables(reef, fingerprint(REEF, REEF_BOOKKEEPING)), 'Reef rows changed').toEqual([]);
  expect(reefRowsNamingShark(), 'Reef rows naming a Shark row').toEqual([]);
  if (watched) expect(rowById(watched[0], watched[1]), 'the Shark row is unchanged').toEqual(watchedBefore);
}

function hasUndefined(value: unknown): boolean {
  if (value === undefined) return true;
  if (Array.isArray(value)) return value.some(hasUndefined);
  if (value && typeof value === 'object') return Object.values(value).some(hasUndefined);
  return false;
}

function attackName(attack: Attack): string {
  return `${attack.who === 'reefMember' ? 'Reef member' : 'Reef owner'}: ${attack.name} → refused, nothing written`;
}

/* ———————————————————————————————————————————————————————————————————————— */
/* Lists and searches                                                        */
/* ———————————————————————————————————————————————————————————————————————— */

/** Every GET route without a path parameter, by area. A new list lands in a bucket or fails the guard test. */
const AREAS: Array<[string, RegExp]> = [
  ['members', /^\/v1\/admin\/members/],
  ['leads', /^\/v1\/admin\/(leads|renewals|referrals)/],
  ['billing', /^\/v1\/(admin|member)\/billing/],
  ['attendance', /^\/v1\/admin\/(attendance|access)|^\/v1\/member\/pass/],
  ['schedule', /^\/v1\/(admin|member)\/schedule/],
  ['training', /^\/v1\/admin\/(training|coaching|trainer|pt)|^\/v1\/member\/(training|pt)/],
  ['progress', /^\/v1\/member\/(progress|habits|media|home)/],
  ['engagement', /^\/v1\/member\/engagement|^\/v1\/admin\/(community|engagement)/],
  ['messaging', /^\/v1\/admin\/(inbox|broadcasts|campaigns)|^\/v1\/member\/messages|^\/v1\/me\/notifications/],
  ['store', /^\/v1\/admin\/store/],
  ['facility', /^\/v1\/admin\/(facility|support|tasks)/],
  ['staff', /^\/v1\/admin\/staff/],
  ['reports', /^\/v1\/admin\/(reports|dashboard|search|franchise)/], // S10: franchise ownership list
  ['privacy', /^\/v1\/admin\/privacy|^\/v1\/me\/(consents|sessions|privacy|notification-preferences)/],
  ['settings', /^\/v1\/admin\/(settings|automations|integrations|security|data)|^\/v1\/me(\/branches|\/push-subscriptions)?$/],
];

const listRoutesOf = (area: string) => {
  const pattern = AREAS.find(([name]) => name === area)![1];
  return routes.filter((route) => route.method === 'GET' && paramsOf(route.path).length === 0 && pattern.test(route.path));
};

/** GETs every list of the area as Reef staff (admin) or a Reef member (member/me), and returns the leaks. */
async function listLeaks(area: string): Promise<string[]> {
  const leaks: string[] = [];
  const ids = sharkIds();
  for (const route of listRoutesOf(area)) {
    const session = route.path.startsWith('/v1/member/') ? reefMember : reefOwner;
    const path = route.path + queryFor(route.path);
    resetRateLimitsForTest();
    freshen(session);
    const response = await call(session, 'GET', path);
    // A search answers with the query it was given; a field that is exactly the
    // canary we sent is that echo. Shark's rows carry it inside a longer label.
    const text = (await response.text()).split(JSON.stringify(CANARY)).join('""');
    if (response.status >= 500) leaks.push(`${path} → ${response.status}`);
    const found = sharkTokensIn(text, ids);
    if (found.length) leaks.push(`${path} → ${response.status} carries ${found.join(', ')}`);
  }
  return leaks;
}

/* ———————————————————————————————————————————————————————————————————————— */
/* Set-up: sessions, Reef rows, Shark canaries                               */
/* ———————————————————————————————————————————————————————————————————————— */

/** Shark tables that are empty in the seed get one canary row each, so every list has something to leak. */
const CANARY_TABLES = [
  'appointments', 'commission_lines', 'shifts', 'refunds', 'progress_photos', 'reactions', 'content_reports', 'blocks',
  'challenge_invitations', 'staff_unavailability', 'legal_holds', 'privacy_requests', 'credit_packs', 'broadcasts',
  'community_bans', 'community_mutes', 'conversation_notes', 'tasks', 'webhook_endpoints', 'payment_intents',
  'payment_reconciliation_exceptions', 'automation_runs', 'media_progress', 'live_sessions',
  'trainer_availability', 'trainer_availability_exceptions', 'diet_plans', 'trainer_notes',
] as const;

beforeAll(async () => {
  sharkOwner = await signIn('owner@sharkfitness.in', 'shark', true);
  reefOwner = await signIn('owner@reefathletic.in', 'reef', true);

  // A Reef member who can sign in (the seed gives Reef members no account).
  const member = db.select().from(schema.members).where(and(eq(schema.members.tenantId, REEF), isNull(schema.members.userId))).get()!;
  reefMemberId = member.id;
  reefMemberUserId = newId('usr');
  const email = `s02-iso-${reefMemberUserId.slice(-6)}@reefathletic.in`;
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

  // Tenant B's own rows: an attack body names Reef ids everywhere except the key under attack.
  const at = now();
  R.branch = REEF_BRANCH;
  R.member = reefMemberId;
  R.memberUser = reefMemberUserId;
  R.staff = rowOf('staff', REEF);
  R.ownerUser = db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.tenantId, REEF), eq(schema.users.role, 'owner'))).get()!.id;
  R.branch2 = minimalRow('branches', REEF, { name: 'SAMPLE Reef second branch', slug: `zqx-reef-${newId('b').slice(-6).toLowerCase()}`, timezone: 'Asia/Kolkata', state: 'active' });
  R.classType = minimalRow('class_types', REEF);
  R.room = minimalRow('rooms', REEF, { branchId: REEF_BRANCH, capacity: 20 });
  R.session = minimalRow('class_sessions', REEF, {
    branchId: REEF_BRANCH, classTypeId: R.classType, startsAt: at + 3 * 86_400_000, endsAt: at + 3 * 86_400_000 + 3_600_000,
    capacity: 10, booked: 0, state: 'scheduled', cancelDeadlineAt: at + 2 * 86_400_000, creditsRequired: 0, waitlistEnabled: true,
  });
  R.series = minimalRow('class_series', REEF, { branchId: REEF_BRANCH, classTypeId: R.classType });
  R.plan = minimalRow('products', REEF, { kind: 'membership', status: 'active', priceMinor: 100_000 });
  R.program = minimalRow('programs', REEF, { state: 'draft' });
  R.day = minimalRow('program_days', REEF, { programId: R.program });
  R.exercise = minimalRow('exercises', REEF);
  R.item = minimalRow('program_items', REEF, { programDayId: R.day, exerciseId: R.exercise, allowedSubstitutionIds: [] });
  R.assignment = minimalRow('assignments', REEF, { memberId: reefMemberId, programId: R.program, trainerId: R.staff, state: 'active' });
  R.habit = minimalRow('habits', REEF, { memberId: reefMemberId });
  R.post = minimalRow('posts', REEF, { branchId: REEF_BRANCH, memberId: reefMemberId });
  R.challenge = minimalRow('challenges', REEF, { branchId: REEF_BRANCH });
  R.conversation = minimalRow('conversations', REEF, { memberId: reefMemberId, branchId: REEF_BRANCH, staffId: R.staff });
  R.ticket = minimalRow('tickets', REEF, { branchId: REEF_BRANCH, memberId: reefMemberId });
  R.checkIn = minimalRow('check_ins', REEF, { branchId: REEF_BRANCH, memberId: reefMemberId });
  R.lead = minimalRow('leads', REEF, { branchId: REEF_BRANCH });
  R.supplier = minimalRow('suppliers', REEF);
  R.group = minimalRow('retail_product_groups', REEF, { supplierId: R.supplier });
  R.retail = minimalRow('retail_products', REEF);
  R.order = minimalRow('pos_orders', REEF, { branchId: REEF_BRANCH, memberId: null });
  R.orderLine = minimalRow('pos_order_lines', REEF, { orderId: R.order, productId: R.retail });
  R.transfer = minimalRow('stock_transfers', REEF, { fromBranchId: REEF_BRANCH, toBranchId: R.branch2 });
  R.transferLine = minimalRow('stock_transfer_lines', REEF, { transferId: R.transfer, productId: R.retail });
  R.equipment = minimalRow('equipment', REEF, { branchId: REEF_BRANCH });
  R.workOrder = minimalRow('work_orders', REEF, { branchId: REEF_BRANCH, equipmentId: R.equipment });
  R.task = minimalRow('tasks', REEF, { branchId: REEF_BRANCH });
  R.facilityTask = minimalRow('facility_tasks', REEF, { branchId: REEF_BRANCH });
  R.shift = minimalRow('shifts', REEF, { branchId: REEF_BRANCH, staffId: R.staff });
  R.automation = minimalRow('automations', REEF, { branchIds: [] });
  R.commissionLine = minimalRow('commission_lines', REEF, { staffId: R.staff, branchId: REEF_BRANCH });

  // Tenant A's rows: seeded where the seed has them, canaries where it does not.
  S.branch = 'br_kor';
  S.member = db.select({ id: schema.members.id }).from(schema.members).innerJoin(schema.users, eq(schema.users.id, schema.members.userId)).where(eq(schema.users.email, 'aman@sharkfitness.in')).get()!.id;
  S.memberUser = db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, 'aman@sharkfitness.in')).get()!.id;
  S.ownerUser = db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.tenantId, SHARK), eq(schema.users.email, 'owner@sharkfitness.in'))).get()!.id;
  S.staff = rowOf('staff', SHARK);
  for (const [key, table] of [
    ['session', 'class_sessions'], ['series', 'class_series'], ['classType', 'class_types'], ['room', 'rooms'], ['plan', 'products'],
    ['program', 'programs'], ['day', 'program_days'], ['item', 'program_items'], ['assignment', 'assignments'], ['habit', 'habits'],
    ['post', 'posts'], ['comment', 'comments'], ['challenge', 'challenges'], ['conversation', 'conversations'], ['ticket', 'tickets'],
    ['checkIn', 'check_ins'], ['lead', 'leads'], ['supplier', 'suppliers'], ['group', 'retail_product_groups'], ['retail', 'retail_products'],
    ['order', 'pos_orders'], ['orderLine', 'pos_order_lines'], ['transfer', 'stock_transfers'], ['transferLine', 'stock_transfer_lines'],
    ['equipment', 'equipment'], ['workOrder', 'work_orders'], ['facilityTask', 'facility_tasks'], ['invoice', 'invoices'], ['payment', 'payments'],
    ['membership', 'memberships'], ['automation', 'automations'], ['intervention', 'interventions'], ['mediaAsset', 'media_assets'],
    ['weeklyCheckIn', 'weekly_check_ins'], ['goal', 'goals'],
  ] as const) {
    S[key] = rowOf(table, SHARK);
  }
  S.exercise = minimalRow('exercises', SHARK, { name: `SAMPLE ${CANARY} Press`, slug: 'zqx-canary-press' });
  for (const table of CANARY_TABLES) S[table] = minimalRow(table, SHARK);
  S.attachment = minimalRow('message_attachments', SHARK, { conversationId: S.conversation });
  S.photo = S.progress_photos!;
  S.task = S.tasks!;
  S.shift = S.shifts!;
  S.commissionLine = S.commission_lines!;
  S.privacyRequest = S.privacy_requests!;
  S.hold = S.legal_holds!;
  S.endpoint = S.webhook_endpoints!;
  S.broadcast = S.broadcasts!;
  S.creditPack = S.credit_packs!;
  S.unavailability = S.staff_unavailability!;
  // A Shark member and lead whose names carry the canary, made through the API like the desk would.
  const quick = await call(sharkOwner, 'POST', '/v1/admin/members/quick-add', { name: `SAMPLE ${CANARY} Member`, phone: '+91 98450 11223', email: 'zqxcanary@sample.invalid', branchId: S.branch });
  expect(quick.status, await quick.clone().text()).toBe(201);
  S.canaryMember = ((await quick.json()) as { member?: { id: string }; id?: string; memberId?: string }).member?.id ?? '';
  if (!S.canaryMember) S.canaryMember = db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.emailNormalized, 'zqxcanary@sample.invalid')).get()!.id;
});

afterAll(() => {
  db.update(schema.members).set({ userId: null }).where(eq(schema.members.userId, reefMemberUserId)).run();
  db.delete(schema.sessions).where(eq(schema.sessions.userId, reefMemberUserId)).run();
  for (const row of inserted.reverse()) {
    try {
      sqlite.prepare(`delete from "${row.table}" where id = ?`).run(row.id);
    } catch {
      // An append-only table keeps its row; it belongs to no other test.
    }
  }
});

/* ———————————————————————————————————————————————————————————————————————— */
/* The suite                                                                 */
/* ———————————————————————————————————————————————————————————————————————— */

describe('S02 tenant isolation over HTTP: the test machinery', () => {
  it('assigns every parameter-less GET list to an area (a new list must join a bucket)', () => {
    const lists = routes.filter((route) => route.method === 'GET' && paramsOf(route.path).length === 0 && /^\/v1\/(admin|member|me)/.test(route.path));
    const unassigned = lists.filter((route) => !AREAS.some(([, pattern]) => pattern.test(route.path))).map((route) => route.path);
    expect(unassigned).toEqual([]);
  });

  it('starts from a clean database: no Reef row names a Shark row', () => {
    expect(reefRowsNamingShark()).toEqual([]);
  });

  it('can see a canary from its own gym (so "Reef does not see it" means something)', async () => {
    const response = await call(sharkOwner, 'GET', `/v1/admin/members?q=${CANARY}`);
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).toContain(CANARY);
  });
});

/* ———————————————————————————————————————————————————————————————————————— */
/* Per-area attacks                                                          */
/* ———————————————————————————————————————————————————————————————————————— */

const DAY = 86_400_000;
const isoIn = (days: number, hour = 9) => {
  const at = new Date(now() + days * DAY);
  at.setUTCHours(hour, 0, 0, 0);
  return at.toISOString();
};
const dateIn = (days: number) => isoIn(days).slice(0, 10);

function runAttacks(attacks: Attack[]): void {
  for (const attack of attacks) {
    it(attackName(attack), async () => {
      await expectRefused(attack);
    });
  }
}

describe('members: list, search, detail, export, notes, bulk ops, quick add', () => {
  it('lists and searches show no Shark row or canary to Reef', async () => {
    expect(await listLeaks('members')).toEqual([]);
  });

  it('the quick-add duplicate check does not see a Shark member with the same phone or email', async () => {
    const response = await call(reefOwner, 'GET', `/v1/admin/members/quick-add/check?phone=${encodeURIComponent('+91 98450 11223')}&email=zqxcanary%40sample.invalid`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ duplicate: null });
  });

  it('a CSV export of Reef members carries no Shark member', async () => {
    const response = await call(reefOwner, 'POST', '/v1/admin/members/bulk/export', { memberIds: [R.member] });
    const text = await response.text();
    expect(response.status, text.slice(0, 200)).toBeLessThan(300);
    expect(sharkTokensIn(text)).toEqual([]);
  });

  it('a CSV export naming a Shark member is refused and carries nothing of it', async () => {
    const response = await call(reefOwner, 'POST', '/v1/admin/members/bulk/export', { memberIds: [S.canaryMember] });
    const text = await response.text();
    expect(REFUSED, text.slice(0, 200)).toContain(response.status);
    expect(sharkTokensIn(text)).toEqual([]);
  });

  it('reading a Shark member by id is 404 to Reef staff', async () => {
    const response = await call(reefOwner, 'GET', `/v1/admin/members/${S.canaryMember}`);
    expect(response.status).toBe(404);
    expect(sharkTokensIn(await response.text())).toEqual([]);
  });

  runAttacks([
    { name: 'quick add at a Shark branch', method: 'POST', route: '/v1/admin/members/quick-add', body: () => ({ name: 'SAMPLE Reef Walkin', phone: '+91 98450 22001', branchId: S.branch }) },
    { name: 'quick add selling a Shark plan', method: 'POST', route: '/v1/admin/members/quick-add', body: () => ({ name: 'SAMPLE Reef Walkin', phone: '+91 98450 22002', branchId: R.branch, productId: S.plan }) },
    { name: 'bulk tag a Shark member', method: 'POST', route: '/v1/admin/members/bulk/tag', body: () => ({ memberIds: [S.member], tag: 'zqx' }), sharkRow: () => ['members', S.member] },
    { name: 'bulk assign a Shark trainer to a Reef member', method: 'POST', route: '/v1/admin/members/bulk/trainer', body: () => ({ memberIds: [R.member], trainerId: S.staff }) },
    { name: 'bulk assign a trainer to a Shark member', method: 'POST', route: '/v1/admin/members/bulk/trainer', body: () => ({ memberIds: [S.member], trainerId: R.staff }), sharkRow: () => ['members', S.member] },
    { name: 'bulk message a Shark member', method: 'POST', route: '/v1/admin/members/bulk/message', body: () => ({ memberIds: [S.member], body: 'SAMPLE hello' }) },
    { name: 'import members into a Shark branch', method: 'POST', route: '/v1/admin/members/imports/commit', body: () => ({ branchId: S.branch, csv: 'name,phone\nSAMPLE Import,+919845033001', previewToken: 'x'.repeat(20), confirmed: true }) },
    { name: 'edit a Shark member profile', method: 'PATCH', route: '/v1/admin/members/:memberId/profile', params: () => [S.member], body: () => ({ firstName: 'Hijacked', version: 1 }), sharkRow: () => ['members', S.member] },
    { name: 'write notes onto a Shark member', method: 'PATCH', route: '/v1/admin/members/:memberId/notes', params: () => [S.member], body: () => ({ staffNotes: 'SAMPLE hijack', version: 1 }), sharkRow: () => ['members', S.member] },
    { name: 'freeze a Shark member', method: 'POST', route: '/v1/admin/members/:memberId/freeze', params: () => [S.member], body: () => ({ days: 7, reason: 'SAMPLE hijack' }), sharkRow: () => ['memberships', S.membership] },
    { name: 'cancel a Shark member', method: 'POST', route: '/v1/admin/members/:memberId/cancel', params: () => [S.member], body: () => ({ reason: 'SAMPLE hijack', immediate: true }), sharkRow: () => ['members', S.member] },
  ]);
});

describe('leads / CRM', () => {
  it('lists and searches show no Shark row or canary to Reef', async () => {
    expect(await listLeaks('leads')).toEqual([]);
  });

  runAttacks([
    { name: 'create a lead at a Shark branch', method: 'POST', route: '/v1/admin/leads', body: () => ({ name: 'SAMPLE Reef Lead', source: 'walk_in', branchId: S.branch }) },
    { name: 'create a lead owned by Shark staff', method: 'POST', route: '/v1/admin/leads', body: () => ({ name: 'SAMPLE Reef Lead', source: 'walk_in', branchId: R.branch, ownerId: S.ownerUser }) },
    { name: 'hand a Reef lead to a Shark owner', method: 'PATCH', route: '/v1/admin/leads/:leadId', params: () => [R.lead], body: () => ({ ownerId: S.ownerUser }) },
    { name: 'book a Reef lead into a Shark trial class', method: 'POST', route: '/v1/admin/leads/:leadId/trial/confirm', params: () => [R.lead], body: () => ({ sessionId: S.session }) },
    { name: 'move a Shark lead to a new stage', method: 'POST', route: '/v1/admin/leads/:leadId/stage', params: () => [S.lead], body: () => ({ to: 'lost', reason: 'SAMPLE hijack' }), sharkRow: () => ['leads', S.lead] },
    { name: 'log an activity on a Shark lead', method: 'POST', route: '/v1/admin/leads/:leadId/activities', params: () => [S.lead], body: () => ({ kind: 'note', body: 'SAMPLE hijack' }), sharkRow: () => ['leads', S.lead] },
    { name: 'convert a Shark lead', method: 'POST', route: '/v1/admin/leads/:leadId/convert', params: () => [S.lead], sharkRow: () => ['leads', S.lead] },
    // S06: linking, the follow-up pool, the renewal desk and referral codes.
    { name: 'link a Reef lead to a Shark member', method: 'POST', route: '/v1/admin/leads/:leadId/link-member', params: () => [R.lead], body: () => ({ memberId: S.member }) },
    { name: 'claim a Shark lead', method: 'POST', route: '/v1/admin/leads/:leadId/claim', params: () => [S.lead], sharkRow: () => ['leads', S.lead] },
    { name: 'give a Reef lead to Shark staff', method: 'POST', route: '/v1/admin/leads/:leadId/assign', params: () => [R.lead], body: () => ({ ownerId: S.ownerUser }) },
    { name: 'log a renewal call with a Shark member', method: 'POST', route: '/v1/admin/renewals/:memberId/contacts', params: () => [S.member], body: () => ({ outcome: 'reached' }), sharkRow: () => ['members', S.member] },
    { name: 'open a win-back lead for a Shark member', method: 'POST', route: '/v1/admin/renewals/:memberId/win-back', params: () => [S.member], sharkRow: () => ['members', S.member] },
    { name: 'make a referral code for a Shark member', method: 'POST', route: '/v1/admin/members/:memberId/referral-code', params: () => [S.member], sharkRow: () => ['members', S.member] },
  ]);
});

describe('billing: plans, memberships, invoices, payments, refunds, credit packs, dunning', () => {
  it('lists show no Shark row or canary to Reef staff or a Reef member', async () => {
    expect(await listLeaks('billing')).toEqual([]);
  });

  runAttacks([
    { name: 'sell a Shark plan to a Reef member', method: 'POST', route: '/v1/admin/billing/members/:memberId/assign-plan', params: () => [R.member], body: () => ({ productId: S.plan }) },
    { name: 'sell a Shark credit pack to a Reef member', method: 'POST', route: '/v1/admin/billing/members/:memberId/credit-packs', params: () => [R.member], body: () => ({ productId: S.plan }) },
    { name: 'book PT for a Reef member with a Shark trainer', method: 'POST', route: '/v1/admin/billing/members/:memberId/pt-sessions', params: () => [R.member], body: () => ({ trainerId: S.staff }) },
    { name: 'sell a plan to a Shark member', method: 'POST', route: '/v1/admin/billing/members/:memberId/assign-plan', params: () => [S.member], body: () => ({ productId: R.plan }), sharkRow: () => ['members', S.member] },
    { name: 'record a payment on a Shark invoice', method: 'POST', route: '/v1/admin/billing/invoices/:invoiceId/payments', params: () => [S.invoice], body: () => ({ method: 'cash', amountMinor: 100, idempotencyKey: `s02-${newId('k')}` }), sharkRow: () => ['invoices', S.invoice] },
    { name: 'void a Shark invoice', method: 'POST', route: '/v1/admin/billing/invoices/:invoiceId/void', params: () => [S.invoice], body: () => ({ reason: 'SAMPLE hijack' }), sharkRow: () => ['invoices', S.invoice] },
    { name: 'refund a Shark payment', method: 'POST', route: '/v1/admin/billing/payments/:paymentId/refund', params: () => [S.payment], body: () => ({ amountMinor: 100, reason: 'SAMPLE hijack' }), sharkRow: () => ['payments', S.payment] },
    { name: 'refund a Shark credit pack', method: 'POST', route: '/v1/admin/billing/credit-packs/:packId/refund', params: () => [S.creditPack], body: () => ({ reason: 'SAMPLE hijack' }), sharkRow: () => ['credit_packs', S.creditPack] },
    { name: 'retire a Shark plan', method: 'POST', route: '/v1/admin/billing/products/:productId/retire', params: () => [S.plan], sharkRow: () => ['products', S.plan] },
    { name: 'buy a Shark credit pack as a Reef member', method: 'POST', route: '/v1/member/billing/credit-packs', who: 'reefMember', body: () => ({ productId: S.plan }) },
    { name: 'check out a Shark plan as a Reef member', method: 'POST', route: '/v1/member/billing/plans/:productId/checkout', who: 'reefMember', params: () => [S.plan] },
    { name: 'pay a Shark invoice as a Reef member', method: 'POST', route: '/v1/member/billing/invoices/:invoiceId/checkout', who: 'reefMember', params: () => [S.invoice], sharkRow: () => ['invoices', S.invoice] },
  ]);
});

describe('attendance / check-in', () => {
  it('lists, occupancy and search show no Shark row or canary to Reef', async () => {
    expect(await listLeaks('attendance')).toEqual([]);
  });

  runAttacks([
    { name: 'check a Shark member in at Reef', method: 'POST', route: '/v1/admin/attendance/check-in', body: () => ({ memberId: S.member, branchId: R.branch }) },
    { name: 'check a Reef member in at a Shark branch', method: 'POST', route: '/v1/admin/attendance/check-in', body: () => ({ memberId: R.member, branchId: S.branch }) },
    { name: 'check out a Shark visit', method: 'POST', route: '/v1/admin/attendance/check-out', body: () => ({ checkInId: S.checkIn }), sharkRow: () => ['check_ins', S.checkIn] },
    { name: 'override a Shark denial', method: 'POST', route: '/v1/admin/attendance/override', body: () => ({ checkInId: S.checkIn, reason: 'SAMPLE hijack' }), sharkRow: () => ['check_ins', S.checkIn] },
    { name: 'close every visit at a Shark branch', method: 'POST', route: '/v1/admin/attendance/close-all', body: () => ({ branchId: S.branch, reason: 'SAMPLE hijack' }) },
  ]);

  it('a desk scan of a genuine Shark pass at Reef is denied as another gym’s, and records a visit in neither gym', async () => {
    const pass = issuePassBatch(SHARK, S.member!, Math.floor(Date.now() / 1000), 1)[0]!.token;
    const shark = fingerprint(SHARK);
    const before = (sqlite.prepare('select count(*) as n from check_ins where tenant_id = ?').get(REEF) as { n: number }).n;
    const response = await call(reefOwner, 'POST', '/v1/admin/attendance/scan', { token: pass, branchId: R.branch }, { 'idempotency-key': `s02-${newId('k')}` });
    const text = await response.text();
    expect(response.status, text).toBe(200);
    const body = JSON.parse(text) as { granted: boolean; decision: string; memberId: string | null; memberName: string | null };
    expect(body.granted).toBe(false);
    expect(body.decision).toBe('denied_wrong_tenant');
    expect(body.memberId).toBeNull();
    expect(sharkTokensIn(text)).toEqual([]);
    expect(changedTables(shark, fingerprint(SHARK))).toEqual([]);
    expect((sqlite.prepare('select count(*) as n from check_ins where tenant_id = ?').get(REEF) as { n: number }).n).toBe(before);
  });

  it('a door reader configured for Reef refuses a Shark pass, writes nothing in Shark, and says nothing about the member', async () => {
    const readers = runtimeConfig.readerKeys as Record<string, { key: string; tenantSlug: string; branchSlugs: string[] }>;
    readers['s02-reef-door'] = { key: 's02-reef-door-key-0123456789', tenantSlug: 'reef', branchSlugs: ['*'] };
    try {
      const pass = issuePassBatch(SHARK, S.member!, Math.floor(Date.now() / 1000), 1)[0]!.token;
      const shark = fingerprint(SHARK);
      for (const branchId of [S.branch, R.branch, 'brn_does_not_exist']) {
        const response = await app.request('/v1/door/scan', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-reader-id': 's02-reef-door', 'x-reader-key': 's02-reef-door-key-0123456789' },
          body: JSON.stringify({ token: pass, branchId }),
        });
        const text = await response.text();
        // One answer whatever the branch: a Reef door learns nothing about Shark's branches or members.
        expect(response.status, `${branchId}: ${text}`).toBe(200);
        const body = JSON.parse(text) as { granted: boolean; memberId: string | null; memberName: string | null; branchName: string | null };
        expect(body.granted).toBe(false);
        expect(body.memberId).toBeNull();
        expect(body.memberName).toBeNull();
        expect(sharkTokensIn(text)).toEqual([]);
      }
      expect(changedTables(shark, fingerprint(SHARK))).toEqual([]);
    } finally {
      delete readers['s02-reef-door'];
    }
  });
});

describe('schedule: classes, bookings, waitlist, series', () => {
  it('lists show no Shark row or canary to Reef staff or a Reef member', async () => {
    expect(await listLeaks('schedule')).toEqual([]);
  });

  const newSession = (overrides: () => Record<string, unknown>) => () => ({ branchId: R.branch, classTypeId: R.classType, startsAt: isoIn(5), durationMin: 45, capacity: 10, ...overrides() });
  const newSeries = (overrides: () => Record<string, unknown>) => () => ({ branchId: R.branch, classTypeId: R.classType, weekdays: [1], startDate: dateIn(7), startTime: '07:00', capacity: 10, occurrenceCount: 2, ...overrides() });
  runAttacks([
    { name: 'schedule a class at a Shark branch', method: 'POST', route: '/v1/admin/schedule/session', body: newSession(() => ({ branchId: S.branch })) },
    { name: 'schedule a class of a Shark class type', method: 'POST', route: '/v1/admin/schedule/session', body: newSession(() => ({ classTypeId: S.classType })) },
    { name: 'schedule a class in a Shark room', method: 'POST', route: '/v1/admin/schedule/session', body: newSession(() => ({ roomId: S.room })) },
    { name: 'schedule a class with a Shark trainer', method: 'POST', route: '/v1/admin/schedule/session', body: newSession(() => ({ trainerId: S.staff })) },
    { name: 'move a Reef class into a Shark room', method: 'PATCH', route: '/v1/admin/schedule/session/:id', params: () => [R.session], body: () => ({ roomId: S.room, version: 1 }) },
    { name: 'give a Reef class a Shark trainer', method: 'PATCH', route: '/v1/admin/schedule/session/:id', params: () => [R.session], body: () => ({ trainerId: S.staff, version: 1 }) },
    { name: 'substitute a Shark trainer onto a Reef class', method: 'POST', route: '/v1/admin/schedule/session/:id/substitute', params: () => [R.session], body: () => ({ trainerId: S.staff }) },
    { name: 'create a series at a Shark branch', method: 'POST', route: '/v1/admin/schedule/series', body: newSeries(() => ({ branchId: S.branch })) },
    { name: 'create a series of a Shark class type', method: 'POST', route: '/v1/admin/schedule/series', body: newSeries(() => ({ classTypeId: S.classType })) },
    { name: 'create a series in a Shark room', method: 'POST', route: '/v1/admin/schedule/series', body: newSeries(() => ({ roomId: S.room })) },
    { name: 'create a series with a Shark trainer', method: 'POST', route: '/v1/admin/schedule/series', body: newSeries(() => ({ trainerId: S.staff })) },
    { name: 'edit a Reef series from a Shark session', method: 'PATCH', route: '/v1/admin/schedule/series/:id', params: () => [R.series], body: () => ({ capacity: 12, scope: 'following', fromSessionId: S.session }) },
    { name: 'cancel a Reef series from a Shark session', method: 'POST', route: '/v1/admin/schedule/series/:id/cancel', params: () => [R.series], body: () => ({ reason: 'SAMPLE', scope: 'following', fromSessionId: S.session }) },
    { name: 'book a Shark member into a Reef class', method: 'POST', route: '/v1/admin/schedule/session/:id/book', params: () => [R.session], body: () => ({ memberId: S.member, idempotencyKey: `s02-${newId('k')}` }) },
    { name: 'override-book a Shark member into a Reef class', method: 'POST', route: '/v1/admin/schedule/session/:id/book-override', params: () => [R.session], body: () => ({ memberId: S.member, idempotencyKey: `s02-${newId('k')}`, reason: 'SAMPLE' }) },
    { name: 'book a Reef member into a Shark class', method: 'POST', route: '/v1/admin/schedule/session/:id/book', params: () => [S.session], body: () => ({ memberId: R.member, idempotencyKey: `s02-${newId('k')}` }), sharkRow: () => ['class_sessions', S.session] },
    { name: 'cancel a Shark class', method: 'POST', route: '/v1/admin/schedule/session/:id/cancel', params: () => [S.session], body: () => ({ reason: 'SAMPLE hijack' }), sharkRow: () => ['class_sessions', S.session] },
    { name: 'book a Shark class as a Reef member', method: 'POST', route: '/v1/member/schedule/book', who: 'reefMember', body: () => ({ sessionId: S.session, idempotencyKey: `s02-${newId('k')}` }), sharkRow: () => ['class_sessions', S.session] },
    { name: 'join a Shark waitlist as a Reef member', method: 'POST', route: '/v1/member/schedule/waitlist', who: 'reefMember', body: () => ({ sessionId: S.session }), sharkRow: () => ['class_sessions', S.session] },
  ]);
});

describe('training: programs, assignments, exercises', () => {
  it('lists show no Shark row or canary to Reef staff or a Reef member', async () => {
    expect(await listLeaks('training')).toEqual([]);
  });

  it('a custom exercise slug used by Shark is free for Reef: no existence oracle, no squatting', async () => {
    const response = await call(reefOwner, 'POST', '/v1/admin/training/exercises', {
      slug: 'zqx-canary-press', name: 'SAMPLE Reef Press', equipment: 'barbell', primaryMuscles: ['chest'],
    });
    const text = await response.text();
    expect(response.status, text).toBe(201);
    expect(sharkTokensIn(text)).toEqual([]);
    const reefRow = db.select().from(schema.exercises).where(and(eq(schema.exercises.tenantId, REEF), eq(schema.exercises.slug, 'zqx-canary-press'))).get();
    expect(reefRow).toBeDefined();
    inserted.push({ table: 'exercises', id: reefRow!.id });
    // Shark's own exercise is untouched and still answers its slug.
    expect(rowById('exercises', S.exercise!)?.name).toBe(`SAMPLE ${CANARY} Press`);
  });

  const item = (overrides: () => Record<string, unknown>) => () => ({
    exerciseId: R.exercise, sets: [{ setIndex: 1, targetWeightKg: 20, repLow: 8, repHigh: 10, targetRpe: 7, restSec: 90, isWarmup: false }], targetLabel: 'SAMPLE', ...overrides(),
  });
  runAttacks([
    { name: 'put a Shark custom exercise in a Reef program day', method: 'POST', route: '/v1/admin/training/days/:dayId/items', params: () => [R.day], body: item(() => ({ exerciseId: S.exercise })) },
    { name: 'allow a Shark custom exercise as a substitution in a Reef program', method: 'POST', route: '/v1/admin/training/days/:dayId/items', params: () => [R.day], body: item(() => ({ allowedSubstitutionIds: [S.exercise] })) },
    { name: 'swap a Reef program item to a Shark exercise', method: 'PATCH', route: '/v1/admin/training/items/:itemId', params: () => [R.item], body: () => ({ exerciseId: S.exercise }) },
    { name: 'allow a Shark exercise as a substitution on a Reef program item', method: 'PATCH', route: '/v1/admin/training/items/:itemId', params: () => [R.item], body: () => ({ allowedSubstitutionIds: [S.exercise] }) },
    { name: 'assign a Shark trainer to a Reef member', method: 'POST', route: '/v1/admin/training/assign-trainer', body: () => ({ memberId: R.member, trainerId: S.staff }) },
    { name: 'assign a trainer to a Shark member', method: 'POST', route: '/v1/admin/training/assign-trainer', body: () => ({ memberId: S.member, trainerId: R.staff }), sharkRow: () => ['members', S.member] },
    { name: 'assign a Shark program to a Reef member', method: 'POST', route: '/v1/admin/training/assign-program', body: () => ({ memberId: R.member, programId: S.program, startsOn: dateIn(1) }) },
    { name: 'assign a Reef program to a Shark member', method: 'POST', route: '/v1/admin/training/assign-program', body: () => ({ memberId: S.member, programId: R.program, startsOn: dateIn(1) }) },
    { name: 'assign a Reef program with a Shark trainer', method: 'POST', route: '/v1/admin/training/assign-program', body: () => ({ memberId: R.member, programId: R.program, startsOn: dateIn(1), trainerId: S.staff }) },
    { name: 'edit a Shark custom exercise', method: 'PATCH', route: '/v1/admin/training/exercises/:exerciseId', params: () => [S.exercise], body: () => ({ name: 'Hijacked' }), sharkRow: () => ['exercises', S.exercise] },
    { name: 'archive a Shark program', method: 'POST', route: '/v1/admin/training/programs/:programId/archive', params: () => [S.program], sharkRow: () => ['programs', S.program] },
    { name: 'delete a Shark program item', method: 'DELETE', route: '/v1/admin/training/items/:itemId', params: () => [S.item], sharkRow: () => ['program_items', S.item] },
    { name: 'substitute onto a Shark program item as a Reef member', method: 'POST', route: '/v1/member/training/substitute', who: 'reefMember', body: () => ({ programItemId: S.item, toExerciseId: R.exercise, reason: 'SAMPLE' }), sharkRow: () => ['program_items', S.item] },
    { name: 'substitute to a Shark exercise as a Reef member', method: 'POST', route: '/v1/member/training/substitute', who: 'reefMember', body: () => ({ programItemId: R.item, toExerciseId: S.exercise, reason: 'SAMPLE' }) },
    ...(['assignmentId', 'programDayId', 'branchId', 'sets.[].exerciseId'] as const).map((key): Attack => ({
      name: `log a workout naming a Shark ${key} as a Reef member`,
      method: 'POST',
      route: '/v1/member/training/workouts',
      who: 'reefMember',
      body: () => {
        const shark: Record<string, string> = { assignmentId: S.assignment!, programDayId: S.day!, branchId: S.branch!, 'sets.[].exerciseId': S.exercise! };
        return {
          clientId: `s02-${newId('w')}`, assignmentId: R.assignment, programDayId: R.day, branchId: R.branch, title: 'SAMPLE', startedAt: isoIn(-1), finishedAt: isoIn(-1, 10), state: 'completed',
          sets: [{ clientId: `s02-${newId('s')}`, exerciseId: R.exercise, orderIndex: 0, setIndex: 1, weightKg: 20, reps: 8, rpe: 7, doneAt: isoIn(-1) }],
          substitutions: [],
          [key]: shark[key],
        };
      },
    })),
  ]);
});

describe('member progress, habits, photos, media', () => {
  it('a Reef member’s progress, habits, photos and media show no Shark row or canary', async () => {
    expect(await listLeaks('progress')).toEqual([]);
  });

  runAttacks([
    { name: 'set a goal on a Shark custom exercise', method: 'POST', route: '/v1/member/progress/goals', who: 'reefMember', body: () => ({ kind: 'lift', title: 'SAMPLE', baseline: 20, target: 40, unit: 'kg', targetDate: dateIn(60), refExerciseId: S.exercise }) },
    { name: 'log a Shark member’s habit', method: 'POST', route: '/v1/member/habits/log', who: 'reefMember', body: () => ({ habitId: S.habit, onDate: dateIn(0), value: 1, clientId: `s02-${newId('h')}` }), sharkRow: () => ['habits', S.habit] },
    { name: 'make a Shark progress photo public', method: 'PATCH', route: '/v1/member/progress/photos/:id', who: 'reefMember', params: () => [S.photo], body: () => ({ visibility: 'coach' }), sharkRow: () => ['progress_photos', S.photo] },
    { name: 'delete a Shark progress photo', method: 'DELETE', route: '/v1/member/progress/photos/:id', who: 'reefMember', params: () => [S.photo], sharkRow: () => ['progress_photos', S.photo] },
    { name: 'edit a Shark member’s goal', method: 'PATCH', route: '/v1/member/progress/goals/:id', who: 'reefMember', params: () => [S.goal], body: () => ({ title: 'Hijacked' }), sharkRow: () => ['goals', S.goal] },
    { name: 'record progress on a Shark media asset', method: 'POST', route: '/v1/member/media/:assetId/progress', who: 'reefMember', params: () => [S.mediaAsset], body: () => ({ positionSec: 10 }) },
    { name: 'assign a habit to a Shark member (coach)', method: 'POST', route: '/v1/admin/coaching/members/:memberId/habits', params: () => [S.member], body: () => ({ templateKey: 'water' }) },
    { name: 'reply to a Shark weekly check-in (coach)', method: 'POST', route: '/v1/admin/coaching/check-ins/:checkInId/reply', params: () => [S.weeklyCheckIn], body: () => ({ reply: 'SAMPLE hijack' }), sharkRow: () => ['weekly_check_ins', S.weeklyCheckIn] },
  ]);
});

describe('engagement / community: posts, comments, challenges, leaderboards', () => {
  it('feeds, leaderboards and moderation queues show no Shark row or canary to Reef', async () => {
    expect(await listLeaks('engagement')).toEqual([]);
  });

  runAttacks([
    { name: 'report a Shark post', method: 'POST', route: '/v1/member/engagement/report', who: 'reefMember', body: () => ({ targetType: 'post', targetId: S.post, reason: 'harassment' }) },
    { name: 'comment on a Shark post', method: 'POST', route: '/v1/member/engagement/feed/:id/comment', who: 'reefMember', params: () => [S.post], body: () => ({ body: 'SAMPLE hijack' }), sharkRow: () => ['posts', S.post] },
    { name: 'give kudos on a Shark post', method: 'POST', route: '/v1/member/engagement/feed/:id/kudos', who: 'reefMember', params: () => [S.post], sharkRow: () => ['posts', S.post] },
    { name: 'join a Shark challenge', method: 'POST', route: '/v1/member/engagement/challenge/:id/join', who: 'reefMember', params: () => [S.challenge], sharkRow: () => ['challenges', S.challenge] },
    { name: 'block a Shark member', method: 'POST', route: '/v1/member/engagement/block/:memberId', who: 'reefMember', params: () => [S.member] },
    { name: 'mute a Shark member', method: 'POST', route: '/v1/member/engagement/mute/:memberId', who: 'reefMember', params: () => [S.member] },
    { name: 'delete a Shark comment', method: 'DELETE', route: '/v1/member/engagement/feed/:id/comments/:commentId', who: 'reefMember', params: () => [S.post, S.comment], sharkRow: () => ['comments', S.comment] },
    { name: 'invite a Shark member to a Reef challenge', method: 'POST', route: '/v1/admin/engagement/challenges/:challengeId/invitations', params: () => [R.challenge], body: () => ({ memberIds: [S.member] }) },
    { name: 'ban a Shark member from the Reef community', method: 'POST', route: '/v1/admin/community/bans', body: () => ({ memberId: S.member, reason: 'SAMPLE' }) },
    { name: 'hide a Shark post', method: 'POST', route: '/v1/admin/community/content/:targetType/:targetId', params: () => ['post', S.post], body: () => ({ action: 'hide', reason: 'SAMPLE hijack' }), sharkRow: () => ['posts', S.post] },
    { name: 'approve a Shark post', method: 'POST', route: '/v1/admin/community/approvals/:postId', params: () => [S.post], body: () => ({ decision: 'reject', reason: 'SAMPLE hijack' }), sharkRow: () => ['posts', S.post] },
  ]);
});

describe('messaging, inbox, broadcasts, notifications', () => {
  it('inbox, broadcasts, a Reef member’s messages and notifications show no Shark row or canary', async () => {
    expect(await listLeaks('messaging')).toEqual([]);
  });

  it('a broadcast audience preview for Shark branches counts nobody and names nobody', async () => {
    const response = await call(reefOwner, 'POST', '/v1/admin/broadcasts/preview', {
      name: 'SAMPLE', channel: 'in_app', purpose: 'promotional', segment: { branchIds: [S.branch] }, title: 'SAMPLE', body: 'SAMPLE',
    });
    const text = await response.text();
    expect(sharkTokensIn(text)).toEqual([]);
    if (response.status < 300) {
      const body = JSON.parse(text) as { recipients?: number; count?: number; audience?: { total?: number } };
      expect(body.recipients ?? body.count ?? body.audience?.total ?? 0).toBe(0);
    } else {
      expect(REFUSED).toContain(response.status);
    }
  });

  runAttacks([
    { name: 'create a broadcast to Shark branches', method: 'POST', route: '/v1/admin/broadcasts', body: () => ({ name: 'SAMPLE', channel: 'in_app', purpose: 'promotional', segment: { branchIds: [S.branch] }, title: 'SAMPLE', body: 'SAMPLE' }) },
    { name: 'send a Shark broadcast', method: 'POST', route: '/v1/admin/broadcasts/:broadcastId/send', params: () => [S.broadcast], sharkRow: () => ['broadcasts', S.broadcast] },
    { name: 'assign a Reef conversation to Shark staff', method: 'POST', route: '/v1/admin/inbox/:conversationId/assign', params: () => [R.conversation], body: () => ({ staffId: S.staff }) },
    { name: 'reply in a Shark conversation', method: 'POST', route: '/v1/admin/inbox/:conversationId/reply', params: () => [S.conversation], body: () => ({ body: 'SAMPLE hijack', clientId: `s02-${newId('m')}` }), sharkRow: () => ['conversations', S.conversation] },
    { name: 'add a note to a Shark conversation', method: 'POST', route: '/v1/admin/inbox/:conversationId/notes', params: () => [S.conversation], body: () => ({ body: 'SAMPLE hijack' }) },
    { name: 'attach a Shark file to a Reef message', method: 'POST', route: '/v1/member/messages/:conversationId', who: 'reefMember', params: () => [R.conversation], body: () => ({ clientId: `s02-${newId('m')}`, body: 'SAMPLE', attachmentIds: [S.attachment] }), sharkRow: () => ['message_attachments', S.attachment] },
    { name: 'write into a Shark conversation as a Reef member', method: 'POST', route: '/v1/member/messages/:conversationId', who: 'reefMember', params: () => [S.conversation], body: () => ({ clientId: `s02-${newId('m')}`, body: 'SAMPLE hijack' }), sharkRow: () => ['conversations', S.conversation] },
  ]);
});

describe('store, POS, stock', () => {
  it('lists and reports show no Shark row or canary to Reef', async () => {
    expect(await listLeaks('store')).toEqual([]);
  });

  runAttacks([
    { name: 'sell a Shark retail product at Reef', method: 'POST', route: '/v1/admin/store/orders', body: () => ({ branchId: R.branch, lines: [{ productId: S.retail, quantity: 1 }], payments: [{ method: 'cash', amountMinor: 100 }] }) },
    { name: 'ring a sale up at a Shark branch', method: 'POST', route: '/v1/admin/store/orders', body: () => ({ branchId: S.branch, lines: [{ productId: R.retail, quantity: 1 }], payments: [{ method: 'cash', amountMinor: 100 }] }) },
    { name: 'transfer stock from a Shark branch', method: 'POST', route: '/v1/admin/store/transfers', body: () => ({ fromBranchId: S.branch, toBranchId: R.branch, lines: [{ productId: R.retail, quantity: 1 }] }) },
    { name: 'transfer stock to a Shark branch', method: 'POST', route: '/v1/admin/store/transfers', body: () => ({ fromBranchId: R.branch, toBranchId: S.branch, lines: [{ productId: R.retail, quantity: 1 }] }) },
    { name: 'transfer a Shark retail product', method: 'POST', route: '/v1/admin/store/transfers', body: () => ({ fromBranchId: R.branch, toBranchId: R.branch2, lines: [{ productId: S.retail, quantity: 1 }] }) },
    { name: 'adjust Reef stock at a Shark branch', method: 'POST', route: '/v1/admin/store/products/:productId/stock', params: () => [R.retail], body: () => ({ branchId: S.branch, delta: 5, reason: 'purchase' }) },
    { name: 'refund a Shark order line on a Reef order', method: 'POST', route: '/v1/admin/store/orders/:orderId/refund', params: () => [R.order], body: () => ({ reason: 'SAMPLE', lines: [{ lineId: S.orderLine, quantity: 1 }] }) },
    { name: 'receive a Shark transfer line on a Reef transfer', method: 'POST', route: '/v1/admin/store/transfers/:transferId/receive', params: () => [R.transfer], body: () => ({ lines: [{ lineId: S.transferLine, quantity: 1 }] }) },
    { name: 'void a Shark order', method: 'POST', route: '/v1/admin/store/orders/:orderId/void', params: () => [S.order], body: () => ({ reason: 'SAMPLE hijack' }), sharkRow: () => ['pos_orders', S.order] },
    { name: 'reprice a Shark retail product', method: 'PATCH', route: '/v1/admin/store/products/:productId', params: () => [S.retail], body: () => ({ name: 'Hijacked', priceMinor: 1 }), sharkRow: () => ['retail_products', S.retail] },
  ]);
});

describe('facility, support, tasks', () => {
  it('lists show no Shark row or canary to Reef', async () => {
    expect(await listLeaks('facility')).toEqual([]);
  });

  runAttacks([
    { name: 'add equipment at a Shark branch', method: 'POST', route: '/v1/admin/facility/equipment', body: () => ({ name: 'SAMPLE', assetTag: `ZQX-${newId('a').slice(-5)}`, branchId: S.branch, area: 'floor' }) },
    { name: 'link Reef equipment to a Shark custom exercise', method: 'POST', route: '/v1/admin/facility/equipment', body: () => ({ name: 'SAMPLE', assetTag: `ZQX-${newId('a').slice(-5)}`, branchId: R.branch, area: 'floor', linkedExerciseId: S.exercise }) },
    { name: 'relink existing Reef equipment to a Shark exercise', method: 'PATCH', route: '/v1/admin/facility/equipment/:equipmentId', params: () => [R.equipment], body: () => ({ linkedExerciseId: S.exercise }) },
    { name: 'raise a work order on Shark equipment', method: 'POST', route: '/v1/admin/facility/work-orders', body: () => ({ title: 'SAMPLE', branchId: R.branch, equipmentId: S.equipment }) },
    { name: 'raise a work order reported by Shark staff', method: 'POST', route: '/v1/admin/facility/work-orders', body: () => ({ title: 'SAMPLE', branchId: R.branch, reportedById: S.staff, reportedByKind: 'staff' }) },
    { name: 'raise a work order for Shark staff', method: 'POST', route: '/v1/admin/facility/work-orders', body: () => ({ title: 'SAMPLE', branchId: R.branch, assigneeId: S.staff }) },
    { name: 'assign a Reef work order to Shark staff', method: 'PATCH', route: '/v1/admin/facility/work-orders/:workOrderId', params: () => [R.workOrder], body: () => ({ assigneeId: S.staff }) },
    { name: 'create a facility task at a Shark branch', method: 'POST', route: '/v1/admin/facility/tasks', body: () => ({ branchId: S.branch, title: 'SAMPLE', cadence: 'once', nextDueAt: isoIn(2), checklist: ['x'] }) },
    { name: 'create a facility task for Shark staff', method: 'POST', route: '/v1/admin/facility/tasks', body: () => ({ branchId: R.branch, title: 'SAMPLE', cadence: 'once', nextDueAt: isoIn(2), checklist: ['x'], assigneeId: S.staff }) },
    { name: 'assign a Reef facility task to Shark staff', method: 'PATCH', route: '/v1/admin/facility/tasks/:taskId', params: () => [R.facilityTask], body: () => ({ assigneeId: S.staff }) },
    { name: 'open a ticket for a Shark member', method: 'POST', route: '/v1/admin/support/tickets', body: () => ({ memberId: S.member, branchId: R.branch, category: 'billing', subject: 'SAMPLE', body: 'SAMPLE' }) },
    { name: 'open a ticket at a Shark branch', method: 'POST', route: '/v1/admin/support/tickets', body: () => ({ memberId: R.member, branchId: S.branch, category: 'billing', subject: 'SAMPLE', body: 'SAMPLE' }) },
    { name: 'assign a Reef ticket to Shark staff', method: 'PATCH', route: '/v1/admin/support/tickets/:ticketId', params: () => [R.ticket], body: () => ({ assigneeId: S.staff }) },
    { name: 'resolve a Shark ticket', method: 'POST', route: '/v1/admin/support/tickets/:ticketId/resolve', params: () => [S.ticket], body: () => ({ resolution: 'SAMPLE hijack' }), sharkRow: () => ['tickets', S.ticket] },
    { name: 'record feedback about a Shark member', method: 'POST', route: '/v1/admin/support/feedback', body: () => ({ kind: 'nps', score: 9, memberId: S.member, branchId: R.branch }) },
    { name: 'record feedback about Shark staff', method: 'POST', route: '/v1/admin/support/feedback', body: () => ({ kind: 'trainer', score: 5, memberId: R.member, branchId: R.branch, subjectType: 'staff', subjectId: S.staff, subjectLabel: 'SAMPLE' }) },
    { name: 'open an intervention for a Shark member', method: 'POST', route: '/v1/admin/support/interventions', body: () => ({ memberId: S.member, action: 'call' }) },
    { name: 'open an intervention assigned to Shark staff', method: 'POST', route: '/v1/admin/support/interventions', body: () => ({ memberId: R.member, action: 'call', assigneeId: S.staff }) },
    { name: 'open an intervention on a Shark ticket', method: 'POST', route: '/v1/admin/support/interventions', body: () => ({ memberId: R.member, action: 'call', ticketId: S.ticket }) },
    { name: 'create a task for Shark staff', method: 'POST', route: '/v1/admin/tasks', body: () => ({ branchId: R.branch, title: 'SAMPLE', assigneeStaffId: S.staff }) },
    { name: 'create a task about a Shark member', method: 'POST', route: '/v1/admin/tasks', body: () => ({ branchId: R.branch, title: 'SAMPLE', memberId: S.member }) },
    { name: 'create a task about a Shark lead', method: 'POST', route: '/v1/admin/tasks', body: () => ({ branchId: R.branch, title: 'SAMPLE', leadId: S.lead }) },
    { name: 'create a task at a Shark branch', method: 'POST', route: '/v1/admin/tasks', body: () => ({ branchId: S.branch, title: 'SAMPLE' }) },
    { name: 'reassign a Reef task to Shark staff', method: 'PATCH', route: '/v1/admin/tasks/:taskId', params: () => [R.task], body: () => ({ assigneeStaffId: S.staff }) },
    { name: 'complete a Shark task', method: 'POST', route: '/v1/admin/tasks/:taskId/complete', params: () => [S.task], body: () => ({ outcome: 'SAMPLE hijack' }), sharkRow: () => ['tasks', S.task] },
  ]);
});

describe('staff, shifts, commission', () => {
  it('lists, the coverage board and commission show no Shark row or canary to Reef', async () => {
    expect(await listLeaks('staff')).toEqual([]);
  });

  runAttacks([
    { name: 'hire staff into a Shark branch', method: 'POST', route: '/v1/admin/staff', body: () => ({ name: 'SAMPLE Reef Hire', email: `zqx-${newId('e').slice(-6)}@sample.invalid`, role: 'reception', branchIds: [S.branch] }) },
    { name: 'move Reef staff into a Shark branch', method: 'PATCH', route: '/v1/admin/staff/:staffId', params: () => [R.staff], body: () => ({ branchIds: [R.branch, S.branch] }) },
    { name: 'plan a Reef shift at a Shark branch', method: 'POST', route: '/v1/admin/staff/:staffId/shifts', params: () => [R.staff], body: () => ({ branchId: S.branch, startsAt: isoIn(3, 4), endsAt: isoIn(3, 8), role: 'reception' }) },
    { name: 'cover a Reef shift with Shark staff', method: 'PATCH', route: '/v1/admin/staff/shifts/:shiftId', params: () => [R.shift], body: () => ({ state: 'planned', coveredByStaffId: S.staff }) },
    { name: 'approve a Shark commission line', method: 'POST', route: '/v1/admin/staff/commission/approve', body: () => ({ lineIds: [S.commissionLine] }), sharkRow: () => ['commission_lines', S.commissionLine] },
    { name: 'mark a Shark commission line paid', method: 'POST', route: '/v1/admin/staff/commission/paid', body: () => ({ lineIds: [S.commissionLine], reference: 'SAMPLE' }), sharkRow: () => ['commission_lines', S.commissionLine] },
    { name: 'correct a Shark commission line', method: 'POST', route: '/v1/admin/staff/commission/:lineId/correct', params: () => [S.commissionLine], body: () => ({ reason: 'SAMPLE hijack', amountMinor: 1 }), sharkRow: () => ['commission_lines', S.commissionLine] },
    { name: 'calculate commission for a Shark branch', method: 'POST', route: '/v1/admin/staff/commission/calculate', body: () => ({ periodStart: dateIn(-30), periodEnd: dateIn(-1), branchId: S.branch }) },
    { name: 'mark Shark staff unavailable', method: 'POST', route: '/v1/admin/staff/:staffId/unavailability', params: () => [S.staff], body: () => ({ startsAt: isoIn(2), endsAt: isoIn(3), reason: 'sick' }) },
    { name: 'edit a Shark shift', method: 'PATCH', route: '/v1/admin/staff/shifts/:shiftId', params: () => [S.shift], body: () => ({ state: 'cancelled' }), sharkRow: () => ['shifts', S.shift] },
    { name: 'deactivate Shark staff', method: 'PATCH', route: '/v1/admin/staff/:staffId', params: () => [S.staff], body: () => ({ employmentStatus: 'inactive' }), sharkRow: () => ['staff', S.staff] },
  ]);
});

/** Drops values that move on their own (clocks, freshness stamps) before comparing two reads. */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !/(At|asOf|freshness|requestId|computed)$/i.test(key))
        .map(([key, child]) => [key, stable(child)]),
    );
  }
  return value;
}

const AGGREGATES = [
  '/v1/admin/dashboard',
  `/v1/admin/reports/revenue?from=${dateIn(-30)}&to=${dateIn(0)}`,
  `/v1/admin/reports/membership?from=${dateIn(-30)}&to=${dateIn(0)}`,
  `/v1/admin/reports/attendance?from=${dateIn(-30)}&to=${dateIn(0)}`,
  `/v1/admin/reports/retention?from=${dateIn(-30)}&to=${dateIn(0)}`,
];

describe('reports, dashboard and search', () => {
  it('lists, reports and search show no Shark row or canary to Reef', async () => {
    expect(await listLeaks('reports')).toEqual([]);
  });

  it('Reef’s aggregates do not move when Shark does business', async () => {
    const read = async () => {
      const out: Record<string, unknown> = {};
      for (const path of AGGREGATES) {
        resetRateLimitsForTest();
        const response = await call(reefOwner, 'GET', path);
        expect(response.status, path).toBe(200);
        out[path] = stable(await response.json());
      }
      return out;
    };
    const before = await read();
    // Shark sells, checks in and adds a member today.
    const quick = await call(sharkOwner, 'POST', '/v1/admin/members/quick-add', { name: `SAMPLE ${CANARY} Aggregate`, phone: '+91 98450 44556', branchId: S.branch });
    expect(quick.status, await quick.clone().text()).toBe(201);
    const memberId = db.select({ id: schema.members.id }).from(schema.members).where(and(eq(schema.members.tenantId, SHARK), eq(schema.members.firstName, 'SAMPLE'))).all().at(-1)?.id ?? S.member;
    const sold = await call(sharkOwner, 'POST', `/v1/admin/billing/members/${memberId}/assign-plan`, { productId: rowOf('products', SHARK) }, { 'idempotency-key': `s02-${newId('k')}` });
    expect([201, 409, 422]).toContain(sold.status);
    await call(sharkOwner, 'POST', '/v1/admin/attendance/check-in', { memberId: S.member, branchId: S.branch }, { 'idempotency-key': `s02-${newId('k')}` });
    expect(await read()).toEqual(before);
  });

  it('a Shark branch cannot be named in a Reef report, dashboard or export', async () => {
    for (const path of [
      `/v1/admin/reports/revenue?from=${dateIn(-30)}&to=${dateIn(0)}&branchId=${S.branch}`,
      `/v1/admin/reports/attendance?from=${dateIn(-30)}&to=${dateIn(0)}&branchId=${S.branch}`,
    ]) {
      const response = await call(reefOwner, 'GET', path);
      expect(REFUSED, path).toContain(response.status);
      expect(sharkTokensIn(await response.text())).toEqual([]);
    }
    const switched = await call(reefOwner, 'GET', '/v1/admin/dashboard', undefined, { 'x-branch-id': S.branch! });
    expect(switched.status).toBe(403);
    expect(sharkTokensIn(await switched.text())).toEqual([]);
  });

  runAttacks([
    { name: 'export a report for a Shark branch', method: 'POST', route: '/v1/admin/reports/export', body: () => ({ kind: 'revenue', from: dateIn(-30), to: dateIn(0), branchId: S.branch }) },
  ]);
});

describe('privacy: requests, exports, erasure, legal holds', () => {
  it('lists show no Shark row or canary to Reef', async () => {
    expect(await listLeaks('privacy')).toEqual([]);
  });

  it('reading a Shark privacy request or its export is 404 to Reef', async () => {
    for (const path of [`/v1/admin/privacy/requests/${S.privacyRequest}`, `/v1/admin/privacy/requests/${S.privacyRequest}/export`]) {
      const response = await call(reefOwner, 'GET', path);
      expect(response.status, path).toBe(404);
      expect(sharkTokensIn(await response.text())).toEqual([]);
    }
  });

  runAttacks([
    { name: 'raise a deletion request for a Shark member', method: 'POST', route: '/v1/admin/privacy/requests', body: () => ({ subjectUserId: S.memberUser, kind: 'deletion', reason: 'SAMPLE hijack' }) },
    { name: 'raise an export request for a Shark member', method: 'POST', route: '/v1/admin/privacy/requests', body: () => ({ subjectUserId: S.memberUser, kind: 'export', reason: 'SAMPLE hijack' }) },
    { name: 'place a legal hold on a Shark member', method: 'POST', route: '/v1/admin/privacy/holds', body: () => ({ subjectUserId: S.memberUser, reason: 'SAMPLE hijack', reference: null }) },
    { name: 'review a Shark privacy request', method: 'POST', route: '/v1/admin/privacy/requests/:id/review', params: () => [S.privacyRequest], body: () => ({ decision: 'approve', note: 'SAMPLE hijack' }), sharkRow: () => ['privacy_requests', S.privacyRequest] },
    { name: 'build the export package of a Shark request', method: 'POST', route: '/v1/admin/privacy/requests/:id/export', params: () => [S.privacyRequest], sharkRow: () => ['privacy_requests', S.privacyRequest] },
    { name: 'erase the subject of a Shark request', method: 'POST', route: '/v1/admin/privacy/requests/:id/erase', params: () => [S.privacyRequest], sharkRow: () => ['privacy_requests', S.privacyRequest] },
  ]);
});

describe('settings, automations, integrations, security', () => {
  it('lists show no Shark row or canary to Reef', async () => {
    expect(await listLeaks('settings')).toEqual([]);
  });

  it('reading a Shark branch, webhook secret or delivery log is 404 to Reef', async () => {
    for (const path of [
      `/v1/admin/settings/branches/${S.branch}`,
      `/v1/admin/integrations/webhooks/${S.endpoint}/secret`,
      `/v1/admin/integrations/webhooks/${S.endpoint}/deliveries`,
    ]) {
      freshen(reefOwner);
      const response = await call(reefOwner, 'GET', path);
      expect(response.status, path).toBe(404);
      expect(sharkTokensIn(await response.text())).toEqual([]);
    }
  });

  runAttacks([
    { name: 'rename a Shark branch', method: 'PATCH', route: '/v1/admin/settings/branches/:branchId', params: () => [S.branch], body: () => ({ name: 'Hijacked' }), sharkRow: () => ['branches', S.branch] },
    { name: 'close a Shark branch', method: 'POST', route: '/v1/admin/settings/branches/:branchId/state', params: () => [S.branch], body: () => ({ state: 'closed', note: 'SAMPLE hijack' }), sharkRow: () => ['branches', S.branch] },
    { name: 'add a room to a Shark branch', method: 'POST', route: '/v1/admin/settings/branches/:branchId/rooms', params: () => [S.branch], body: () => ({ name: 'SAMPLE Hijack Room', capacity: 10 }) },
    { name: 'delete a Shark room', method: 'DELETE', route: '/v1/admin/settings/rooms/:roomId', params: () => [S.room], sharkRow: () => ['rooms', S.room] },
    { name: 'create an automation for a Shark branch', method: 'POST', route: '/v1/admin/automations', body: () => ({ name: 'SAMPLE', trigger: 'member.joined', channel: 'in_app', templateCode: null, branchIds: [S.branch] }) },
    { name: 'repoint a Shark webhook endpoint', method: 'PATCH', route: '/v1/admin/integrations/webhooks/:endpointId', params: () => [S.endpoint], body: () => ({ url: 'https://hooks.sample.invalid/x' }), sharkRow: () => ['webhook_endpoints', S.endpoint] },
    { name: 'rotate a Shark webhook secret', method: 'POST', route: '/v1/admin/integrations/webhooks/:endpointId/rotate-secret', params: () => [S.endpoint], sharkRow: () => ['webhook_endpoints', S.endpoint] },
    { name: 'send a test to a Shark webhook', method: 'POST', route: '/v1/admin/integrations/webhooks/:endpointId/test', params: () => [S.endpoint], sharkRow: () => ['webhook_endpoints', S.endpoint] },
    { name: 'delete a Shark webhook endpoint', method: 'DELETE', route: '/v1/admin/integrations/webhooks/:endpointId', params: () => [S.endpoint], sharkRow: () => ['webhook_endpoints', S.endpoint] },
    { name: 'reset the two-step sign-in of Shark staff', method: 'POST', route: '/v1/admin/security/staff/:staffId/mfa/reset', params: () => [S.staff], body: () => ({ reason: 'SAMPLE hijack' }) },
  ]);
});

describe('private files and message attachments', () => {
  it('a signed link to a Shark file, re-signed for a Reef viewer, is 404', async () => {
    const media = minimalRow('media_objects', SHARK, { ownerMemberId: S.member });
    const { url } = signMediaUrl(media, reefMemberUserId);
    const response = await call(reefMember, 'GET', url);
    expect(response.status).toBe(404);
    expect(sharkTokensIn(await response.text())).toEqual([]);
  });

  it('a Shark message attachment is 404 to Reef staff and a Reef member', async () => {
    for (const session of [reefOwner, reefMember]) {
      // The link Shark's own app would hand out, signed and in date: what a leak looks like.
      const response = await call(session, 'GET', signMediaPath(attachmentPath(S.attachment!), now()));
      expect(response.status).toBe(404);
      expect(sharkTokensIn(await response.text())).toEqual([]);
    }
  });

  it('the database finds no Reef row that names a Shark row after the whole suite', () => {
    expect(reefRowsNamingShark()).toEqual([]);
  });
});
