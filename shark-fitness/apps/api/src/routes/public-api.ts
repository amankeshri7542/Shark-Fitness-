import { Hono, type Context, type MiddlewareHandler } from 'hono';
import type { ApiKeyScope } from '@shark/contracts/api-keys';
import {
  ApiCheckInsQuery,
  ApiClassesQuery,
  ApiInvoicesQuery,
  ApiLeadCreate,
  ApiLeadsQuery,
  ApiMembersQuery,
  ApiMembershipsQuery,
  ApiPaymentsQuery,
} from '@shark/contracts/public-api';
import type { ModuleKey } from '@shark/domain';
import { validate } from '../middleware/validate.js';
import { streamedBodyLimit } from '../middleware/body-limit.js';
import { clientIp, ctxOf, rateLimit } from '../middleware/index.js';
import { AppError, forbidden } from '../lib/errors.js';
import { runIdempotently } from '../lib/idempotency.js';
import { assertLicensed } from '../services/licences.js';
import { resolveApiKey, type ApiKeyPrincipal } from '../services/api-keys.js';
import * as api from '../services/public-api.js';

/**
 * The public REST API, v1 (S09), mounted at `/v1/api`.
 *
 * Why its own mount, and not under `/v1/admin` or `/v1/public`:
 * `/v1/public/:tenantSlug` is the gym's website, which answers anyone, and
 * `/v1/admin` is the console's session-only surface. A key-authenticated
 * route needs neither of those chains, but it does need every gate that keys
 * on `/v1/*`: CORS (which never allows `authorization`, so no browser page can
 * send a key), the 1 MB body cap, the route-enumeration test (every mutating
 * route under `/v1/`, every unauthenticated route limited), and the error
 * envelope. CSRF is exempted by prefix (lib/security.ts): nothing here reads a
 * cookie, so there is no ambient credential to forge a request with.
 *
 * Order, and why:
 * 1. an address limiter counts every request before anything is looked up,
 *    then this API's own body cap (PUBLIC_API_BODY_LIMIT_BYTES), far below
 *    the API-wide 1 MB, because its one write is a lead of a few hundred bytes;
 * 2. a key in the query string is refused before it is looked up, because a
 *    URL ends up in logs and browser history (the key should be rotated);
 * 3. the key is resolved from `Authorization: Bearer shk_…`, inside a budget
 *    that counts refused keys per address and, once spent, refuses every key
 *    from that address for the rest of the minute, right or wrong;
 * 4. the key's own budget, then its gym's;
 * 5. the gym's `integrations` module (S03 licensing);
 * 6. per route: the key's scope, then the module that owns the data.
 *
 * Errors use the API's one envelope (`{ error: { code, message, … } }`);
 * problem+json is K-09, for every route at once.
 */
export const publicApiRoutes = new Hono<{ Variables: { apiKey: ApiKeyPrincipal } }>();

/** Query names that mean "here is a key", refused whatever their value. */
const KEY_QUERY_NAMES = new Set(['api_key', 'apikey', 'api-key', 'key', 'token', 'access_token', 'authorization']);
const KEY_IN_VALUE = /shk_(live|test)_/i;

export const KEY_IN_QUERY_MESSAGE =
  'Never put an API key in a URL: it is kept in logs. Send it as `Authorization: Bearer shk_…`, and rotate a key that was sent this way.';

const refuseKeyInQuery: MiddlewareHandler = async (c, next) => {
  const url = new URL(c.req.url);
  for (const [name, value] of url.searchParams) {
    if (KEY_QUERY_NAMES.has(name.toLowerCase()) || KEY_IN_VALUE.test(value) || KEY_IN_VALUE.test(name)) {
      throw new AppError('UNAUTHENTICATED', KEY_IN_QUERY_MESSAGE);
    }
  }
  await next();
};

function bearerKey(c: Context): string | undefined {
  const header = c.req.header('authorization');
  if (!header) return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1];
}

const authenticateApiKey: MiddlewareHandler<{ Variables: { apiKey: ApiKeyPrincipal } }> = async (c, next) => {
  const principal = resolveApiKey(bearerKey(c), {
    requestId: c.get('requestId') ?? 'unknown',
    ip: clientIp(c),
    userAgent: c.req.header('user-agent') ?? 'api',
  });
  c.set('apiKey', principal);
  c.set('ctx', principal.ctx);
  await next();
};

const perKey = (c: Context): string => `key:${ctxOf(c).sessionId}`;

/**
 * The public API's own body cap. Its one write (`POST /leads`) is a strict
 * object of five short strings, well under 1 KB; 16 KB leaves room for
 * whitespace and long Unicode names, and keeps a caller with a key (or
 * without one: a declared Content-Length is refused before the key is looked
 * up) from making the server parse 1 MB of JSON per request. An engineering
 * default, not a PRD §13 figure (K-92).
 */
export const PUBLIC_API_BODY_LIMIT_BYTES = 16 * 1024;

publicApiRoutes.use('*', rateLimit(1_200, 60_000, { identity: 'ip', bucket: 'public-api-ip' }));
publicApiRoutes.use('*', streamedBodyLimit({ maxSize: PUBLIC_API_BODY_LIMIT_BYTES, message: 'That request is too large for the public API (16 KB at most).' }));
publicApiRoutes.use('*', refuseKeyInQuery);
// Wraps the key check: counts only refused keys, 20 a minute per address.
publicApiRoutes.use('*', rateLimit(20, 60_000, { identity: 'ip', bucket: 'public-api-key-refusals', counts: 'refusals' }));
publicApiRoutes.use('*', authenticateApiKey);
publicApiRoutes.use('*', rateLimit(600, 60_000, { identity: perKey, bucket: 'public-api-key' }));
publicApiRoutes.use('*', rateLimit(1_200, 60_000, { identity: 'tenant', bucket: 'public-api-tenant' }));
publicApiRoutes.use('*', async (c, next) => {
  assertLicensed(ctxOf(c).tenantId, 'integrations');
  await next();
  // A key's answers are one gym's records: never kept by a shared cache.
  c.header('cache-control', 'no-store');
});

/** The scope the route needs, then the module that owns its data. */
function allow(scope: ApiKeyScope | null, module: ModuleKey): MiddlewareHandler<{ Variables: { apiKey: ApiKeyPrincipal } }> {
  return async (c, next) => {
    const principal = c.get('apiKey');
    if (scope && !principal.scopes.includes(scope)) {
      throw forbidden(`This API key does not have the ${scope} scope.`);
    }
    assertLicensed(principal.ctx.tenantId, module);
    await next();
  };
}

/** Idempotency keys a client may send: long enough to be unique, short enough to store. */
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,128}$/;

publicApiRoutes.get('/key', allow(null, 'core'), (c) => c.json(api.keyInfo(c.get('apiKey'))));

publicApiRoutes.get('/members', allow('members:read', 'core'), validate('query', ApiMembersQuery), (c) =>
  c.json(api.listMembers(c.get('apiKey'), c.req.valid('query'))),
);
publicApiRoutes.get('/members/:memberId', allow('members:read', 'core'), (c) =>
  c.json(api.getMember(c.get('apiKey'), c.req.param('memberId'))),
);

publicApiRoutes.get('/memberships', allow('memberships:read', 'billing'), validate('query', ApiMembershipsQuery), (c) =>
  c.json(api.listMemberships(c.get('apiKey'), c.req.valid('query'))),
);
publicApiRoutes.get('/memberships/:membershipId', allow('memberships:read', 'billing'), (c) =>
  c.json(api.getMembership(c.get('apiKey'), c.req.param('membershipId'))),
);

publicApiRoutes.get('/check-ins', allow('attendance:read', 'access'), validate('query', ApiCheckInsQuery), (c) =>
  c.json(api.listCheckIns(c.get('apiKey'), c.req.valid('query'))),
);

publicApiRoutes.get('/classes', allow('classes:read', 'classes'), validate('query', ApiClassesQuery), (c) =>
  c.json(api.listClasses(c.get('apiKey'), c.req.valid('query'))),
);

publicApiRoutes.get('/invoices', allow('billing:read', 'billing'), validate('query', ApiInvoicesQuery), (c) =>
  c.json(api.listInvoices(c.get('apiKey'), c.req.valid('query'))),
);
publicApiRoutes.get('/invoices/:invoiceId', allow('billing:read', 'billing'), (c) =>
  c.json(api.getInvoice(c.get('apiKey'), c.req.param('invoiceId'))),
);
publicApiRoutes.get('/payments', allow('billing:read', 'billing'), validate('query', ApiPaymentsQuery), (c) =>
  c.json(api.listPayments(c.get('apiKey'), c.req.valid('query'))),
);

publicApiRoutes.get('/leads', allow('leads:read', 'crm'), validate('query', ApiLeadsQuery), (c) =>
  c.json(api.listLeads(c.get('apiKey'), c.req.valid('query'))),
);
publicApiRoutes.post('/leads', allow('leads:write', 'crm'), validate('json', ApiLeadCreate), (c) => {
  const key = c.req.header('idempotency-key');
  if (!key || !IDEMPOTENCY_KEY.test(key)) {
    throw new AppError('VALIDATION_FAILED', 'Send an Idempotency-Key header (8 to 128 letters, digits, ".", "_", ":" or "-") with every write.', {
      fields: [{ path: 'Idempotency-Key', code: 'required', message: 'Required on every write.' }],
    });
  }
  const principal = c.get('apiKey');
  const body = c.req.valid('json');
  const result = runIdempotently(ctxOf(c), '/api/leads', key, body, () => api.createLead(principal, body));
  return c.json(result, 201);
});
