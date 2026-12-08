# Shark Fitness gap analysis: existing code vs PRD-v3 vs Cult.fit / Gold's Gym
8 Dec 2026 (IST), Grok Bot. Evidence: PR titles #1–#35, route/screen/schema inventory on `phase/P09-code-review`
(124 Drizzle tables, 201 unit/integration test files, 22 Playwright specs) and keyword scans. Keyword scans are a
first pass only: **phase S01 must confirm each row against the code and correct this file.**

## Current state (as of 8 Dec 2026)
- `main` (25 Oct): merged PRs #1–#26: production hardening, attendance/front desk, classes/schedule/waitlists, staff and
  training, facility, store/POS, support, reports, settings, automations, platform admin + impersonation, GST invoices,
  member sign-in codes, bulk actions, Postman suite, Docker.
- Open, unmerged and stale since 26 Nov: #27 pilot hosting → main; #28 P01 prod readiness (backups, error reporting,
  metrics, E2E harness); #29 P02 Razorpay test mode; #30 P03 public website at `/` + lead/trial API; #31 P06 staff security
  (TOTP, step-up, sessions, CSP, signed webhooks); #32 P04 installable member PWA + Android TWA + web push; #33 P05 QR
  check-in, waitlists holding seats, credit packs, private progress photos, freestyle workouts; #34 P07 messaging, community
  moderation, tasks, coaching, broadcasts, palette; #35 `integration/features` combining P02–P07 onto P01.
- Unfinished since 26 Nov (old runner stopped at usage limits): `phase/P08-test-suite` (route coverage, scenarios, e2e),
  `phase/P09-code-review` (security/correctness fixes), `phase/P10-ux-audit` (audit harness). Their uncommitted work was
  committed as WIP and pushed on 8 Dec (`85c6ff5`, `9ee499d`, `2acde89`). INT2, P11 (UX fixes) and P12 (release) never ran.
- Stack: Hono + Drizzle + **SQLite** (better-sqlite3), React + Vite PWAs, Astro website, Playwright; design "Sonar".
- **Chosen base for v2: `integration/features` + P08/P09/P10 merged (phase S01).** Rewriting is not justified: the domain
  model (tenant_id/branch_id everywhere), security work and test suite are substantial and largely aligned with PRD-v3.

## Gap table
Legend: ✅ exists (verify) · 🟡 partial · ❌ missing.
| Area | Shark today | PRD-v3 target | Cult / Gold's / SaaS reference | Phase |
|---|---|---|---|---|
| Multi-tenant model | ✅ tenant_id/branch_id on business tables, platform admin, impersonation | Tenant → region → branch, isolation proven by two-tenant tests, Postgres RLS | Zenoti org/zone/center | S02, S03 |
| Database | 🟡 SQLite (D1 stand-in), backups/restore drill | Postgres 17 + RLS, forward-only migrations (decision for Aman) | — | S02 |
| Module licences | 🟡 entitlement/feature keywords present | Per-module licence, server guard on API/jobs/webhooks, trials, usage metering | PushPress modular, Glofox tiers | S03 |
| Onboarding a new gym | ❌ (seed only) | Self-serve tenant setup wizard, CSV import | PushPress free migration | S03, S09 |
| Memberships | ✅ plans, freeze/proration in domain, credit packs, GST invoices | Pause-days wallet, transfer branch/person, upgrade/downgrade, family plans | Cult pause/transfer | S04 |
| Payments | 🟡 Razorpay test mode (#29), refunds, links, reconciliation | + UPI autopay mandate (mock), dunning, dues ageing | GymForce UPI mandates | S04 |
| Access / check-in | ✅ rotating QR, reception scan (#33), door route | Kiosk, offline queue, guest passes, biometric adapter (mock), staff attendance | Gold's touchless, Wellyx offline | S05 |
| CRM | ✅ leads, lead detail, tasks, marketing, inbox | Follow-up pool + SLA, trials, referral rewards, renewal desk, explainable churn risk | Glofox Boost, Gymshim | S06 |
| Classes | ✅ schedule, waitlist holding seats | Pre-book caps, no-show/late-cancel rules, spot booking, substitution | Cult pre-book cap 4; waitlist pain | S07 |
| PT & trainers | 🟡 coaching, commission, training builder | PT packages/sessions, trainer mobile view, diet plans | Wodify coach view | S07 |
| Member app | ✅ PWA + TWA, home, pass, book, train, progress, habits, challenges, messages, billing | EN/HI, pause/transfer/renew self-serve, leaderboards, referrals, wearables import, privacy centre | Cult app, Gold's app | S08 |
| Hindi | ❌ no Hindi strings found | Full EN/HI on member surfaces (+ staff) | — | S08 (framework S01/S02) |
| Engagement | ✅ community, challenges, XP/levels/streaks, broadcasts | High-fives, announcements read tracking, polls, TV/kiosk board | TeamUp, Wodify | S08 |
| Messaging | ✅ channels, templates, automations, web push | WhatsApp/SMS/email provider interfaces (mock), DLT/template fields | PushPress WhatsApp | S06, S08 |
| Integrations | 🟡 signed outbound webhooks (#31), integrations route, few API-key refs | Public API v1 + OpenAPI 3.1, scoped keys, Standard Webhooks, CSV import mapping, sync adapter + conflict queue, ICS | Glofox API (Elite only) | S09 |
| Reports | ✅ reports screens (Phase 10) | Roll-up by branch/region/brand, cohorts, utilisation, staff performance, royalty + cross-branch settlement | Zenoti KPI/royalty | S10 |
| Security | ✅ TOTP MFA, step-up, CSP, rate limit, audit | problem+json, OpenAPI contract, ASVS L2 pass, adversarial suite | — | S01, S11 |
| Privacy (DPDP) | 🟡 privacy requests, consents, legal holds tables | Member privacy centre, export/erase flows, retention jobs, breach runbook | — | S08, S11 |
| UX / a11y | 🟡 audit harness (P10 WIP), Sonar design | WCAG 2.2 AA, axe-clean, ≤ 3 taps, all states, 360 px | Cult polish | S01, S12 |
| Performance | 🟡 baseline script | Budgets in CI, Lighthouse ≥ 90 mobile key screens | — | S11 |
