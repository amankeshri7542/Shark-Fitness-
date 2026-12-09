# S01 — Integrate P08–P10, green honest baseline, i18n foundation, CI gates

Branch `phase/S01-integrate-baseline` (worktree `/workspace/sf-wt/S01`, monorepo in `shark-fitness/`). Started 8 Dec 2026 (IST).
Ports: API 3600, member dev 3601, admin dev 3602, e2e 3610, Razorpay mock 3611. No Postgres in this phase (S02).

## Starting point (what the branch already held)
- The runner created the branch from `phase/P08-test-suite` and had already merged `origin/phase/P10-ux-audit` (`1d4e289`).
- This session merged `origin/phase/P09-code-review` (`cd9dc8a`). One textual conflict (`apps/admin-web/src/screens/Equipment.tsx`
  imports: P08 added `keepPreviousData`, P09 added `@shark/domain/format`); both kept.
- Semantic conflicts found by the first typecheck/lint (not textual):
  1. P09 moved `formatMoney` from `money.ts` to `format.ts` and changed it to always show paise (`₹2,499.00`); the older
     domain test `fairness.test.ts` imported it from `money.js` and expected `₹2,499`. Import fixed; assertion updated to the
     deliberate P09 rule (two decimals always, `dropZeroDecimals` only for catalogue price tags), and widened with a lakh/crore case.
  2. P08 WIP `e2e/support/seed-accounts.ts` imported `drizzle-orm`, which the e2e package does not depend on. Moved to
     `apps/api/src/db/e2e-accounts.ts` (beside `mfa-fixture.ts`, same pattern), tenant-scoped update, refuses to run without
     `SHARK_E2E_FIXTURES=true` (global-setup passes it to fixture scripts only, never to the server).
  3. Lint: unused `DEMO` import (push.spec), Playwright's mandatory `{}` fixture pattern (preferences.spec), a useless
     assignment in the audit keyboard spec.

## What each interrupted v1 phase left, and what S01 does with it
| Piece | State found | S01 decision |
|---|---|---|
| P08 route coverage (`apps/api/scripts/route-coverage.ts`, `route-coverage.json`, `test:route-coverage`) | Script + committed JSON exist | Keep; re-run, commit refreshed JSON, wire into CI |
| P08 authorization matrix + route integration tests | Committed and passing | Keep |
| P08 `scripts/untested-screens.mjs` | Exists | Keep; run in CI |
| P08 Playwright projects (desktop-1440, tablet-768, pixel7, iphone13, pwa-desktop), per-spec member accounts, saved owner session, axe helper | WIP commit, never run green | Finish: make the suite green as written (see e2e log below) |
| P08 `docs/TEST-STRATEGY.md`, perf:concurrency, coverage thresholds | Never started | Dropped from S01 (TEST-STRATEGY folded into PHASE-NOTES; perf budgets are S11 scope) |
| P08 findings log (unfixed Low/Medium UI issues) | Only in orchestration notes | Carried into `docs/KNOWN-ISSUES.md` so S12 can fix them |
| P09 one formatting module (`@shark/domain/format`) | Console, website, API migrated; member app not; lint rule missing | Finish: migrate member app, add the lint rule |
| P09 route enumeration tests (CSRF, rate limits, cross-tenant 404) + closed-allowlist body test | Committed | Keep; must pass |
| P09 review report, bundle-budget script, query-plan tests, gitleaks | Never started | Dropped from S01; security review/ASVS pass and budgets are S11 scope. Secrets scan in CI added here (regex gate, same as checks.sh) |
| P10 audit harness (`e2e/audit`) | Specs exist; `report.mjs`, unit tests and README missing; never ran end to end; no findings | Finish harness, run it, commit report + findings |

## Plan
1. Baseline: typecheck, lint, unit (per package), build, e2e — fix every failure at its cause; never skip/weaken a test.
2. P09 finish: member app onto `@shark/domain/format`; ESLint rule forbidding `toLocale*String` / `new Intl.*Format` outside the
   formatting module (and the API's zone arithmetic helper).
3. P10 finish: `report.mjs`, unit tests, README (subagent, reviewed by me); run the audit against the production build; write
   `docs/ux-audit/UX-AUDIT.md` + `findings.json` from the measured data; validator must pass.
4. GAP-ANALYSIS: verify row by row against the code (subagent does the reading, I review and spot-check), evidence column.
5. i18n foundation (below).
6. CI: ENGINEERING-STANDARDS checks as workflow steps; no deploy steps.
7. Self-review, adversarial pass, UX walkthrough screenshots, docs, PR text, checks.sh.

## i18n foundation (design)
- New workspace package `@shark/i18n` (pure TypeScript, no React, no dependencies):
  - `createTranslator({ locale, messages, fallback })` → `t(key, params?)`; ICU MessageFormat subset written in-house:
    `{name}`, `{n, number}`, `{count, plural, =0 {…} one {…} other {…}}` with `#`, `{x, select, a {…} other {…}}`, `'` escaping.
    Plural categories from `Intl.PluralRules` for the locale. Messages are compiled once and cached.
  - Locale registry: `en` (Intl `en-IN`, ready) and `hi` (Intl `hi-IN`, native name हिन्दी, status `scaffold`).
    `negotiateLocale(candidates, available)`.
  - Missing key → fallback locale (EN) → the key itself; a missing/extra placeholder never throws in production (renders the
    message with the placeholder name visible and reports once through an `onIssue` hook); tests run in strict mode (throws).
  - Values are inserted as text only. React escapes them; nothing is ever interpreted as HTML.
  - Catalogue checks (`checkCatalogue`): unknown HI keys, placeholder mismatch between EN and HI, invalid ICU, empty strings,
    coverage per locale. Used by a unit test in each app and by `pnpm i18n:check` (CI).
- Per app: `src/i18n/en.ts` (source of truth, keys typed), `src/i18n/hi.ts` (`Partial`, scaffold), `src/lib/i18n.ts` with
  `useT()` / `t()`; locale = device-stored choice → browser languages → `en`. A locale whose status is `scaffold` is only
  used when explicitly chosen (`?lang=hi` for QA) and the language picker lists only `ready` locales, so nothing changes for
  members until S08 marks Hindi ready.
- Tone: predator/plain registers stay (EN). For other locales the tone keys are catalogue keys; until a Hindi predator voice
  is approved, both registers resolve to the plain Hindi string (open decision for Aman).
- Formatting: `@shark/domain/format` gains an optional locale so dates/numbers can follow `hi-IN`; default stays `en-IN`.
- Ratchet: a local ESLint rule flags literal copy in JSX for the files already converted (the list grows per phase), so later
  phases cannot add hard-coded strings to converted screens.
- Converted in S01 (EN text unchanged, so existing tests keep proving behaviour): member shell (bottom nav, More menu, offline
  banner, boot/loading), member sign-in; console rail/shell labels and console sign-in.

### Data model / API changes
None in S01. The member's language is device-local for now. S08 adds `preferences.language` to the `Viewer` contract and
`PATCH /v1/me/preferences` (JSON column, no migration needed) so server-rendered messages can follow it. Recorded in the ADR.

### UX flows and tap counts
No flow changes in S01. Measured top tasks stay as they were (baseline recorded in PHASE-NOTES after the walkthrough).
Language preview for QA: open `/app/?lang=hi` (0 taps). Member language picker (Profile → Language, 2 taps from Home) appears
only when a second locale is `ready`.

## Tradeoffs
- **In-house ICU subset vs a library (i18next, FormatJS, Lingui).** A library brings plural/select and tooling, but adds
  13–40 kB to a member bundle that has a precache budget test, and a build-time extraction step. The subset is ~200 lines,
  uses the platform's `Intl.PluralRules`, and is fully unit-tested. If message needs outgrow it (gender, ordinal, rich text),
  the catalogue format is already ICU, so swapping the engine for `intl-messageformat` does not touch call sites.
- **Hindi kept as scaffold, not shown to members.** A half-translated app reads as broken; the phase asks for EN content plus
  HI scaffolding. The pipeline is proven by tests and a `?lang=hi` preview instead.
- **Device-local locale now, server preference in S08.** Avoids changing the `Viewer` contract (and ~100 test fixtures) for a
  language nobody can select yet.
- **Finishing P09's formatting module rather than reverting it.** It is the base for locale-aware dates/numbers (standards §8)
  and the console/website/API were already migrated; reverting would be more churn than finishing 11 call sites.
- **Audit report scope.** S01 commits the automated audit (axe, targets, reflow/zoom/spacing, states, keyboard, contrast) and
  triaged findings with evidence. The per-screen expert heuristic review P10 planned is S12's work and is not claimed here.
- **ADR location.** New ADRs go to `docs/adr/NNNN-title.md` (ENGINEERING-STANDARDS §6); the four legacy ADRs stay at
  `docs/ADR-00N-*.md` (linked from code comments) and are indexed from `docs/adr/README.md`.

## Checklist (mirrors S01-progress.json)
1. Merge P09 (P08 + P10 already in the branch), conflicts resolved keeping both sides
2. Platform docs (PRD-v3, GAP-ANALYSIS, ENGINEERING-STANDARDS, competitors, PHASE-PLAN) on the branch
3. P08 WIP: each half-done piece finished or dropped, documented
4. P09 WIP: formatting module finished (member app + lint rule); enumeration tests pass; dropped pieces documented
5. P10 WIP: harness finished (report, unit tests, README), audit run, report + findings committed in docs/ux-audit/
6. `pnpm typecheck` green
7. `pnpm lint` green
8. `pnpm test` green (per-package counts)
9. `pnpm build` green
10. `pnpm e2e` green without weakening tests
11. GAP-ANALYSIS verified row by row with evidence
12. i18n foundation: `@shark/i18n`, EN catalogues + HI scaffold, `t()` in member PWA and staff console, lint ratchet, tests
13. CI: ENGINEERING-STANDARDS checks in `.github/workflows`, no deploy steps
14. Adversarial pass on what S01 built, regression test per break
15. UX walkthrough screenshots (360 px, 1440 px) in `phases/S01-screens/`
16. Docs: PHASE-NOTES.md, ADR, KNOWN-ISSUES.md, pr/S01.md
17. `checks.sh` all pass, tree clean

## Log
- 11:05 P09 merged. First typecheck: 2 errors (above). Lint: 3 errors (above).
- 11:17 Unit: contracts 28/28, domain 319/319, website 16 (+10 skipped until built), member-pwa 322/322 (42 files).
- 12:30 e2e first run: 99 failed in 2 ms each. Playwright 1.65.1 wants Chromium build 1255; the box only had 1243 (cache
  from another project). Installed with `pnpm -F @shark/e2e exec playwright install chromium` (free CDN download).
  checks.sh does not install browsers, so this was a machine prerequisite, now met.
- 13:09 e2e second run: 11 failed, 2 flaky. Causes (all P08's half-finished move to parallel projects, none a product bug):
  specs re-run on a second project against one-time seed state (webhook URL, Reef owner's MFA enrolment, habit template,
  reported post, Rohit's single open invoice); desk-messages spec still selected "Aman Mehra"; the build-update spec's
  `context.route` rewrite never delivered a new service worker (browser update checks cannot be intercepted).
- "Owner session idle" failures: the VM is suspended from time to time (uptime advanced 1 h 12 m over 4 h 34 m of wall
  clock), so the 30-minute staff idle timeout hit the session saved by global setup. Not a product bug. The helper now
  signs the owner in again when the saved session has ended.
- 17:20 A time-of-day dependency: the haptics spec checked in a member on an Off-Peak plan (10:00–16:00 window) and
  failed after 16:00. Now uses an any-hour all-branch member and a fixed branch per project.
- GAP-ANALYSIS: verified by a subagent reading the code row by row (it wrote the file before hitting a usage limit); I
  spot-checked 124 tables, 0 foreign keys, feature flags unenforced, `prorate()` unused, `/v1/auth/tenants`, global
  idempotency key, no problem+json; all confirmed. Its security observations went to docs/KNOWN-ISSUES.md.

## Decisions taken during the phase
- Route coverage (P08 wanted 100 % with ≤ 5 exceptions; it never got there): kept as a ratchet against a committed
  baseline instead of dropping it or writing 60 route tests in an integration phase.
- `exclusive` Playwright project for the one spec that changes a file every browser would see.
- `@single` tag for the one spec that uses up once-per-database seed state.
- i18n: see docs/adr/0005-i18n-foundation.md. No language picker component yet (it would render nothing: one ready
  language); S08 builds it with the server-side preference.
- 19:06–20:24 Route coverage run: 391/400 routes; 6 test failures only under SHARK_ROUTE_COVERAGE_LOG (the recorder
  imported the app before the authorization matrix installed its lenient validator). Fixed: recorder attaches in
  beforeAll. Baseline written.
- 20:24 `pnpm -F @shark/e2e audit` runs pnpm's own dependency audit. The command is `pnpm -F @shark/e2e run audit`; docs
  fixed. Audit run 20:28 → 01:52 (stopped by me after the console forced-state pass stalled on route 42 of 48 when the
  box was suspended); all other passes complete. Audit guard added: a screen that bounced to sign-in is an error for that
  route, never measured; the run's gym gets a 4-hour staff idle timeout.
- Report fixes with tests: screen-reader-only spans (1×1 clipped by design) are not "clipped text"; Lighthouse SEO not
  judged on a noindex build or the private apps.
- 01:55 findings curated (41), UX-AUDIT.md written, validator passes.
- 02:25 Runner restarted on Opus 5.5 (orchestrator saved the uncommitted audit work as 6ce0e38). Attribution from here:
  Opus 5.5.
- 02:30 Adversarial subagent started on S01's new code (i18n, lint rule, e2e fixture, route coverage, audit validator,
  CI steps). Confirmed an existing access gap (K-11: floor access ignores plan branch rules; Digital Only admitted) and
  left it to S05.
- 02:40 Devanagari letter-spacing fix verified in a rebuilt app; new e2e spec member-hindi-preview passes on both phones;
  walkthrough re-shot.
- 05:15 Adversarial review returned: 12 breaks (11 fixed by the reviewer with failing tests first; #12, the IDOR probe
  counting as route coverage, fixed by me with a re-recorded baseline: 385/400). Also fixed from its "suspicious" list:
  -0 rendering, i18n:check --fail-if-no-match, secret-scan output indentation. Found the gate's secret scan would fail on
  a live-format Razorpay key id literal in a P02 test (a fake value); now built at run time.
- 06:31 Gate run 1: test:FAIL (one console jsdom test overran vitest's 5 s at load average 100); build:pass; stopped.
  Fix: 20 s ceiling for jsdom tests (no assertion changed). `.local/` (gate logs) was untracked and would fail
  tree-clean: ignored in the root .gitignore.
- 09:24–10:25 Gate run 2 on e5f3249: every step pass (e2e 96 passed, 3 flaky, 0 failed). Docs-only commit after it.

## Final status: done (9 Dec 2026, 10:40 IST)
All 17 checklist items done; see S01-progress.json for evidence. PR text: ../pr/S01.md.
