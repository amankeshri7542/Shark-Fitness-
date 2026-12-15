# Readiness report: release candidate 1 (S12)

Written 15 Dec 2026 for the release candidate described in [RELEASE-NOTES-RC1.md](RELEASE-NOTES-RC1.md). It
replaces nothing: [`docs/PRODUCTION-READINESS.md`](../PRODUCTION-READINESS.md) still holds the detailed
production checklist, and this report points to it.

## Verdict

**Ready for a real gym pilot? Not yet.** The software is ready for a supervised pilot at one branch. The pilot
cannot start until Aman finishes the items in "Before a pilot" below: a server, a domain, off-site backups with one
restore drill, alert accounts, named people on call, and a privacy notice and terms reviewed by counsel. The S12
branches must also pass CI once they are pushed. In the pilot, members pay at the desk; nothing is charged online.

**Ready for paying customers? No.** Selling to gyms also needs a live payment provider, prices and plans for the
product, a contract and data-processing agreement with each gym, SMS and WhatsApp accounts with the required
registrations, an outside security test, and the open decisions below.

### Before a pilot (the short list)

| # | Item | Where it is described |
|---|---|---|
| 1 | Push the S12 branches and get CI green (S12 work has not run in CI) | this report, "Not tested" |
| 2 | Provision the server and domain | [`docs/PILOT-HOSTING.md`](../PILOT-HOSTING.md) steps 1 to 12 |
| 3 | Off-site backup bucket, then one restore drill | [runbooks/migrations-and-restore.md](runbooks/migrations-and-restore.md) |
| 4 | Alert accounts (uptime, backup check, error reports) | [`docs/OPERATIONS-ALERTS.md`](../OPERATIONS-ALERTS.md) |
| 5 | Name the people in the operating pack (every role is "Unassigned") | [`docs/PILOT-OPERATING-PACK.md`](../PILOT-OPERATING-PACK.md) |
| 6 | Counsel reviews the privacy notice and terms; the owner publishes the notice | "Legal" below |
| 7 | The owner sets privacy request deadlines and retention periods (K-140) | "Legal" below |
| 8 | Confirm or replace the website's unconfirmed facts (K-154), or keep the site off | "Decisions" below |
| 9 | Generate and store the production secrets, with a copy of the encryption key off the server | [runbooks/secrets-and-keys.md](runbooks/secrets-and-keys.md) |

## Done and tested

| Area | How it is tested | Where it last ran |
|---|---|---|
| Domain rules, API, tenant isolation, permissions | Unit and API integration tests (`pnpm test`, Vitest; about 410 test files) | CI `verify` on `main` at 7c8e3ad (S11, PR #47): passed |
| Console, member app, website components | Component tests (Testing Library) | CI `verify` on `main` at 7c8e3ad: passed |
| End-to-end flows | Playwright specs (`e2e/specs`) at phone, tablet and desktop widths, with an axe scan of every page they open | CI `e2e` on PR #48 (S12): 133 of 133 passed |
| Performance and accessibility floors | Lighthouse against `scripts/lighthouse-floors.json`, member pages signed in since S12 (K-160) | CI `lighthouse` on PR #48 (S12), twice: passed. Member performance 81 to 99, accessibility 95 to 100; console accessibility 100 |
| Dependencies | Audit gate with two accepted advisories until 31 Mar 2027 (K-131) | CI `dependency-audit` on `main` at 7c8e3ad: passed |
| Docker image and pilot stack | Image build, plus the stack started, backed up and restored on a CI runner | CI `image` and "Pilot stack" on `main` at 7c8e3ad: passed |
| Accessibility and usability audit | axe, keyboard, reflow, contrast and Lighthouse (`e2e/audit`), 9 Dec 2026 | Console: 21 of 24 findings fixed. Member app: 15 of 17 fixed ([`docs/ux-audit/UX-AUDIT.md`](../ux-audit/UX-AUDIT.md)) |
| Security | OWASP ASVS 4.0.3 Level 2 self-assessment: 98 rows, 80 pass, 13 partial, 1 fail (K-135), 4 not applicable | [`docs/security/ASVS-L2-S11.md`](../security/ASVS-L2-S11.md) |

## Not tested

| What | Why it matters |
|---|---|
| The full S12 audit harness (reflow at 320 px and 200 %, text spacing, 44 px targets, forced colours, keyboard scenarios) | CI runs only its Lighthouse spec. The S12 findings marked fixed are confirmed by component tests, the 133 browser specs with axe, and Lighthouse, not by a fresh audit run (K-156) |
| A hosted server: deploy, rollback, restore, alerts, TLS, real phones on mobile data | Nothing has been provisioned. Every runbook is "not yet rehearsed" ([runbooks/README.md](runbooks/README.md)) |
| Real providers: Razorpay, SMS, WhatsApp, email, push, door devices, other gym software | All are mocks or log-only drivers |
| An outside security test | Only the self-assessment above |
| Load beyond one gym on one small server | Budgets come from a shared CI container (K-134) |
| Hindi with a native speaker | Every Hindi string is a draft (K-71); the console reads Hindi on most, not all, screens (K-150) |
| Member accessibility at the audit target | Member Book and Workout score 97 for accessibility and 83 for performance against targets of 100 and 90 (MEM-016) |

## Needs Aman

### Accounts

| Item | Notes |
|---|---|
| Hosting (server, region) | Proposed in [`docs/PILOT-HOSTING.md`](../PILOT-HOSTING.md); not provisioned. Stay on SQLite on one server (Aman's decision, 8 Dec 2026) |
| Domain and DNS | Needed for TLS, email links and the website |
| Off-site backup storage | For nightly copies; see PILOT-HOSTING §9 |
| Email provider | Sign-in codes, receipts, privacy downloads. Default driver only logs |
| SMS provider, DLT registration, sender IDs, templates | PRD §13.4. The DLT fields in settings are empty |
| WhatsApp Business provider | PRD §13.4 |
| Push notification keys | Member reminders |
| Razorpay account (test, then live), UPI autopay | PRD §13.3. Autopay is a mock (K-16) |
| Error reporting and uptime accounts (Sentry or ntfy, UptimeRobot, healthchecks.io) | [`docs/OPERATIONS-ALERTS.md`](../OPERATIONS-ALERTS.md) |
| Door device vendor and gym software vendor | PRD §13.6; mocks today (K-53, K-100) |

### Keys and secrets

| Item | Notes |
|---|---|
| Session, pass and encryption secrets for production | Listed in [runbooks/secrets-and-keys.md](runbooks/secrets-and-keys.md). Generate on the server; never commit |
| Where the encryption key is kept off the server | `SHARK_MFA_ENCRYPTION_KEY` also encrypts health notes. Lose it and they cannot be read |
| Whether to build a key re-encryption tool | Today the key cannot be changed without losing two-step secrets, webhook secrets and health notes |
| Metrics token, if a scraper is used | Needed for alert A5 |

### Legal (with counsel)

| Item | Notes |
|---|---|
| Privacy notice text | Only a SAMPLE draft exists in the seed. Publishing is the owner's step |
| Website privacy and terms pages | Both carry a "draft, requires counsel review" banner. The terms state plan facts nobody has confirmed |
| Request deadlines for each kind of privacy request | All unset (K-140) |
| Retention period for each kind of data | All unset (K-140); the retention job does nothing until set |
| The 1,095-day erasure window (K-142) and the 15-minute download link (K-147) | Engineering defaults, not legal periods |
| DPDP Act duties: breach notice deadlines, Board contact, notice wording, how long to keep evidence | [`docs/privacy/BREACH-RUNBOOK.md`](../privacy/BREACH-RUNBOOK.md), "To confirm with counsel" |
| Guardian consent wording and the minors policy | PRD §13.8 |
| Contract and data-processing agreement with each gym | PRD §13.8 |
| GST registration, invoice series, merchant of record | PRD §13.3 |
| Whether marketing and service messages must be split (K-149) | Every automation is sent as marketing today |

### Business numbers left empty or off on purpose (PRD §13)

The product does not invent these. Each stays empty or off until the owner sets it.

| Area | Setting | Today |
|---|---|---|
| Product | Price of each module, bundles, trial length | Not set (PRD §13.2) |
| Classes | Booking window by plan, waitlist by plan tier, late-cancel fees, no-show rule | Off / empty |
| Plans | Most upcoming bookings a member may hold | Empty |
| Personal training | Late-cancel window, minimum notice | Empty |
| Guests | Guest passes a month; waiver; ID check | 0; off; off |
| Staff clock | Late after how many minutes; clock-in by location | Empty; cannot be turned on (K-52) |
| Offline desk | Admit on a cached pass; oldest capture accepted | Off; empty |
| Kiosk | Member self-search; show the refusal reason | Off; off |
| Transfers and plan changes | Branch transfer, person transfer, upgrade and downgrade rules | Off, all amounts 0 |
| Access | Visits at other branches; visits a week | Home branch only; empty |
| Family plans | Family plans; members per family | Off; 1 |
| Branch settlement | Settlement between branches | Off, 0 |
| Autopay | Autopay; days before | Off; 0 |
| Referrals | Referral programme; reward kind, amount and validity | Off; empty (approval required) |
| Sales | Lead follow-up time by stage | Empty (falls back to 72 hours) |
| Messages | Require DLT for SMS; SMS allowance a month | Off; empty, so no check |
| Accounting | Ledger names for export | Empty |
| Gym software sync | Schedule | Off |
| Franchise | Royalty rate, fee, minimum, GST on royalty | No rule set |
| Privacy | Request deadlines; retention periods | Empty (K-140) |
| Public API | Whether a gym uses it | Off until a key is made |

Engineering defaults that work today but nobody has confirmed: payment reminder steps (0, 3, 7 and 14 days), the
72-hour lead follow-up, broadcast approval above 200 people, message cost estimates (email 10 paise, SMS 25,
WhatsApp 80), waitlist offer 30 minutes and cut-off 60 minutes, progress photos deleted 30 days after consent is
withdrawn, public API rate limits (K-92), backups kept 14 days on the server and 30 off-site, and the performance
budgets and Lighthouse floors (K-134). The SAMPLE gym's own policy values in the seed (such as grace days) are
sample data, not advice.

### Decisions

| Item | Notes |
|---|---|
| K-127: how royalty is split when a rule changes mid-month | Engineering choices today: by days, with stated rounding |
| K-121: whether a closed royalty month should be locked | Statements are recomputed on every read |
| ADM-018 / K-155: console navigation on a phone | Bottom navigation or the current scrolling strip |
| MEM-016: member Book and Workout below the audit target | Accept for the pilot, or fund more work |
| K-154: website facts (founding story, trial terms, coaches, plan "includes", parking, FAQ) | Confirm each, or remove it |
| Hindi: native speaker review | K-71; who reviews and when |
| K-137: member sessions with no absolute end | ASVS asks for periodic sign-in |
| K-135 and K-136: breached-password check; per-account sign-in limit | Security decisions |
| K-143: who may read members' weekly check-ins | Health data visible to managers |
| K-149: service versus marketing messages | Also a legal question |
| K-11: plan branch rules at the door | Door access uses home branch plus added branches only |
| K-14: family plan renewal | Dependents must be re-added |
| K-131: upgrade Drizzle before 31 Mar 2027 | The accepted advisories expire then |
| Native apps, iOS, white-label brand | PRD §13.7 |

### Hosting and operations

| Item | Notes |
|---|---|
| Provision the server and run PILOT-HOSTING steps 1 to 12 | Not started |
| Name the owner, reception lead, technical custodian, member tester and fiscal adviser | [`docs/PILOT-OPERATING-PACK.md`](../PILOT-OPERATING-PACK.md) |
| Rehearse every runbook once on the hosted copy | [runbooks/README.md](runbooks/README.md) |
| Data residency | PRD §13.5 |
| Budget for hosting and providers | PRD §13.5 |

## Risk: the GitHub repository is public

The repository is public by the owner's choice. This report does not change that. What it means:

- The PRDs are readable by anyone, including product pricing plans and the roadmap.
- The deploy scripts and security design are readable by anyone. That is fine only while no secret is committed.
- Any secret committed by mistake is public at once and must be rotated, not just deleted
  ([runbooks/secrets-and-keys.md](runbooks/secrets-and-keys.md)). CI scans for secrets on every push, which
  catches common patterns only.
- The SAMPLE demo passwords in the seed are public. Never seed a hosted server; `deploy/pilot` does not.

## Notes on other documents

- `CLAUDE.md` still lists the `/v1/auth/tenants` endpoint as an open issue; it was fixed in S03 (K-02). Not
  changed here because this release only touches docs under `docs/`.
- `.env.example` describes `SHARK_MFA_ENCRYPTION_KEY` without health notes. Not changed here (configuration).
