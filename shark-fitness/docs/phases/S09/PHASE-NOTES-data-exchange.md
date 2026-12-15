# Phase S09 (part B): Data exchange

Branch `feat/s09-data-exchange`, 15 Dec 2026 (IST). Builder B of S09. Builder A's API keys, the public API and
Settings → Integrations are on their own branch and own migration 0036. At merge the placeholder 0036 this branch carried was dropped and migration
0037's snapshot was regenerated on top of the real 0036. This file covers CSV import and export,
sync with other gym software and its conflict queue, the accounting export, and staff/branch calendar feeds
(migration 0037).

Every business number here belongs to the gym owner (PRD-v3 §13). Nothing new invents one:
- Ledger names for the accounting export start `null`; a cell whose ledger is unset is left blank and the answer lists
  the missing ledgers. The console never fills one in.
- A sync connection's hourly schedule starts **off**; it runs on demand until the owner turns the schedule on, which
  asks for a fresh sign-in.
- Plan names in an import or a sync map only to the gym's own products (by an explicit map, or one exact name match).
- The seed adds SAMPLE rows only: one saved mapping, one committed import, one mock connection (schedule off), its
  first run and one open conflict.

## Pieces

| Piece | Where |
|---|---|
| One formula-safe CSV writer and a bounded reader, shared by every export and import (reports, member bulk export, roster import, S09) | `packages/domain/src/csv.ts` (+ test) |
| Sync rules (`planSync`, `resolveConflictFields`) | `packages/domain/src/data-exchange.ts` (+ test) |
| Contracts | `packages/contracts/src/schemas/data-exchange.ts` (imported as `@shark/contracts/data-exchange`) |
| CSV import (preview, commit, saved mappings, runs) | `apps/api/src/services/data-exchange/import.ts`, `records.ts` |
| CSV export | `services/data-exchange/export.ts` |
| Sync: adapter interface, registry, in-memory mock, service, hourly job | `services/sync/adapter.ts`, `registry.ts`, `mock.ts`, `service.ts`; `jobs/scheduler.ts` `sync-gym-software` |
| Accounting export and ledger settings | `services/accounting-export.ts` |
| Staff and branch calendar feeds | `services/schedule-feeds.ts`; answered by `services/calendar-feed.ts` at `/v1/calendar/:token.ics` |
| Routes | `routes/admin/data.ts` at `/v1/admin/data` (`integrations` licence); `routes/admin/schedule-feeds.ts` at `/v1/admin/schedule/feeds` |
| Console | `screens/Data.tsx` at `/data` with `screens/exchange/{DataImport,DataExport,SyncConflicts,AccountingExport}.tsx`; `screens/exchange/CalendarLinks.tsx` on Your account. Copy in `i18n/en-data.ts`; `hi-data.ts` is a **draft** (K-104) |

### Migration 0037 (`0037_s09_data_exchange.sql`)

- New tables: `data_import_mappings`, `data_import_runs`, `sync_connections`, `sync_records` (the agreed values per
  linked record), `sync_conflicts`, `sync_runs`, `schedule_feeds` (token hash only).
- `external_source` + `external_id` on `members`, `memberships` and `check_ins`, unique per gym and source.
- Tenant guards for every new table and reference; `TENANT_REFERENCES` and `SEED_WIPE_TABLES` updated.

## Permissions and who holds them

| Permission | Roles (default) | Step-up |
|---|---|---|
| `data.import` | owner | commit (`data.import`) |
| `data.export` | owner | every export (`data.export`) |
| `data.sync` | owner | adding a connection (`sync.connect`), turning the schedule on (`sync.schedule`) |
| `accounting.export` | owner, accountant | every export (`accounting.export`) |
| ledger names | `settings.manage` (owner) | no |
| calendar links | own schedule: `schedule.view`; branch timetable: `schedule.manage` | no |

The rail shows Data to anyone with one of the four data permissions; each tab shows only with its own permission,
and every route checks the same permission and the `integrations` licence on the server.

## Endpoints

| Route | Notes |
|---|---|
| `POST /v1/admin/data/imports/preview` | Dry run. 20 a minute per person. Returns per-row results (`create`, `update`, `unchanged`, `rejected`, `skipped` with reasons), a summary and a preview token bound to the exact body |
| `POST /v1/admin/data/imports/commit` | The same body + `previewToken` + `confirmed: true`, an `Idempotency-Key`; 10 a minute. A changed file or a forged token is refused |
| `GET /v1/admin/data/imports`, `/imports/:importId` | Runs, newest first |
| `GET/POST /v1/admin/data/mappings`, `DELETE /mappings/:mappingId` | Saved column mappings |
| `POST /v1/admin/data/exports` | Members, memberships or visits (one branch or every branch in scope; visits by date range); 10 a minute; `Cache-Control: no-store` |
| `GET/POST /v1/admin/data/sync/connections`, `PATCH /sync/connections/:connectionId`, `GET …/runs`, `POST …/run` | Connections, runs on demand |
| `GET /v1/admin/data/sync/conflicts?state=open\|resolved\|dismissed`, `POST /sync/conflicts/:conflictId/resolve` (`keep_ours`, `take_theirs`, `merge` with `choices`), `POST …/dismiss` | The conflict queue |
| `GET/PUT /v1/admin/data/accounting/settings`, `POST /v1/admin/data/accounting/export` | Ledger names; the register (`tally` or `generic`), at most 366 days; 10 a minute |
| `GET /v1/admin/schedule/feeds`, `POST /mine/reset`, `DELETE /mine`, `POST /branches/:branchId/reset`, `DELETE /branches/:branchId` | Calendar links; the address is returned once, by the reset that makes it |

## Decisions

- **Import limits** (`DATA_IMPORT_LIMITS`): 750 KB of UTF-8 CSV, 5,000 data rows, 40 columns, 1,000 characters a cell;
  a NUL byte, an unfinished quote or bad quoting refuses the whole file before any row is judged (K-101).
- **Mass assignment:** a mapping may only name fields in `DATA_FIELDS`; every body is a strict schema (also checked by
  the body-schema audit). An import never sets a contact on an existing member, a role, a tenant or a status it does not
  list (`IMPORTABLE_MEMBERSHIP_STATES`).
- **Idempotent re-import:** records upsert by (source, external id). Importing the same file again is all
  `unchanged`; an export imported back under the native source `shark` matches our own ids, changes nothing and never
  creates.
- **CSV injection:** every export cell that opens like a formula (`=`, `+`, `-`, `@`, tab, CR, LF, leading
  whitespace, full-width and Unicode-minus look-alikes, phone-shaped values included) gets a leading apostrophe; the
  import takes it off again (`restoreCsvField`). A plain number stays a number.
- **Sync directions and conflicts:** members are two-way for profile fields (first and last name, birth date,
  address, join date); contacts are never synced after creation; memberships and visits only come in; nothing is
  created in or deleted because of the other software. Per field against the last agreed value: changed on one side
  moves; changed on both sides differently is a conflict; a first link with any difference is a conflict. A record
  with a conflict is held whole until someone keeps ours, takes theirs, merges field by field (every field must be
  chosen) or dismisses it (nothing written; their values become the agreed point). What the other software sends is
  validated before use; a bad payload fails the run and changes nothing.
- **Accounting:** each invoice uses its tax invoice's own figures (`taxInvoiceRecord`), credit notes are split as their
  invoice was, voided invoices are left out and counted; every Tally voucher balances.
- **Calendar feeds:** a random token in the address, only its SHA-256 stored; reset revokes the old address in the
  same transaction; an unknown, revoked or ex-staff token is 404. No member is named in either feed, and the branch
  timetable names no trainer either.

## Verification

- API: `s09-data-exchange.integration.test.ts` (29 tests: import, export, sync, accounting, calendar feeds, with the
  adversarial cases above, wrong gym and wrong branch, rate limits, step-up and roles), `sync-adapter-contract.test.ts`,
  the authorization matrix (ids for `mappingId`, `importId`, `connectionId`, `conflictId`), the body-schema audit and
  the S03 licence sweep, which covers `/v1/admin/data` through the route table.
- Console: `screens/__tests__/Data.test.tsx` (26 tests) and `CalendarLinks.test.tsx` (6), plus two Account tests.
- E2E: `e2e/specs/data-import.spec.ts` (@admin): dry run, commit, the same file again changes nothing.
  **Typechecked and linted only; not run in a browser here** (K-105).
- `scripts/verify-ci.sh` result: see the end of this file.
- Route coverage: 592 of 594 routes reached with a success; every S09 route is among them.

## Not done or not tested

- No real sync vendor; only the mock adapter (K-100).
- Tally layout not loaded into a real Tally (K-102).
- The Hindi strings are a draft (K-104).
- Tab and CR formula prefixes are tested at the CSV writer (`csv.test.ts`); the API-level export test feeds `=`, `+`,
  `-`, `@` and full-width look-alikes, because the import trims leading whitespace from names.

## verify-ci (15 Dec 2026, at 8e6abf7)

`SHARK_TEST_DIR=/tmp/s09b bash scripts/verify-ci.sh`: all 16 steps passed (install, whitespace, secrets,
commit-subjects, fresh-db, migration-drift, backup-restore, deployment, lint, typecheck, test, route-coverage,
screens, i18n, build, website-budgets). The browser smoke test and Playwright were not run (no browsers on this
machine); CI runs them.
