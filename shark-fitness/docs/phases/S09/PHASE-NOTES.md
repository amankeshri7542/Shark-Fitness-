# Phase S09: Integrations (API keys, public API, webhooks)

Branch `feat/s09-integrations` (from `main` 4ed7bc0). 15 Dec 2026 (IST). Builder A of S09. Builder B's CSV import and
export, sync adapter, conflict queue, accounting export and calendar feeds are on `feat/s09-data-exchange` and are
described in `PHASE-NOTES-data-exchange.md`.

Migration `0036_s09_api_keys` adds one table, `api_keys` (151 tenant guards, from 150). No business number is added
(PRD-v3 §13): **the API is off until an owner creates a key**, and nothing is turned on by default. The seed adds one
SAMPLE key, already revoked, whose hash matches no secret anyone holds.

## Pieces

| Piece | Where |
|---|---|
| API keys | `api_keys` (tenant, name, shown prefix, SHA-256 hash, scopes, optional branch, created by and when, last used at and from, optional end date, revoked at, the previous hash and when it stops). `apps/api/src/services/api-keys.ts` makes, lists, rotates, revokes and resolves keys. A key is `shk_live_` or `shk_test_` plus 40 random characters; it is looked up by its hash (a unique index), so there is no secret to compare in variable time. Last use is written at most every 5 minutes per key, or when the address changes |
| Who manages keys | New permission `integrations.manage`, held by the owner (and platform admin) only; a regional manager does not have it. `routes/admin/integrations.ts`: `GET/POST /v1/admin/integrations/api-keys`, `POST …/:apiKeyId/rotate`, `POST …/:apiKeyId/revoke`. Create and rotate need a fresh password check and answer `cache-control: no-store`. Every change is audited. Keys are hashed, so there is nothing to reveal: a lost key is rotated |
| Public API v1 | `routes/public-api.ts` and `services/public-api.ts`, mounted at `/v1/api`. Members, memberships, check-ins, classes, invoices, payments (read), leads (list and create), and `GET /key`. `docs/api/README.md` is the quick start |
| OpenAPI 3.1 | `apps/api/src/openapi/document.ts` builds the document from the zod schemas in `packages/contracts/src/schemas/public-api.ts` (`@asteasolutions/zod-to-openapi`); `pnpm -F @shark/api openapi:generate` writes `docs/api/openapi.yaml`, `openapi:check` fails on drift |
| Standard Webhooks | `services/webhooks.ts` signs every delivery with `webhook-id`, `webhook-timestamp` and `webhook-signature: v1,<base64 HMAC-SHA256 of id.timestamp.body>`, keyed with the base64 part of the `whsec_` secret. New secrets are standard base64; older base64url secrets still verify. Retries use full jitter. `docs/api/webhook-signature-vectors.json` holds the vectors |
| Console | Settings → Integrations has an API keys section (create with scopes, branch and end date; the secret shown once with Copy; rotate with or without the one-hour overlap; revoke; last used). The whole screen reads from `src/i18n/en-integrations.ts` and a Hindi draft (`hi-integrations.ts`) and is in `I18N_CONVERTED` |

## Decisions

**Mount: `/v1/api`.** `/v1/public` is already the gym website's unauthenticated surface, and every security gate
(request ids, body limits, security headers, logging, route-coverage, the route enumeration tests) is keyed on
`/v1/*`, so a sibling under `/v1` keeps them all. What is different for `/v1/api` is written down in
`lib/security.ts` (`PUBLIC_API_PATH_PREFIX`) and in the enumeration test's exemption lists, each with its reason:

- No cookie is read on `/v1/api`, so CSRF and Origin checks do not apply. CORS does not allow the `authorization`
  header, so a browser page cannot send a key cross-origin.
- A key works only on `/v1/api`: `sessionFrom` refuses a `shk_` Bearer on every other route, so a key is never a way
  into `/v1/admin`. A console cookie or session token is never read on `/v1/api`.
- The tenant-IDOR enumeration test treats `/v1/api` as out of its scope because its own BOLA test
  (`s09-public-api.integration.test.ts`) covers every `:id` route with keys from both gyms and from a branch-limited key.

**Order of checks** on every `/v1/api` request: a per-address limit; the API's own 16 KB body cap (the rest of
`/v1` has 1 MB; a lead is a few hundred bytes); a key in the query string is refused (401, also
when the header is right); a limit of 20 refused authentications a minute per address; the Bearer key; per-key and
per-gym limits; the `integrations` licence; then per route the scope and the data's own module (core, billing,
access, classes or crm). Rate-limit numbers are K-92.

**Errors: the existing envelope**, not problem+json. The rest of the API does not use problem+json yet (K-09, S11), and
one API with two error shapes is worse than one move later. The OpenAPI document describes the envelope.

**Writes:** `POST /leads` requires `Idempotency-Key` (8 to 128 characters) and replays the first answer through the
existing per-gym idempotency store; reusing a key with another body is a 409. The body is strict, so extra fields
(stage, owner, source) are refused, and the lead is always `source: api`, stage `new`.

**Rotation overlap:** one hour by default, or none ("stop the old key now"). Only the latest previous key is honoured;
a second rotation ends the first overlap, and revoking ends both.

**Minimal data:** no health information, notes, photos, addresses or dates of birth. Email and phone need the separate
`contacts:read` scope. A branch-limited key sees members whose home branch it is or who were given access to it
(`member_branches`), the same rule the console uses.

**Webhook headers:** both header sets are sent. The `Shark-*` headers are deprecated and go in S11 (K-91);
`docs/SECURITY.md` says so and shows a verifier.

**No new outbound calls.** The public API makes none, and webhooks keep the SSRF checks and tests they had
(`webhook.integration.test.ts`), so there is no new SSRF test.

## Tests

- `s09-api-keys.integration.test.ts` (13): owner only (regional manager and other roles refused), step-up on create and
  rotate, mass assignment, rotation with and without overlap, a second rotation, revoke, the SAMPLE key, another gym's
  key id, licence.
- `s09-public-api.integration.test.ts` (26): another gym's key, revoked and expired keys, wrong scope, a branch-limited
  key reading another branch, the refused-authentication limit, a key in the query string, mass assignment,
  idempotency and the 16 KB body cap on leads, BOLA on every `:id` route in both directions, a console session
  refused on `/v1/api` and a key refused on `/v1/admin`, cursor pagination, minimal data, the contacts scope, the
  last-used throttle, CORS preflight.
- `s09-openapi-contract.integration.test.ts` (6): the committed YAML equals the generated one; every Hono route under
  `/v1/api` is documented and every documented route exists; real 200, 201, 401, 403, 404, 409, 413, 422 and 429
  responses validate against the document (Ajv, JSON Schema 2020-12); a response with an extra field fails.
- `s09-webhook-signatures.test.ts` (9): every vector, including the Standard Webhooks specification's own example,
  computed independently (Python `hmac`) and checked here.
- `webhook.integration.test.ts`: Standard Webhooks headers on delivery, replay and rotation, and full jitter; redeliver
  (replay) and auto-disable after repeated failures were already tested and still pass.
- Console: `screens/settings/__tests__/Integrations.test.tsx` (15), covering loading, empty, error, no-permission and
  not-licensed, create with the secret shown once and copied, a refused create, rotate, revoke, and the delivery log
  with its attempts.

## S08 browser specs

The S08 Playwright specs that KNOWN-ISSUES called unrun (K-73, K-88) ran in CI on PR #44 on 15 Dec and passed (123 of
123, twice). K-88 is closed. K-73 stays open for the Lighthouse scores, which that run did not record.

## For the merge with part B

Files both branches are likely to touch: `infrastructure/migrations/meta/_journal.json` (0036 here, 0037 there), the
tenant guard count in `apps/api/src/__tests__/tenant-guards.integration.test.ts` (151 here), `seed-tables.ts`,
`apps/api/route-coverage.json`, `packages/domain/src/permissions.ts`, `packages/contracts/src/index.ts` and
`package.json` exports, `apps/api/src/routes/admin/integrations.ts`, `screens/settings/Integrations.tsx`,
`src/i18n/en.ts` and `hi.ts`, `eslint.config.js` (`I18N_CONVERTED`, `TENANT_SCOPE_BOUNDARY`) and
`docs/KNOWN-ISSUES.md` (K-90 to K-94 here, K-100 on there).
