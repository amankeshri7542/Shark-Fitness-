# Phase S01: integrate P08–P10, green baseline, i18n foundation, CI gates

Branch `phase/S01-integrate-baseline` on `integration/features`. 8 Dec 2026 (IST). No schema, API or flow changes.

## What was built
- **Integration.** P08 (test suite), P09 (code review) and P10 (UX audit) merged; each had stopped half-way on 26 Nov.
  Finished: P09's single formatting module (member app migrated, lint rule added); P08's parallel Playwright projects
  (per-project members and records, `@single`, an `exclusive` project for the service-worker update spec, self-healing
  saved owner session, own-session targeting in the session spec); P08's route coverage (now a ratchet against a
  committed baseline, recorder fixed); P10's audit harness (report generator, unit tests, README, scope knobs,
  signed-out guard) and its first complete run. Dropped, with owner: `TEST-STRATEGY.md`, perf concurrency script and
  coverage thresholds (S11); P09's review report, bundle budgets, query-plan tests, gitleaks (S11).
- **i18n foundation.** `@shark/i18n` (ICU-subset messages, translator, locales, catalogue checks), typed catalogues and
  `useT()` in both apps, the app frames converted, Hindi as a scaffold (member 32/66 keys, console 0/50; preview with
  `/app/?lang=hi`), lint ratchet `shark/no-literal-copy`. Devanagari is set without letter-spacing.
- **CI.** `.github/workflows/ci.yml` gains: secrets scan, Conventional Commit subjects, route coverage ratchet, "every
  screen has a component test", i18n catalogue check, e2e report upload. No workflow deploys (`pilot-stack.yml`
  rehearses the deploy scripts on the runner; `android-twa.yml` is manual and builds an artifact).
- **Docs.** `docs/platform/GAP-ANALYSIS.md` rewritten from the code with evidence; `docs/KNOWN-ISSUES.md`;
  `docs/adr/` (index + 0005); `docs/ux-audit/` report and findings.

## Decisions (details in `docs/adr/0005-i18n-foundation.md` and the PR)
In-house ICU subset rather than a library; Hindi hidden until complete and reviewed; language stored on the device
until S08; route coverage as a ratchet, not 100 % by fiat; ADRs in `docs/adr/NNNN-*.md` from 0005 (legacy four stay put);
two e2e retries in CI because owner sign-ins depend on 30-second TOTP steps.

## Standards covered and how verified
| ENGINEERING-STANDARDS item | Evidence |
|---|---|
| §5 unit, deterministic domain | `pnpm test`: 2,878 passed, 0 failed (api 1,423; console 600; member 342; domain 319; i18n 59; contracts 28; website 25 + 1 conditional skip; audit harness 36; lint rules 46) |
| §5 integration over HTTP (auth, RBAC matrix, isolation, CSRF, rate limits, closed bodies) | API suite in `pnpm test`; route coverage 385 of 400 routes reached; the 15 left are the committed baseline (K-10) |
| §5 e2e per role at phone, tablet, desktop; no arbitrary reliance on one-time state | `pnpm e2e`: 96 passed, 0 failed, 3 flaky (passed on retry after timeouts while the box was overloaded; K-40), 28.2 min, 2 workers |
| §6 strict TS, lint `--max-warnings=0`, module boundaries, Conventional Commits, ADRs, secrets | `pnpm typecheck`, `pnpm lint` (new rules: one formatting module, package boundaries, literal copy), CI steps |
| §8 EN + HI catalogue, `Intl` formatting | `pnpm i18n:check`; e2e `member-hindi-preview`; format module lint rule |
| §8 states, 360 px, WCAG 2.2 AA | Measured, not yet met: `docs/ux-audit/UX-AUDIT.md` (41 findings: 0 blocker, 22 major, 16 minor, 3 polish) |
| §9 Sonar kept; SAMPLE data | No visual change in English; walkthrough screenshots; seed untouched |

Not touched by this phase (unchanged, see GAP-ANALYSIS): §1 problem+json, cursor pagination; §2 tenant keys and RLS;
§4 Standard Webhooks; §7 runbooks.

## Tap counts (unchanged flows; measured by `e2e/specs/mobile/reachability.spec.ts`)
Member, from Home: Notifications 1 tap; Billing, Library, Messages, Help 2 taps; Pass, Train, Progress, Community 1 tap
(bottom navigation). Staff core tasks (check-in, walk-in lead, record payment, renew) were not re-measured: S01 changed
no staff flow; S05 owns them.

## UX walkthrough
20 screenshots in `phases/S01-screens/` (member, owner, reception; 360 and 1440 px; English and the Hindi preview).
No sideways overflow on any. Found and fixed: tracked uppercase label styles pulled Devanagari apart ("औ र"); Hindi
documents are now set without letter-spacing (re-shot). Side effect, accepted: untranslated English labels on a Hindi
preview screen lose their tracking too.
Observed, not changed (S12, S05): at 360 px the console's module rail is an icon-only strip and the status strip wraps
to three rows; the member header truncates the branch name; display type (Anton) has no Devanagari.

## Known gaps
`docs/KNOWN-ISSUES.md` (API and data K-01…K-11, console K-20…K-30, tooling K-40…K-43) and
`docs/ux-audit/findings.json`. Hindi strings are unreviewed drafts. Floor access ignores the plan's branch rules (K-11, S05). Audit not measured: console reduced motion on 43 routes, console forced states on 6 routes.

## Open decisions for Aman
1. ~~PostgreSQL + RLS in S02, or stay on SQLite~~ **Decided by Aman (8 Dec 2026, 10:39 IST): stay on SQLite.** S02 builds
   the tenant-scoped repository layer, enforced tenant/branch scoping and two-tenant isolation tests on SQLite
   (Drizzle), portable for a later Postgres move. No longer open.
2. Hindi: is there a "predator" voice in Hindi or plain only; who reviews Hindi copy; which Devanagari display typeface.
3. Unchanged from PRD-v3 §13: module pricing and trial length; Razorpay live account and GST series; WhatsApp/SMS
   providers and DLT; hosting region and domains; biometric devices and first adapters; iOS and white-label; legal texts.
4. The old open PRs #27–#35: close them once this stack is reviewed, or keep?
