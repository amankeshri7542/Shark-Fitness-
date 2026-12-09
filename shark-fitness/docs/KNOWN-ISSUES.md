# Known issues

Things that are wrong or unfinished and are not fixed yet, each with where it is, how bad it is and which phase owns
it. An entry leaves this file in the commit that fixes it (with its regression test). Accessibility and UX findings
from the audit are tracked separately in `docs/ux-audit/findings.json`.

Severity: **High** blocks a paying gym; **Medium** loses or misstates data, or misleads staff; **Low** is cosmetic or
has an easy way round.

## API and data

| # | Severity | Where | What | Owner |
|---|---|---|---|---|
| K-01 | Medium | `apps/api/src/lib/idempotency.ts:18`, `idempotency_keys.key` (primary key) | Idempotency keys are unique across all tenants, not per tenant. A second tenant that sends a key another tenant used gets `409`, which both blocks its request and reveals that the key exists. Keys are client-generated UUIDs, so a collision needs deliberate probing. ENGINEERING-STANDARDS §1 asks for per-tenant keys | S02 (key becomes `(tenant_id, key)` in the Postgres schema) |
| K-02 | Medium | `apps/api/src/routes/auth.ts:114` `GET /v1/auth/tenants` | Without a session, returns the slug, display name and currency of every operational customer (rate-limited to 60/min per IP). Right for a single-gym pilot; for a multi-tenant SaaS it publishes the customer list | S03 (sign-in by gym code or subdomain only) |
| K-03 | Medium | `apps/api/src/db/schema/*` | No foreign keys. A child row pointing at another tenant's parent is prevented only by service code (the cross-tenant tests cover the routes, not the database) | S02 (composite `(tenant_id, parent_id)` foreign keys) |
| K-04 | Medium | `tenants.feature_flags`, `usage_meters.used` | Stored and editable by a platform admin, enforced nowhere: no route, job or screen reads a feature flag, and nothing increments a usage meter after the seed | S03 (module licences) |
| K-05 | Low | Plan `access` fields `visitsPerWeek`, `guestPassesPerMonth`, `classPriorityTier`, `bookingWindowHours` | Stored on the plan, read by no rule | S04, S05, S07 |
| K-06 | Low | `packages/domain/src/membership.ts` `prorate()` | Tested, never called: no upgrade or downgrade flow exists | S04 |
| K-07 | Low | Late-cancel fee (classes) | Shown to the member and audited, never invoiced | S07 |
| K-08 | Low | `packages/contracts/src/envelope.ts` `PageQuery` / `pageOf` | The cursor pagination contract exists but every list route uses offset pagination | S09, S11 |
| K-09 | Low | Error responses | A custom envelope (`{ error: { code, message, details, requestId } }`), not `application/problem+json` | S11 |
| K-10 | Low | `apps/api/route-coverage.json` | 15 of 400 API routes are reached by no integration test (the file lists them: training program edit/archive, habit logging, pass check-out and history, occupancy, consents, CSRF bootstrap). Since S01 a cross-tenant 404 probe or a staff/member area gate no longer counts as coverage, which is what moved six training and occupancy routes onto the list. The CI gate stops the list growing; it does not shrink it | every phase that touches a listed route |
| K-11 | Medium | `apps/api/src/services/access.ts:112-118`, `apps/api/src/services/members.ts:13 memberBranchIds` | Floor access ignores the plan's own branch rules. A check-in (pass scan or desk) permits the member's home branch plus `member_branches`, and never reads the membership's `access.allBranches` / `access.branchIds`. So a **Digital Only** member (`access.branchIds: []`, no floor access) is admitted at their home branch, and an all-branch plan does not open other branches unless staff add them. Booking does read the plan (`services/booking.ts:158`). Confirmed in S01 from the e2e haptics spec (a Digital Only SAMPLE member was admitted at Indiranagar) and the code; not changed in S01 because access rules are S05's scope and the fix needs its own tests | S05 |

## Staff console

Found by the P08 test pass (26 Nov) and still open. File and line are as of that pass.

| # | Severity | Where | What | Owner |
|---|---|---|---|---|
| K-20 | Medium | `settings/BranchPane.tsx` ~307, ~400, ~541 | Saving hours, holidays or overrides clears the draft before the server answers; a failed save loses the edit without a message, and a failed room add is silent | S12 |
| K-21 | Medium | `TrainingBuilder.tsx` ~85 (and `mutate` ~42) | Errors from adding a day or an exercise appear in the banner behind the dialog; `DayForm` never shows a pending state | S07, S12 |
| K-22 | Low | `schedule/Series.tsx` ~109 | `?create=1` is read once from `window.location`; the palette's "Create class" does nothing when the Recurring tab is already open | S07 |
| K-23 | Low | `schedule/Series.tsx` ~145, ~196 | A failed rooms or trainers read shows no error; "New recurring class" turns into Close with no form | S07 |
| K-24 | Low | `members/BulkActions.tsx` ~283 | "Could not load trainers." has no retry | S12 |
| K-25 | Low | `Billing.tsx` ~774 | A failed dunning read makes the section disappear without a word | S04 |
| K-26 | Low | `Billing.tsx` ~165, `Schedule.tsx` ~362, `CommandCenter.tsx` ~103 | Error copy always says "The API did not answer", even when the server gave a reason (a 403, for example) | S12 |
| K-27 | Low | `TrainingBuilder.tsx` ~75 | "1 exercises" (now straightforward with an ICU plural in the catalogue) | S07 |
| K-28 | Low (a11y) | `Schedule.tsx` ~416 | Day buttons are announced as "Thu26" | S12 |
| K-29 | Low (a11y) | `CommandCenter.tsx` ~149 | A button inside a link | S12 |
| K-30 | Low (a11y) | `ui/console.tsx` `Tabs`, loading placeholders (~523; `settings/Branches.tsx` ~54, `Privacy.tsx` ~68/219/350, `Setup.tsx` ~27, `staff/Commission.tsx` ~198) | `aria-controls` points at panels that are never rendered; loading placeholders are `aria-hidden` with no label | S12 |

## Tests and tooling

| # | Severity | Where | What | Owner |
|---|---|---|---|---|
| K-40 | Low | `e2e` (Playwright) | On a loaded or suspended machine some specs overrun their timeout on the first attempt and pass on retry (CI allows two). In the final S01 gate (9 Dec): `console-step-up` webhook (a 10.9-minute attempt), `mobile/offline-and-updates` offline reload, and the `exclusive` build-update spec. Console specs also sign the owner in through the UI, one 30-second TOTP step each, so two workers can wait on each other. A saved, shared console session and a quieter runner would remove most of it | S11 |
| K-41 | Low | `apps/admin-web` `ui/__tests__/CommandPalette.test.tsx` ~131 | Races the palette's real search debounce; has failed once in a full run | S12 |
| K-42 | Low | `e2e/specs` | No Playwright spec covers class booking, waitlist offers, membership freeze or plan purchase end to end (they are covered by API integration tests and component tests) | S04, S07 |
| K-43 | Low | `docs/PERFORMANCE-BASELINE.md` | The committed p50/p95 numbers were measured on 27 Aug 2026 and were not re-run on this branch | S11 |
