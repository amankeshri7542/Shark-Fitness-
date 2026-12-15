import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import {
  ApiCheckInPage,
  ApiClassSessionPage,
  ApiInvoice,
  ApiInvoicePage,
  ApiKeyInfo,
  ApiLeadCreated,
  ApiLeadPage,
  ApiMember,
  ApiMemberPage,
  ApiMembership,
  ApiMembershipPage,
  ApiPaymentPage,
} from '@shark/contracts/public-api';
import { app } from '../app.js';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { MINUTE, now } from '../lib/time.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { PUBLIC_API_BODY_LIMIT_BYTES } from '../routes/public-api.js';
import { ORIGIN } from './helpers/browser.js';
import { call, signIn, type TestSession } from './helpers/session.js';

/**
 * S09: the public REST API under /v1/api. Every refusal a key can meet
 * (another gym's, revoked, expired, wrong scope, another branch, too many
 * wrong guesses, sent in the URL, sent where only a session belongs), BOLA on
 * every `:id` route, mass assignment and idempotency on the one write, cursor
 * pagination, and that what comes back is the minimum (no health data).
 */

const TENANT = 'ten_shark';
const ADMIN = '/v1/admin/integrations/api-keys';
const ALL_SCOPES = ['members:read', 'contacts:read', 'memberships:read', 'attendance:read', 'classes:read', 'billing:read', 'leads:read', 'leads:write'];

let owner: TestSession;
let reefOwner: TestSession;
let fullKey: string;
let reefKey: string;

async function issue(session: TestSession, body: Record<string, unknown> = {}): Promise<{ key: { id: string }; secret: string }> {
  const response = await call(session, 'POST', ADMIN, { name: `Key ${id('t')}`, scopes: ALL_SCOPES, ...body });
  expect(response.status).toBe(201);
  return (await response.json()) as { key: { id: string }; secret: string };
}

async function get(path: string, key: string | null, headers: Record<string, string> = {}): Promise<Response> {
  return app.request(`/v1/api${path}`, { headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers } });
}

async function post(path: string, key: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return app.request(`/v1/api${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function body<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}
async function code(response: Response): Promise<string> {
  return (await body<{ error: { code: string } }>(response)).error.code;
}

/**
 * The oldest record of a kind that a gym's own full key is served, read
 * through the API's own list (oldest first). Not an arbitrary database row:
 * the suite shares one database, and a row another file has just soft-deleted
 * or put in a branch made for its own test is one this key is rightly not
 * served, which made a "200 for my own record" check flaky.
 */
async function firstId(table: 'members' | 'memberships' | 'invoices', tenantId: string): Promise<string> {
  const key = tenantId === TENANT ? fullKey : reefKey;
  const response = await get(`/${table}?limit=1`, key);
  expect(response.status, `${tenantId} /${table}`).toBe(200);
  const items = (await body<{ items: Array<{ id: string }> }>(response)).items;
  expect(items.length, `${tenantId} has ${table}`).toBe(1);
  return items[0]!.id;
}

beforeAll(async () => {
  owner = await signIn('owner@sharkfitness.in', 'shark', true);
  reefOwner = await signIn('owner@reefathletic.in', 'reef', true);
  fullKey = (await issue(owner)).secret;
  reefKey = (await issue(reefOwner)).secret;
});
beforeEach(() => resetRateLimitsForTest());

describe('S09 public API: what a key opens', () => {
  it('describes itself, and answers every read with no-store', async () => {
    const response = await get('/key', fullKey);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const info = ApiKeyInfo.parse(await response.json());
    expect(info.tenant.slug).toBe('shark');
    expect(info.scopes).toEqual(ALL_SCOPES);
  });

  it('answers each list with the documented page, and only this gym', async () => {
    const pages = [
      ['/members', ApiMemberPage],
      ['/memberships', ApiMembershipPage],
      ['/check-ins', ApiCheckInPage],
      ['/classes', ApiClassSessionPage],
      ['/invoices', ApiInvoicePage],
      ['/payments', ApiPaymentPage],
      ['/leads', ApiLeadPage],
    ] as const;
    for (const [path, schemaOf] of pages) {
      const response = await get(`${path}?limit=100`, fullKey);
      expect(response.status, path).toBe(200);
      const page = schemaOf.parse(await response.json());
      expect(page.items.length, path).toBeGreaterThan(0);
    }
    const members = ApiMemberPage.parse(await body(await get('/members?limit=100', fullKey)));
    const reefIds = new Set(db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.tenantId, 'ten_reef')).all().map((r) => r.id));
    expect(members.items.some((member) => reefIds.has(member.id))).toBe(false);
  });

  it('sends the minimum: no health, notes, date of birth or address, and contact details only with contacts:read', async () => {
    const withContacts = ApiMemberPage.parse(await body(await get('/members?limit=5', fullKey)));
    expect(withContacts.items[0]!.contact).toBeDefined();
    const text = JSON.stringify(withContacts);
    for (const word of ['health', 'medical', 'injur', 'parq', 'dateOfBirth', 'dob', 'address', 'emergency', 'notes', 'photo', 'gender']) {
      expect(text.toLowerCase()).not.toContain(word.toLowerCase());
    }
    const plain = (await issue(owner, { scopes: ['members:read', 'leads:read'] })).secret;
    const without = ApiMemberPage.parse(await body(await get('/members?limit=5', plain)));
    expect(without.items.every((member) => member.contact === undefined)).toBe(true);
    const leads = ApiLeadPage.parse(await body(await get('/leads?limit=5', plain)));
    expect(leads.items.every((lead) => lead.contact === undefined)).toBe(true);
  });

  it('gets one record by id for members, memberships and invoices', async () => {
    const member = ApiMember.parse(await body(await get(`/members/${await firstId('members', TENANT)}`, fullKey)));
    expect(member.id).toBe(await firstId('members', TENANT));
    ApiMembership.parse(await body(await get(`/memberships/${await firstId('memberships', TENANT)}`, fullKey)));
    ApiInvoice.parse(await body(await get(`/invoices/${await firstId('invoices', TENANT)}`, fullKey)));
  });
});

describe('S09 public API: cursor pagination (K-08)', () => {
  it('walks every member exactly once, two at a time', async () => {
    // Other suites add members to the shared test database, so the count is
    // not fixed: walk both ways to the end and compare.
    const walk = async (limit: number): Promise<string[]> => {
      const ids: string[] = [];
      let cursor: string | null = null;
      for (let pages = 0; pages < 5_000; pages += 1) {
        const query: string = cursor ? `?limit=${limit}&cursor=${encodeURIComponent(cursor)}` : `?limit=${limit}`;
        const page = ApiMemberPage.parse(await body(await get(`/members${query}`, fullKey)));
        expect(page.items.length).toBeLessThanOrEqual(limit);
        ids.push(...page.items.map((member) => member.id));
        cursor = page.nextCursor;
        if (!cursor) return ids;
      }
      throw new Error('The cursor never ended.');
    };
    const seen = await walk(2);
    const all = await walk(100);
    expect(seen.length).toBeGreaterThan(2);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual(all);
  });

  it('refuses a cursor it did not make, a limit over 100 and a parameter it does not take', async () => {
    expect((await get('/members?cursor=not-a-cursor', fullKey)).status).toBe(422);
    expect((await get('/members?limit=101', fullKey)).status).toBe(422);
    expect((await get('/members?tenantId=ten_reef', fullKey)).status).toBe(422);
  });
});

describe('S09 public API: keys that open nothing', () => {
  it('refuses no key, a malformed key and an unknown key with 401', async () => {
    expect((await get('/members', null)).status).toBe(401);
    expect((await get('/members', 'not-a-key')).status).toBe(401);
    expect((await get('/members', `shk_test_${'A'.repeat(40)}`)).status).toBe(401);
    expect((await get('/members', `shk_live_${'A'.repeat(40)}`)).status).toBe(401);
    const basic = await app.request('/v1/api/members', { headers: { authorization: `Basic ${Buffer.from(`${fullKey}:`).toString('base64')}` } });
    expect(basic.status).toBe(401);
  });

  it('refuses a revoked key and an expired key', async () => {
    const revoked = await issue(owner);
    expect((await call(owner, 'POST', `${ADMIN}/${revoked.key.id}/revoke`)).status).toBe(200);
    expect((await get('/key', revoked.secret)).status).toBe(401);

    const expiring = await issue(owner, { expiresAt: new Date(now() + 10 * MINUTE).toISOString() });
    expect((await get('/key', expiring.secret)).status).toBe(200);
    db.update(schema.apiKeys).set({ expiresAt: now() - 1 }).where(eq(schema.apiKeys.id, expiring.key.id)).run();
    expect((await get('/key', expiring.secret)).status).toBe(401);
  });

  it('refuses a key while its gym is suspended', async () => {
    const issued = await issue(reefOwner);
    const tenant = db.select({ status: schema.tenants.status }).from(schema.tenants).where(eq(schema.tenants.id, 'ten_reef')).get()!;
    db.update(schema.tenants).set({ status: 'suspended' }).where(eq(schema.tenants.id, 'ten_reef')).run();
    try {
      expect((await get('/key', issued.secret)).status).toBe(401);
    } finally {
      db.update(schema.tenants).set({ status: tenant.status }).where(eq(schema.tenants.id, 'ten_reef')).run();
    }
  });

  it('refuses a key in the query string before looking it up, however it is named', async () => {
    for (const query of [`api_key=${fullKey}`, `key=${fullKey}`, `access_token=${fullKey}`, `token=x`, `cursor=${fullKey}`, `${fullKey}=1`]) {
      const response = await get(`/members?${query}`, fullKey);
      expect(response.status, query).toBe(401);
      expect(await code(response)).toBe('UNAUTHENTICATED');
    }
  });

  it('refuses every key from an address after 20 wrong ones in a minute, a right one included', async () => {
    const headers = { 'x-forwarded-for': '198.51.100.77' };
    for (let attempt = 0; attempt < 20; attempt += 1) {
      expect((await get('/key', `shk_test_${String(attempt).padStart(40, 'x')}`, headers)).status).toBe(401);
    }
    const blocked = await get('/key', `shk_test_${'y'.repeat(40)}`, headers);
    expect(blocked.status).toBe(429);
    expect((await get('/key', fullKey, headers)).status).toBe(429);
    // A right key does not spend the budget.
    resetRateLimitsForTest();
    for (let attempt = 0; attempt < 30; attempt += 1) expect((await get('/key', fullKey, headers)).status).toBe(200);
  });
});

describe('S09 public API: scope, licence and branch', () => {
  it('answers 403 for a scope the key does not hold', async () => {
    const membersOnly = (await issue(owner, { scopes: ['members:read'] })).secret;
    expect((await get('/members', membersOnly)).status).toBe(200);
    for (const path of ['/memberships', '/check-ins', '/classes', '/invoices', '/payments', '/leads', `/invoices/${await firstId('invoices', TENANT)}`]) {
      const response = await get(path, membersOnly);
      expect(response.status, path).toBe(403);
      expect(await code(response)).toBe('FORBIDDEN');
    }
    const readLeads = (await issue(owner, { scopes: ['leads:read'] })).secret;
    const write = await post('/leads', readLeads, { branchId: 'br_hsr', name: 'No scope', phone: '9000000001' }, { 'idempotency-key': id('idem') });
    expect(write.status).toBe(403);
  });

  it('answers 403 MODULE_NOT_LICENSED without integrations, and without the module that owns the data', async () => {
    const licence = (module: string) => and(eq(schema.tenantModuleLicences.tenantId, TENANT), eq(schema.tenantModuleLicences.module, module));
    const swap = async (module: string, fn: () => Promise<void>) => {
      const row = db.select().from(schema.tenantModuleLicences).where(licence(module)).get()!;
      db.update(schema.tenantModuleLicences).set({ status: 'cancelled' }).where(licence(module)).run();
      try {
        await fn();
      } finally {
        db.update(schema.tenantModuleLicences).set({ status: row.status }).where(licence(module)).run();
      }
    };
    await swap('integrations', async () => {
      const response = await get('/members', fullKey);
      expect(response.status).toBe(403);
      expect(await code(response)).toBe('MODULE_NOT_LICENSED');
    });
    await swap('crm', async () => {
      expect(await code(await get('/leads', fullKey))).toBe('MODULE_NOT_LICENSED');
      expect((await get('/members', fullKey)).status).toBe(200);
    });
    await swap('billing', async () => {
      for (const path of ['/memberships', '/invoices', '/payments']) expect(await code(await get(path, fullKey))).toBe('MODULE_NOT_LICENSED');
    });
    await swap('access', async () => expect(await code(await get('/check-ins', fullKey))).toBe('MODULE_NOT_LICENSED'));
    await swap('classes', async () => expect(await code(await get('/classes', fullKey))).toBe('MODULE_NOT_LICENSED'));
  });

  it('keeps a branch-restricted key to its branch', async () => {
    const hsr = (await issue(owner, { branchId: 'br_hsr' })).secret;
    const members = ApiMemberPage.parse(await body(await get('/members?limit=100', hsr)));
    expect(members.items.length).toBeGreaterThan(0);
    // In scope: a home branch of HSR, or an explicit grant into HSR (as in the console).
    const granted = new Set(
      db.select({ id: schema.memberBranches.memberId }).from(schema.memberBranches).where(eq(schema.memberBranches.branchId, 'br_hsr')).all().map((r) => r.id),
    );
    expect(members.items.every((member) => member.homeBranchId === 'br_hsr' || granted.has(member.id))).toBe(true);
    expect(members.items.some((member) => member.homeBranchId === 'br_kor' && !granted.has(member.id))).toBe(false);

    expect((await get('/members?branchId=br_kor', hsr)).status).toBe(403);
    expect((await get('/classes?branchId=br_kor', hsr)).status).toBe(403);
    expect((await get('/leads?branchId=br_kor', hsr)).status).toBe(403);

    const korMember = db
      .select({ id: schema.members.id })
      .from(schema.members)
      .where(eq(schema.members.homeBranchId, 'br_kor'))
      .all()
      .map((row) => row.id)
      .find((memberId) => !granted.has(memberId))!;
    expect((await get(`/members/${korMember}`, hsr)).status).toBe(404);
    const korMembership = db
      .select({ id: schema.memberships.id })
      .from(schema.memberships)
      .where(eq(schema.memberships.memberId, korMember))
      .get();
    if (korMembership) expect((await get(`/memberships/${korMembership.id}`, hsr)).status).toBe(404);
    const korInvoice = db.select({ id: schema.invoices.id }).from(schema.invoices).where(eq(schema.invoices.branchId, 'br_kor')).get();
    if (korInvoice) expect((await get(`/invoices/${korInvoice.id}`, hsr)).status).toBe(404);

    const classes = ApiClassSessionPage.parse(await body(await get('/classes?limit=100', hsr)));
    expect(classes.items.every((session) => session.branchId === 'br_hsr')).toBe(true);
    const checkIns = ApiCheckInPage.parse(await body(await get('/check-ins?limit=100', hsr)));
    expect(checkIns.items.every((visit) => visit.branchId === 'br_hsr')).toBe(true);
    const invoices = ApiInvoicePage.parse(await body(await get('/invoices?limit=100', hsr)));
    expect(invoices.items.every((invoice) => invoice.branchId === 'br_hsr')).toBe(true);

    const write = await post('/leads', hsr, { branchId: 'br_kor', name: 'Other branch', phone: '9000000002' }, { 'idempotency-key': id('idem') });
    expect(write.status).toBe(403);
  });
});

describe('S09 public API: BOLA on every :id route', () => {
  it("answers 404 for another gym's record, and for one that does not exist", async () => {
    const routes = [
      ['/members/', 'members'],
      ['/memberships/', 'memberships'],
      ['/invoices/', 'invoices'],
    ] as const;
    for (const [path, table] of routes) {
      const sharkId = await firstId(table, TENANT);
      expect((await get(`${path}${sharkId}`, fullKey)).status, `${path} shark key, shark id`).toBe(200);
      expect((await get(`${path}${sharkId}`, reefKey)).status, `${path} reef key, shark id`).toBe(404);
      expect((await get(`${path}nope_${id('x')}`, fullKey)).status).toBe(404);
    }
    // The demo's second gym has members only: the other direction, for them.
    const reefMember = await firstId('members', 'ten_reef');
    expect((await get(`/members/${reefMember}`, fullKey)).status).toBe(404);
    expect((await get(`/members/${reefMember}`, reefKey)).status).toBe(200);
  });

  it("answers a list filtered by another gym's member with nothing", async () => {
    const reefMember = await firstId('members', 'ten_reef');
    for (const path of ['/memberships', '/check-ins', '/invoices', '/payments']) {
      const page = (await body<{ items: unknown[] }>(await get(`${path}?memberId=${reefMember}`, fullKey)));
      expect(page.items, path).toHaveLength(0);
    }
  });
});

describe('S09 public API: the one write, POST /leads', () => {
  it('creates a lead from the API, audited and announced', async () => {
    const response = await post('/leads', fullKey, { branchId: 'br_hsr', name: 'Api Lead', phone: '9123400001', campaign: 'Partner site' }, { 'idempotency-key': id('idem') });
    expect(response.status).toBe(201);
    const created = ApiLeadCreated.parse(await response.json());
    expect(created.lead).toMatchObject({ name: 'Api Lead', source: 'api', stage: 'new', branchId: 'br_hsr', campaign: 'Partner site' });
    const audit = db.select().from(schema.auditLog).where(and(eq(schema.auditLog.tenantId, TENANT), eq(schema.auditLog.entityId, created.lead.id))).all();
    expect(audit.map((row) => row.action)).toContain('lead.created');
    expect(audit[0]!.actorRole).toBe('api_key');
  });

  it('requires an Idempotency-Key, and replays the first answer for the same key', async () => {
    const lead = { branchId: 'br_hsr', name: 'Replay Lead', email: `replay-${id('e')}@example.test` };
    expect((await post('/leads', fullKey, lead)).status).toBe(422);
    expect((await post('/leads', fullKey, lead, { 'idempotency-key': 'short' })).status).toBe(422);
    const key = id('idem');
    const first = ApiLeadCreated.parse(await body(await post('/leads', fullKey, lead, { 'idempotency-key': key })));
    const again = ApiLeadCreated.parse(await body(await post('/leads', fullKey, lead, { 'idempotency-key': key })));
    expect(again.lead.id).toBe(first.lead.id);
    const rows = db.select().from(schema.leads).where(eq(schema.leads.email, lead.email)).all();
    expect(rows).toHaveLength(1);
    expect((await post('/leads', fullKey, { ...lead, name: 'Changed' }, { 'idempotency-key': key })).status).toBe(409);
  });

  it('refuses fields a caller may not set (mass assignment)', async () => {
    const base = { branchId: 'br_hsr', name: 'Mass', phone: '9123400002' };
    for (const extra of [{ stage: 'won' }, { source: 'walk_in' }, { ownerId: 'usr_x' }, { tenantId: 'ten_reef' }, { convertedMemberId: 'mem_x' }, { id: 'led_x' }]) {
      const response = await post('/leads', fullKey, { ...base, ...extra }, { 'idempotency-key': id('idem') });
      expect(response.status, JSON.stringify(extra)).toBe(422);
    }
    expect((await post('/leads', fullKey, { branchId: 'br_hsr', name: 'No contact' }, { 'idempotency-key': id('idem') })).status).toBe(422);
    expect(db.select().from(schema.leads).where(inArray(schema.leads.name, ['Mass', 'No contact'])).all()).toHaveLength(0);
  });

  it('has its own 16 KB body cap, far below the API-wide 1 MB, declared or streamed', async () => {
    const name = 'B'.repeat(PUBLIC_API_BODY_LIMIT_BYTES);
    const oversize = JSON.stringify({ branchId: 'br_hsr', name, phone: '9123400005' });
    const declared = await app.request('/v1/api/leads', {
      method: 'POST',
      headers: { authorization: `Bearer ${fullKey}`, 'content-type': 'application/json', 'idempotency-key': id('idem'), 'content-length': String(Buffer.byteLength(oversize)) },
      body: oversize,
    });
    expect(declared.status).toBe(413);
    expect(await code(declared)).toBe('PAYLOAD_TOO_LARGE');
    // Streamed with no Content-Length: counted as it is read, still a 413 (not the validator's 422).
    const bytes = new TextEncoder().encode(oversize);
    const streamed = await app.request('/v1/api/leads', {
      method: 'POST',
      headers: { authorization: `Bearer ${fullKey}`, 'content-type': 'application/json', 'idempotency-key': id('idem') },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          for (let offset = 0; offset < bytes.length; offset += 4096) controller.enqueue(bytes.slice(offset, offset + 4096));
          controller.close();
        },
      }),
      duplex: 'half',
    } as RequestInit);
    expect(streamed.status).toBe(413);
    expect(await code(streamed)).toBe('PAYLOAD_TOO_LARGE');
    // A declared size is refused before any key is looked up.
    const anonymous = await app.request('/v1/api/leads', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(oversize)) },
      body: oversize,
    });
    expect(anonymous.status).toBe(413);
    expect(db.select().from(schema.leads).where(eq(schema.leads.name, name)).all()).toHaveLength(0);
  });

  it("refuses another gym's branch", async () => {
    const response = await post('/leads', fullKey, { branchId: 'brn_reef_main', name: 'Cross', phone: '9123400003' }, { 'idempotency-key': id('idem') });
    expect(response.status).toBe(403);
  });

  it('needs no Origin or CSRF token (no cookie is read), and a hostile Origin changes nothing', async () => {
    const response = await post('/leads', fullKey, { branchId: 'br_hsr', name: 'Server Lead', phone: '9123400004' }, {
      'idempotency-key': id('idem'),
      origin: 'https://evil.example',
    });
    expect(response.status).toBe(201);
  });
});

describe('S09 public API: credentials stay on their own surface', () => {
  it('does not accept a console session cookie, with or without a CSRF token', async () => {
    const response = await app.request('/v1/api/key', { headers: { cookie: owner.cookie, origin: ORIGIN } });
    expect(response.status).toBe(401);
    const write = await app.request('/v1/api/leads', {
      method: 'POST',
      headers: { cookie: owner.cookie, origin: ORIGIN, 'x-csrf-token': owner.csrfToken, 'content-type': 'application/json', 'idempotency-key': id('idem') },
      body: JSON.stringify({ branchId: 'br_hsr', name: 'Cookie Lead', phone: '9123400005' }),
    });
    expect(write.status).toBe(401);
  });

  it('does not accept an API key on /v1/admin, /v1/me or /v1/member', async () => {
    for (const path of ['/v1/admin/members', '/v1/admin/integrations/api-keys', '/v1/me', '/v1/member/home']) {
      const response = await app.request(path, { headers: { authorization: `Bearer ${fullKey}` } });
      expect(response.status, path).toBe(401);
    }
  });

  it('never lets a browser page send the key: CORS does not allow the Authorization header', async () => {
    const preflight = await app.request('/v1/api/members', {
      method: 'OPTIONS',
      headers: { origin: ORIGIN, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' },
    });
    expect((preflight.headers.get('access-control-allow-headers') ?? '').toLowerCase()).not.toContain('authorization');
  });

  it('records when and from where a key was last used, at most every five minutes', async () => {
    const issued = await issue(owner, { scopes: ['members:read'] });
    expect((await get('/key', issued.secret)).status).toBe(200);
    const first = db.select().from(schema.apiKeys).where(eq(schema.apiKeys.id, issued.key.id)).get()!;
    expect(first.lastUsedAt).not.toBeNull();
    expect((await get('/key', issued.secret)).status).toBe(200);
    const second = db.select().from(schema.apiKeys).where(eq(schema.apiKeys.id, issued.key.id)).get()!;
    expect(second.lastUsedAt).toBe(first.lastUsedAt);
    db.update(schema.apiKeys).set({ lastUsedAt: now() - 6 * MINUTE }).where(eq(schema.apiKeys.id, issued.key.id)).run();
    expect((await get('/key', issued.secret)).status).toBe(200);
    const third = db.select().from(schema.apiKeys).where(eq(schema.apiKeys.id, issued.key.id)).get()!;
    expect(third.lastUsedAt!).toBeGreaterThan(now() - MINUTE);
  });
});
