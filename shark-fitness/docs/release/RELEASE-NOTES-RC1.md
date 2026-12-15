# Shark Fitness release candidate 1 (S12)

Release candidate 1 is the code on `feat/s12-console` (the console and website half of S12, with the member half merged
in), on top of `main` at `7c8e3ad` (S11, PR #47). 15 Dec 2026 (IST). It has not been merged, pushed or deployed. It
runs on SAMPLE data only.

Read this with the [readiness report](READINESS-REPORT.md), which says plainly what is not ready, and the
[known issues](../KNOWN-ISSUES.md).

## What it is

A multi-gym management product for India. One server serves four things from one origin:

| Path | What |
|---|---|
| `/` | The gym's public website (Astro) |
| `/app/` | The member app (React PWA, installable, works offline for the parts that can) |
| `/admin/` | The staff console (React), plus the platform console for the Shark Fitness operator |
| `/v1/` | The API (Hono, Drizzle, SQLite in one file), with `/health`, `/ready` and an optional `/metrics` |

The database stays on SQLite by Aman's decision of 8 Dec 2026 (S02). One instance only
([PRODUCTION-READINESS.md](../PRODUCTION-READINESS.md) §4).

## By app

### API (`apps/api`)

- **Many gyms on one server.** Every query runs inside the gym's tenant scope (`db/tenant-scope.ts`, ADR 0006).
  Database triggers refuse a row that points at another gym. Two-gym isolation tests cover every table.
- **Modules sold per gym.** Fifteen modules (`core` plus 14 that are sold), each with a licence (`active`, `trial`,
  `suspended`). The server refuses an unlicensed module on its routes, its jobs, the door and the website
  (`services/licences.ts`).
- **Members and money.** Plans, pauses, transfers, upgrades and downgrades with GST credit notes, family plans, dues
  ageing, dunning, GST tax invoices, receipts, refunds, cross-branch settlement ledger, credit packs.
- **Front desk.** Rotating QR pass scanned at reception, desk check-in, guest passes, staff clock, an offline desk
  queue, kiosk mode, door device intake (mock adapters only).
- **CRM.** Lead pipeline, follow-up pool, renewals desk, win-back, referrals, campaigns with DLT fields on SMS templates.
- **Classes and PT.** Booking rules, waitlists that hold the seat, spot maps, calendar feeds, PT availability and
  booking with a reserved credit, trainer view, session commission.
- **Integrations.** API keys, a public REST API under `/v1/api` with an OpenAPI file, signed outbound webhooks
  (Standard Webhooks), CSV import and export, an accounting export (Tally-style CSV), sync with other gym software
  (mock adapter only).
- **Owner analytics.** Roll-ups by gym, region and branch, drill-down to members, CSV and Excel downloads; franchise
  royalty statements.
- **Personal data (DPDP mechanisms).** Privacy notice and consent ledger, rights requests (access, export, correction,
  deletion, grievance, nomination), guardian consent for under-18s, encrypted health notes, retention job, breach
  record. Every period and every legal text is unset until the gym sets it.
- **Security.** Staff two-step sign-in (TOTP) for owners and managers, step-up for risky actions, CSP, rate limits,
  audit log on every write, errors as RFC 9457 problem details.
- **Operations.** 21 scheduled jobs with a durable run history, structured logs, optional error reporting and
  Prometheus metrics, nightly backups with restore checks (scripts in `deploy/pilot/`). 41 forward-only migrations
  (`infrastructure/migrations/0000` to `0040`). S12 adds no migration.

### Staff console (`apps/admin-web`)

Roles: owner, regional manager, branch manager, reception, trainer, accountant. Each role sees its own module rail.
Main areas: Command Center, Members and Member 360, Leads, Renewals, Referrals, Plans, Billing (with Reconciliation),
Floor (scan pass, desk check-in, front desk panel), Schedule (with Rules and spots), Training and Coaching, Trainer
(today, clients, commission), PT, Staff (with Clock), Store, Equipment, Automations, Marketing (Campaigns), Community
(Gym board), Reports and Analytics (Royalty, Settlement), Data (import, export, sync), Support, Tasks, Inbox,
Settings (among its tabs: Privacy, Integrations, Franchise, Regions, Billing, "Doors, guests, clock" and
"Offline desk, kiosk") and Account. A kiosk screen runs at
`/admin/kiosk`.

S12 work: one shared error, permission and offline state on about 100 screens; skip link and one `main` landmark;
muted text raised to 4.5:1 contrast; named scroll regions; 44 px touch targets on coarse pointers; class booking from
Schedule by member name or number. Details: [S12 phase notes](../phases/S12/PHASE-NOTES.md).

### Member app (`apps/member-pwa`)

Home with "today", the rotating pass, class booking and waitlists, workouts (logged offline and synced once), progress
and photos with consent, PT bookings and diet plan, billing (online payment only when Razorpay test mode is set up),
messages, the gym board and polls, opt-in leaderboards, phone health data imports, notification settings, and a
privacy centre (requests, downloads, health notes, devices). English and Hindi; the Hindi is a draft (K-71).

S12 work: the first load fell from 165.1 to 133.0 KiB gzipped; the opening screen fetches its data at start; contrast,
landmarks, 44 px targets and Hindi wrapping at 360 px. Details:
[S12 member notes](../phases/S12/PHASE-NOTES-member.md).

### Website (`apps/website`)

Home, plans, classes, coaches, locations, about, FAQ, free trial form, contact, privacy and terms. Plans, hours and the
timetable come from the gym's own system; the rest is copy written in the repository. Search engines are asked not to
index it until `SITE_INDEXABLE=true`. The privacy and terms pages carry a "Draft for legal review" banner. Several
stated facts are unconfirmed (K-154). See [WEBSITE.md](../WEBSITE.md).

## By phase

| Phase | Date (IST) | What it added | Notes |
|---|---|---|---|
| S01 | 8 Dec | P08 to P10 merged, green baseline, i18n foundation (English, Hindi scaffold), CI gates, UX audit harness | [S01](../phases/S01/PHASE-NOTES.md) |
| S02 | 13–14 Dec | Tenant-scoped data layer on SQLite, cross-gym guards, isolation tests | [S02](../phases/S02/PHASE-NOTES.md) |
| S03 | 14 Dec | Module licences, plan limits, new-gym onboarding, regions, platform console | [S03](../phases/S03/PHASE-NOTES.md) |
| S04 | 14 Dec | Billing v2: pauses, transfers, plan changes, family plans, settlement, test-mode autopay | [S04](../phases/S04/PHASE-NOTES.md) |
| S05 | 14 Dec | Front desk: devices (mock), guests, staff clock, offline desk queue, kiosk | [S05](../phases/S05/PHASE-NOTES.md) |
| S06 | 14 Dec | CRM pipeline, renewals, referrals; campaigns, DLT fields, SMS allowance, sales reports | [S06](../phases/S06/PHASE-NOTES.md), [campaigns](../phases/S06/PHASE-NOTES-campaigns.md) |
| S07 | 14 Dec | Class booking rules, spots, calendar feed; PT booking, trainer view, commission | [S07](../phases/S07/PHASE-NOTES.md), [PT](../phases/S07/PHASE-NOTES-pt-trainer.md) |
| S08 | 15 Dec | Member app in English and Hindi; gym board, polls, leaderboards, wearables, privacy centre | [S08](../phases/S08/PHASE-NOTES.md), [community](../phases/S08/PHASE-NOTES-community.md) |
| S09 | 15 Dec | API keys, public API, webhooks; CSV import and export, sync, accounting export | [S09](../phases/S09/PHASE-NOTES.md), [data](../phases/S09/PHASE-NOTES-data-exchange.md) |
| S10 | 15 Dec | Owner analytics; franchise royalty, settlement report, Excel downloads | [S10](../phases/S10/PHASE-NOTES.md), [franchise](../phases/S10/PHASE-NOTES-franchise.md) |
| S11 | 15 Dec | ASVS L2 pass, problem details, budgets, load test; DPDP mechanisms | [S11](../phases/S11/PHASE-NOTES.md), [privacy](../phases/S11/PHASE-NOTES-privacy.md) |
| S12 | 15 Dec | UI and accessibility polish across all apps; these release documents | [S12](../phases/S12/PHASE-NOTES.md), [member](../phases/S12/PHASE-NOTES-member.md) |

S01 to S11 are merged into `main`. S12 is on `feat/s12-console` and `feat/s12-docs`, not merged and not pushed.

## What is mocked or not connected

No real outside account of any kind is connected. Where a real adapter exists, it is off until its keys are set.

| Area | State in RC1 | Where |
|---|---|---|
| Online payments (Razorpay) | Real adapter, **test mode only**. Any key that does not start `rzp_test_` is refused at boot. Unset: members pay at reception and staff record it | `services/payments/`, [PAYMENTS-RAZORPAY.md](../PAYMENTS-RAZORPAY.md) |
| UPI autopay mandates | Mock only, in memory (ADR 0007) | `services/payments/mock-mandates.ts`, K-16 |
| SMS (MSG91, Twilio) | Adapters exist; default driver `log`: nothing is sent | `services/otp-delivery.ts`, `services/notifications/drivers.ts` |
| WhatsApp (Twilio for codes, Cloud API for notices) | Adapters exist; default `log` | same |
| Email (Resend) | Adapter exists; default `log` | same |
| Web push | Off unless the three VAPID keys are set; never sent to a real device | [PRODUCTION-READINESS.md](../PRODUCTION-READINESS.md) §8 |
| Door and biometric devices | Mock eSSL and ZKTeco adapters only | `services/devices/`, K-53 |
| Other gym software | One in-memory mock | `services/sync/`, K-100 |
| Phone health imports | Written from assumptions, tested with SAMPLE files only | K-80, K-81 |
| Tally | CSV layout never loaded into a real Tally | K-102 |
| Error reporting, metrics, alerts | Built; no destination or account configured | [OPERATIONS-ALERTS.md](../OPERATIONS-ALERTS.md) |
| Off-site backups | Scripted; no bucket or key exists | [PILOT-HOSTING.md](../PILOT-HOSTING.md) §9 |

In production, sign-in by code is refused on a channel whose provider is `log`. Members sign in with activation links
and passwords instead ([PILOT-HOSTING.md](../PILOT-HOSTING.md) §7).

## Known limits

The full list, with severity and owner, is [KNOWN-ISSUES.md](../KNOWN-ISSUES.md). The ones a gym would notice first:

- **One server, one database file.** No second instance (scheduler and realtime are in-process). The door and the
  desk scan fail closed when the API is down.
- **Floor access ignores the plan's own branch list** at the desk and on scans (K-11).
- **Family plan renewals** renew the payer only (K-14).
- **Royalty statements** are recomputed on every read and can change after a month is invoiced (K-121); the
  proration rules are not confirmed (K-127).
- **Privacy periods are unset** (K-140), and a child gets none of the automated reminders because every automation is
  sent as marketing (K-149). Weekly check-ins are shown to managers without health-read logging (K-143).
- **Hindi is a draft** everywhere, and 57 console screen files are still English in Hindi (K-71, K-150).
- **Analytics** year-to-date reads take seconds at 50,000 members (K-112).
- **Sign-in hardening gaps:** no breached-password check (K-135), no per-account sign-in limit (K-136), member
  sessions slide with no absolute end (K-137).
- **Two accepted high advisories** in production dependencies until 31 Mar 2027 (K-131).
- **S12 in CI (PR #48, 16 Dec 2026):** all 133 browser specs passed (each with an axe scan of the pages it opens),
  the Hindi overflow spec included, and Lighthouse measured the member pages signed in for the first time
  (K-160). The full audit harness (reflow, text spacing, targets, keyboard scenarios) is not part of CI and was
  not re-run (K-156). Member Pass and Workout score 81 for performance against a target of 90 (K-73).
- **Website facts** that nobody has confirmed (K-154).
- **Encryption key:** `SHARK_MFA_ENCRYPTION_KEY` also encrypts health notes, and there is no re-encryption tool
  ([runbook](runbooks/secrets-and-keys.md)).