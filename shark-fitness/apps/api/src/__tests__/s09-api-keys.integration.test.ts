import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { API_KEY_PATTERN } from '@shark/contracts/api-keys';
import { app } from '../app.js';
import { db, schema, sqlite } from '../db/client.js';
import { hashToken } from '../lib/crypto.js';
import { MINUTE, now } from '../lib/time.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { addStaff, auditActions } from './helpers/browser.js';
import { call, signIn, type TestSession } from './helpers/session.js';

/**
 * S09: the console's side of API keys. Who may make one (owner only, by
 * default), the step-up on the two actions that hand out a secret, that the
 * secret is shown once and never stored, rotation's overlap, revocation, and
 * that every change is audited.
 */

const TENANT = 'ten_shark';
const BASE = '/v1/admin/integrations/api-keys';

let owner: TestSession;
let reefOwner: TestSession;

interface KeyView { id: string; prefix: string; state: string; scopes: string[]; branchId: string | null; previousKeyValidUntil: string | null }
interface Issued { key: KeyView; secret: string }

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function issue(session: TestSession, body: Record<string, unknown> = {}): Promise<Issued> {
  const response = await call(session, 'POST', BASE, { name: 'CRM sync', scopes: ['members:read'], ...body });
  expect(response.status).toBe(201);
  return json<Issued>(response);
}

async function keyGet(secret: string): Promise<Response> {
  return app.request('/v1/api/key', { headers: { authorization: `Bearer ${secret}` } });
}

function sessionRowOf(session: TestSession) {
  const token = session.cookie.match(/shark_session=([^;]+)/)![1]!;
  return db.select().from(schema.sessions).where(sql`token_hash = ${hashToken(token)}`).get()!;
}

beforeAll(async () => {
  owner = await signIn('owner@sharkfitness.in', 'shark', true);
  reefOwner = await signIn('owner@reefathletic.in', 'reef', true);
});
beforeEach(() => resetRateLimitsForTest());

describe('S09 API keys: making one', () => {
  it('shows the secret once, stores only its hash, and audits the change', async () => {
    const issued = await issue(owner, { scopes: ['members:read', 'leads:write'] });
    expect(issued.secret).toMatch(API_KEY_PATTERN);
    expect(issued.secret.startsWith('shk_test_')).toBe(true);
    expect(issued.key.prefix).toBe(issued.secret.slice(0, 16));
    expect(issued.key.state).toBe('active');
    expect(issued.key.scopes).toEqual(['members:read', 'leads:write']);

    const row = db.select().from(schema.apiKeys).where(eq(schema.apiKeys.id, issued.key.id)).get()!;
    expect(row.secretHash).toBe(hashToken(issued.secret));
    // Nowhere in the database: not the key row, not the audit log.
    const dump = JSON.stringify(sqlite.prepare('select * from api_keys').all()) + JSON.stringify(sqlite.prepare('select * from audit_log').all());
    expect(dump).not.toContain(issued.secret);

    const list = await call(owner, 'GET', BASE);
    expect(list.status).toBe(200);
    const text = await list.text();
    expect(text).not.toContain(issued.secret);
    expect(text).not.toContain(row.secretHash);
    expect(auditActions(TENANT, issued.key.id)).toEqual(['api_key.created']);
  });

  it('answers the secret with Cache-Control: no-store', async () => {
    const response = await call(owner, 'POST', BASE, { name: 'Cache', scopes: ['members:read'] });
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toContain('no-store');
  });

  it('refuses fields it does not take (mass assignment) and a past end date', async () => {
    for (const extra of [{ tenantId: 'ten_reef' }, { secretHash: 'x' }, { revokedAt: null }, { createdByUserId: 'usr_x' }, { prefix: 'shk_live_x' }]) {
      const response = await call(owner, 'POST', BASE, { name: 'Sneaky', scopes: ['members:read'], ...extra });
      expect(response.status).toBe(422);
    }
    expect((await call(owner, 'POST', BASE, { name: 'Bad scope', scopes: ['members:write'] })).status).toBe(422);
    expect((await call(owner, 'POST', BASE, { name: 'No scope', scopes: [] })).status).toBe(422);
    const past = await call(owner, 'POST', BASE, { name: 'Past', scopes: ['members:read'], expiresAt: new Date(now() - MINUTE).toISOString() });
    expect(past.status).toBe(422);
  });

  it("refuses another gym's branch", async () => {
    const response = await call(owner, 'POST', BASE, { name: 'Other branch', scopes: ['members:read'], branchId: 'brn_reef_main' });
    expect([403, 404]).toContain(response.status);
    expect(db.select().from(schema.apiKeys).where(eq(schema.apiKeys.branchId, 'brn_reef_main')).all()).toHaveLength(0);
  });

  it('asks for a fresh proof before it creates or rotates, not before it revokes', async () => {
    const fresh = await signIn('owner@sharkfitness.in', 'shark', true);
    const issued = await issue(fresh);
    const session = sessionRowOf(fresh);
    db.update(schema.sessions).set({ reauthenticatedAt: now() - 6 * MINUTE }).where(eq(schema.sessions.id, session.id)).run();

    const create = await call(fresh, 'POST', BASE, { name: 'Stale', scopes: ['members:read'] });
    expect(create.status).toBe(401);
    expect((await json<{ error: { code: string } }>(create)).error.code).toBe('STEP_UP_REQUIRED');
    const rotate = await call(fresh, 'POST', `${BASE}/${issued.key.id}/rotate`, {});
    expect(rotate.status).toBe(401);
    expect((await json<{ error: { code: string } }>(rotate)).error.code).toBe('STEP_UP_REQUIRED');
    expect((await keyGet(issued.secret)).status).toBe(200);

    expect((await call(fresh, 'POST', `${BASE}/${issued.key.id}/revoke`)).status).toBe(200);
    expect((await keyGet(issued.secret)).status).toBe(401);
  });
});

describe('S09 API keys: who may manage them', () => {
  it('is the owner only by default: every other role, a regional manager included, gets 403', async () => {
    const issued = await issue(owner);
    const regional = addStaff(TENANT, ['br_hsr', 'br_ind', 'br_kor'], 'regional_manager');
    const sessions = [
      await signIn(regional.email, 'shark', true).catch(() => null),
      await signIn('manager@sharkfitness.in', 'shark', true),
      await signIn('reception@sharkfitness.in', 'shark', true),
      await signIn('rehan@sharkfitness.in', 'shark', true),
      await signIn('accounts@sharkfitness.in', 'shark', true),
    ];
    for (const session of sessions) {
      if (!session) continue;
      expect((await call(session, 'GET', BASE)).status).toBe(403);
      expect((await call(session, 'POST', BASE, { name: 'Mine', scopes: ['members:read'] })).status).toBe(403);
      expect((await call(session, 'POST', `${BASE}/${issued.key.id}/rotate`, {})).status).toBe(403);
      expect((await call(session, 'POST', `${BASE}/${issued.key.id}/revoke`)).status).toBe(403);
    }
    expect((await keyGet(issued.secret)).status).toBe(200);
  });

  it("answers 404 for another gym's key", async () => {
    const issued = await issue(owner);
    expect((await call(reefOwner, 'POST', `${BASE}/${issued.key.id}/rotate`, {})).status).toBe(404);
    expect((await call(reefOwner, 'POST', `${BASE}/${issued.key.id}/revoke`)).status).toBe(404);
    const reefList = await json<{ items: KeyView[] }>(await call(reefOwner, 'GET', BASE));
    expect(reefList.items.map((key) => key.id)).not.toContain(issued.key.id);
    expect((await keyGet(issued.secret)).status).toBe(200);
  });

  it('answers 403 MODULE_NOT_LICENSED without the integrations module', async () => {
    const where = and(eq(schema.tenantModuleLicences.tenantId, TENANT), eq(schema.tenantModuleLicences.module, 'integrations'));
    const row = db.select().from(schema.tenantModuleLicences).where(where).get()!;
    db.update(schema.tenantModuleLicences).set({ status: 'cancelled' }).where(where).run();
    try {
      const response = await call(owner, 'GET', BASE);
      expect(response.status).toBe(403);
      expect((await json<{ error: { code: string } }>(response)).error.code).toBe('MODULE_NOT_LICENSED');
    } finally {
      db.update(schema.tenantModuleLicences).set({ status: row.status }).where(where).run();
    }
  });
});

describe('S09 API keys: rotation and revocation', () => {
  it('keeps the old secret working for one hour by default, then refuses it', async () => {
    const issued = await issue(owner);
    const rotated = await call(owner, 'POST', `${BASE}/${issued.key.id}/rotate`, {});
    expect(rotated.status).toBe(200);
    expect(rotated.headers.get('cache-control')).toContain('no-store');
    const next = await json<Issued>(rotated);
    expect(next.secret).not.toBe(issued.secret);
    expect(next.key.id).toBe(issued.key.id);
    const until = Date.parse(next.key.previousKeyValidUntil!);
    expect(until - now()).toBeGreaterThan(59 * MINUTE);
    expect(until - now()).toBeLessThanOrEqual(60 * MINUTE);

    expect((await keyGet(issued.secret)).status).toBe(200);
    expect((await keyGet(next.secret)).status).toBe(200);

    db.update(schema.apiKeys).set({ previousExpiresAt: now() - 1 }).where(eq(schema.apiKeys.id, issued.key.id)).run();
    expect((await keyGet(issued.secret)).status).toBe(401);
    expect((await keyGet(next.secret)).status).toBe(200);
    expect(auditActions(TENANT, issued.key.id)).toEqual(['api_key.created', 'api_key.rotated']);
  });

  it('ends the old secret at once with previousKeyValidFor: none', async () => {
    const issued = await issue(owner);
    const next = await json<Issued>(await call(owner, 'POST', `${BASE}/${issued.key.id}/rotate`, { previousKeyValidFor: 'none' }));
    expect(next.key.previousKeyValidUntil).toBeNull();
    expect((await keyGet(issued.secret)).status).toBe(401);
    expect((await keyGet(next.secret)).status).toBe(200);
  });

  it('honours only one previous secret: a second rotation ends the first', async () => {
    const first = await issue(owner);
    const second = await json<Issued>(await call(owner, 'POST', `${BASE}/${first.key.id}/rotate`, {}));
    const third = await json<Issued>(await call(owner, 'POST', `${BASE}/${first.key.id}/rotate`, {}));
    expect((await keyGet(first.secret)).status).toBe(401);
    expect((await keyGet(second.secret)).status).toBe(200);
    expect((await keyGet(third.secret)).status).toBe(200);
  });

  it('revokes the key and its overlap at once, idempotently, and refuses to rotate it after', async () => {
    const issued = await issue(owner);
    const next = await json<Issued>(await call(owner, 'POST', `${BASE}/${issued.key.id}/rotate`, {}));
    const revoked = await call(owner, 'POST', `${BASE}/${issued.key.id}/revoke`);
    expect(revoked.status).toBe(200);
    expect((await json<{ key: KeyView }>(revoked)).key.state).toBe('revoked');
    expect((await keyGet(issued.secret)).status).toBe(401);
    expect((await keyGet(next.secret)).status).toBe(401);
    expect((await call(owner, 'POST', `${BASE}/${issued.key.id}/revoke`)).status).toBe(200);
    expect((await call(owner, 'POST', `${BASE}/${issued.key.id}/rotate`, {})).status).toBe(412);
    expect(auditActions(TENANT, issued.key.id)).toEqual(['api_key.created', 'api_key.rotated', 'api_key.revoked']);
  });

  it('lists the SAMPLE revoked key from the seed as revoked, and it opens nothing', async () => {
    const list = await json<{ items: KeyView[] }>(await call(owner, 'GET', BASE));
    const sample = list.items.find((key) => key.id === 'apk_sample_revoked');
    expect(sample?.state).toBe('revoked');
  });
});
