import { OpenAPIRegistry, OpenApiGeneratorV31, extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { stringify } from 'yaml';
import { z, type ZodTypeAny } from 'zod';
import { PROBLEM_CONTENT_TYPE, ProblemDetails } from '@shark/contracts';
import { API_KEY_SCOPES, type ApiKeyScope } from '@shark/contracts/api-keys';
import {
  ApiCheckInPage,
  ApiCheckInsQuery,
  ApiClassSessionPage,
  ApiClassesQuery,
  ApiInvoice,
  ApiInvoicePage,
  ApiInvoicesQuery,
  ApiKeyInfo,
  ApiLeadCreate,
  ApiLeadCreated,
  ApiLeadPage,
  ApiLeadsQuery,
  ApiMember,
  ApiMemberPage,
  ApiMembersQuery,
  ApiMembership,
  ApiMembershipPage,
  ApiMembershipsQuery,
  ApiPaymentPage,
  ApiPaymentsQuery,
} from '@shark/contracts/public-api';
import type { ModuleKey } from '@shark/domain';

/* ============================================================================
   The public REST API's OpenAPI 3.1 document (S09), built from the same zod
   schemas the routes validate with and the contract tests parse answers with.
   `pnpm -F @shark/api openapi:generate` writes docs/api/openapi.yaml; a test
   fails when the committed file differs, when a route under /v1/api is not
   listed in PUBLIC_API_OPERATIONS, or when a real answer does not validate
   against the documented schema.
   ========================================================================= */

extendZodWithOpenApi(z);

export interface PublicOperation {
  method: 'get' | 'post';
  /** As Hono writes it, under /v1/api (`/members/:memberId`). */
  path: string;
  operationId: string;
  summary: string;
  scope: ApiKeyScope | null;
  module: ModuleKey;
  query?: z.AnyZodObject;
  body?: ZodTypeAny;
  status: 200 | 201;
  response: ZodTypeAny;
  responseName: string;
}

const op = (o: PublicOperation) => o;

export const PUBLIC_API_OPERATIONS: PublicOperation[] = [
  op({ method: 'get', path: '/key', operationId: 'getKey', summary: 'The key making the request: its gym, scopes, branch and end date.', scope: null, module: 'core', status: 200, response: ApiKeyInfo, responseName: 'ApiKeyInfo' }),
  op({ method: 'get', path: '/members', operationId: 'listMembers', summary: 'Members in the key’s branches, oldest first.', scope: 'members:read', module: 'core', query: ApiMembersQuery, status: 200, response: ApiMemberPage, responseName: 'ApiMemberPage' }),
  op({ method: 'get', path: '/members/:memberId', operationId: 'getMember', summary: 'One member.', scope: 'members:read', module: 'core', status: 200, response: ApiMember, responseName: 'ApiMember' }),
  op({ method: 'get', path: '/memberships', operationId: 'listMemberships', summary: 'Memberships of members in the key’s branches.', scope: 'memberships:read', module: 'billing', query: ApiMembershipsQuery, status: 200, response: ApiMembershipPage, responseName: 'ApiMembershipPage' }),
  op({ method: 'get', path: '/memberships/:membershipId', operationId: 'getMembership', summary: 'One membership.', scope: 'memberships:read', module: 'billing', status: 200, response: ApiMembership, responseName: 'ApiMembership' }),
  op({ method: 'get', path: '/check-ins', operationId: 'listCheckIns', summary: 'Check-ins at the key’s branches.', scope: 'attendance:read', module: 'access', query: ApiCheckInsQuery, status: 200, response: ApiCheckInPage, responseName: 'ApiCheckInPage' }),
  op({ method: 'get', path: '/classes', operationId: 'listClasses', summary: 'Class sessions in a window (default the next 14 days, at most 92).', scope: 'classes:read', module: 'classes', query: ApiClassesQuery, status: 200, response: ApiClassSessionPage, responseName: 'ApiClassSessionPage' }),
  op({ method: 'get', path: '/invoices', operationId: 'listInvoices', summary: 'Invoices at the key’s branches.', scope: 'billing:read', module: 'billing', query: ApiInvoicesQuery, status: 200, response: ApiInvoicePage, responseName: 'ApiInvoicePage' }),
  op({ method: 'get', path: '/invoices/:invoiceId', operationId: 'getInvoice', summary: 'One invoice.', scope: 'billing:read', module: 'billing', status: 200, response: ApiInvoice, responseName: 'ApiInvoice' }),
  op({ method: 'get', path: '/payments', operationId: 'listPayments', summary: 'Payments at the key’s branches.', scope: 'billing:read', module: 'billing', query: ApiPaymentsQuery, status: 200, response: ApiPaymentPage, responseName: 'ApiPaymentPage' }),
  op({ method: 'get', path: '/leads', operationId: 'listLeads', summary: 'Leads at the key’s branches.', scope: 'leads:read', module: 'crm', query: ApiLeadsQuery, status: 200, response: ApiLeadPage, responseName: 'ApiLeadPage' }),
  op({ method: 'post', path: '/leads', operationId: 'createLead', summary: 'Adds an enquiry as a new lead (source `api`). Needs an Idempotency-Key.', scope: 'leads:write', module: 'crm', body: ApiLeadCreate, status: 201, response: ApiLeadCreated, responseName: 'ApiLeadCreated' }),
];

const ERROR_DESCRIPTIONS: Record<number, string> = {
  401: 'UNAUTHENTICATED: no key, a wrong, revoked or expired key, or a key sent in the URL.',
  403: 'FORBIDDEN (the key lacks the scope or the branch) or MODULE_NOT_LICENSED (the gym does not have the module).',
  404: 'NOT_FOUND: no such record in the key’s gym and branches.',
  409: 'CONFLICT: the Idempotency-Key was already used for a different request.',
  413: 'PAYLOAD_TOO_LARGE: the body is over 16 KB.',
  422: 'VALIDATION_FAILED: a parameter or field is missing, wrong or not accepted.',
  429: 'RATE_LIMITED: too many requests, or too many refused keys from this address. See retryAfterSec.',
};

function errorsFor(operation: PublicOperation): number[] {
  const codes = [401, 403];
  if (operation.path.includes(':')) codes.push(404);
  if (operation.query || operation.body || operation.method === 'post') codes.push(422);
  if (operation.method === 'post') codes.push(409, 413);
  codes.push(429);
  return codes.sort((a, b) => a - b);
}

/** `/members/:memberId` → `/members/{memberId}`. */
export function openApiPath(path: string): string {
  return `/v1/api${path.replace(/:([A-Za-z]+)/g, '{$1}')}`;
}

export const OPENAPI_HEADER = '# Generated from packages/contracts by `pnpm -F @shark/api openapi:generate`. Do not edit by hand.\n';

export function buildOpenApiDocument(): ReturnType<OpenApiGeneratorV31["generateDocument"]> {
  const registry = new OpenAPIRegistry();
  registry.registerComponent('securitySchemes', 'apiKey', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'shk_live_… or shk_test_… (49 characters)',
    description: 'An API key made in the console under Settings → Integrations → API keys. Send it as `Authorization: Bearer <key>`; a key in the query string is refused.',
  });
  const error = registry.register('Problem', ProblemDetails);
  const responses = new Map<string, ZodTypeAny>();
  for (const operation of PUBLIC_API_OPERATIONS) {
    if (!responses.has(operation.responseName)) responses.set(operation.responseName, registry.register(operation.responseName, operation.response));
  }

  for (const operation of PUBLIC_API_OPERATIONS) {
    const params = [...operation.path.matchAll(/:([A-Za-z]+)/g)].map((match) => match[1]!);
    const scopeLine = operation.scope ? `Scope: \`${operation.scope}\`.` : 'Any scope.';
    registry.registerPath({
      method: operation.method,
      path: openApiPath(operation.path),
      operationId: operation.operationId,
      summary: operation.summary,
      description: `${scopeLine} Licensed modules: \`integrations\` and \`${operation.module}\`.`,
      tags: [operation.path.split('/')[1]!],
      security: [{ apiKey: [] }],
      request: {
        ...(params.length ? { params: z.object(Object.fromEntries(params.map((name) => [name, z.string().min(1)]))) } : {}),
        ...(operation.query ? { query: operation.query } : {}),
        ...(operation.method === 'post'
          ? { headers: z.object({ 'idempotency-key': z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/).describe('Required on every write. The same key with the same body replays the first answer.') }) }
          : {}),
        ...(operation.body ? { body: { required: true, content: { 'application/json': { schema: operation.body } } } } : {}),
      },
      responses: {
        [operation.status]: {
          description: operation.status === 201 ? 'Created (or the first answer, replayed for the same Idempotency-Key).' : 'OK',
          content: { 'application/json': { schema: responses.get(operation.responseName)! } },
        },
        ...Object.fromEntries(
          errorsFor(operation).map((status) => [status, { description: ERROR_DESCRIPTIONS[status]!, content: { [PROBLEM_CONTENT_TYPE]: { schema: error } } }]),
        ),
      },
    });
  }

  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'Shark Fitness public API',
      version: '1.0.0',
      description: [
        'Read a gym’s members, memberships, check-ins, classes and billing, and add leads, with a scoped API key.',
        `Scopes: ${API_KEY_SCOPES.map((scope) => `\`${scope}\``).join(', ')}.`,
        'Lists use cursor pagination, oldest first: pass `nextCursor` back as `cursor` until it is null. A row added while you page never shifts what you have not read.',
        'Errors are `application/problem+json` (RFC 9457): `type`, `title`, `status`, `detail` and `instance` (`urn:shark:request:<requestId>`, never the path), with the extensions `code`, `requestId`, `errors` (one `{ pointer, detail, code }` per refused field), `retryAfterSec` and `details`. `type` is a stable identifier per `code` under `https://sharkfitness.dev/problems/`; do not fetch it. Until the transition ends (K-130) the same facts are also in the older `error` member (`{ code, message, requestId, fields?, retryAfterSec?, details? }`); read the RFC members.',
      ].join('\n\n'),
    },
    servers: [{ url: 'https://{host}', variables: { host: { default: 'app.example.com', description: 'The Shark Fitness deployment the gym uses.' } } }],
  });
}

export function renderOpenApiYaml(): string {
  return OPENAPI_HEADER + stringify(buildOpenApiDocument(), { lineWidth: 0, aliasDuplicateObjects: false });
}
