# Phase S02: tenant-scoped data layer on SQLite, enforced tenant and branch scoping, two-tenant isolation tests

Branch `phase/S02-tenant-isolation-sqlite`, stacked on `phase/S01-integrate-baseline`. 13–14 Dec 2026 (IST).

**Database decision (binding):** Aman, 8 Dec 2026 10:39 IST: *"S02: stay on SQLite. Do NOT migrate to PostgreSQL."* The
phase plan's Postgres/RLS bullets are replaced by its own fallback: a tenant-scoped data layer and two-tenant isolation
tests on SQLite, portable for a later Postgres move. No `pg` dependency was added; no Docker/render or `pg_dump` change
was made (there is no Postgres to back up). Design and the Postgres path: `docs/adr/0006-tenant-scope-on-sqlite.md`.

## What was built

| Piece | Where |
|---|---|
| Tenant scope (`withTenant`, `asSystem`, `bindRequestTenant`, request scope, fail-closed policy) | `apps/api/src/db/tenant-scope.ts` |
| Scoped query compiler (`TenantScopedDialect`): every SELECT/UPDATE/DELETE/INSERT rewritten for the scope; raw SQL, relational queries, and sub-queries/CTEs/prepared statements compiled in another scope refused | `apps/api/src/db/tenant-scope.ts`, `apps/api/src/db/client.ts` |
| Entry points bound: request middleware, `authenticate`, sign-in/OTP/activation/recovery, public website, door reader (bound to its gym), Razorpay webhook, platform console (system after `platformOnly`), jobs (system), realtime replay | `middleware/index.ts`, `routes/{auth,public,door}.ts`, `services/{auth,account-recovery,public-site,access,platform}.ts`, `services/payments/webhooks.ts`, `jobs/scheduler.ts`, `realtime/hub.ts` |
| Reference registry (~240 columns) and generated guards: `UNIQUE (tenant_id, key)` ×120, `tenant_id` immutable ×121, cross-tenant reference triggers | `db/tenant-references.ts`, `db/tenant-guards.ts`, migration `0025_tenant_guards.sql`, `pnpm -F @shark/api db:tenant-guards` |
| Per-tenant idempotency keys; exercise slugs unique per gym and in the shared library | migration `0024_tenant_scoped_keys.sql`, `lib/idempotency.ts` |
| Service-level ownership checks for body ids | `lib/tenant-refs.ts` (used in credit packs, facility, support, member progress and training) |
| Lint boundary for scope bypasses and the raw connection | `eslint.config.js` `TENANT_SCOPE_BOUNDARY` |
| Tests | `tenant-scope.test.ts` (compiler, 75), `tenant-isolation-tables` (every table, ~730), `tenant-guards` (introspection, 9), `tenant-isolation-http` (15 areas, 194), `tenant-scope-entrypoints` (deny policy, 25), `branch-isolation-http`, `s02-harden-attacks` |

## Behaviour changes (what a member, a staff user or an API client will notice)

- A request naming another gym's record in its body now answers **404** with the service's own "not found" message
  (seven routes used to accept such ids; see the self-review). Nothing changes for correct requests.
- A door reader configured for one gym answers `denied_wrong_tenant` for another gym's pass, before any lookup (it used
  to answer differently depending on the branch id it sent).
- The same `Idempotency-Key` sent by two gyms is two unrelated requests (it used to be a 409 for the second gym).
- Two gyms may each create a custom exercise with the same slug (the second used to fail with a server error).
- The platform console's "recent actions" for a gym lists only that gym's platform and support actions (it used to
  include every gym's `support.*` actions).

## Decisions (details in ADR 0006 and the PR)

- Enforce in the query compiler instead of rewriting ~1,660 call sites; keep the explicit `tenant_id` predicates.
- Database triggers instead of foreign keys (SQLite cannot add FKs without rebuilding 124 tables); they enforce the
  isolation half of a composite FK, not existence (K-03).
- Jobs run as system for now (K-12). Branch scoping stays explicit (`branchScope`/`requireBranch`), attacked route by route.
- Test fixtures run with the `system` policy; requests in tests are fail-closed; a dedicated suite runs the server's
  `deny` policy.

## Standards covered and how verified

| ENGINEERING-STANDARDS item | Status | Evidence |
|---|---|---|
| §1 tenant from the authenticated identity, never from input | Met, now enforced | request scope bound from the session; `tenant-scope-entrypoints`, `tenant-isolation-http` |
| §1 `Idempotency-Key` stored per tenant | Met | migration 0024, `lib/idempotency.ts`; HTTP suite |
| §2 tenant-owned tables: `tenant_id`, index starting with it, `UNIQUE (tenant_id, id)` | Met (121 tables) | `tenant-guards.integration.test.ts` |
| §2 child cannot point at another tenant's row | Met by triggers (no existence check) | `tenant-isolation-tables` reference cases |
| §2 all access through a tenant-bound layer + lint check | Met | `db/tenant-scope.ts`, `TENANT_SCOPE_BOUNDARY`, probe file rejected by ESLint |
| §2 RLS-like defence: fail-closed, transaction-local tenant, bypass only by role | Met in SQLite terms (ADR 0006) | `tenant-scope.test.ts` failing-closed and nesting cases |
| §2 forward-only migrations, reproducible from empty, run in tests | Met | `pnpm test` migrates from empty; `db:check-drift` none |
| §2 UUID ids | Not met (K-13) | prefixed time+random ids; tenant scoping is the BOLA defence |
| §2 two-tenant tests per repository function incl. FK, export, search, aggregates | Met | `tenant-isolation-tables`, `tenant-isolation-http` (lists, search, CSV export, dashboard/report aggregates) |
| §3 object-level checks (BOLA) | Strengthened | 7 services fixed; HTTP suite fails if a refusal comes from the DB backstop |
| §6 ADR for a non-obvious choice | Met | ADR 0006 |
| §8 UX/screens | Not applicable | no screen changed |

## Performance

Measured with a scratch script (not committed): a member select with a branch join, 20,000 iterations on the test
database: 327.5 µs in the system scope (no rewrite) vs 326.7 µs in a tenant scope (rewritten). The rewrite cost is
within noise. The extra indexes and triggers add one indexed lookup per reference column on each write.

## UX walkthrough

No screen, copy or flow changed in S02, so no screenshots are owed. Top-task tap counts are unchanged from S01.

## Known gaps

- K-03 references are not checked for existence (composite FKs with the Postgres move).
- K-12 jobs run as system rather than per gym.
- K-13 ids are not UUIDs.
- The compiler depends on Drizzle internals (pinned 0.38.4); `tenant-scope.test.ts` fails loudly on an incompatible upgrade.

## Open decisions for Aman

1. Postgres (PRD-v3 §13.1): S02 followed the 8 Dec decision to stay on SQLite. ADR 0006 lists the steps to move to
   Postgres 17 with RLS when wanted; the isolation suites carry over unchanged.
2. Whether operators may ever move data between gyms (merging two gym accounts): the database now refuses it unless a
   guard is dropped deliberately.
