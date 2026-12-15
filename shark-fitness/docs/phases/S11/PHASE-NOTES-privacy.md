# Phase S11 (part B): Personal data (DPDP)

Branch `feat/s11-privacy` (from `main` 4881af3), 15 Dec 2026 (IST). Builder B of S11. Builder A (security hardening,
`application/problem+json` errors, performance budgets) was on its own branch and had reserved migration 0040.
This branch carried a no-op placeholder `0040_s11_reserved_for_security.sql` so its own migration was 0041. At the
merge into the security branch the security half turned out to need no migration, so the placeholder was dropped and
this migration became `0040_s11_privacy.sql`: drizzle-kit regenerated it on top of 0039 (its DDL matched the
hand-written tables and indexes statement for statement), and the hand-written file, triggers and tenant guards last,
was kept under the generated name with the regenerated snapshot.

Built for India's Digital Personal Data Protection Act 2023 (DPDP Act) and the DPDP Rules. **This branch builds
mechanisms; it does not make a gym compliant and nothing in the product says it does.** Every period, deadline and
piece of legal wording is the gym owner's setting or text, unset until they choose, and marked **to confirm with
counsel** where it matters.

## What is taken from the Act, and what is not

| From the Act (not a setting) | Left to the owner and their counsel (unset by default) |
|---|---|
| A child is under 18 (s. 2(f)) | How many days each kind of request may take (`slaDays`, per kind): **null, no timer** (K-140) |
| A child's data needs a parent's or guardian's verifiable consent (s. 9(1)) | How long each category of data is kept after it is no longer needed (`retentionDays`, per category): **null, keep** (K-140) |
| No tracking, behavioural monitoring or targeted advertising of children (s. 9(3)) | The privacy notice's text, in English and Hindi: the seed's notice is a SAMPLE draft, never published (K-144) |
| The rights to a summary, correction, erasure, grievance and nomination (ss. 11-14) | Whether a desk check is "verifiable" guardian consent (K-146); breach deadlines and recipients (K-145) |

Engineering defaults that are not legal periods: a download link lasts 15 minutes unless the owner sets 1 to 60
(K-147). The pre-S11 erasure window (`dataProcessing.retentionDays`, 1,095 days) is untouched and still not
confirmed (K-142).

## Pieces

| Piece | Where |
|---|---|
| Rules: request kinds and states, due date and overdue (`requestDueAt`, `requestOverdue`; null days → no due date), retention categories, `isChild` (date of birth decides; with none, the staff flag), the child consent verdict, guardian and identity-check methods, incident states (forward only), health tables | `packages/domain/src/privacy.ts` (+ `__tests__/privacy.test.ts`) |
| Permissions | `member.health.view` (owner; trainer, limited to their assigned and PT clients), `privacy.incident.manage` (owner only) in `packages/domain/src/permissions.ts` |
| Contracts | `packages/contracts/src/schemas/privacy.ts` (`@shark/contracts/privacy`) |
| Tables | `apps/api/src/db/schema/privacy.ts`: `privacy_notices`, `notice_acceptances`, `consent_events` (append-only), `privacy_settings`, `retention_runs`, `privacy_incidents`, `guardian_consents`, `health_notes` (ciphertext only), `privacy_download_grants` (hashed one-time tokens). Columns added: `consents.channel`, `consents.notice_version`, `privacy_requests` nominee and identity-check fields, `members.minor_flag` |
| Migration | `infrastructure/migrations/0040_s11_privacy.sql` (0041 before the merge): tables, then append-only and immutability triggers, then the new tables' tenant guards **last** (SQLite runs the newest trigger first). `tenant-guards` count updated with a comment; `SEED_WIPE_TABLES` lists all nine |
| Notice, consent ledger, guardians, requests, identity checks, access summary, downloads | `apps/api/src/services/privacy-rights.ts` |
| Retention job (preview and apply, one function) | `apps/api/src/services/privacy-retention.ts`; daily job `apply-privacy-retention` in `jobs/scheduler.ts` |
| Breach record | `apps/api/src/services/privacy-incidents.ts`; procedure in `docs/privacy/BREACH-RUNBOOK.md` |
| Health notes | `apps/api/src/services/health-notes.ts` (AES-256-GCM via `lib/field-encryption.ts`, purpose `health-note`, bound to the note id) |
| Member privacy centre view | `apps/api/src/services/privacy-centre.ts` |
| Routes | `routes/admin/privacy.ts` (`/v1/admin/privacy`, core, no licence module), `routes/me-privacy.ts` (`/v1/me/privacy`, core) |
| Console | Settings → Privacy: the request queue gains kinds, an "answer by" column, an overdue filter, identity checks, the access summary and answers (`screens/settings/Privacy.tsx`), then owner settings, notices, retention preview and runs, and breaches (`PrivacyCompliance.tsx`). A member's page gains Privacy: guardian consent, the under-18 flag and health notes (`screens/members/MemberPrivacyPanel.tsx`). Copy in `i18n/en-privacy.ts`; `hi-privacy.ts` is a partial draft (K-144) |
| Member app | Profile → Privacy (`screens/Privacy.tsx`, `PrivacyRights.tsx`): the notice to accept, guardian status for a child, requests with their status and the gym's answer, ask the gym (summary, complaint, nominee), one-time download, health notes, devices. English and a complete Hindi draft in `en-community.ts` / `hi-community.ts` |
| Playwright | `e2e/specs/member-privacy-rights.spec.ts` (@member; not run here, K-148) |

## How each part works

**Notice.** The owner writes a draft (English, optional Hindi), edits it and publishes it; publishing retires the
previous version. A member is asked to accept the published version once, and again when a new one is published.
Every acceptance is a row, and every consent change records an event with the notice version, purpose, channel and
time; withdrawal is an event too. Nothing is shown to members until the owner publishes.

**Requests.** Kinds `access`, `export`, `correction`, `deletion` (the existing pseudonymising erasure),
`grievance` and `nomination`; one open request of each kind per person. The due date is the submission time plus the
owner's days for that kind, or none. Overdue is a filter and a column in the queue, never a guess. A request staff
raised releases nothing until they record how they checked who asked; one the member raised in the signed-in app
counts as checked. Every step is audited, and the member is told in the app when their request moves. The access
summary and the export are delivered in the app as a one-time download: a random token, stored only as a SHA-256
hash, spent atomically, expiring, refused (and audited) when forged; asking for the link needs a sign-in in the
last 15 minutes, and a support session is never served.

**Children.** A member is a child if their date of birth says so, or, with none on file, if staff tick "under 18".
For a child: marketing on every channel and public leaderboards are refused outright, even with a guardian;
necessary purposes (terms, privacy notice, operational notices) are allowed; every other optional purpose
(photos, phone health data, push, coaching notices) needs a guardian's consent on record first. Promotional
messages are suppressed at send time for a child whatever the consent rows say (exclusion `minor` in broadcasts and
campaigns). Automations are sent as marketing, so their planner refuses a child up front with the same code, and
the run log says so; this also withholds automated class, renewal and payment reminders from children (K-149).
Recording a guardian is staff's (`member.edit`), with how they were checked; withdrawing it withdraws the
child's optional consents.

**Health data.** Measurements, assessments, daily metrics, weekly check-ins, progress photos and health notes are
treated as sensitive. Health notes are free text, so they are field-encrypted; only the member, the owner and the
member's own trainer can read them, and each staff read writes an audit row (`health.read`). A trainer's client page
shows measurements only on the same rule, and logs the read. Health notes are in the member's own export and never
in a staff export or analytics. Coaching's weekly check-ins were not moved (K-143).

**Retention.** Five categories (former member identity, former member health, former member photos, leads who
never joined, built privacy packages), each counted from an event that happened. The same function previews (counts
only) and applies; a person under a legal hold or with an open request is skipped and counted. The owner previews in
the console; the daily job applies, and every run is recorded and audited. With every period unset it does nothing.

**Breaches.** An owner-only record (found, contained, Board told, people told, closed, a dated log), forward-only
states, every change audited. No timer (K-145).

## Tests

- API: `s11-privacy-rights.integration.test.ts` (settings, timers and overdue, identity checks, downloads incl.
  another member, another gym, a forged token, expiry and step-up, notices, children, health notes, incidents,
  retention with a fixed clock), plus updates to `privacy-workflow`, `privacy-truthfulness`,
  `s08-privacy-preferences`, `authorization-matrix` (bodies and `idFor()` for the new params),
  `security-route-enumeration`, `step-up` and `tenant-guards`. `route-coverage.json` regenerated.
- Domain: `packages/domain/src/__tests__/privacy.test.ts`.
- Console: `PrivacyCompliance.test.tsx`, `MemberPrivacyPanel.test.tsx`, `Privacy.test.tsx` (fixtures for the new
  endpoints).
- Member app: `PrivacyRights.test.tsx`, `PrivacyCentre.test.tsx`.

## `apps/api/drizzle.config.ts`

The schema list gained `./src/db/schema/privacy.ts`. It is needed: without it drizzle-kit does not see the nine
new tables, so the snapshot and the drift check would disagree with migration 0040. It changes nothing else.

## To confirm with counsel

Every request deadline and how it counts; every retention period and its starting event; the notice text in both
languages; whether a desk check is verifiable guardian consent; whether any health category is special under another
law; breach deadlines, the Board's contact and notice wording; how long incident records, audit rows and consent
events must be kept; the pre-S11 1,095-day erasure window.
