# Shark Fitness v2 phase plan (S01–S12)
8 Dec 2026 (IST). Spec: docs/platform/PRD-v3.md; gaps: GAP-ANALYSIS.md; gates: ENGINEERING-STANDARDS.md; research:
platform-competitors.md. One lane, phases stacked: each phase branch starts from the previous phase branch, and each gets a
draft PR stacked on the previous one. Code by Claude Code (claude-fable-5-2, effort xhigh), then a fresh independent
adversarial review session, then runner-verified checks. Never merged or deployed automatically.

## Environment bootstrap
- Worktree: `/workspace/sf-wt/<ID>`; project root inside it is `shark-fitness/` (pnpm workspace, Node 22 from
  `/home/box/opt/node22`, `corepack`/pnpm 10.28). Run `pnpm install --frozen-lockfile` first (update the lockfile only when you add a dependency).
- Ports for Shark only: **3600–3699**. Use `SHARK_API_PORT=3600` (API, also `PORT`), `SHARK_MEMBER_DEV_PORT=3601`,
  `SHARK_ADMIN_DEV_PORT=3602`, website 3603, `SHARK_E2E_PORT=3610`, Razorpay mock 3611; anything else 3620–3699. These are
  exported by the runner. Never touch 41100–41199, 55600–55699 (cement project) or 3417–3419 / 55700 (paused gym project).
- Postgres (from S02 on): only via `eval "$(bash /workspace/shark-fitness-orchestration/shark-db.sh env "$PWD")"` → cluster
  on 127.0.0.1:55800, databases `shark_<checkout>_dev` / `_test`, exports `DATABASE_URL` and `TEST_DATABASE_URL`.
- Box limits: shared low-RAM machine. Playwright workers ≤ 2 (`SHARK_E2E_WORKERS=2`), one production build at a time, at
  most 2 subagents at once, stop every server you start.
- Verification gate: `bash /workspace/shark-fitness-orchestration/checks.sh <worktree>`.

## Phase S01: Integrate P08–P10 and reach a green, honest baseline
Base `integration/features` (PR #35). Merge `phase/P08-test-suite`, `phase/P09-code-review`, `phase/P10-ux-audit` (each has a
WIP commit from 26 Nov saved on 8 Dec; finish or drop half-done pieces deliberately and say which). Make typecheck, lint, unit,
build and e2e green without weakening tests. Run the P10 UX/a11y audit harness and save its findings report
(docs/ux-audit/). Verify and correct docs/platform/GAP-ANALYSIS.md row by row against the code. Add a minimal i18n
foundation (message catalogue + `t()` for member PWA and staff console, EN only content plus HI scaffolding) so later
phases add strings the right way. Copy ENGINEERING-STANDARDS.md checks into CI (`.github/workflows`), no deploy steps.
How to verify: checks.sh all pass; GAP-ANALYSIS updated with evidence; audit report committed.

## Phase S02: PostgreSQL 17 + row-level security data layer
> **Decided 8 Dec 2026, 10:39 IST (Aman): stay on SQLite.** S02 is the tenant-scoped repository layer, enforced
> tenant/branch scoping and two-tenant isolation tests on the existing SQLite (Drizzle) stack, portable for a later
> Postgres move. The Postgres text below is kept as the original plan only.
ADR first (SQLite → Postgres, why, risks, rollback). Port the Drizzle schema to `pg-core` (uuid ids, timestamptz, integer
paise, `tenant_id` NOT NULL + indexes, composite FKs where a child references a parent), forward-only SQL migrations, seed
(SAMPLE data), tenant-scoped repository helper `withTenant(tx, tenantId)` that sets `app.current_tenant` transaction-locally,
RLS ENABLE+FORCE with fail-closed policies, app role without BYPASSRLS. Keep every existing test green against Postgres
(shark-db.sh), add two-tenant isolation tests for every repository area. Update Docker/render configs and backup docs
(pg_dump) without deploying. If Aman vetoes Postgres (see DECISIONS), instead do the repository layer + isolation tests on
SQLite and record that.
How to verify: checks.sh green on Postgres; isolation suite proves tenant B cannot read/write tenant A rows.

## Phase S03: SaaS platform: module licences, tenant onboarding, regions and franchise model
Module catalogue (PRD-v3 §4) with per-tenant licences (active/trial/expired, seats/branches/active-member limits), server
guard `requireModule` on routes, jobs and webhooks, not-licensed states in every UI; usage metering (active members,
branches, messages). Tenant → region → branch hierarchy and region-scoped roles. Self-serve "new gym" onboarding wizard
(platform admin + owner): brand, branches, hours, GST details placeholders, plans, staff invites, CSV import entry point.
Platform admin: licences, trials, usage, impersonation (exists) with audit.
How to verify: licence bypass attempts via direct API fail (tests); onboarding e2e at 390/1440 px.

## Phase S04: Memberships and billing v2 (Cult-grade flexibility, Indian payments)
Pause-days wallet (plan grants N days, end-of-day start, releases bookings after pause start, validity extension, early
resume, staff override + audit); branch transfer (limits, gap, price difference via proration) and person transfer (policy);
upgrade/downgrade with proration; family/couple plans; network access rules (home branch, any branch, N visits elsewhere);
dues ageing and dunning schedule; UPI autopay mandate via the PaymentProvider interface (mock + Razorpay test mode only);
GST invoices/credit notes stay frozen at issue; cross-branch settlement ledger entries for later reports. Member self-serve
pause/transfer/renew in the PWA and staff flows in the console.
How to verify: domain tests for IST midnight/month-end/leap-day pause and proration edges; e2e member pause + staff transfer.

## Phase S05: Front desk, access control and kiosk
Scan/search check-in ≤ 2 taps with explicit allow/deny reasons; override with reason; kiosk mode (self-scan tablet);
offline queue (IndexedDB) with idempotent sync and visible status; guest/day passes; door/biometric adapter interface with
a mock eSSL/ZKTeco adapter (push allowed members, receive punches); staff attendance clock-in/out and shift view; quick sale
and walk-in lead from the desk.
How to verify: offline check-in e2e (go offline, scan, reload, sync once); adapter contract tests.

## Phase S06: CRM, sales and retention
One person record lead → trial → member → renewal → win-back; pipeline kanban with keyboard "Move to…"; follow-up pool
with SLA timers and assignment; trial booking from the website; sources/UTM; referral codes with reward rules; renewal desk
(7/15/30 days); explainable churn-risk score; campaigns via messaging provider interfaces (WhatsApp/SMS/email mock providers,
template + DLT fields, consent and quiet hours); conversion and source reports.
How to verify: lead→member conversion e2e; churn-risk unit tests; no real message ever sent (mock log asserted).

## Phase S07: Classes, PT and the trainer app
Capacity-aware booking that never oversells; per-plan pre-book caps; fair waitlist with auto-promotion, confirmation window
and notifications; late-cancel/no-show rules; optional spot booking; instructor substitution; PT packages (sessions,
validity, trainer) and PT booking against trainer availability; trainer mobile view: today, clients, assign workouts and
diet plans, notes, measurements, PT session log, commission view; ICS feed for a member's bookings.
How to verify: concurrency tests (two bookings for the last spot); trainer flows e2e at 360 px.

## Phase S08: Member app v2 (EN/HI) — better than Cult.fit
Full Hindi + English on every member screen (catalogue, `Intl` `hi-IN`/`en-IN`, ₹, overflow-checked at 360 px), language
switch; home redesign around "today" (pass, next class, workout, dues); self-serve pause/transfer/renew/pay; leaderboards,
PR board, challenges, high-fives and comments, announcements with read tracking, polls; referrals; wearables import via
Health Connect / Apple Health export files behind an adapter (no paid APIs); privacy centre (DPDP: consent, export, erase,
correct); notification preferences. Lighthouse mobile ≥ 90 performance on home/pass/book.
How to verify: e2e in EN and HI at 360/390 px; axe clean; Lighthouse numbers recorded.

## Phase S09: Integrations: public API, webhooks, CSV and sync adapters
Public REST API v1 under `/api/v1` with OpenAPI 3.1 (docs/api/openapi.yaml) and contract tests; scoped API keys (hashed,
shown once, rotate, last-used, per-tenant); Standard Webhooks on the outbox (signed, retries with jitter, redeliver,
auto-disable, delivery log UI); CSV import with column mapping, dry run, row errors, external IDs (migrate from other gym
software) and CSV export; sync adapter interface (members, memberships, attendance) with a mock "other software" adapter,
idempotent upserts and a conflict queue UI; ICS feeds; accounting export.
How to verify: contract tests; webhook signature vectors; CSV injection and SSRF tests.

## Phase S10: Owner analytics, franchise and reports
Roll-up dashboards by branch/region/brand with drill-down: revenue (collected vs billed, GST), new/renewed/churned members,
retention cohorts, attendance and peak hours, class and PT utilisation, lead funnel, staff performance, dues ageing, store
sales; royalty rules per franchisee branch and royalty report; cross-branch settlement report; CSV/XLSX export; owner mobile
dashboard. Queries indexed and fast at 50k members (SAMPLE generator).
How to verify: report numbers proven against fixture data in tests; p95 timings recorded.

## Phase S11: Security, privacy (DPDP) and performance hardening
Independent ASVS L2 / API Top 10 pass across every route (BOLA/BFLA/mass assignment/SSRF/rate limits), problem+json
everywhere, request ids and structured logs, DPDP flows end to end (notice, consent records, rights requests with SLA,
retention jobs, breach runbook), health data handling, secrets/config validation, dependency audit, performance budgets in
CI (bundle size, Lighthouse, API p95), load test at pilot scale.
How to verify: adversarial suite committed; budgets enforced in CI.

## Phase S12: UI/UX polish across all apps and release candidate
Walk every role's top tasks at 360/390/1440 px; fix all audit findings (loading/empty/error/no-permission/not-licensed
states, tap counts, Hindi overflow, focus, contrast, motion); consistent Sonar design; website conversion polish (no
invented facts); release notes, operator runbooks, demo script with SAMPLE data, and an honest readiness report listing
everything that still needs Aman (accounts, keys, legal, hosting).
How to verify: full checks green; screenshots for every role; readiness report.
