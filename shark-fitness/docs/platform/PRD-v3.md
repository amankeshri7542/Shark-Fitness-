# Shark Fitness PRD v3: a top-tier, multi-tenant gym operating system for India
Version 3.0, 8 Dec 2026 (IST). Written by Grok Bot for Aman Keshri after he confirmed Shark Fitness is his real SaaS.
Builds on PRDs 01–05 at the repo root, the existing code (PRs #1–#35) and the "Gym OS" platform plan written for
Indian's The Gym (PRD-v2, Engineering Standards, competitor research). Nothing here invents gym facts: demo data is SAMPLE.

## 1. Vision
Shark Fitness is the software a gym brand runs on, from a single-branch neighbourhood gym to a multi-city franchise.
Members get a consumer-grade app at least as good as Cult.fit's; front desk, trainers and managers get fast mobile tools;
owners get Zenoti-style roll-up analytics; and every module can be bought on its own and used alongside software a gym
already owns. Bar: "better than Cult.fit for members, better than Gymshim/FitnessForce for Indian owners".

## 2. Personas and apps
| Persona | App | Top jobs (≤ 3 taps from home) |
|---|---|---|
| Member | Member PWA `/app/` (EN/HI, installable, Android TWA) | Show pass / scan in, book or cancel a class, log today's workout, renew/pay, pause, see progress |
| Prospect | Website `/` + trial flow | See plans/classes/branches, book a free trial, talk on WhatsApp |
| Front desk | Staff console (mobile + desktop) and kiosk mode | Check-in (scan/search), add walk-in lead, record payment, renew, sell a product |
| Trainer / coach | Trainer view in staff console (mobile-first) | Today's sessions and clients, assign workout/diet, log PT session, message client |
| Branch manager | Staff console | Dues and renewals list, follow-ups, class roster/capacity, staff attendance, approvals |
| Owner / franchise HQ | Staff console + owner dashboard (mobile) | KPIs by branch/region/brand, revenue, retention, settlements, royalties, licences |
| Platform admin (Aman) | Platform screens | Onboard a gym, licences/modules, impersonation with audit, health, support |

## 3. Tenancy and hierarchy
Tenant (gym brand / customer account) → optional Regions → Branches. Every business row has `tenant_id` and, where it
applies, `branch_id`. Staff roles are scoped to tenant, region or branch. Members have a **home branch** plus plan rules for
**network access** (any branch, listed branches, N visits/month at other branches, Cult-style "other city sessions").
Franchise mode: branches flagged franchisee get **royalty** rules (percent per revenue category, weekly/monthly) and
**cross-branch settlement** when a membership/pack sold at one branch is used at another.

## 4. Sellable modules (per-tenant licence, enforced on the server for API, UI, jobs and webhooks)
| Module key | Contents | Depends on |
|---|---|---|
| `core` | Tenants, branches, staff, roles, members (one record from lead → member), audit, settings | — |
| `billing` | Plans, memberships (pause days, transfer, upgrade/downgrade with proration), invoices (GST), payments (cash/UPI/card manual + Razorpay test mode), dues, dunning, autopay mandates (mock), refunds | core |
| `access` | QR/rotating code check-in, kiosk, door/biometric adapter interface (eSSL/ZKTeco mock), offline queue, guest passes, staff attendance | core |
| `crm` | Leads pipeline, follow-up pool, trials, referrals + rewards, sources/UTM, churn-risk, renewals desk, campaigns | core |
| `classes` | Class types, schedule, capacity-aware booking, pre-book caps, fair waitlist, no-show rules, rooms/spots | core |
| `pt` | PT packages and sessions, trainer calendars, commissions | classes |
| `training` | Workout library, programs, workout logging, PRs, diet plans, measurements, progress photos (private) | core |
| `engagement` | Community feed, challenges, leaderboards, streaks/XP, high-fives, announcements with read tracking, polls | core |
| `messaging` | Notification centre, push, WhatsApp/SMS/email via provider interfaces (log/mock providers only), templates, automations, broadcasts with approval | core |
| `store` | POS, products, inventory, credit packs | billing |
| `facility` | Equipment, maintenance, tickets/support | core |
| `reports` | Branch and roll-up KPIs, revenue, retention cohorts, utilisation, staff performance, settlements/royalty, exports | core |
| `integrations` | Public REST API v1 (OpenAPI 3.1), scoped API keys, Standard Webhooks, CSV import/export with mapping + external IDs, sync adapter interface with mock adapter + conflict queue, ICS feeds | core |
| `website` | Public website + lead/trial API | crm |
| `member_app` | Branded member PWA / TWA | core |
Prices and bundles are **Aman's decision** (§13); the build provides only the licence mechanism, trial periods and usage
metering (active members, branches, messages).

## 5. Members (beat Cult.fit)
- Digital pass (rotating QR, works offline for a short window), check-in at any permitted branch, visit history.
- Pause wallet: plan grants N pause days; pause from a chosen date (takes effect end of day), booked classes after the pause
  start are released, validity extends by paused calendar days, early resume, reason captured. Staff override with audit.
- Transfer: change home branch (rules: count, gap, price difference via proration), transfer to another person (owner policy).
- Upgrade/downgrade with proration, renew early, family/couple plans (shared billing, separate passes).
- Booking: capacity-aware, pre-book cap per plan, honest waitlist position and auto-promotion with notification and
  confirmation window, late-cancel/no-show rules (configurable), never oversell.
- Training: today's plan, log sets/reps/weights, PRs, target weights from 1RM, streaks, leaderboards and challenges,
  progress (measurements, private photos), diet plan, habits; wearables import via Health Connect / Apple Health export
  files (no paid APIs) behind an adapter.
- Payments: dues, invoices (GST), pay via Razorpay test mode or at desk, autopay mandate (mock), receipts.
- Referrals with reward rules; notifications centre; messages with coach; help/support tickets; privacy centre (DPDP).
- EN + HI everywhere (member-facing), `Intl` `en-IN` / `hi-IN`, ₹ formatting.

## 6. Front desk and access
Scan or search check-in in ≤ 2 taps with a clear allow/deny reason (expired, paused, dues, wrong branch, outside hours),
override with reason + audit; kiosk mode (self-scan, tablet); offline queue (IndexedDB) that syncs idempotently; guest
passes and day passes; door/biometric adapter interface with a mock eSSL/ZKTeco adapter that syncs allowed members;
staff attendance (clock in/out) and shift view; walk-in lead capture; quick sale.

## 7. CRM and sales
One person record from lead → trial → member → renewal → win-back. Pipeline (kanban with keyboard "Move to…"),
follow-up pool with SLA timers, tasks, trial booking from the website, sources/UTM, referral tracking, renewal desk
(expiring in 7/15/30 days), churn-risk score (attendance drop, dues, no bookings; explainable), campaigns via messaging
module (mock providers), conversion and source reports.

## 8. Classes, PT and trainers
Class types, recurring schedules per branch/room, instructor assignment and substitution, spot booking (optional),
rosters with attendance, PT packages (sessions, validity, trainer), PT session booking against trainer availability,
trainer app: today, clients, assign workouts/diet plans, notes, measurements, PT session log, commission view.

## 9. Owner analytics and franchise
Dashboards by branch/region/brand with drill-down: revenue (collected vs billed, GST), new/renewed/churned members,
retention cohorts, attendance and peak hours, class utilisation, PT utilisation, lead funnel, staff performance, dues
ageing, store sales; cross-branch settlement and royalty reports; CSV/XLSX export; owner mobile dashboard.

## 10. Integrations (use Shark alongside existing software)
Public REST API v1 with OpenAPI 3.1 + contract tests, scoped API keys (per tenant, per scope, hashed, rotate, last used),
Standard Webhooks (signed, outbox, retries, redeliver, auto-disable), CSV import with column mapping, dry run, row errors and
external IDs (migration from other gym software), CSV export, a sync adapter interface (members, memberships, attendance)
with a mock "other software" adapter, idempotent upserts and a conflict queue, ICS feeds for classes/PT, accounting export.

## 11. Platform quality bar
- Security: OWASP ASVS L2 basics and API Top 10 2023; tenant isolation proven by tests (two tenants); RBAC + licence guard on
  every route; MFA for staff (exists), step-up for sensitive actions (exists), CSP (exists), rate limits, audit log.
- Privacy: India DPDP Act 2023 — notice and consent, purpose limitation, access/correct/erase/export, breach runbook,
  retention, health data as sensitive, minors (guardian consent) flagged as a decision.
- Performance: member app LCP ≤ 2.5 s on mid-range Android over 4G (Lighthouse mobile ≥ 90 perf on key screens), API p95 ≤
  300 ms at pilot scale, budgets checked in CI.
- Accessibility: WCAG 2.2 AA, axe-clean e2e, 44 px targets, keyboard and screen-reader paths.
- Reliability: backups + restore drill (exists for SQLite), migrations forward-only, idempotency on money/check-in writes,
  outbox for events, health/ready endpoints, structured logs with request ids.

## 12. Architecture (current stack kept; changes need ADRs)
Monorepo `shark-fitness/`: `apps/api` (Hono + Drizzle), `apps/admin-web` (staff console, React + Vite + TanStack),
`apps/member-pwa` (React + Vite PWA), `apps/website` (Astro), `packages/{contracts,domain,design-tokens}`, `e2e`
(Playwright). Design system "Sonar" (v2 prototype) stays. **Database:** today SQLite (better-sqlite3) standing in for D1.
For a multi-tenant SaaS the plan moves to **PostgreSQL 17 with row-level security** behind the existing Drizzle schema
(phase S02, ADR required), keeping a SQLite-free dev setup via `shark-db.sh`. Aman can veto this before S02 starts (§13).

## 13. Open decisions for Aman (never decided or faked by the build)
1. Postgres migration (S02) vs staying on SQLite/D1 — the plan assumes Postgres.
2. Pricing and bundles per module (per branch / per active member / annual), trial length.
3. Real Razorpay account, live keys, UPI autopay, GST registration and invoice series; who is merchant of record.
4. WhatsApp Business provider (Meta Cloud API vs Gupshup/Interakt), SMS DLT registration, sender IDs.
5. Hosting/data residency (India region), domain(s), budget; current Render/Docker pilot setup vs another host.
6. Real biometric devices and existing gym software to build adapters for first.
7. Native apps (Play Store TWA exists; iOS?) and brand assets per tenant (white-label).
8. Legal texts: privacy policy, terms, DPA with gyms, minors policy.
