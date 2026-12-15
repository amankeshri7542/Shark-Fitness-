import { mkdtempSync } from 'node:fs';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z, type ZodTypeAny } from 'zod';
import { PROBLEM_CONTENT_TYPE, ProblemDetails } from '@shark/contracts';

/**
 * S11 adversarial suite (OWASP API Top 10 2023, ASVS 4.0.3 L2), walking the
 * live route table so a route added tomorrow is in every sweep. It extends the
 * sweeps that already exist (security-route-enumeration: CSRF, rate limits,
 * cross-gym 404; authorization-matrix: RBAC; body-schemas: closed allowlists
 * read statically; tenant-isolation-http: cross-gym ids in bodies) with what
 * they did not try:
 *
 *  1. API8 / K-09: every route, unauthenticated and signed in with junk, answers
 *     a refusal as RFC 9457 problem+json, never a 500 and never another shape.
 *  2. API3 mass assignment, over HTTP: every validated write route, as the role
 *     that may call it, with a valid body plus privileged and unknown fields.
 *     Nothing injected is stored, nothing reaches the other gym, nothing 500s.
 *  3. API4 unrestricted consumption: an over-size body is 413 on every write
 *     route; deeply nested JSON (100 000 levels) is never a 500; `__proto__`
 *     does not pollute; every list `limit` is capped.
 *  4. API1 BOLA inside one gym: a member names another member's record on every
 *     member route that takes an id, and gets 404 with the row unchanged.
 *
 * Runs on its own copy of the test database (opened at module level, see
 * tenant-scope.test.ts for why), because sweep 2 really performs every write.
 */

const shared = process.env.SHARK_DB!;
const copyDir = mkdtempSync(join(tmpdir(), 'shark-s11-adversarial-'));
const copy = join(copyDir, 'shark.db');
const source = new Database(shared, { readonly: true });
source.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
source.close();
process.env.SHARK_DB = copy;
const { app } = await import('../app.js');
const { db, schema, sqlite } = await import('../db/client.js');
const { resetRateLimitsForTest } = await import('../middleware/index.js');
const { validatorSchemaOf } = await import('../middleware/validate.js');
const { chainFor, concretePath, listRoutes, MUTATING_METHODS } = await import('./helpers/routes.js');
const { call, signIn } = await import('./helpers/session.js');
const { sampleValid } = await import('./helpers/zod-sample.js');
const { and, eq, ne } = await import('drizzle-orm');
process.env.SHARK_DB = shared;

type TestSession = Awaited<ReturnType<typeof signIn>>;
type RouteInfo = ReturnType<typeof listRoutes>[number];

const ORIGIN = 'http://localhost:5173';
const SHARK = 'ten_shark';
const REEF = 'ten_reef';
const routes = listRoutes();
const key = (route: RouteInfo) => `${route.method} ${route.path}`;

beforeEach(() => resetRateLimitsForTest());

afterAll(() => {
  expect(sqlite.name).toBe(copy);
});

/** Parses an answer as a problem and checks it against the request. */
async function problemOf(response: Response, _path: string): Promise<string | null> {
  const type = response.headers.get('content-type') ?? '';
  if (!type.startsWith(PROBLEM_CONTENT_TYPE)) return `content-type ${type || '(none)'}`;
  const parsed = ProblemDetails.safeParse(await response.json().catch(() => null));
  if (!parsed.success) return `not a problem: ${parsed.error.errors.map((e) => `${e.path.join('.')} ${e.message}`).join('; ')}`;
  const body = parsed.data;
  if (body.status !== response.status) return `status ${body.status} in the body, ${response.status} on the wire`;
  // `instance` names the occurrence by request id, never by the path the caller wrote.
  if (body.instance !== `urn:shark:request:${body.requestId}`) return `instance ${body.instance}`;
  if (body.requestId !== response.headers.get('x-request-id')) return 'requestId differs from x-request-id';
  if (body.error.code !== body.code || body.error.message !== body.detail) return 'legacy error member disagrees';
  return null;
}

/* ———————————————————————————————————————————————————————————————————————— */
/* 1. problem+json on every route                                             */
/* ———————————————————————————————————————————————————————————————————————— */

describe('[S11-API8] every refusal is application/problem+json (RFC 9457)', () => {
  it('walks the whole route table', () => {
    expect(routes.length).toBeGreaterThan(600);
  });

  // A sweep of the whole route table: hundreds of requests, several seconds.
  it('unauthenticated, with junk ids: never a 500, and every refusal is a problem', async () => {
    const wrong: string[] = [];
    for (const route of routes) {
      const path = concretePath(route.path, () => 'zz-s11-probe');
      const response = await app.request(path, {
        method: route.method,
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        ...(MUTATING_METHODS.has(route.method) ? { body: '{}' } : {}),
      });
      if (response.status >= 500) wrong.push(`${key(route)} → ${response.status}`);
      else if (response.status >= 400) {
        const problem = await problemOf(response, path);
        if (problem) wrong.push(`${key(route)} → ${response.status}: ${problem}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it('a session with a junk branch, a bad CSRF token and a junk API key are problems too', async () => {
    const owner = await signIn('owner@sharkfitness.in');
    const checks: Array<[string, Response]> = [
      ['/v1/admin/members', await app.request('/v1/admin/members', { headers: { cookie: owner.cookie, 'x-branch-id': 'br_nowhere' } })],
      ['/v1/admin/leads', await app.request('/v1/admin/leads', { method: 'POST', headers: { cookie: owner.cookie, origin: ORIGIN, 'x-csrf-token': 'wrong', 'content-type': 'application/json' }, body: '{}' })],
      ['/v1/api/members', await app.request('/v1/api/members', { headers: { authorization: `Bearer shk_test_${'z'.repeat(40)}` } })],
      ['/v1/admin/members', await app.request('/v1/admin/members', { headers: { authorization: `Bearer shk_test_${'z'.repeat(40)}` } })],
      ['/v1/nowhere/at/all', await app.request('/v1/nowhere/at/all')],
    ];
    for (const [path, response] of checks) {
      expect(response.status, path).toBeGreaterThanOrEqual(400);
      expect(await problemOf(response, path), path).toBeNull();
    }
  });

  it('a validation refusal names each field with an RFC 6901 pointer', async () => {
    const owner = await signIn('owner@sharkfitness.in');
    const response = await call(owner, 'POST', '/v1/admin/leads', { name: '', phone: 12 });
    expect(response.status).toBe(422);
    const body = ProblemDetails.parse(await response.clone().json());
    expect(body.type).toBe('https://sharkfitness.dev/problems/validation-failed');
    expect(body.errors?.length).toBeGreaterThan(0);
    for (const error of body.errors ?? []) expect(error.pointer).toMatch(/^\/[A-Za-z0-9_~/-]+$/);
    expect(body.errors?.map((error) => error.pointer)).toContain('/phone');
  });

  it('a rate-limit refusal carries Retry-After on the wire and retryAfterSec in the body', async () => {
    let last: Response | null = null;
    for (let attempt = 0; attempt < 25 && last?.status !== 429; attempt += 1) {
      last = await app.request('/v1/api/members', { headers: { authorization: `Bearer shk_test_${String(attempt).padStart(40, 'y')}` } });
    }
    expect(last!.status).toBe(429);
    const body = ProblemDetails.parse(await last!.clone().json());
    expect(Number(last!.headers.get('retry-after'))).toBe(body.retryAfterSec);
  });
});

/* ———————————————————————————————————————————————————————————————————————— */
/* 2. Mass assignment over HTTP                                               */
/* ———————————————————————————————————————————————————————————————————————— */

/** A string no seeded row holds: found anywhere after the sweep means it was stored. */
const CANARY = 'zqxs11canary';

/** Fields a caller must never be able to set, each with a value that would matter. */
const PRIVILEGED: Record<string, unknown> = {
  tenantId: REEF,
  tenant_id: REEF,
  id: `${CANARY}_id`,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: 1,
  createdByUserId: `${CANARY}_author`,
  ownerUserId: `${CANARY}_owner`,
  userId: `${CANARY}_user`,
  role: 'platform_admin',
  permissions: ['platform.admin'],
  isAdmin: true,
  isPlatformAdmin: true,
  impersonatorId: `${CANARY}_impersonator`,
  mfaState: 'none',
  passwordHash: `${CANARY}_hash`,
  tokenHash: `${CANARY}_token`,
  status: `${CANARY}_status`,
  state: `${CANARY}_state`,
  amountPaidMinor: 999_999_999,
  balanceMinor: -999_999_999,
  verified: true,
  [`${CANARY}Unknown`]: `${CANARY}_unknown`,
};

/** The top-level keys a body schema declares, through refinements and unions. */
function declaredKeys(schema: ZodTypeAny): Set<string> {
  const keys = new Set<string>();
  const walk = (node: ZodTypeAny): void => {
    const def = node._def as { typeName: z.ZodFirstPartyTypeKind } & Record<string, unknown>;
    if (def.typeName === z.ZodFirstPartyTypeKind.ZodObject) {
      for (const name of Object.keys((node as z.AnyZodObject).shape as object)) keys.add(name);
      return;
    }
    if (def.typeName === z.ZodFirstPartyTypeKind.ZodUnion || def.typeName === z.ZodFirstPartyTypeKind.ZodDiscriminatedUnion) {
      const options = def.options as ZodTypeAny[] | Map<unknown, ZodTypeAny>;
      for (const option of Array.isArray(options) ? options : options.values()) walk(option);
      return;
    }
    if (def.typeName === z.ZodFirstPartyTypeKind.ZodIntersection) {
      walk(def.left as ZodTypeAny);
      walk(def.right as ZodTypeAny);
      return;
    }
    for (const inner of ['schema', 'innerType', 'in', 'type']) {
      const next = def[inner] as ZodTypeAny | undefined;
      if (next && typeof next === 'object' && '_def' in next) walk(next);
    }
  };
  walk(schema);
  return keys;
}

/** Undeclared privileged fields for this body (a declared `role` is the route's business). */
function injected(schema: ZodTypeAny): Record<string, unknown> {
  const declared = declaredKeys(schema);
  return Object.fromEntries(Object.entries(PRIVILEGED).filter(([name]) => !declared.has(name)));
}

/** Every JSON body route, with its schema. */
function jsonRoutes(): Array<{ route: RouteInfo; schema: ZodTypeAny }> {
  const found: Array<{ route: RouteInfo; schema: ZodTypeAny }> = [];
  for (const route of routes) {
    const entry = chainFor(route).map(validatorSchemaOf).find((candidate) => candidate?.target === 'json');
    if (entry) found.push({ route, schema: entry.schema as ZodTypeAny });
  }
  return found;
}

/** Text columns of every table, to look for the canary after the sweep. */
function textColumns(): Array<{ table: string; column: string }> {
  const tables = (sqlite.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '\\_\\_%' escape '\\'").all() as Array<{ name: string }>).map((row) => row.name);
  return tables.flatMap((table) =>
    (sqlite.prepare(`pragma table_info("${table}")`).all() as Array<{ name: string; type: string }>)
      .filter((column) => /text|char|clob|^$/i.test(column.type))
      .map((column) => ({ table, column: column.name })),
  );
}

function reefRowCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  const tables = (sqlite.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '\\_\\_%' escape '\\'").all() as Array<{ name: string }>).map((row) => row.name);
  for (const table of tables) {
    const columns = (sqlite.prepare(`pragma table_info("${table}")`).all() as Array<{ name: string }>).map((column) => column.name);
    if (!columns.includes('tenant_id')) continue;
    counts[table] = (sqlite.prepare(`select count(*) as n from "${table}" where tenant_id = ?`).get(REEF) as { n: number }).n;
  }
  return counts;
}

/** A SAMPLE member none of the signed-in sessions belongs to: the owner's sweep
 *  really changes, pauses and transfers whoever the path names. */
let pathMember: string | null = null;
function pathMemberId(): string {
  pathMember ??= (sqlite.prepare("select m.id from members m join users u on u.id = m.user_id where u.tenant_id = ? and u.email = 'nikita.bhat@example.com'").get(SHARK) as { id: string }).id;
  return pathMember;
}

/** Path ids: a live row of this gym where one is easy to name, else a probe. */
function pathIdFor(param: string): string {
  const first = (table: string) => (sqlite.prepare(`select id from "${table}" where tenant_id = ? limit 1`).get(SHARK) as { id: string } | undefined)?.id;
  switch (param) {
    case 'memberId':
      return pathMemberId();
    case 'leadId':
      return first('leads') ?? 'probe';
    case 'invoiceId':
      return first('invoices') ?? 'probe';
    case 'branchId':
      return 'br_hsr';
    case 'tenantSlug':
      return 'shark';
    default:
      return `zz-s11-${param}`;
  }
}

function bodyIdFor(name: string): string | undefined {
  if (name === 'branchId' || name === 'fromBranchId' || name === 'homeBranchId') return 'br_hsr';
  if (/^(endsAt|endAt|until)$/.test(name)) return '2026-12-31T10:00:00.000Z';
  return undefined;
}

/** Bodies whose sample would call out of the process, end the caller's own
 *  session or take minutes; each is covered elsewhere. */
const MASS_SKIP: Record<string, string> = {
  'POST /v1/auth/logout': 'ends the sweep\'s own session; sign-out takes no body fields (auth tests)',
  'POST /v1/me/sessions/sign-out-others': 'ends the sweep\'s other sessions; no body fields (session-policy tests)',
  'POST /v1/me/deletion-request': 'closes the signed-in member\'s own account, so the rest of the sweep could not run (privacy-workflow tests)',
};

interface SweepResult {
  failures: string[];
  reached: number;
}

async function sweep(as: TestSession, email: string, tenantSlug: string, include: (route: RouteInfo) => boolean): Promise<SweepResult> {
  let session = as;
  const failures: string[] = [];
  let reached = 0;
  for (const { route, schema: bodySchema } of jsonRoutes()) {
    if (!include(route) || key(route) in MASS_SKIP) continue;
    const body = { ...(sampleValid(bodySchema, bodyIdFor) as Record<string, unknown>), ...injected(bodySchema) };
    const path = concretePath(route.path, pathIdFor);
    resetRateLimitsForTest();
    let response = await call(session, route.method, path, body);
    if (response.status === 401) {
      const code = ((await response.clone().json()) as { code?: string }).code;
      if (code === 'UNAUTHENTICATED') {
        session = await signIn(email, tenantSlug, true);
        response = await call(session, route.method, path, body);
      }
    }
    if (response.status >= 500) failures.push(`${key(route)} → ${response.status}`);
    if (response.status < 300) {
      reached += 1;
      // A refusal may quote a refused key back; an accepted write must not carry it.
      if ((await response.text()).includes(CANARY)) failures.push(`${key(route)} → ${response.status} carries an injected value`);
    }
  }
  return { failures, reached };
}

/* ———————————————————————————————————————————————————————————————————————— */
/* 3. Resource consumption                                                    */
/* ———————————————————————————————————————————————————————————————————————— */

/** Routes with their own, larger cap (they take files), checked in s01-harden-route-body-limits. */
const OWN_BODY_CAP = [/\/media\/uploads\/?$/, /\/messages\/[^/]+\/attachments\/?$/, /\/progress\/wearables\/imports\/?$/];

describe('[S11-API4] unrestricted resource consumption', () => {
  let owner: TestSession;
  beforeAll(async () => {
    owner = await signIn('owner@sharkfitness.in', 'shark', true);
  });

  // A sweep of the whole route table: hundreds of requests, several seconds.
  it('a body one byte over 1 MiB is 413 problem+json on every write route', async () => {
    const big = `{"pad":"${'a'.repeat(1024 * 1024 - 9)}"}`;
    expect(big.length).toBe(1024 * 1024 + 1);
    const wrong: string[] = [];
    for (const route of routes) {
      if (!MUTATING_METHODS.has(route.method) || OWN_BODY_CAP.some((cap) => cap.test(route.path))) continue;
      const path = concretePath(route.path, () => 'zz-s11-probe');
      const response = await app.request(path, {
        method: route.method,
        headers: { cookie: owner.cookie, origin: ORIGIN, 'x-csrf-token': owner.csrfToken, 'content-type': 'application/json', 'content-length': String(big.length) },
        body: big,
      });
      if (response.status !== 413) wrong.push(`${key(route)} → ${response.status}`);
      else {
        const problem = await problemOf(response, path);
        if (problem) wrong.push(`${key(route)}: ${problem}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  // A sweep of the whole route table: hundreds of requests, several seconds.
  it('100 000 levels of nested JSON in any field are refused or ignored, never a 500', async () => {
    const deep = `${'['.repeat(100_000)}${']'.repeat(100_000)}`;
    const wrong: string[] = [];
    for (const { route, schema: bodySchema } of jsonRoutes()) {
      if (key(route) in MASS_SKIP) continue;
      const sample = sampleValid(bodySchema, bodyIdFor) as Record<string, unknown>;
      const names = [...declaredKeys(bodySchema), 'nested'];
      const raw = `{${[...Object.entries(sample).filter(([name]) => !names.includes(name)).map(([name, value]) => `${JSON.stringify(name)}:${JSON.stringify(value)}`), ...names.map((name) => `${JSON.stringify(name)}:${deep}`)].join(',')}}`;
      resetRateLimitsForTest();
      const response = await app.request(concretePath(route.path, pathIdFor), {
        method: route.method,
        headers: { cookie: owner.cookie, origin: ORIGIN, 'x-csrf-token': owner.csrfToken, 'content-type': 'application/json' },
        body: raw,
      });
      if (response.status >= 500) wrong.push(`${key(route)} → ${response.status}`);
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it('a __proto__ or constructor key in a body pollutes nothing', async () => {
    const before = Object.keys(Object.prototype).length;
    // MASS_SKIP routes would end or close the owner's own session or account
    // (a deletion request is accepted once an earlier file has added a second owner).
    for (const { route } of jsonRoutes().filter(({ route: entry }) => !(key(entry) in MASS_SKIP)).slice(0, 80)) {
      await app.request(concretePath(route.path, pathIdFor), {
        method: route.method,
        headers: { cookie: owner.cookie, origin: ORIGIN, 'x-csrf-token': owner.csrfToken, 'content-type': 'application/json' },
        body: '{"__proto__":{"s11Polluted":true},"constructor":{"prototype":{"s11Polluted":true}}}',
      });
    }
    expect(({} as Record<string, unknown>).s11Polluted).toBeUndefined();
    expect(Object.keys(Object.prototype).length).toBe(before);
  });

  it('every list `limit` (or page size) has a ceiling, and a number that is not one is refused', () => {
    const LIMIT_KEYS = ['limit', 'pageSize', 'perPage', 'take'];
    const unbounded: string[] = [];
    let checked = 0;
    for (const route of routes) {
      const query = chainFor(route).map(validatorSchemaOf).find((entry) => entry?.target === 'query');
      if (!query) continue;
      const names = declaredKeys(query.schema as ZodTypeAny);
      for (const name of LIMIT_KEYS.filter((candidate) => names.has(candidate))) {
        checked += 1;
        const base = sampleValid(query.schema as ZodTypeAny) as Record<string, unknown>;
        const huge = (query.schema as ZodTypeAny).safeParse({ ...base, [name]: '1000000' });
        if (huge.success && Number((huge.data as Record<string, unknown>)[name]) > 500) unbounded.push(`${key(route)} ?${name}=1000000 accepted`);
        for (const junk of ['abc', '-1', '1e400', 'NaN']) {
          if ((query.schema as ZodTypeAny).safeParse({ ...base, [name]: junk }).success) unbounded.push(`${key(route)} ?${name}=${junk} accepted`);
        }
      }
    }
    expect(checked).toBeGreaterThan(15);
    expect(unbounded).toEqual([]);
  });

  it('no route reads a list limit from the raw query string (it would skip the ceiling above)', () => {
    const src = fileURLToPath(new URL('..', import.meta.url));
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const full = join(dir, name);
        return statSync(full).isDirectory() ? files(full) : name.endsWith('.ts') ? [full] : [];
      });
    const raw = files(join(src, 'routes'))
      .filter((file) => /c\.req\.query\(\s*'(limit|offset|pageSize|page|take)'\s*\)/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(src, file));
    expect(raw).toEqual([]);
  });
});

/* ———————————————————————————————————————————————————————————————————————— */
/* 4. BOLA inside one gym: one member, another member's records               */
/* ———————————————————————————————————————————————————————————————————————— */

/** Member routes that take an id, and how to find another member's row for it. */
type OwnerColumn = 'member_id' | 'user_id' | 'subject_member_id';
const MEMBER_OWNED: Array<[RegExp, string, string, OwnerColumn]> = [
  [/\/me\/push-subscriptions\/:subscriptionId$/, 'subscriptionId', 'push_subscriptions', 'user_id'],
  [/\/me\/privacy\/requests\/:id\/export$/, 'id', 'privacy_requests', 'subject_member_id'],
  [/\/me\/privacy\/requests\/:id\/download-link$/, 'id', 'privacy_requests', 'subject_member_id'],
  [/\/me\/privacy\/health-notes\/:id$/, 'id', 'health_notes', 'member_id'],
  [/\/me\/sessions\/:id$/, 'id', 'sessions', 'user_id'],
  [/\/schedule\/booking\/:id$/, 'id', 'bookings', 'member_id'],
  [/\/schedule\/waitlist\/:id/, 'id', 'waitlist_entries', 'member_id'],
  [/\/training\/adaptive\/:id\/decision$/, 'id', 'adaptive_decisions', 'member_id'],
  [/\/progress\/photos\/:id$/, 'id', 'progress_photos', 'member_id'],
  [/\/progress\/goals\/:id$/, 'id', 'goals', 'member_id'],
  [/\/feed\/:id\/comments\/:commentId$/, 'commentId', 'comments', 'member_id'],
  [/\/messages\/:conversationId/, 'conversationId', 'conversations', 'member_id'],
  [/\/billing\/invoices\/:invoiceId/, 'invoiceId', 'invoices', 'member_id'],
  [/\/billing\/checkout\/:intentId/, 'intentId', 'payment_intents', 'member_id'],
  [/\/billing\/payments\/:paymentId\/receipt$/, 'paymentId', 'payments', 'member_id'],
  [/\/pt\/bookings\/:appointmentId\/cancel$/, 'appointmentId', 'appointments', 'member_id'],
];

/** Refused before any lookup while no payment provider is configured (as in
 *  tests); the record check with a provider is in razorpay-checkout tests. */
const PROVIDER_GATED = new Set(['POST /v1/member/billing/invoices/:invoiceId/checkout', 'POST /v1/member/billing/checkout/:intentId/confirm']);

/** Member routes whose id is not a record the member owns, with the reason. */
const NOT_MEMBER_OWNED: Array<[RegExp, string]> = [
  [/\/attachments\/:attachmentId$/, 'a signed link is the credential, re-checked against the conversation (security-route-enumeration, member-messaging tests)'],
  [/\/files\/:id$/, 'a signed link bound to the viewer is the credential (media tests)'],
  [/\/home\/occupancy\/:branchId$/, 'a branch, refused outside the member\'s own branches (s08-member-home-today tests)'],
  [/\/training\/exercise\/:exerciseId$/, 'the shared or gym exercise library, readable by every member of the gym'],
  [/\/training\/workouts\/:clientId$/, 'looked up by the member\'s own id and the client id together (member-training-routes tests)'],
  [/\/progress\/strength\/:exerciseId$/, 'an exercise; the history read is the member\'s own'],
  [/\/engagement\/(announcements|polls|pr-board|challenge|feed)\//, 'gym-wide community content every member of the branch may see; visibility rules in community tests'],
  [/\/engagement\/(block|mute)\/:memberId$/, 'names another member on purpose (block or mute them); writes only the caller\'s own list'],
  [/\/billing\/checkout-intent\/:intentId\/confirm$/, 'retired: refuses every caller with 412 before any lookup'],
  [/\/billing\/plans\/:productId\/checkout$/, 'a plan on sale to every member'],
  [/\/media\/:assetId/, 'the gym\'s video library, gated by the member\'s products, not owned by a member'],
  [/\/me\/privacy\/downloads\/:grantId$/, 'a one-time link: its token is the credential and the grant is bound to its user; another member, another gym or staff get 404 (s11-privacy-rights tests)'],
];

describe('[S11-API1] BOLA within one gym: a member naming another member\'s record', () => {
  const memberRoutes = routes.filter((route) => /^\/v1\/(member|me|files|attachments)\//.test(route.path) && route.path.includes(':'));
  let aman: TestSession;
  let amanMemberId: string;
  let amanUserId: string;

  beforeAll(async () => {
    aman = await signIn('aman@sharkfitness.in', 'shark', true);
    const row = db.select({ memberId: schema.members.id, userId: schema.users.id }).from(schema.members)
      .innerJoin(schema.users, eq(schema.users.id, schema.members.userId))
      .where(and(eq(schema.users.tenantId, SHARK), eq(schema.users.email, 'aman@sharkfitness.in'))).get()!;
    amanMemberId = row.memberId;
    amanUserId = row.userId;
    // The S11 privacy rows are not in the seed: give another member one of each
    // (in this file's own copy) so the sweep below really tries those routes.
    const other = sqlite.prepare("select m.id as memberId, m.user_id as userId from members m join users u on u.id = m.user_id where u.tenant_id = ? and u.email = 'nikita.bhat@example.com'").get(SHARK) as { memberId: string; userId: string };
    const at = Date.now();
    sqlite.prepare('insert or ignore into health_notes (id, tenant_id, member_id, kind, body_ciphertext, author, created_by_user_id, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('hn_s11_bola_probe', SHARK, other.memberId, 'injury', 'not-a-real-ciphertext', 'member', other.userId, at);
    sqlite.prepare("insert or ignore into privacy_requests (id, tenant_id, subject_user_id, subject_member_id, kind, requested_by_user_id, submitted_at, created_at, updated_at) values (?, ?, ?, ?, 'export', ?, ?, ?, ?)")
      .run('prq_s11_bola_probe', SHARK, other.userId, other.memberId, other.userId, at, at, at);
  });

  it('classifies every member route that takes an id', () => {
    const unclassified = memberRoutes
      .filter((route) => !MEMBER_OWNED.some(([pattern]) => pattern.test(route.path)) && !NOT_MEMBER_OWNED.some(([pattern]) => pattern.test(route.path)))
      .map(key);
    expect(unclassified).toEqual([]);
  });

  it('answers 404 (or 403) and changes nothing, for every owned record another member holds', async () => {
    const leaks: string[] = [];
    const tried: string[] = [];
    for (const route of memberRoutes) {
      const owned = MEMBER_OWNED.find(([pattern]) => pattern.test(route.path));
      if (!owned) continue;
      const [, param, table, column] = owned;
      const mine = column === 'user_id' ? amanUserId : amanMemberId;
      const other = sqlite.prepare(`select * from "${table}" where tenant_id = ? and "${column}" is not null and "${column}" != ? limit 1`).get(SHARK, mine) as Record<string, unknown> | undefined;
      if (!other) continue;
      tried.push(key(route));
      const path = concretePath(route.path, (name) => (name === param ? String(other.id) : 'zz-s11-probe'));
      const bodySchema = chainFor(route).map(validatorSchemaOf).find((entry) => entry?.target === 'json')?.schema as ZodTypeAny | undefined;
      const body = MUTATING_METHODS.has(route.method) ? (bodySchema ? sampleValid(bodySchema, bodyIdFor) : {}) : undefined;
      const response = await call(aman, route.method, path, body);
      const gated = PROVIDER_GATED.has(key(route)) && response.status === 412;
      if (response.status !== 404 && response.status !== 403 && !gated) leaks.push(`${key(route)} → ${response.status}`);
      const after = sqlite.prepare(`select * from "${table}" where id = ?`).get(other.id) as Record<string, unknown> | undefined;
      if (JSON.stringify(after) !== JSON.stringify(other)) leaks.push(`${key(route)} changed ${table} ${String(other.id)}`);
    }
    expect(leaks).toEqual([]);
    // The seed and the fixture give another member's row for most of them.
    expect(tried.length).toBeGreaterThanOrEqual(8);
    expect(tried).toEqual(expect.arrayContaining(['POST /v1/me/privacy/requests/:id/download-link', 'DELETE /v1/me/privacy/health-notes/:id']));
  });
});

describe('[S11-API3] mass assignment: privileged and unknown fields on every write route are ignored or refused', () => {
  let reefBefore: Record<string, number>;
  let owner: TestSession;
  let member: TestSession;

  beforeAll(async () => {
    reefBefore = reefRowCounts();
    owner = await signIn('owner@sharkfitness.in', 'shark', true);
    member = await signIn('aman@sharkfitness.in', 'shark', true);
  });

  it('finds the validated write routes', () => {
    expect(jsonRoutes().length).toBeGreaterThan(250);
    // The S11 privacy write routes (member privacy centre and the console) are in the sweep.
    const privacy = jsonRoutes().map(({ route }) => key(route)).filter((name) => name.includes('/privacy/'));
    expect(privacy).toEqual(expect.arrayContaining(['POST /v1/me/privacy/requests', 'POST /v1/me/privacy/health-notes', 'PUT /v1/admin/privacy/settings', 'POST /v1/admin/privacy/incidents']));
  });

  // A sweep of the whole route table: hundreds of requests, several seconds.
  it('as a member on every member route: no 500, nothing injected in an accepted answer', async () => {
    const result = await sweep(member, 'aman@sharkfitness.in', 'shark', (route) => route.path.startsWith('/v1/member/') || route.path.startsWith('/v1/me/'));
    expect(result.failures).toEqual([]);
    expect(result.reached).toBeGreaterThan(3);
  }, 120_000);

  // A sweep of the whole route table: hundreds of requests, several seconds.
  it('as the owner on every staff, account and platform route: no 500, nothing injected in an accepted answer', async () => {
    const result = await sweep(owner, 'owner@sharkfitness.in', 'shark', (route) => !/^\/v1\/(member|platform)\//.test(route.path));
    expect(result.failures).toEqual([]);
    // Most refusals are the point (a strict body refusing the unknown keys, a
    // probe id that is not found); enough writes were accepted to mean something.
    expect(result.reached).toBeGreaterThan(20);
  }, 120_000);

  // A sweep of the whole route table: hundreds of requests, several seconds.
  it('as a platform admin on every platform route: no 500, nothing injected in an accepted answer', async () => {
    const platform = await signIn('platform@sharkfitness.io', 'platform', true);
    const result = await sweep(platform, 'platform@sharkfitness.io', 'platform', (route) => route.path.startsWith('/v1/platform/'));
    // Every platform body is strict, so the injected keys are refused outright (422).
    expect(result.failures).toEqual([]);
  }, 120_000);

  it('stored nothing injected, anywhere', () => {
    const stored: string[] = [];
    for (const { table, column } of textColumns()) {
      const row = sqlite.prepare(`select count(*) as n from "${table}" where "${column}" like ?`).get(`%${CANARY}%`) as { n: number };
      if (row.n > 0) stored.push(`${table}.${column} (${row.n})`);
    }
    expect(stored).toEqual([]);
  });

  it('wrote nothing into the other gym', () => {
    expect(reefRowCounts()).toEqual(reefBefore);
  });

  it('kept the owner an owner and the member a member', () => {
    const roles = db
      .select({ email: schema.users.email, role: schema.users.role })
      .from(schema.users)
      .where(and(eq(schema.users.tenantId, SHARK), ne(schema.users.role, 'member')))
      .all();
    expect(roles.some((row) => row.role === 'platform_admin' || row.role === 'platform_support')).toBe(false);
    const aman = db.select({ role: schema.users.role }).from(schema.users).where(and(eq(schema.users.tenantId, SHARK), eq(schema.users.email, 'aman@sharkfitness.in'))).get();
    expect(aman?.role).toBe('member');
  });
});
