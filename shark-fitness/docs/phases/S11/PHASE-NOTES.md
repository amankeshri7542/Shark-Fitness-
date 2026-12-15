# Phase S11: Security and performance hardening

Branch `feat/s11-security` (from `main` 4881af3). 15 Dec 2026 (IST). Builder A of S11. Builder B's DPDP privacy
work is on its own branch and described in `PHASE-NOTES-privacy.md` there.

No migration (nothing here needed a schema change, so `0040_s11_security` was not used; after the merge the privacy
half's migration took the number, `0040_s11_privacy`). No route was added or
removed. No business number is added: every budget and floor below is an engineering number derived from a
measurement and says so where it is written. SAMPLE data only.

## Pieces

| Piece | Where |
|---|---|
| Errors as problem+json (RFC 9457) | `apps/api/src/lib/problem.ts` is the only writer of an error response; `ProblemDetails` in `packages/contracts/src/envelope.ts`; OpenAPI declares every error under `application/problem+json`. ADR 0009. Closes K-09 |
| ASVS L2 / OWASP API Top 10 pass | `docs/security/ASVS-L2-S11.md`: 98 rows with file:line evidence, 8 fixes, open items |
| Adversarial suite | `apps/api/src/__tests__/s11-adversarial.integration.test.ts`: problem+json on every refusal, oversize and 100 000-level nested bodies, prototype keys, list ceilings, member-to-member BOLA, mass assignment on every validated write, all over the live route table |
| Structured logs | `lib/log-context.ts`: request id, tenant and actor on every line written during a request, start and end lines; wider redaction list (`lib/observability.ts`); refused passwords logged by account id (`auth_password_refused`). Test: `s11-structured-logs.integration.test.ts` |
| Configuration | Production refuses published and placeholder secrets, repetitive secrets and keys, and `SHARK_E2E_FIXTURES` (`lib/config.ts` `weakSecretReason`, `weakKeyReason`). Test: `config.test.ts` |
| Webhooks | The deprecated `Shark-*` headers are gone (K-91); Standard Webhooks only |
| Jobs per gym | `jobs/scheduler.ts` `eachGym`, `eachGymAsync`: 12 of 20 jobs on this branch, 13 of 21 after the privacy merge added apply-privacy-retention, built per gym (K-12). Test: `s11-jobs-per-gym.integration.test.ts` |
| Dependencies | Patch and minor upgrades and overrides; `docs/security/DEPENDENCIES.md`; allowlist `docs/security/audit-allowlist.json`; gate `scripts/audit-gate.mjs` (+ test) |
| Budgets | `scripts/bundle-budgets.mjs` (+ `.json`, test), `apps/api/scripts/p95-budget.ts` (`pnpm perf:budget`, `apps/api/perf-budgets.json`), `scripts/lighthouse-floors.mjs` (+ `.json`, test) |
| Load test | `scripts/load-test.mjs` (`pnpm perf:load`); results in `docs/PERFORMANCE-BASELINE.md` |

## Decisions

**problem+json, keeping `error` beside it.** Replacing the body outright would have broken every installed member-app
bundle that reads `error.code`, on devices we cannot update, including sign-in refusals. Every error now carries the
RFC members (`type`, `title`, `status`, `detail`, `instance`) and this API's extensions (`code`, `requestId`, `errors`
with JSON Pointers, `retryAfterSec`, `details`), with the old `error` member built from the same facts beside them.
Clients were not changed in S11; the `error` member is deprecated and goes under K-130. `instance` is
`urn:shark:request:<id>`, never the path, so a row id or token from the URL is not echoed into bodies and logs.

**Audit gate in CI only.** `pnpm audit` needs the registry. verify-ci must run offline and must not fail because the
registry is unreachable, so the gate is its own CI job (`dependency-audit`) and not a verify-ci step. Its decision
logic is unit-tested offline. It fails on a high or critical advisory in a production dependency that the allowlist
does not accept with a reason and a review date; an entry past its date is reported. Run here on 15 Dec it passed with
2 accepted highs and 1 moderate.

**Budgets from measurements, offline where possible.** The bundle budgets (measurement plus about 10%) and the API p95
budgets (in process through the whole middleware chain on a scratch seeded database; 4 times the worst p95 of four
runs, at least 25 ms) need no network or browser, so they are both verify-ci steps and verify-job steps. They guard
against regressions in code, not growth in data; the baseline and load test cover data.

**Lighthouse floors are regression floors, CI only.** The CI job runs the audit harness's Lighthouse spec on the
production build with Playwright's Chromium (the harness passes `chromium.executablePath()` as `CHROME_PATH`), then
fails on a page under its app's floor or a page that was not measured (the harness records a skipped page, right for
evidence, wrong for a gate). The floors are the lowest score each app recorded on 9 Dec less 8 (performance) or 5
(others): below the audit's targets of 90/100/90, which Book, Workout and the console's accessibility do not meet yet
(K-73). Gating at the targets would fail on the code as it is. Nothing here can run Lighthouse: browsers cannot be
installed on this machine.

**Failed sign-ins logged by account, not throttled by account.** ASVS 2.2.1 wants credential stuffing slowed; a
per-account limit also lets anyone lock a member out. The refusal is now visible per account (F5 in the ASVS doc) and
the limit is a design question (K-136).

## Found on the way

- **The end-to-end harness could not start any more.** The production secret checks refuse `SHARK_E2E_FIXTURES`, and
  `e2e/global-setup.ts` gave that switch to every fixture script under `NODE_ENV=production`, so `migrate` refused to
  start: every e2e and audit run, and the new Lighthouse job, would have failed in CI. verify-ci does not run e2e, so
  it did not show. Only the member-password fixture gets the switch now, as a test process. Checked by running the
  global setup itself here (server ready, a member signs in); the Playwright specs were not run.
- **The verify job's production smoke** used the job's "not-for-production" pass secret, which production now refuses
  as a placeholder; it generates its own.
- **A per-gym job hid a failed gym.** The per-gym sweep kept going past a gym that threw, as intended, but then
  recorded the run as succeeded, so `scheduler-observability`'s "rule that cannot be planned" test failed in the
  first full run. The run is now recorded as failed after every gym is swept, with the partial summary and the first
  gym's error (`GymSweepError` in `jobs/scheduler.ts`).
- **The adversarial suite could lock its own owner out.** Its `__proto__` probe posted to the first 80 write routes
  without the skip list the mass-assignment sweep uses; once an earlier file had added a second owner,
  `POST /v1/me/deletion-request` accepted the probe and closed the owner's account. It now skips the same routes.
- **Order-dependent API tests (K-138, not caused by S11).** After that failed run Vitest's cache reordered the files,
  and five older files failed because earlier files leave rows behind (`automation-hardening`'s invoices without tax
  lines break `s09-data-exchange`'s export totals). Each passes alone; recorded, not fixed.
- **Route coverage**: 632 of 633 routes now (`POST /v1/me/notifications/read` is reached by the sweeps);
  `route-coverage.json` regenerated from a full API run with `SHARK_ROUTE_COVERAGE_LOG` set.
- **Leftover scratch databases**: the p95 script now removes its scratch directory however it exits, and the load test
  removes its 70 MB database unless `SHARK_LOAD_KEEP_DB=true`.

## Measured (shared 4 vCPU container, Node 22.23.5, SAMPLE data)

| What | Result |
|---|---|
| Load test, 2,000 members, 4 sessions, 60 s | 1,492 requests, 24.8 a second (28 targeted), no 5xx; p95 check-in 103 ms, booking 83 ms, member home 114 ms, timetable 112 ms |
| API p95, in process, seed data (latest run) | 2.7 to 13.4 ms against budgets of 25 to 70 ms |
| 5,000-member baseline, re-run (K-43) | p95 15 to 28 ms on six routes, automation planning 167 ms; 1.5 to 4 times the August laptop figures, host and code both changed |
| Bundles, gzipped | console first load 250.9 KiB, member app 165.1 KiB |
| `pnpm audit --prod` | 10 high before, 2 high (accepted) and 1 moderate after |

Details and limits: `docs/PERFORMANCE-BASELINE.md`.

## CI changes (`.github/workflows/ci.yml`)

- `verify` job: bundle budgets and API p95 budget after the build; the production smoke generates its pass secret.
- New `dependency-audit` job (no `needs`): `node scripts/audit-gate.mjs`.
- New `lighthouse` job (`needs: verify`): install, Playwright Chromium (cached by the pinned version, as the e2e job
  does), build, the audit's `lighthouse.audit.ts` (its sign-in setup runs first as a project dependency), the floors,
  and the scores uploaded as an artifact.
- The file parses as YAML and each job's steps were read against the e2e job's. Whether the two new jobs pass is
  proved only by the first CI run, which has not happened: nothing was pushed (K-134).

## Verification

`SHARK_TEST_DIR=/tmp/s11a bash scripts/verify-ci.sh` on 7bf4d23, 15 Dec, with the API's Vitest results cache moved
aside so the files ran in CI's order (K-138): **all 18 steps passed**: install, whitespace, secrets, commit-subjects,
fresh-db, migration-drift, backup-restore, deployment, lint, typecheck, test (API 3,501, console 1,134, member app 604,
domain 693, i18n 164, contracts 28, website 25 + 1 skipped), route-coverage (632 of 633), screens, i18n, build,
website-budgets, bundle-budgets, api-p95. The commit after it changes only this file and `KNOWN-ISSUES.md`.
`git diff --check main...HEAD` is clean.

## Not done

- Lighthouse, the e2e suite and the audit gate's CI job were not run here (no browsers; CI only). The audit gate's
  script was run here against the registry and passed.
- No external penetration test or DAST.
- Eight jobs still sweep in the system scope (K-12).
- Clients still read the legacy `error` member (K-130).
- No breached-password check (K-135), no per-account sign-in limit (K-136), member sessions without periodic
  re-authentication (K-137).
