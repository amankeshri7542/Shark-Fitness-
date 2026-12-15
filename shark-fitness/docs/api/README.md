# Shark Fitness public API (v1)

A read-mostly REST API for a gym's own systems: a CRM, an accounting tool, a website form or a reporting job. It is
**off until the owner creates a key**. The full contract is [`openapi.yaml`](./openapi.yaml) (OpenAPI 3.1, generated
from the zod schemas in `packages/contracts/src/schemas/public-api.ts`; `pnpm -F @shark/api openapi:generate`
rewrites it and CI fails if it drifts).

Every key and secret on this page is a SAMPLE. None of them works anywhere.

## Quick start

1. An owner opens **Settings → Integrations → API keys → Create API key** in the console, names the key, ticks what
   it may do (scopes), optionally limits it to one branch and gives it an end date. Creating a key asks for a fresh
   password check.
2. The key is shown once. Copy it into the other system. Shark Fitness keeps only a SHA-256 hash and cannot show it
   again; if it is lost, rotate it.
3. Send it as a Bearer token. Never put it in a web address: a request with a key in the query string is refused,
   even if the header is also correct.

```sh
export SHARK_API=https://gym.example.com/v1/api
export SHARK_KEY=shk_test_SAMPLEsampleSAMPLEsampleSAMPLEsample00   # SAMPLE, not a real key

# What this key is and what it may do
curl -s "$SHARK_API/key" -H "Authorization: Bearer $SHARK_KEY"

# First page of members (25 by default, up to 100)
curl -s "$SHARK_API/members?limit=50" -H "Authorization: Bearer $SHARK_KEY"

# Next page: pass nextCursor back unchanged
curl -s "$SHARK_API/members?limit=50&cursor=WyIyMDI2LTEyLTAxVDA0OjAwOjAwLjAwMFoiLCJtYnJfMSJd" \
  -H "Authorization: Bearer $SHARK_KEY"

# Add a lead from a website form. Idempotency-Key is required: a retry with the
# same key and body returns the first answer instead of a second lead.
curl -s -X POST "$SHARK_API/leads" \
  -H "Authorization: Bearer $SHARK_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: website-form-000123" \
  -d '{"branchId":"br_hsr","name":"Sample Person","phone":"+910000000000","campaign":"winter"}'
```

Keys look like `shk_live_` (production) or `shk_test_` (every other environment) followed by 40 letters and digits,
49 characters in all. The first 16 characters are the prefix the console shows, so a key in a log can be traced back
to its row without the secret.

## Endpoints

All under `/v1/api`. Each needs its scope and the gym's `integrations` module, plus the module that owns the data.

| Method and path | Scope | Module |
|---|---|---|
| `GET /key` | none | core |
| `GET /members`, `GET /members/{memberId}` | `members:read` (`contacts:read` adds email and phone) | core |
| `GET /memberships`, `GET /memberships/{membershipId}` | `memberships:read` | billing |
| `GET /check-ins` | `attendance:read` | access |
| `GET /classes` | `classes:read` | classes |
| `GET /invoices`, `GET /invoices/{invoiceId}`, `GET /payments` | `billing:read` | billing |
| `GET /leads` | `leads:read` (`contacts:read` adds email and phone) | crm |
| `POST /leads` | `leads:write` | crm |

Lists use cursor pagination (`cursor`, `limit` 1 to 100, default 25) and answer `{ "items": [...], "nextCursor": … }`;
`nextCursor` is `null` on the last page. Items come oldest first (classes by start time, check-ins by entry time), so
a sync job can store the last cursor and carry on later.

Responses carry the fewest personal details that make each record useful: no health information, notes, photos,
addresses or dates of birth. Contact details appear only with `contacts:read`.

A key limited to a branch sees only that branch's records (a member is in a branch if it is their home branch or they
have been given access to it), and can add leads only to that branch. A record outside the key's gym or branch
answers 404, the same as one that does not exist.

## Errors

Every error is `application/problem+json` (RFC 9457, since S11; ADR 0009). `type` and `code` name the same error
one to one; `instance` names the request by its id, which is also in the `x-request-id` header and in `requestId`:

```json
{
  "type": "https://sharkfitness.dev/problems/forbidden",
  "title": "Not allowed",
  "status": 403,
  "detail": "This API key does not have the members:read scope.",
  "instance": "urn:shark:request:req_…",
  "code": "FORBIDDEN",
  "requestId": "req_…",
  "error": { "code": "FORBIDDEN", "message": "This API key does not have the members:read scope.", "requestId": "req_…" }
}
```

A validation refusal adds `errors: [{ pointer, detail, code }]`, each `pointer` a JSON Pointer (RFC 6901) into the
request body; a 429 adds `retryAfterSec` beside the `Retry-After` header. The `error` member is the pre-S11 envelope,
kept for a transition and deprecated (K-130): read the RFC members. `type` is an identifier, not a page we serve.

| Status | Code | When |
|---|---|---|
| 401 | `UNAUTHENTICATED` | No key, an unknown, revoked or expired key, or a key in the query string |
| 403 | `FORBIDDEN` | The key lacks the scope, or is limited to another branch |
| 403 | `MODULE_NOT_LICENSED` | The gym's plan does not include `integrations` or the data's module |
| 404 | `NOT_FOUND` | No such record in this key's gym and branch |
| 409 | `CONFLICT` | An `Idempotency-Key` reused with a different body |
| 413 | `PAYLOAD_TOO_LARGE` | A request body over 16 KB |
| 422 | `VALIDATION_FAILED` | A bad query, body, cursor or `Idempotency-Key` |
| 429 | `RATE_LIMITED` | Too many requests; wait `Retry-After` seconds |

Rate limits are per key, per gym and per address, and failed authentications from one address are limited separately,
so guessing keys stops quickly. The numbers are in `apps/api/src/routes/public-api.ts`.

## Rotating and revoking

**Rotate** makes a new key. By default the old one keeps working for **one hour** so the other system can switch
over; choose "stop the old key now" if it may have leaked. Only the latest previous key is honoured, so a second
rotation ends the first overlap. **Revoke** stops the key, and any old key still in its hour, at once. Every create,
rotate and revoke is in the audit log, and the console shows when and from which address each key was last used.

## Webhooks

Outgoing webhooks follow [Standard Webhooks](https://www.standardwebhooks.com/): `webhook-id`, `webhook-timestamp`
and `webhook-signature: v1,<base64 HMAC-SHA256 of "id.timestamp.body">`, keyed with the base64 part of the
`whsec_` secret. Any Standard Webhooks library verifies them. Test vectors are in
[`webhook-signature-vectors.json`](./webhook-signature-vectors.json); `docs/SECURITY.md` has a verifier in Node and
says which older `shark-*` headers are still sent and until when.
