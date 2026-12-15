# Phase S10: Owner analytics (roll-up, drill-down, CSV, phone summary)

Branch `feat/s10-analytics` (from `main` fa510f0). 15 Dec 2026 (IST). Builder A of S10. Builder B's franchise,
royalty, settlement and XLSX work is on its own branch and described in `PHASE-NOTES-franchise.md` there.

Migration `0038_s10_analytics` adds indexes only (no table, so the tenant guard count does not change). Regions were
already there from S03 (`branches.region_id`), so the roll-up needed no new table. No business number is added
(PRD-v3 §13): there is no "inactive for N days", no target and no benchmark anywhere in the reports. Where a
threshold would usually be invented, a definition uses an event that really happened instead.

## Pieces

| Piece | Where |
|---|---|
| Rules | `packages/domain/src/analytics.ts`: coverage of a day (`coversDay`), the kind of sale (`joinKindOf`: new, renewed, won back), churn (`churnedAfter`), months and cohort curves (`cohortCurve`), the weekday-hour heatmap and its busiest slot. Tested in `packages/domain/src/__tests__/analytics.test.ts` |
| Report table model | `packages/domain/src/report-table.ts`: every export is first a `ReportTable` (typed columns, rows of final cells); `reportTableToCsv` writes it through the one safe CSV writer (formula-like text is neutralised). One model for analytics and part B's royalty, settlement and legacy downloads since the merge; the shape is below |
| Reads | `apps/api/src/services/analytics.ts`, mounted at `/v1/admin/reports/analytics` (`routes/admin/analytics.ts`): `scopes`, `overview`, `revenue`, `members`, `members/list`, `cohorts`, `peak-hours`, `utilisation`, `leads`, `staff`, `dues`, `store`. Each takes `from`, `to` and an optional `regionId` (or `none`) or `branchId`; query strings are strict |
| Export | `POST /v1/admin/reports/analytics/export` (`services/analytics-export.ts`): one CSV per report kind, needs `report.export`, `report.financial` for the money-only kinds, and a fresh sign-in; audited; the reports' export rate limit |
| Excel (after the merge) | `POST /v1/admin/reports/download` with `{ format: 'xlsx' \| 'csv', kind: 'analytics', report, from, to, regionId?, branchId? }` (`analyticsDownload` in `services/analytics-export.ts`, through part B's download route and XLSX writer): the same checks as the CSV export (`report.view`, `report.export`, `report.financial` for revenue and dues, fresh sign-in), audited the same way with the format, the same row cap. The CSV from it is byte-identical to the export's `csv`; the workbook has the table and an "About" sheet with the notes. Console: an "Export … Excel" button beside each CSV export. Tested in `s10-analytics-http` and `Analytics.test.tsx` |
| Console | Analytics (`screens/Analytics.tsx`, `screens/analytics/Views.tsx`, `shared.tsx`): tabs per report, a scope picker and breadcrumb (gym, region, branch), period presets, a drill from any figure to the members behind it, charts with a table of the same figures, export. English and a Hindi draft (`i18n/en-analytics.ts`, `hi-analytics.ts`) |
| Phone summary | `/analytics/today` (`screens/AnalyticsMobile.tsx`): today and the month so far, one line per region or branch that opens the full screen there |
| SAMPLE scale | `apps/api/scripts/sample-scale.ts` (`pnpm -F @shark/api sample:scale generate` then `time`): fills the SAMPLE gym to 50 000 members on a scratch database and times every read. Results in `docs/PERFORMANCE-BASELINE.md` |

## Decisions

**Scope of a total when the reader sees only part of it.** A read names the gym, a region or a branch, and the
figures always cover only the branches the caller may see. A gym or region that holds other branches is marked
`partial`, and its total is the total of the caller's branches in it: a branch manager reading "Bengaluru" sees their
own branch's figures under that name, never a sum that includes a branch they cannot open, and never the other
branches' names or how many there are. The screen and the CSV say "your branches only". A region with none of the
caller's branches is refused (403); another gym's region or branch is not found (404). A region that holds every
branch in scope is not counted twice (unique visitors are read once for it).

**Each branch's own days.** A period is two calendar dates, and a branch in Dubai and one in Bengaluru each contribute
their own local days, so reads run once per time zone. Hours and weekdays on the heatmap are each branch's local
time: rows are grouped by quarter hour in SQL and placed on local days in code. The zone offset is cached per UTC
day when the day holds no clock change, and resolved quarter hour by quarter hour on a day that does (tested across
London, New York, Kathmandu and Lord Howe changes).

**Churn, with no invented threshold.** A member churned in the period when a term of theirs ended in it (moved to
expired or cancelled) and, by the period's last day, no other sold term of theirs covered any day after that end.
A renewal bought before the old term ran out, or a new term inside the period, means they stayed. A member who comes
back later is counted as won back in the period they return, so no "lapsed for N days" number is needed. New,
renewed and won back are terms sold in the period by the member's home branch: renewed continues an earlier term,
new is the member's first sold term, won back is a later term that does not continue one. One member churns once in
a period (their latest ending).

**Other definitions.** Billed: invoices raised in the period, not voided; CGST and SGST split as the tax invoice prints
it (the odd paisa to SGST), IGST when the frozen tax document says inter-state. Collected: payments that succeeded
in the period less refunds made in it. Visits: granted check-ins, guests included; unique members excludes guests.
Class utilisation: seats booked over capacity of sessions not cancelled. PT utilisation: PT bookings over the slots
trainers' availability offered. Lead funnel: leads created in the period followed to where they are now. Staff:
credited only with what the data records; what it does not record is listed on screen and in the CSV (K-111). Money
is integer minor units in the gym's currency; invoices in another currency are left out and counted. Without
`report.financial` every money figure is null (shown as Hidden, an empty CSV cell), never 0, and the revenue and
dues reports refuse outright.

**Phone summary as a console route, not a second app.** The console already signs people in, holds their role and
branch reach, works at 360 px and is installable; a phone needed a page laid out for it and nothing else. One column,
no tables, no sideways scroll; each figure is a label above a number. It reads the same overview endpoint as the full
screen, so the two never disagree.

**Performance at 50 000 members.** The first timing on the SAMPLE scale found reads of 20 to 65 seconds while the
existing query-plan test passed. The tenant scope adds `tenant_id = ?` to every statement, and SQLite has no table
statistics here (the app never runs ANALYZE), so it takes that single equality as selective and prefers any index
that leads with `tenant_id` over a better one that does not: "look up these 500 members' terms" read every term the
gym ever sold, 50 times. Migration 0038 now leads every analytics index with `tenant_id` (three of the earlier 0038
indexes were redefined, which is safe because 0038 has not been merged), adds covering indexes for terms by member
and visits by branch and time, and partial indexes for unpaid invoices and desk overrides. Three child-table joins
(invoice lines, class bookings, store order lines) reach their rows through the period's parent ids, so SQLite uses
`(tenant_id, parent_id)` instead of reading every line; the period and branch filter sits in the subquery only, because
when it was repeated on the outer table a single-branch read (`branch_id in (?)` with one value) drove from the
invoices and walked the whole id list once per invoice (one branch's year did not finish in five minutes). The
query-plan test now explains every report at the whole gym and at one branch, and also fails on a "SEARCH … (tenant_id=?)"
of a growing table and on an id list nested in a range loop, with one documented whole-gym read (coverage on a day). Month-to-date reads are now well under a
second; year-to-date reads over 1.1 million visits still take seconds (K-112).

## Report table model

One model for every export since the merge with part B (`packages/domain/src/report-table.ts`). Part B's shape won
(records keyed by column, `type` with `money`), because its consumers (the XLSX writer and its byte-level tests, the
royalty, settlement and legacy-report tables) needed no change, while analytics needed one adapter (`reportRows`) and
a rename. The checks are the union of both branches':

```ts
export type ReportColumnType = 'text' | 'integer' | 'money' | 'basis_points' | 'date' | 'month';
export interface ReportColumn { key: string; label: string; type: ReportColumnType }
export type ReportCell = string | number | null;
export interface ReportTable {
  title: string;
  columns: ReportColumn[];
  rows: Array<Record<string, ReportCell>>; // a cell for every column key and nothing else
  currency?: string | null;                // ISO 4217; required when any column is money
  notes?: string[];                        // scope and definitions: the XLSX "About" sheet
}
export const REPORT_EXPORT_MAX_ROWS = 100_000;
export class ReportTableError extends Error { code: 'too_many_rows' | 'bad_cell' | 'bad_columns' }
export function checkReportTable(table: ReportTable, maxRows?: number): void;
export function reportRows(columns: ReportColumn[], cells: ReportCell[][]): ReportTable['rows'];
export function reportTableToCsv(table: ReportTable, maxRows?: number, options?: ToCsvOptions): string;
```

`key` is snake_case and is the CSV header; `label` is the English heading. Cells are final values: integers, money in
minor units, rates in basis points, `YYYY-MM-DD` dates, `YYYY-MM` months, text, or null for absent or withheld (never 0
in its place). A writer must not round, convert or re-total. `checkReportTable` refuses no columns, a key that is not
snake_case or is repeated, money columns without a currency, more rows than `REPORT_EXPORT_MAX_ROWS` (a 422 that says
to narrow the question, never a cut file), a row with a cell missing or a cell for no column, a non-integer or
non-finite number, a number in a text column or text in a number column, and a malformed date or month.
`reportRows` builds records from cells in column order (how every analytics report lists its figures) and refuses a
row of the wrong width. The analytics CSVs are byte-identical to before the merge (`analytics.test.ts`,
`s10-analytics-*` tests). The legacy revenue table now names its currency (from its own `currency` column, or the
gym's when the period has no invoices), as every table with money must.

## How it was verified

- `s10-analytics-figures.integration.test.ts`: a gym built for the purpose (two regions, a branch in no region, a
  Dubai branch) with every figure worked out by hand: revenue and GST to the paisa on each branch's own days, new,
  renewed, won back and churned, cohort curves, the heatmap on local weekdays and hours, class and PT utilisation,
  the lead funnel, staff, dues ageing, store returns and margin, the overview adding up from the same figures,
  partial-reach totals for a branch manager, refusals, and the table model's child rows adding up to the total. Nine
  new cases place quarter hours across clock changes.
- `s10-analytics-http.integration.test.ts`: every route as the owner, a branch manager, an accountant and roles
  without `report.view`; another gym; no session; the reports licence removed (`MODULE_NOT_LICENSED` on every route);
  the 400-day cap; injection in ids, sorts and unknown parameters; export permissions, fresh sign-in, formula
  neutralising and a branch manager's export with money left empty.
- `s10-analytics-query-plan.integration.test.ts`: every statement each report prepares, at the whole gym and at one
  branch, is explained; a full scan, a tenant-only search of a growing table or an id list walked per row fails.
- `authorization-matrix`, `body-schemas` (enumerated from the app's routes) and route coverage include every new route.
- Console: `screens/__tests__/Analytics.test.tsx` (30 tests): loading, empty, error with retry, offline, no-permission (by
  role and by a server refusal of one view), not-licensed, tabs by role, drill-down and breadcrumb, partial totals,
  Hidden money, the members behind a figure, every view, charts with tables, export; the phone summary's loading,
  empty, error, no-permission and not-licensed states.
- `e2e/specs/console-analytics.spec.ts`: an owner drills gym → region → branch against the real API and the seed.
- Timings at 50 000 SAMPLE members: `docs/PERFORMANCE-BASELINE.md`.

## What was not tested

- The Playwright spec was typechecked and linted here; this machine cannot install browsers, so it runs in CI only.
- No Lighthouse run of the Analytics screens.
- Timings are in-process service reads (with JSON serialisation) on a shared cloud container, not HTTP through a
  hosted instance, and not under concurrent load. The SAMPLE scale adds members, terms, invoices, payments, refunds,
  check-ins and leads; class bookings, PT appointments, store sales and credit notes stay at seed volume, so their
  reads are proven by plan (query-plan test) and not by timing at scale (K-113).
- The Hindi copy has not been reviewed by a native speaker (K-110).

## S09 browser spec

The S09 data-import Playwright spec that KNOWN-ISSUES called unrun (K-105) ran in CI on PR #45 on 15 Dec and passed
(125 of 125 browser tests, twice). K-105 is closed. Lighthouse scores are still not recorded (K-73 stays open).

## The merge with part B

Merged in `chore: merge S10 franchise and royalty into the analytics branch`:

- **Migrations.** Part B's placeholder `0038_s10_reserved_for_analytics.sql` is dropped; this branch's
  `0038_s10_analytics` (SQL, snapshot, journal) stays. `0039_s10_franchise`'s snapshot and journal entry were
  regenerated with drizzle-kit 0.30.2 on top of the real 0038. The generated DDL matched part B's hand-written 0039
  statement for statement (both tables, every column, both indexes, the `branches.ownership_type` column), so the
  hand-written file is kept under the same name, with its triggers and the tenant guards created last on purpose.
- **Report tables.** One model, described above.
- **Tenant guards.** Analytics adds indexes only; part B adds `branch_franchisees` and `royalty_rules`, so the
  tenant-owned table count is 160.
- **Unions.** i18n catalogues, `app.ts` mounts (analytics before part B's `/v1/admin/reports` router, so an analytics
  read is not counted by the reports' limits twice), `eslint.config.js`, contracts exports and `KNOWN-ISSUES.md`
  (K-110 to K-115 here, K-120 to K-127 from part B, K-105 closed, K-15 as part B updated it).
- **Route coverage** regenerated from a full API test run of the merged code: 631 of 633 routes, the two left being
  the ones `main` already leaves uncovered.
- **Excel for analytics** (follow-up commit): part B's download plumbing made it cheap, so analytics reports are also
  offered as XLSX through `POST /v1/admin/reports/download` (above). No new route.
