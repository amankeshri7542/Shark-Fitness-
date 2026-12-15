# Phase S10 (part B): Franchise, royalty and report downloads

Branch `feat/s10-franchise`, 15 Dec 2026 (IST). Builder B of S10. Builder A (regions roll-ups, the analytics
dashboard, the owner mobile dashboard, the 50k SAMPLE generator and p95, CSV export of those) is on its own branch
and owns migration 0038. This branch carries a **no-op placeholder** `0038_s10_reserved_for_analytics.sql`
(`SELECT 1;`) so its own migration can be numbered 0039; at merge, drop the placeholder and regenerate 0039's
snapshot on top of the real 0038, as was done for S09's 0036.

Every business number here belongs to the gym owner (PRD-v3 §13). Nothing invents one:
- Every branch starts **company-owned**. A franchised branch owes nothing until the owner adds a royalty rule.
- A royalty rule has no default rate, fee, minimum or GST: every part is `null`/absent until typed, and the console
  pre-fills nothing.
- A branch with no rule says **"No royalty rule set"**, and a month no rule covered says "No rule this month", never
  `0`. In both the API (`royaltyMinor: null`) and the downloads (empty cell).
- The seed makes HSR Trench (`br_hsr`) a SAMPLE franchise, with franchisee `SAMPLE Trench Fitness LLP` and **no rule**.

## Pieces

| Piece | Where |
|---|---|
| Royalty maths: categories, bases, terms checks, overlap, per-day rates, proration, a month's statement, settlement netting | `packages/domain/src/royalty.ts` (+ test) |
| Report table model and its CSV | `packages/domain/src/report-table.ts` |
| XLSX writer (server only, no library) | `packages/domain/src/xlsx.ts`, imported as `@shark/domain/xlsx` (+ test with its own ZIP reader) |
| Contracts | `packages/contracts/src/schemas/franchise.ts` (`@shark/contracts/franchise`) |
| Ownership, franchisees, rules | `apps/api/src/services/franchise.ts` |
| Royalty statements, drill-down, netted settlement, downloads | `apps/api/src/services/royalty.ts` |
| Routes | `routes/admin/franchise.ts`: `franchiseRoutes` at `/v1/admin/franchise`, `franchiseReportRoutes` at `/v1/admin/reports` (licence `reports`) |
| Console | Settings → Franchise (`screens/settings/Franchise.tsx`, `RoyaltyRules.tsx`); Reports → Royalty and Settlement (`screens/reports/Royalty.tsx`, `Settlement.tsx`); `screens/reports/DownloadButtons.tsx`. Copy in `i18n/en-franchise.ts`; `hi-franchise.ts` is a **draft** (K-120) |
| Playwright | `e2e/specs/console-franchise.spec.ts` (@admin; not run here, K-124) |

### Migration 0039 (`0039_s10_franchise.sql`)

- `branches.ownership_type` (`company_owned` | `franchise`, default `company_owned`).
- `branch_franchisees` (one row per franchised branch: legal name, optional GSTIN, contact) and `royalty_rules`.
- Triggers: a rule's terms are immutable once saved; its end date may be set once (and cleared only when the rule
  that closed it is withdrawn); rules are never deleted; no two live rules of a branch overlap
  (`ROYALTY_RULE_OVERLAP`); dates in order. Tenant guards for both tables; `TENANT_REFERENCES` and
  `SEED_WIPE_TABLES` updated; the tenant-guard count goes from 158 to 160.

## Permissions and who sees royalty

| Permission | Roles (default) | What |
|---|---|---|
| `franchise.manage` | owner | ownership, franchisee details, add / end / withdraw rules. Every write asks for a fresh sign-in (`franchise.manage`) and is audited (`branch.ownership.update`, `royalty_rule.create`, `.end`, `.withdraw`) |
| `royalty.view` | owner, accountant | every franchised branch in scope, the rules, the drill-down, and (with `report.export`) the downloads |
| `royalty.statement.own` | branch_manager | the statement of the franchised branch(es) they manage, **read-only, no download** (`ownStatementOnly: true`) |
| — | regional_manager, reception, trainer | no royalty at all |
| settlement report | `report.view` + `billing.view` | a manager sees only pairs that involve their branches |

Royalty and settlement downloads need `report.export` and the report's own permission (`royalty.view` /
`billing.view`), a fresh sign-in (`report.export`) and write a `report.export` audit row with the format, exactly as
the CSV export.

## How a month's royalty is worked out

**Bases** (per branch, by the branch's local calendar day):
- `collected`: succeeded payments on the branch's invoices, minus refunds, each **net of GST** in proportion to its
  invoice (`netOfGst`).
- `billed`: invoices issued (not voided) at their taxable value, minus credit notes' taxable value.
- **Store** (the till) counts in both bases, net of tax and discount; returns are negative. Invoices raised for a till
  order (`refType = pos_order`) are left out everywhere so a sale is never counted twice (K-123).
- Each amount is put in a revenue category (memberships, credit packs, class fees, store, other)
  (`revenueCategoryOfInvoice`). Only categories the rule names count.
- Payments with no invoice are shown on the month (`unattributedPaymentsMinor`) and **not counted** (K-122).

**Proration and rounding** (decided here; to confirm with Aman, K-127):
- A month is split into segments, one per rule in force. Percentages apply to the basis of the days each rule was
  in force.
- A flat fee and a minimum are **prorated by days in force** (`amount × days ÷ days in month`, half up).
- Each category's rate is applied to that category's basis for the segment, half away from zero; the segment's
  percentage part floors at 0 (refunds can't make a negative royalty) and nothing carries forward.
- Segment royalty = max(percentage + prorated flat fee, prorated minimum). A minimum needs a percentage basis.
- The month's royalty is the sum of its segments.
- GST is added only when the rule sets a GST rate.
- A month with days no rule covered reports those days (`uncoveredDays`); a month with none is `no_rule`.

Statements are computed live from the ledger on every read. There is no month close, so a backdated payment or
refund changes an earlier month (K-121).

## Endpoints

| Route | Notes |
|---|---|
| `GET /v1/admin/franchise/branches` | Every branch in scope: ownership, franchisee, whether a rule is in force or open |
| `PUT /v1/admin/franchise/branches/:branchId` | `{ ownershipType: 'company_owned' }` or `{ ownershipType: 'franchise', franchisee }`. GSTIN checked (format and check digit, 422 on `franchisee.gstin`). Back to company-owned is refused (409 `ROYALTY_RULE_OPEN`) while a rule is in force or scheduled; it removes the franchisee row (the audit log keeps it) |
| `GET/POST /v1/admin/franchise/branches/:branchId/royalty-rules` | List (newest first, withdrawn included) / add. Adding to a company-owned branch is 409 `NOT_FRANCHISED`. A new rule that starts after an open-ended one ends it the day before; any other overlap is 409 `ROYALTY_RULE_OVERLAP` |
| `POST /v1/admin/franchise/royalty-rules/:ruleId/end` | Sets the last day of an open-ended rule |
| `POST /v1/admin/franchise/royalty-rules/:ruleId/withdraw` | Only before it starts (409 `ROYALTY_RULE_STARTED`); reopens the rule it closed; refused while a later rule follows (409 `ROYALTY_RULE_FOLLOWED`) |
| `GET /v1/admin/reports/royalty?fromMonth&toMonth[&branchId]` | At most 24 months |
| `GET /v1/admin/reports/royalty/:branchId/:month/lines` | The documents behind a month; `basis`, `category`, `offset`, `limit ≤ 200` |
| `GET /v1/admin/reports/settlement?fromMonth&toMonth[&branchId]` | The S04 settlement ledger netted per branch pair per month; `involvesFranchise` flags a pair with a franchised branch |
| `POST /v1/admin/reports/download` | `{ format: 'csv' \| 'xlsx', kind, from/to \| fromMonth/toMonth, branchId? }` for revenue, membership, attendance, trainer, retention, royalty, settlement. Binary body, `content-disposition: attachment; filename="shark-{kind}-{from}-to-{to}.{csv\|xlsx}"`, `cache-control: no-store`, `x-report-rows`. Over 100,000 rows a sheet is 422 |

The legacy `POST /v1/admin/reports/export` (CSV in JSON) is unchanged; a CSV from `/download` is byte-identical to it
for the five existing reports (tested).

## The table model (how a report plugs into CSV and XLSX)

```ts
interface ReportColumn { key: string; label: string; type: 'text' | 'integer' | 'money' | 'basis_points' | 'date' | 'month' }
interface ReportTable { title: string; columns: ReportColumn[]; rows: Array<Record<string, string | number | null>>; currency?: string; notes?: string[] }
```

A report returns one or more `ReportTable`s. The CSV is the first table, `key` as the header, values raw (money in
paise, rates in basis points) and formula-safe through `toCsv`. The XLSX (`writeXlsx(sheets, { maxRows })`) has one
sheet per table plus an "About" sheet from `notes`, `label` as the header, money as major units with two decimals,
basis points as a percentage, dates as dates. `null` is an empty cell, never a zero. A new report only needs to build
a `ReportTable`.

**Formula injection** cannot happen in the XLSX: there are no formula cells at all (`<f>` is never written); every
text cell is an inline string, and text that a spreadsheet could read as a formula (starting `=`, `+`, `-`, `@`, tab,
CR or full-width forms) is also written with the `quotePrefix` style. Tested against a hostile member name in both
formats.

## Not done here

- No weekly royalty and no royalty invoice: the statement is a report (K-125).
- XLSX headers and sheet names are English only (K-126).
- No month locking or adjustment entries (K-121).
- The Playwright spec was typechecked and linted only (K-124).
