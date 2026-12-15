import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { parse } from 'yaml';
import { app } from '../app.js';
import { id } from '../lib/ids.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { PUBLIC_API_OPERATIONS, openApiPath, renderOpenApiYaml } from '../openapi/document.js';
import { listRoutes } from './helpers/routes.js';
import { call, signIn } from './helpers/session.js';

/**
 * S09 contract tests: docs/api/openapi.yaml is what the code generates, it
 * lists every route under /v1/api (and nothing else), and every real answer —
 * success and error — validates against the schema the document gives for it,
 * read from the committed YAML with a JSON Schema 2020-12 validator.
 */

const YAML_PATH = fileURLToPath(new URL('../../../../docs/api/openapi.yaml', import.meta.url));
const committed = readFileSync(YAML_PATH, 'utf8');
const doc = parse(committed) as {
  openapi: string;
  paths: Record<string, Record<string, { responses: Record<string, { content: Record<string, { schema: unknown }> }> }>>;
  components: { schemas: Record<string, unknown> };
};

const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema({ $id: 'openapi', components: doc.components });
const validators = new Map<string, ReturnType<typeof ajv.compile>>();

/** A success is JSON; every error is problem+json (RFC 9457, S11). */
const mediaTypeFor = (status: number) => (status < 400 ? 'application/json' : 'application/problem+json');

/** The documented schema for one answer, compiled once. */
function validatorFor(path: string, method: string, status: number) {
  const key = `${method} ${path} ${status}`;
  if (!validators.has(key)) {
    const response = doc.paths[path]?.[method]?.responses[String(status)];
    if (!response) throw new Error(`${key} is not documented`);
    const media = response.content[mediaTypeFor(status)];
    if (!media) throw new Error(`${key} is not documented as ${mediaTypeFor(status)}`);
    const schemaJson = JSON.stringify(media.schema).replaceAll('"#/components/', '"openapi#/components/');
    validators.set(key, ajv.compile(JSON.parse(schemaJson) as object));
  }
  return validators.get(key)!;
}

async function expectDocumented(response: Response, path: string, method: string): Promise<unknown> {
  expect(response.headers.get('content-type'), `${method} ${path} ${response.status}`).toContain(mediaTypeFor(response.status));
  const body = (await response.json()) as unknown;
  const validate = validatorFor(path, method, response.status);
  if (!validate(body)) throw new Error(`${method.toUpperCase()} ${path} ${response.status}: ${ajv.errorsText(validate.errors)}\n${JSON.stringify(body).slice(0, 400)}`);
  return body;
}

/**
 * The oldest record of a kind the full key is served, read through the API's
 * own list. Not an arbitrary database row: the suite shares one database, and
 * a member another file has soft-deleted or put in a branch of its own is
 * rightly a 404 here, which made this test flaky.
 */
async function sample(table: 'members' | 'memberships' | 'invoices'): Promise<string> {
  const response = await app.request(`/v1/api/${table}?limit=1`, { headers: { authorization: `Bearer ${fullKey}` } });
  expect(response.status, table).toBe(200);
  const items = ((await response.json()) as { items: Array<{ id: string }> }).items;
  expect(items.length, table).toBe(1);
  return items[0]!.id;
}

let fullKey: string;
let narrowKey: string;

beforeAll(async () => {
  const owner = await signIn('owner@sharkfitness.in', 'shark', true);
  const make = async (scopes: string[]) => {
    const response = await call(owner, 'POST', '/v1/admin/integrations/api-keys', { name: `Contract ${id('t')}`, scopes });
    expect(response.status).toBe(201);
    return ((await response.json()) as { secret: string }).secret;
  };
  fullKey = await make(['members:read', 'contacts:read', 'memberships:read', 'attendance:read', 'classes:read', 'billing:read', 'leads:read', 'leads:write']);
  narrowKey = await make(['members:read']);
});
beforeEach(() => resetRateLimitsForTest());

describe('S09 OpenAPI document', () => {
  it('is OpenAPI 3.1, and the committed YAML is what the code generates (run openapi:generate)', () => {
    expect(doc.openapi).toBe('3.1.0');
    expect(committed).toBe(renderOpenApiYaml());
  });

  it('documents every route under /v1/api, and no route that does not exist', () => {
    const served = listRoutes()
      .filter((route) => route.path.startsWith('/v1/api/'))
      .map((route) => `${route.method.toLowerCase()} ${route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}')}`)
      .sort();
    const documented = Object.entries(doc.paths)
      .flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method} ${path}`))
      .sort();
    expect(served.length).toBeGreaterThan(0);
    expect(documented).toEqual(served);
    expect(PUBLIC_API_OPERATIONS.map((operation) => `${operation.method} ${openApiPath(operation.path)}`).sort()).toEqual(served);
  });
});

describe('S09 contract: real answers validate against the documented schemas', () => {
  it('the validator is strict: an undocumented field or a wrong type fails it', async () => {
    const validate = validatorFor(openApiPath('/members/:memberId'), 'get', 200);
    const member = await (await app.request(`/v1/api/members/${await sample('members')}`, { headers: { authorization: `Bearer ${fullKey}` } })).json() as Record<string, unknown>;
    expect(validate(member)).toBe(true);
    expect(validate({ ...member, dateOfBirth: '1990-01-01' })).toBe(false);
    expect(validate({ ...member, lifecycle: 'banished' })).toBe(false);
    expect(validate({ ...member, contact: { email: 'a@b.test', phone: null, address: 'x' } })).toBe(false);
  });

  it('every GET answers 200 with the documented body, with and without contact details', async () => {
    const ids: Record<string, string> = { memberId: await sample('members'), membershipId: await sample('memberships'), invoiceId: await sample('invoices') };
    for (const operation of PUBLIC_API_OPERATIONS.filter((o) => o.method === 'get')) {
      const concrete = `/v1/api${operation.path.replace(/:([A-Za-z]+)/g, (_, name: string) => ids[name]!)}`;
      for (const key of [fullKey, narrowKey]) {
        const response = await app.request(`${concrete}${operation.query ? '?limit=3' : ''}`, { headers: { authorization: `Bearer ${key}` } });
        if (key === narrowKey && operation.scope && operation.scope !== 'members:read') {
          expect(response.status).toBe(403);
        } else {
          expect(response.status, concrete).toBe(200);
        }
        const parsed = await expectDocumented(response, openApiPath(operation.path), 'get');
        if (response.status === 200) operation.response.parse(parsed);
      }
    }
  });

  it('POST /leads answers 201, then 409, 413 and 422, as documented', async () => {
    const path = openApiPath('/leads');
    const key = id('idem');
    const lead = { branchId: 'br_hsr', name: 'Contract Lead', phone: '9555500001' };
    const send = (body: unknown, idem: string | null) =>
      app.request('/v1/api/leads', {
        method: 'POST',
        headers: { authorization: `Bearer ${fullKey}`, 'content-type': 'application/json', ...(idem ? { 'idempotency-key': idem } : {}) },
        body: JSON.stringify(body),
      });
    const created = await send(lead, key);
    expect(created.status).toBe(201);
    await expectDocumented(created, path, 'post');
    const replayed = await send(lead, key);
    expect(replayed.status).toBe(201);
    await expectDocumented(replayed, path, 'post');
    const conflict = await send({ ...lead, name: 'Other' }, key);
    expect(conflict.status).toBe(409);
    await expectDocumented(conflict, path, 'post');
    const invalid = await send({ ...lead, stage: 'won' }, id('idem'));
    expect(invalid.status).toBe(422);
    await expectDocumented(invalid, path, 'post');
    const tooLarge = await send({ ...lead, name: 'L'.repeat(20_000) }, id('idem'));
    expect(tooLarge.status).toBe(413);
    await expectDocumented(tooLarge, path, 'post');
  });

  it('the problem schema is strict: an undocumented member or a missing RFC member fails it', async () => {
    const validate = validatorFor(openApiPath('/members'), 'get', 401);
    const problem = (await (await app.request('/v1/api/members')).json()) as Record<string, unknown>;
    expect(validate(problem)).toBe(true);
    expect(validate({ ...problem, stack: 'Error: at …' })).toBe(false);
    const { instance: _instance, ...withoutInstance } = problem;
    expect(validate(withoutInstance)).toBe(false);
  });

  it('errors use the documented envelope: 401, 403, 404, 422 and 429', async () => {
    const members = openApiPath('/members');
    const member = openApiPath('/members/:memberId');
    await expectDocumented(await app.request('/v1/api/members'), members, 'get');
    await expectDocumented(await app.request('/v1/api/memberships', { headers: { authorization: `Bearer ${narrowKey}` } }), openApiPath('/memberships'), 'get');
    await expectDocumented(await app.request(`/v1/api/members/nope_${id('x')}`, { headers: { authorization: `Bearer ${fullKey}` } }), member, 'get');
    await expectDocumented(await app.request('/v1/api/members?limit=0', { headers: { authorization: `Bearer ${fullKey}` } }), members, 'get');
    let last: Response | null = null;
    for (let attempt = 0; attempt < 21; attempt += 1) {
      last = await app.request('/v1/api/members', { headers: { authorization: `Bearer shk_test_${String(attempt).padStart(40, 'z')}` } });
    }
    expect(last!.status).toBe(429);
    await expectDocumented(last!, members, 'get');
  });
});
