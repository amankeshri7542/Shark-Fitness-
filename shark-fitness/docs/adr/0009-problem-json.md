# ADR 0009: Errors as `application/problem+json` (RFC 9457), with the old `error` member kept for a transition

Date: 15 Dec 2026 (IST). Status: accepted. Phase: S11.

## Context

Since P01 every error left the API as `application/json` with one member, `error: { code, message, fields?,
retryAfterSec?, details?, requestId }` (K-09). ENGINEERING-STANDARDS §1 asks for RFC 9457 problem details, and the
public REST API (S09) is read by integrators who expect the standard shape. The two first-party clients
(`apps/admin-web/src/lib/api.ts`, `apps/member-pwa/src/lib/api.ts`) parse any error body as JSON whatever its
content type, and read only `envelope.error.*`. The member app is an installed PWA: an old service-worker bundle can
keep running against a new server for days, and the Android TWA caches the same bundle.

Two ways to close K-09 were weighed:

1. **Replace the body.** Send only the RFC members and change both clients in the same release. Smallest body, but
   any cached client that still reads `error.code` would see `undefined` and show a generic failure for every refusal,
   including "your OTP is wrong" and "that slot is full". That breaks sign-in on the very devices we cannot update.
2. **Add the RFC members and keep `error` alongside** for a stated period, then drop it in a later phase.

## Decision

Option 2.

1. **One builder.** `apps/api/src/lib/problem.ts` `problem(c, facts)` is the only way an error response is written:
   the error handler (`middleware/index.ts`), the 404 for unknown paths (`app.ts`), and the two routes that answered
   errors themselves (`routes/metrics.ts`, `routes/asset-links.ts`).
2. **Body.** `type` (`https://sharkfitness.dev/problems/<code in kebab case>`, a stable identifier, not a page we
   promise to serve), `title` (fixed per code, `PROBLEM_TITLES` in `@shark/contracts`), `status`, `detail` (the same
   human sentence as before), `instance` (`urn:shark:request:<requestId>`: the occurrence by our own id, never the path, which would
   echo another gym's row id or a token from a link back into the body and every log that keeps refusals), and the extensions `code`, `requestId`, `errors` (`[{ pointer, detail, code }]`, `pointer` a JSON
   Pointer into the request body, RFC 6901), `retryAfterSec` and `details` when they apply. The legacy `error` member
   carries exactly what it carried before.
3. **Content type** `application/problem+json` on every 4xx and 5xx. `Retry-After` is still set on 429.
4. **Schema.** `ProblemDetails` in `packages/contracts/src/envelope.ts` is strict: an undocumented member (a stack, a
   SQL message) fails the OpenAPI contract test. The OpenAPI document declares every error response under the
   `application/problem+json` media type with that schema.
5. **Transition.** The `error` member is deprecated now and is tracked as K-130. It goes when both clients read the RFC
   members first and the oldest supported member-app bundle does too; the earliest that can be is the phase after the
   pilot's first app update. Clients are not changed in S11, so there is one moving part per release.

## Consequences

- Integrators get standard problem documents; `type` and `code` agree one to one, so either can be switched on.
- Error bodies are larger by roughly the size of the old envelope until K-130 closes. Errors are rare and small; no
  budget is affected.
- Tests: `s11-adversarial.integration.test.ts` walks the live route table and checks every refusal it provokes is a
  valid problem document whose `status` matches the response, whose `instance` names the request id, whose `requestId` matches
  `x-request-id`, and whose legacy `error` agrees with the RFC members. `s09-openapi-contract.integration.test.ts`
  validates sampled responses against the documented media type.
