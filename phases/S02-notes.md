# S02 — Tenant-scoped data layer on SQLite, enforced tenant/branch scoping, two-tenant isolation tests

Branch `phase/S02-tenant-isolation-sqlite` (worktree `/workspace/sf-wt/S02`, monorepo `shark-fitness/`), stacked on
`phase/S01-integrate-baseline`. Started 13 Dec 2026 (IST). Ports: API 3600, member 3601, admin 3602, e2e 3610.

**Database decision (binding):** Aman, 8 Dec 2026 10:39 IST: "S02: stay on SQLite. Do NOT migrate to PostgreSQL." So the
PHASE-PLAN's Postgres/RLS bullets are replaced by its fallback: tenant-scoped repository layer + isolation tests on SQLite,
portable for a later Postgres move. No `pg` dependency is added, so checks.sh does not start Postgres.

## Starting point (measured)
- 124 tables; 121 carry `tenant_id` (NOT NULL on 120; `exercises` nullable = shared library); none on `tenants`,
  `job_runs`, `achievements`. 0 foreign keys. Ids are prefixed time+random text (not sequential).
- About 1,660 `db.select/insert/update/delete` call sites in 99 app files (plus 136 in the seed). Isolation is explicit
  `where tenant_id = …` in each query; nothing enforces it.
- Global unique keys that cross tenants: `idempotency_keys.key` (PK) and `exercises.slug`. Both leak existence across
  gyms (a 409/500 when another gym used the value) and the second is a cross-tenant denial of service.
- Baseline `pnpm -F @shark/api test` (08:34): 1480 passed, 2 failed (timeouts while the VM was suspended: 35 min wall
  clock for 3.7 min CPU; the same two tests were green in S01's gate).

## Design (ADR 0006)
1. **Tenant scope, the SQLite analogue of `SET LOCAL app.current_tenant` + RLS.** `AsyncLocalStorage` holds the scope of
   the current unit of work: `tenant` (bound to one tenant), `system` (explicit bypass with a reason = BYPASSRLS), or
   `request` (opened for every HTTP request, unbound until authentication binds it). `withTenant(tenantId, fn)`,
   `asSystem(reason, fn)`, `bindRequestTenant(tenantId)`.
2. **Enforced in the query compiler, not at 1,660 call sites.** The Drizzle `db` is constructed with a subclass of
   `SQLiteSyncDialect` that rewrites every query it compiles:
   - SELECT: `tenant_id = :current` added to the FROM table and to the ON clause of every joined tenant-owned table
     (sub-queries, CTEs and unions compile through the same dialect, so they are scoped too);
   - UPDATE/DELETE: predicate added; `SET tenant_id` to another tenant refused;
   - INSERT: every row's `tenant_id` must equal the scope (missing or foreign → refused); `ON CONFLICT DO UPDATE` and
     INSERT…SELECT refused in tenant scope (none exist; a future one gets a clear error, not a silent cross-tenant update);
   - raw `db.run/all/get/values/$count` refused in tenant scope (none exist in app code).
   - `exercises`: reads see own + shared (`tenant_id IS NULL`) rows; writes only own. `tenants`: keyed by `id`.
   - **Fail closed:** a query that touches a tenant-owned table with no tenant in scope throws `TenantScopeError`
     (inside a request before authentication, or anywhere in the server process outside a scope).
3. **Entry points set scope explicitly:** request middleware (opens the scope), `authenticate`/`authenticatePartial` bind
   the session's tenant, unauthenticated routes (sign-in, OTP, recovery, MFA, door reader, public website, webhooks,
   files) resolve their tenant with a named system lookup and then bind it; scheduler jobs run `asSystem('job:<name>')`;
   realtime hub binds per connection; scripts (migrate, seed, bootstrap, fixtures) run as system; platform services use
   named `asSystem` blocks. Tests default to system for fixture setup only (a module-level policy, never inside a request).
4. **Database guards (forward-only SQL migration, generated from a reference registry):**
   - `UNIQUE (tenant_id, id)` (or the table's own key) on every tenant-owned table, which is also the index that starts
     with `tenant_id` the standards ask for, and the target a Postgres composite FK will need;
   - `tenant_id` immutable on every tenant-owned table (trigger);
   - cross-tenant reference triggers (the composite-FK equivalent): a child row may not reference a parent row of
     another tenant, on INSERT and on UPDATE of the reference; registry of ~200 references, with polymorphic/external
     ids listed explicitly as exempt and a test that every `*_id` column is either registered or exempt.
   - `idempotency_keys` keyed per tenant `(tenant_id, key)`; `exercises.slug` unique per tenant + unique among shared rows.
5. **Lint ratchet:** ESLint rule `shark/tenant-scope-boundary`: `asSystem`, `withTenant`, raw `sqlite` and the unscoped
   handles may be imported only by an allowlist (each entry with its reason), so a new bypass needs a reviewed change.
6. **Branch scoping:** stays explicit (`branchScope`/`requireBranch`), because branch reach is not uniform (members have
   network access, plans and announcements may be branch-less). Enforced by: middleware refusal of foreign `x-branch-id`
   (exists), a cross-branch attack pass over the route table for a branch-limited desk account, and fixes for any leak.

## Tests (two tenants)
- `tenant-scope.test.ts`: the compiler rules one by one (select/join/left join/sub-query/CTE/union/update/delete/insert,
  shared exercises, `tenants`, raw SQL, fail-closed, nesting, async continuation, transactions).
- `tenant-isolation-tables.integration.test.ts`: **every** tenant-owned table (121), synthetic row of tenant A; in tenant
  B's scope: read by id, count, update, delete, insert-as-A, child-referencing-A's-parent → all refused/empty; row intact.
- `tenant-guards.integration.test.ts`: introspection: unique `(tenant_id, key)` + immutability trigger on every table;
  every registered reference has its trigger; registry covers every `*_id` column; seeded data has no cross-tenant
  references.
- HTTP two-tenant suite per repository area (members, leads, billing/payments, attendance, schedule/bookings, training,
  progress, engagement/community, messaging/inbox, store, facility/support, staff, reports/dashboard/search/exports,
  privacy, settings, automations/broadcasts): tenant B lists/searches/exports/aggregates never contain tenant A's canary
  rows; tenant B writes that name tenant A ids (path or body) are 404/422 and create nothing.
- Deny-mode entry-point test: with the unscoped policy set to deny, sign-in, a member request, a staff request, a door scan,
  a public website request, a webhook, every scheduler job and a realtime connection still work.

## UX flows and tap counts
No screen changes: this is a data-layer phase. The one user-visible effect is error text when a request is refused for a
scope reason (it was already "not found"). Top-task tap counts are unchanged from S01 (recorded there). No screenshots are
owed for unchanged screens; the walkthrough step is recorded as not applicable with that reason.

## Tradeoffs
- **Compiler-level scoping vs a hand-written repository per table.** A repository per area would mean rewriting ~1,660
  call sites and their tests in one phase (high regression risk for no extra guarantee). Rewriting the query at compile
  time gives the same guarantee RLS gives (every query, including ones written next year) with zero call-site churn, and
  maps one-to-one to Postgres: `withTenant` becomes `set_config('app.current_tenant', …, true)` and the dialect rewrite
  can be dropped once RLS policies exist. Cost: it is "magic" — mitigated by the ADR, a module comment, the lint rule and
  the exhaustive table test.
- **Explicit `tenant_id` predicates left in place.** They are now redundant, but removing ~900 of them is risk for no
  gain; they also keep each query readable on its own and survive a port to a driver without the rewrite.
- **Triggers instead of real composite foreign keys.** SQLite cannot add a FK without rebuilding each table (124 table
  rebuilds in one migration, on live data). Triggers give the isolation property (no cross-tenant reference) additively.
  They do not enforce existence (dangling ids stay possible, as today); real composite FKs belong to the Postgres move.
- **Jobs run as system, not per tenant.** Every job is cross-tenant by nature today (one sweep over due rows). Converting
  17 jobs to per-tenant loops is a larger refactor; the reference triggers still stop a job writing a row that points at
  another gym. Recorded as a follow-up.
- **Tests default to system scope for fixtures.** Wrapping ~1,000 fixture writes is churn without protection; every
  request in a test still runs fail-closed, and a separate test runs the entry points in deny mode.
- **No UUID migration of ids.** Ids are random-suffixed and not enumerable; tenant scoping is the BOLA defence. Changing
  id format touches every table and test; recorded as a gap against the standards' UUID item.

## Checklist (mirrors S02-progress.json)
1. ADR 0006 (stay on SQLite; tenant scope design; Postgres path; risks; rollback) + ADR index
2. Tenant scope module + scoped dialect (`withTenant`, `asSystem`, `bindRequestTenant`, fail-closed)
3. Entry points scoped: request middleware, authenticate, unauthenticated routes, platform, jobs, realtime, scripts
4. Per-tenant idempotency keys and per-tenant exercise slugs (schema + generated migration)
5. DB guards migration: unique (tenant_id, key), tenant_id immutability, cross-tenant reference triggers + registry
6. Lint rule `shark/tenant-scope-boundary` with tests and allowlist
7. Unit tests for the scope compiler
8. Exhaustive per-table two-tenant isolation test (121 tables)
9. DB guard introspection tests
10. HTTP two-tenant isolation suite per repository area (lists, search, export, aggregates, FK-by-body)
11. Deny-mode entry-point test
12. Branch scoping: cross-branch attack over the route table; fixes
13. Existing tests green (`pnpm test`), typecheck, lint, build, e2e
14. Docs: GAP-ANALYSIS rows, KNOWN-ISSUES, SECURITY/backup notes, PHASE-NOTES, context.md pointer
15. Adversarial self-review (security-attacker + qa-tester), ratings before/after, fixes
16. checks.sh green, tree clean, pr/S02.md

## Log
- 08:34 Baseline API tests: 1480 passed, 2 failed (suspension timeouts; see above).
- 13 Dec, sessions restarted twice (subagents lost; relaunched with "write the file early" briefs).
- a7745bc scope core; 14c158f guards (0024/0025), registry, lint boundary, per-table + introspection tests (801 pass).
- 170300e HTTP two-tenant suite (194) found 7 services accepting another gym's ids (stopped only by triggers) + door reader
  branch-id oracle; fixed, and the suite now fails if a refusal comes from the DB backstop.
- 63d1a58 compiler suite (75) found: raw-SQL OR precedence escape, build-time compiled sub-queries/CTEs/prepared statements
  carrying their scope, raw SQL FROM treated as global; plus live platform-console audit leak (support.* rows of every gym).

## Adversarial self-review

### Attack list (who ran what)
- Compiler mechanics (qa-tester subagent, `tenant-scope.test.ts`, 75 tests): joins, aliases, sub-queries, CTEs, unions,
  aggregates, no-WHERE writes, inserts (missing/foreign/SQL tenant, multi-row, upserts, insert-select), `tenants`,
  shared exercises, global tables, fail-closed binding rules, nesting, async continuations, transactions, raw SQL,
  build-time vs run-time compilation, raw-SQL OR precedence.
- Every table (`tenant-isolation-tables`): read by key, count, update, delete, write-as-other, move, and every
  registered reference (insert and re-point), on a private copy of the DB.
- HTTP per area (security-attacker subagent + me, `tenant-isolation-http`, 194 tests): lists/search/export/aggregates
  scanned for the other gym's ids and a canary; ~150 writes naming the other gym's ids in path or body must be refused
  with nothing written in either gym and no Reef row naming a Shark row; door reader, desk scan, signed files,
  attachments, privacy, settings, integrations, platform.
- Entry points under the server's deny policy (`tenant-scope-entrypoints`, 25 tests) and the real server in e2e.
- Branch scoping inside one gym (security-attacker subagent, `branch-isolation-http`).
- Final attack pass on the whole diff (security-attacker subagent, `s02-harden-attacks`).

### Findings (severity, fix commit)
| # | Severity | Finding | Fix |
|---|---|---|---|
| F1 | Major | Seven routes accepted another gym's id in the body (PT coach, work-order reporter, feedback subject, intervention ticket, member goal exercise, workout assignment and programme day); before S02 they wrote cross-gym references. With the new triggers they were stopped only by the database | 170300e (`lib/tenant-refs.ts`; suite now fails if a refusal comes from the DB backstop) |
| F2 | Minor | Door reader for one gym could tell which branch ids belong to another gym (200 vs 404 by branch) | 170300e (reader binds its gym; foreign pass refused first) |
| F3 | Major (latent) | Raw `sql` condition with a top-level OR escaped the tenant predicate (and() does not parenthesise) | 63d1a58 |
| F4 | Major (latent) | `.as()` sub-queries, `$with` CTEs and prepared statements carried the scope they were compiled in | 63d1a58 |
| F5 | Minor (latent) | Raw `sql` FROM source treated as a global table | 63d1a58 |
| F6 | Major (live) | Platform console gym detail listed every gym's `support.*` audit actions (same precedence shape) | 63d1a58 + regression test |
| F7 | Major (would-be regression) | Outbox sequence read per tenant under scoping → duplicate `seq` across gyms | a7745bc (global read as system) |
| F8 | Major (would-be regression) | Step-up in a support session could not see the operator's account/MFA (platform tenant) | a7745bc (`asStepUpPrincipal`) |
| F9 | Minor | `xp_ledger.member_id` missing from the reference registry (caught by the coverage test) | 14c158f |
| F10 | Minor | Redundant unique index generated over `idempotency_keys` primary key | 14c158f |
| F11 | Minor (test) | HTTP-suite helpers evaluated foreign ids at load time, making several attacks vacuous; guard added so an undefined override fails | 170300e |
