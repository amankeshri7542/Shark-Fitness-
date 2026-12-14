# Shark Fitness: notes for Claude Code

Multi-tenant gym management SaaS for India. pnpm monorepo in `shark-fitness/`:
`apps/api` (Hono + Drizzle on SQLite), `apps/admin-web` and `apps/member-pwa`
(React + Vite PWAs), `apps/website` (Astro), `packages/{domain,contracts,i18n,design-tokens}`,
`e2e/` (Playwright). Standards: `shark-fitness/docs/platform/ENGINEERING-STANDARDS.md`.
Phase plan: `shark-fitness/docs/platform/PHASE-PLAN.md`.

## Commands (run from `shark-fitness/`, Node 22, pnpm 10.28.0)

```bash
pnpm install --frozen-lockfile
pnpm dev                 # api, member app, console and website together
pnpm db:reset            # fresh local database with the demo seed (apps/api/data/shark.db)
pnpm lint && pnpm typecheck
pnpm test                # every unit and integration suite
pnpm e2e                 # Playwright against a production build (needs browsers)
pnpm verify              # the whole CI "verify" job locally (scripts/verify-ci.sh)
node scripts/postman/run.mjs --base-url <origin>   # Postman suite against a running server
```

One API test file: `cd apps/api && SHARK_DB=data/test/shark.db SHARK_PASS_SECRET=phase1-test-pass-secret npx vitest run src/__tests__/<file>`
(after `pnpm -F @shark/api test` has built `data/test/shark.db` once).

## Definition of done (non-negotiable)

A phase, task or pull request is **done only when every check passes**:

1. `pnpm verify` prints `verify: all passed`, and
2. GitHub CI (`CI` and, where it runs, `Pilot stack`) is green on the pushed commit.

A local "pass" with red CI is not done. Never mark a phase done, tick a checklist item
or write "all checks pass" while any check is red, skipped without a stated reason, or
not yet run. Say what failed instead. Never skip, disable, loosen or delete a test or a
CI step to get green; fix the code, or mark the item blocked and say why.

## Rules that bite

- **Drizzle is pinned at 0.38.4.** Tenant isolation (`apps/api/src/db/tenant-scope.ts`)
  patches Drizzle internals. Do not upgrade Drizzle without rewriting and re-proving
  that layer (`tenant-scope.test.ts`, `tenant-isolation-tables.integration.test.ts`).
- Every tenant-owned query runs inside `withTenant`; `asSystem` is for operator and
  cross-tenant jobs only, with a reason string. Adding an `asSystem` needs a comment
  saying why no tenant scope is possible.
- Commit subjects follow Conventional Commits (`feat(scope): …`); CI rejects others.
- No trailing whitespace or blank line at end of file (`git diff --check`).
- A new API route needs an integration test (route coverage ratchet in CI).
- Every screen needs a component test (`pnpm screens:untested`), and copy goes through
  the i18n catalogues in English and Hindi (`pnpm i18n:check`).
- Schema changes need a generated migration (`pnpm -F @shark/api db:check-drift` must be clean).
- Tests that need their own database copy open it at module level, not in `beforeAll`:
  setup-file hooks (route recorder) run first and would bind the shared database.
- Staff owners must use TOTP two-step sign-in (P06); scripts that sign in as an owner
  must enrol or verify a code.
- Secrets never go in git. `rzp_live_` keys in tests are fakes and must stay obviously fake.

## Known open issues

- `GET /v1/auth/tenants` lists every gym publicly (needed for the sign-in gym picker).
  Candidate fix: look up one gym by its code instead of listing them all.
- SQLite is single-writer with nightly backups only; own readiness doc scores the pilot 45/100.
- The repository is public and holds the PRDs, including pricing.
