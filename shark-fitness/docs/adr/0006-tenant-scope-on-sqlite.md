# ADR 0006: Tenant isolation on SQLite: a scoped query compiler, database guards, and a path to Postgres RLS

Date: 13 Dec 2026 (IST). Status: accepted. Phase: S02.

## Context

PRD-v3 §12 and the phase plan proposed moving to PostgreSQL 17 with row-level security in S02. On 8 Dec 2026 at
10:39 IST Aman decided: *"S02: stay on SQLite. Do NOT migrate to PostgreSQL."* The phase therefore delivers the plan's
fallback: a tenant-scoped data layer and two-tenant isolation tests on SQLite, kept portable for a later move.

What S02 found (measured on the S01 baseline):

- 124 tables; 121 carry `tenant_id` (`exercises` nullable for the shared library; none on `tenants`, `job_runs`,
  `achievements`). **No foreign keys at all.**
- About 1,660 Drizzle calls in 99 files. Isolation was a `where tenant_id = …` that each query had to remember, plus
  service checks. Nothing enforced either.
- Two keys were unique across gyms (`idempotency_keys.key`, `exercises.slug`): one gym could learn of, or block,
  another's values.

ENGINEERING-STANDARDS §2 asks for: tenant-bound access through a `withTenant`-style layer with a lint check; RLS-like
defence in depth (fail-closed, transaction-local tenant, no bypass by default); `UNIQUE (tenant_id, id)` and composite
references so a row cannot point at another tenant's row; forward-only migrations; two-tenant tests per repository.

## Decision

### 1. A tenant scope that travels with the unit of work (the `SET LOCAL app.current_tenant` analogue)

`apps/api/src/db/tenant-scope.ts` keeps the scope in `AsyncLocalStorage`:

| Scope | How it is opened | Postgres equivalent |
|---|---|---|
| `request` (unbound) | `tenantScope` middleware, first on every request | a transaction with no `app.current_tenant` |
| `request` (bound) | `bindRequestTenant(id)`: by `authenticate` from the session, or by a session-less route from what it resolved (public slug, door reader, OTP/activation/recovery link, signed pass, webhook provider ids) | `set_config('app.current_tenant', id, true)` |
| `tenant` | `withTenant(id, fn)` | the same, inside a nested unit of work |
| `system` | `asSystem(reason, fn)`, always with a reason | a `BYPASSRLS` role |

It **fails closed**: a query on a tenant-owned table with no tenant in scope throws `TenantScopeError`. Outside any
scope, the server's policy is `deny`; scripts (migrate, seed, bootstrap, fixtures) and test fixture code opt into
`system` with `setUnscopedPolicy`.

### 2. Enforcement in the query compiler, not at 1,660 call sites

`db` is built with `TenantScopedDialect`, a subclass of Drizzle's `SQLiteSyncDialect`. Every statement it compiles is
rewritten for the scope in force:

- **SELECT**: `tenant_id = :scope` on the FROM table and in the ON clause of every joined tenant-owned table.
  Sub-queries passed to `inArray`/`exists`, unions and CTE bodies compile through the same dialect. The caller's own
  condition is parenthesised (Drizzle's `and()` does not, so a raw `a or b` would otherwise escape).
- **UPDATE / DELETE**: the same predicate; `SET tenant_id` to another tenant is refused.
- **INSERT**: every row's `tenant_id` must equal the scope (missing, foreign or an SQL expression is refused);
  `INSERT … SELECT` and `ON CONFLICT DO UPDATE` are refused in a tenant scope (the conflicting row could belong to
  another gym).
- **`tenants`** is keyed by `id` (a gym sees and edits only its own row, and cannot create one). **`exercises`** reads
  see the gym's own rows plus the shared library (`tenant_id IS NULL`); writes touch only the gym's own rows.
- **Things compiled ahead of time** (a `.as()` sub-query, a `$with()` CTE, a `.prepare()`d statement) are tagged with
  the scope they compiled in and refused in any other. Raw SQL as a FROM/JOIN source, raw `db.run/all/get/values`,
  `$count` and relational `db.query.*` are refused outside `system`.

The explicit `tenant_id` predicates already in services stay: harmless, readable, and a query naming another gym
inside a scope simply matches nothing.

### 3. Guards in the database itself (generated, forward-only)

`apps/api/src/db/tenant-references.ts` lists every column that points at a gym-owned row (about 240, with candidate
parent tables for person and polymorphic columns) and every `*_id` column that does not, with the reason.
`apps/api/src/db/tenant-guards.ts` generates from it, and migration `0025_tenant_guards.sql` carries:

1. `UNIQUE (tenant_id, id)` (or the table's key) on every tenant-owned table: the index starting with `tenant_id` the
   standards ask for, and the target a Postgres composite foreign key will need.
2. `tenant_id` is immutable (trigger `<table>_tenant_immutable`).
3. Cross-tenant reference triggers (`<table>_tenant_refs_insert/_update`): a row may not point at another gym's row.
   This is the isolation half of a composite foreign key; it is checked by every writer, including the `sqlite3`
   shell. `audit_log.actor_id` and `sessions.impersonator_id` may also name a platform operator, never another
   customer gym's user. A refused write reaches the caller as 404 (the answer a read of that id gives) and is reported.

Migration `0024_tenant_scoped_keys.sql` keys idempotency per gym (`PRIMARY KEY (tenant_id, key)`) and makes exercise
slugs unique per gym and among the shared library.

### 4. A reviewed boundary for every bypass

ESLint (`eslint.config.js`, `TENANT_SCOPE_BOUNDARY`) forbids importing `asSystem`, `withTenant`, `bindRequestTenant`,
`runInRequestScope`, `setUnscopedPolicy` or the raw `sqlite` connection outside a list of files, each with its reason
(session lookup by token hash, the platform console after `platformOnly`, jobs, the outbox sequence, scripts…). A new
bypass is a visible, reviewed change.

### 5. Branches stay explicit

Branch reach is not uniform (members use other branches under network access; plans and some announcements are
branch-less; owners see all). It is not rewritten into queries. `branchScope`/`requireBranch` stay the single answer,
the `x-branch-id` header is checked against the entitlement, and S02 attacks branch scoping route by route.

## Consequences

- Every query, including ones written later, is scoped without anyone remembering to; isolation is proved per table
  (all 121) and per repository area over HTTP, and the compiler has its own suite.
- The data layer is "magic": a reader of a service does not see the predicate the dialect adds. The module comment,
  this ADR and the tests are the documentation. Errors name the scope (`describeScope()`).
- Jobs run as `system` (they sweep due rows across gyms); their explicit predicates and the reference triggers are
  their guard. Converting them to per-tenant loops is a follow-up.
- Triggers do not check existence: a dangling id is still possible, as before. Real composite foreign keys belong to
  the Postgres move.
- An operator who must move data between gyms has to drop a guard deliberately (and recreate it from
  `pnpm -F @shark/api db:tenant-guards`); that is the intent.

## The path to Postgres (when Aman decides)

1. Port the schema to `pg-core`; the generated `UNIQUE (tenant_id, id)` become composite FK targets, and the registry
   becomes `FOREIGN KEY (tenant_id, <col>) REFERENCES <parent> (tenant_id, id)` (candidate lists become separate
   columns or stay as triggers).
2. `withTenant` opens a transaction and runs `set_config('app.current_tenant', id, true)`; `bindRequestTenant` does the
   same for the request's transaction; `asSystem` uses a `BYPASSRLS` role.
3. Add `ENABLE` + `FORCE ROW LEVEL SECURITY` with `USING/WITH CHECK (tenant_id = current_setting('app.current_tenant',
   true))`; keep the dialect rewrite until every test passes under RLS alone, then drop it.
4. The isolation suites run unchanged: they speak HTTP and Drizzle, not SQLite.

## Risks and rollback

- **Risk:** a legitimate cross-tenant read inside a tenant scope now returns nothing (two were found and fixed in S02:
  the outbox sequence and the support operator's step-up). Mitigation: every request in the existing 1,480-test suite
  and e2e runs fail-closed; the entry-point suite runs the server's `deny` policy.
- **Risk:** the dialect subclass depends on Drizzle internals (`build*Query` config shapes, builder prototypes).
  Drizzle is pinned (0.38.4); the compiler suite fails loudly on an upgrade that changes them.
- **Rollback:** the layer is additive. Building `db` with the stock `drizzle(sqlite, { schema })` and removing the
  `tenantScope` middleware restores the old behaviour without touching data. Migrations are forward-only; to retire
  the guards, a new migration drops the `*_tenant_*` triggers and indexes (generated names make that mechanical).
