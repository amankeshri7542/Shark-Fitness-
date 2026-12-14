# Shark Fitness engineering standards (binding checklist for every v2 phase, S01 onward)
Version 1-shark, 8 Dec 2026 (IST), adapted from the gym-os standards (7 Dec) for the Shark Fitness stack (Hono + Drizzle API, React/Vite PWAs, Astro website, pnpm, Playwright). Researched by Grok Bot; sources at the bottom ([S1]…). Use as a checklist: every PR's
PHASE-NOTES.md and review must say which items were checked and how. "MUST" = gate item; "SHOULD" = deviation needs an ADR.

## 1. REST API design (public `/api/v1` and internal JSON routes)
- [ ] MUST version in the path (`/v1/...` (existing) and the public `/api/v1/...` (S09)); breaking changes only in a new major version; additive changes allowed in v1.
- [ ] MUST resolve the tenant from the authenticated identity (session or API key), **never** from body/query/header input [S6][S7].
- [ ] MUST return errors as `application/problem+json` (RFC 9457): `type` (stable URI e.g. `https://sharkfitness.dev/problems/module-not-licensed`), `title`, `status`, `detail`, `instance`, plus extensions (`errors: [{pointer, detail}]` for validation, `requestId`) [S1]. No stack traces or SQL in `detail`.
- [ ] MUST use cursor pagination (`?limit=` ≤ 100 default 25, opaque `cursor`, response `{data, nextCursor}`), stable ordering by `(created_at, id)`.
- [ ] MUST accept `Idempotency-Key` on every non-idempotent POST that creates money/records (payments, memberships, check-ins, leads via API): store key + request fingerprint per tenant; same key+same payload → replay original response; same key+different payload → 422; concurrent duplicate → 409; document expiry (e.g. 24 h) [S2].
- [ ] MUST rate-limit per API key / per IP for public endpoints and auth; return 429 with `Retry-After`; SHOULD emit `RateLimit` / `RateLimit-Policy` headers (IETF draft) [S3].
- [ ] MUST validate every input with one schema library (e.g. zod) at the boundary; reject unknown fields on writes (mass-assignment guard, API3) [S4].
- [ ] MUST keep an OpenAPI 3.1 document generated from the same schemas (or hand-written and contract-tested), committed at `docs/api/openapi.yaml`, and a contract test that every route's responses match it. Inventory: no undocumented route under `/api/v1` (API9) [S4].
- [ ] SHOULD support optimistic concurrency (`ETag`/`If-Match` or `updated_at` precondition → 412) on updates.
- [ ] Money as integer paise; timestamps ISO-8601 UTC with offset; dates (membership end) as `YYYY-MM-DD` in tenant TZ.

## 2. Multi-tenant data (Postgres from S02; until then the same rules apply to SQLite except RLS)
- [ ] MUST: every tenant-owned table has `tenant_id uuid NOT NULL`, an index starting with `tenant_id`, and `UNIQUE (tenant_id, id)`; child tables reference parents with composite FKs `(tenant_id, parent_id)` so a row cannot point at another tenant's row (FKs bypass RLS) [S6].
- [ ] MUST: all access goes through a tenant-bound repository/`withTenant(tx, tenantId)` layer; lint/grep check that app code does not import raw table queries outside it.
- [ ] SHOULD (defence in depth): RLS `ENABLE` + `FORCE`, policy `USING`/`WITH CHECK (tenant_id = current_tenant_id())` with a fail-closed `current_setting('app.current_tenant', true)` function; tenant set **transaction-locally** (`set_config(..., true)` / `SET LOCAL`), never session `SET`; app connects as a non-owner, non-superuser, non-BYPASSRLS role; migrations run as owner [S6][S7]. Deviation needs an ADR.
- [ ] MUST: migrations are forward-only SQL files in git, reproducible from empty DB, run in tests; no destructive change without a two-step (expand → migrate → contract) plan.
- [ ] MUST: UUID (v7 or v4) ids, never sequential ids in URLs (BOLA hardening) [S4].
- [ ] MUST: indexes for every list filter used by the UI (e.g. `(tenant_id, status, end_date)` for expiring memberships, `(tenant_id, phone)` unique for people dedupe).
- [ ] Tests: two seeded tenants; an integration test per repository function proves tenant B cannot read/update/delete tenant A rows, including via FK, export, search and aggregate queries.

## 3. Auth, RBAC and session security (OWASP ASVS 5.0 L2, OWASP API Top 10 2023)
- [ ] Passwords: argon2id, min length 8+, breached/common check list, no composition rules; generic login errors; lockout/back-off + rate limit [S5].
- [ ] Sessions: random ≥128-bit token stored hashed in DB; cookie `HttpOnly; Secure; SameSite=Lax; Path=/`, `__Host-` prefix in prod; rotate on login and privilege change; idle timeout + absolute lifetime documented; "log out everywhere"; users can see/revoke sessions; re-auth for sensitive changes (password, email/phone, API keys, licences) [S5].
- [ ] CSRF protection on every cookie-authenticated mutation (SameSite + origin check or token).
- [ ] RBAC: one permission matrix `role → resource:action` in code, unit-tested exhaustively; every server action/route calls `authorize(actor, action, resource)` **and** object-level check (resource.tenant_id == actor tenant, member can only see self) — API1 BOLA, API5 BFLA [S4].
- [ ] Licence guard `requireModule(tenant, module)` on server for API, actions, jobs and webhooks; UI hiding is cosmetic only.
- [ ] Property-level authorisation: response serializers whitelist fields per role (health data, phone of other members hidden) — API3 [S4].
- [ ] Unrestricted consumption (API4/API6): caps on page size, upload size (CSV ≤ 5 MB / 20k rows), OTP sends per phone/hour, lead form submissions per IP.
- [ ] SSRF (API7): webhook/adapter URLs must be https, resolved IP not private/loopback/link-local (except explicit test allow-list), no redirects followed to private ranges [S4].
- [ ] Unsafe consumption (API10): treat data from external gym software/adapters as untrusted input; validate and size-limit.
- [ ] Security headers: strict CSP (nonce-based), HSTS (prod), `X-Content-Type-Options`, `Referrer-Policy`, frame-ancestors.
- [ ] Audit log: append-only, every write with actor, tenant, action, entity, request id; never log secrets, OTPs, passwords, full API keys.

## 4. Webhooks (outgoing and incoming)
- [ ] MUST follow Standard Webhooks: headers `webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256>` over `id.timestamp.rawBody`; secret 24–64 random bytes, shown once, `whsec_` prefix; rotation with overlap (multiple signatures) [S8].
- [ ] Receivers (and our own verifier for Razorpay/test adapters): verify on the raw body before parsing, constant-time compare, reject timestamps outside ±5 min, dedupe by `webhook-id` [S8].
- [ ] Delivery from a transactional outbox (event row written in the same transaction as the change), worker with `FOR UPDATE SKIP LOCKED`, exponential backoff with jitter, max attempts, delivery log, manual redeliver, auto-disable endpoint after repeated failure, timeout ≤ 10 s.

## 5. Testing pyramid
- [ ] Unit (Vitest): domain logic pure and deterministic: dates (IST midnight, month end, leap day, freeze ranges), money, permission matrix, licence rules, mappers. Inject a `Clock`; never call `Date.now()` in domain code; fake timers in tests.
- [ ] Integration (`pnpm test` integration suites (`*.integration.test.ts`)): real Postgres test DB from `TEST_DATABASE_URL` (shark-db.sh, from S02), migrate from empty, truncate between tests, factories (`makeTenant()`, `makeMember({tenant})`) not fixtures copied around; HTTP-level tests of route handlers incl. auth, RBAC, licence, isolation, idempotency, problem+json shape.
- [ ] Contract: OpenAPI validation of responses; webhook signature vectors.
- [ ] E2E (Playwright, workers ≤ 2): top task per role at 360/390 px and 1440 px, with axe checks; offline check-in; no arbitrary sleeps (use web-first assertions).
- [ ] Every bug found by self-review or adversarial review gets a regression test first. Never skip/weaken tests. Flaky = bug.

## 6. Code quality
- [ ] TypeScript `strict` (+ `noUncheckedIndexedAccess`), no `any` without a comment, no `@ts-ignore`; ESLint `--max-warnings=0`; Prettier-consistent formatting.
- [ ] Module boundaries: `apps/*` depend on `packages/*`, never the reverse; `packages/domain` and `packages/contracts` have no React/Hono imports; DB access only in `apps/api/src/db` + a tenant-scoped repository/service layer; enforce with ESLint import rules or dependency-cruiser.
- [ ] No dead code, commented-out code, TODOs without an issue/notes entry, or unused deps; small focused functions; names in domain language (member, membership, lead, check-in).
- [ ] Small commits with Conventional Commits (`feat(crm): …`, `fix(api): …`) [S9]; each commit builds.
- [ ] ADRs in `docs/adr/NNNN-title.md` (context, decision, consequences) for every non-obvious choice (ORM, auth, RLS, monorepo, PWA, queue, payment interface) [S10].
- [ ] Config via validated env schema; `.env.example` only; secrets never in git or logs.

## 7. Observability and operations
- [ ] Structured JSON logs (pino-style) with level, time, `requestId`, `tenantId`, `actorId`, route, latency; PII-minimised (mask phone except last 4).
- [ ] Request id: accept/generate `x-request-id`, return it in responses and problem+json, propagate to jobs/webhooks; OpenTelemetry-compatible naming so tracing can be added later [S11].
- [ ] Health: `/health` (exists) and `/ready` (DB reachable, migrations current) without secrets.
- [ ] Jobs/outbox expose counts and failures in an owner/super-admin status page; runbooks in `docs/runbooks/` (backup/restore, breach notice, key rotation).

## 8. UX for gym staff and members
- [ ] Mobile-first: design at 360 px first; bottom nav on phones; desktop owner views use dense tables with sort/filter/export.
- [ ] Core tasks ≤ 3 taps from the role home: check-in, add walk-in lead, record payment, renew; measure and record tap counts in PHASE-NOTES.md.
- [ ] Every screen has loading (skeleton), empty (with the next action), error (retry, plain words, request id), no-permission and not-licensed states.
- [ ] Forms: labels always visible, inline validation on blur + on submit, error summary focused on submit, input modes (`inputmode="tel"`/numeric), sensible defaults (today, IST), preserve input on error, disable double-submit, optimistic UI + undo for reversible actions.
- [ ] Offline/patchy 4G: front-desk check-in queue persists (IndexedDB) and syncs idempotently with visible status; no data loss on reload.
- [ ] Accessibility WCAG 2.2 AA [S12]: contrast, focus visible and not obscured by sticky bars (2.4.11), target size ≥ 24 px (2.5.8; we use 44 px), dragging alternatives (2.5.7, e.g. kanban needs a "Move to…" menu), accessible authentication (3.3.8: allow paste/password managers, OTP autofill), redundant entry (3.3.7), keyboard operable, screen-reader names, reduced motion. axe clean in e2e.
- [ ] EN + HI: every user-facing string in the i18n catalog (no hard-coded copy), Hindi checked for overflow at 360 px, numbers/dates via `Intl` `en-IN`/`hi-IN`, ₹ formatting.
- [ ] Trust and safety: confirm destructive actions with consequences; show who changed what (audit trail); never show other members' data; clear consent copy.

## Sources
- [S1] RFC 9457 Problem Details for HTTP APIs — https://www.rfc-editor.org/info/rfc9457/
- [S2] IETF draft-ietf-httpapi-idempotency-key-header-09 — https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/
- [S3] IETF draft-ietf-httpapi-ratelimit-headers-12 — https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/
- [S4] OWASP API Security Top 10 2023 — https://github.com/OWASP/API-Security/blob/master/editions/2023/en/0x11-t10.md ; BOLA: https://github.com/OWASP/API-Security/blob/master/editions/2023/en/0xa1-broken-object-level-authorization.md
- [S5] OWASP ASVS 5.0 V7 Session Management — https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/en/0x16-V7-Session-Management.md ; full list https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/docs_en/OWASP_Application_Security_Verification_Standard_5.0.0_en.csv
- [S6] Multi-tenant SaaS on Postgres RLS (FORCE RLS, fail-closed setting, composite FKs) — https://graphwake.com/guides/postgres-row-level-security-multi-tenant ; AWS: https://aws.amazon.com/blogs/database/multi-tenant-data-isolation-with-postgresql-row-level-security/
- [S7] RLS footguns (owner/superuser bypass, SET vs SET LOCAL with pools) — https://patotski.com/blog/postgres-row-level-security-multi-tenant/
- [S8] Standard Webhooks specification — https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
- [S9] Conventional Commits 1.0.0 — https://www.conventionalcommits.org/en/v1.0.0/
- [S10] Architecture Decision Records — https://adr.github.io/
- [S11] OpenTelemetry semantic conventions — https://opentelemetry.io/docs/specs/semconv/
- [S12] WCAG 2.2 — https://www.w3.org/TR/WCAG22/

## 9. Shark-specific rules
- [ ] Keep the "Sonar" design system (`packages/design-tokens`): near-black, one cyan accent, Anton display type; predator copy never on billing, payment, access denial, injury, support, privacy or safety surfaces (`PLAIN_ONLY_SURFACES`).
- [ ] Shared Zod contracts in `packages/contracts`, pure rules in `packages/domain` (inject a Clock), routes validate with `apps/api/src/middleware/validate.ts`.
- [ ] Every phase leaves `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm e2e` green via `/workspace/shark-fitness-orchestration/checks.sh`.
- [ ] Demo/seed data is SAMPLE and generic; never present invented prices, trainers, reviews or gym facts as real.
