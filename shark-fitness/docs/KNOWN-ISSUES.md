# Known issues

Things that are wrong or unfinished and are not fixed yet, each with where it is, how bad it is and which phase owns
it. An entry leaves this file in the commit that fixes it (with its regression test). Accessibility and UX findings
from the audit are tracked separately in `docs/ux-audit/findings.json`.

Severity: **High** blocks a paying gym; **Medium** loses or misstates data, or misleads staff; **Low** is cosmetic or
has an easy way round.

## API and data

| # | Severity | Where | What | Owner |
|---|---|---|---|---|
| K-03 | Low | `apps/api/src/db/tenant-references.ts`, migration `0025_tenant_guards.sql` | References are guarded against pointing at **another gym's** row (S02 triggers), but not checked for existence: a dangling id (a parent deleted, or an id that never existed) is still accepted, as before S02. Real composite foreign keys come with the Postgres move (ADR 0006) | Postgres move (Aman's decision, PRD-v3 §13.1) |
| K-05 | Low | Plan `access` fields `classPriorityTier`, `bookingWindowHours` | Stored on the plan, read by no rule (`visitsPerWeek` is enforced since S04, `guestPassesPerMonth` since S05) | S07 |
| K-06 | Low | `packages/domain/src/membership.ts` `prorate()` | Tested, never called: no upgrade or downgrade flow exists | S04 |
| K-07 | Low | Late-cancel fee (classes) | Shown to the member and audited, never invoiced | S07 |
| K-08 | Low | `packages/contracts/src/envelope.ts` `PageQuery` / `pageOf` | The cursor pagination contract exists but every list route uses offset pagination | S09, S11 |
| K-09 | Low | Error responses | A custom envelope (`{ error: { code, message, details, requestId } }`), not `application/problem+json` | S11 |
| K-10 | Low | `apps/api/route-coverage.json` | 15 of 400 API routes are reached by no integration test (the file lists them: training program edit/archive, habit logging, pass check-out and history, occupancy, consents, CSRF bootstrap). Since S01 a cross-tenant 404 probe or a staff/member area gate no longer counts as coverage, which is what moved six training and occupancy routes onto the list. The CI gate stops the list growing; it does not shrink it | every phase that touches a listed route |
| K-11 | Medium | `apps/api/src/services/access.ts:112-118`, `apps/api/src/services/members.ts:13 memberBranchIds` | Floor access ignores the plan's own branch rules. A check-in (pass scan or desk) permits the member's home branch plus `member_branches`, and never reads the membership's `access.allBranches` / `access.branchIds`. So a **Digital Only** member (`access.branchIds: []`, no floor access) is admitted at their home branch, and an all-branch plan does not open other branches unless staff add them. Booking does read the plan (`services/booking.ts:158`). Confirmed in S01 from the e2e haptics spec (a Digital Only SAMPLE member was admitted at Indiranagar) and the code; not changed in S01 because access rules are S05's scope and the fix needs its own tests | S05 |
| K-12 | Low | `apps/api/src/jobs/scheduler.ts` `executeJob` | Scheduled jobs run in the system scope (they sweep due rows across gyms), so their tenant predicates are explicit code, not the scoped compiler; the reference triggers still refuse a row pointing at another gym. Converting each job to a per-gym loop under `withTenant` is the follow-up (ADR 0006) | S11 |
| K-13 | Low | `apps/api/src/lib/ids.ts` `id()` | Ids are a prefix + time + 6 random base-36 characters, not UUIDs (ENGINEERING-STANDARDS §2). They are not sequential and every read is tenant-scoped, so they do not open BOLA, but the random part is short | Postgres move / S11 |
| K-14 | Medium | `apps/api/src/services/family-plans.ts`, `billing-membership.ts`, `autopay.ts` | A family plan's renewal (manual or autopay) buys the payer's next term only. The dependents' linked memberships end with the old term, and staff must add them again on the new one | S04 follow-up |
| K-15 | Low | `apps/api/src/services/settlement.ts` | The settlement ledger is append-only and has no correcting entry yet: a visit recorded by mistake (or at a rate set by mistake) stays in the totals. Staff overrides never settle. There is no CSV export and no Reports screen | S10 |
| K-16 | Low | `apps/api/src/services/autopay.ts`, `services/payments/mock-mandates.ts` | Autopay is a test-mode mock (ADR 0007) and does not exist in production. After a refused debit, the unpaid renewal (`pending_payment`) sits beside the old term in its grace days until dunning collects it or grace ends; a manual renewal quote refuses meanwhile, so staff collect the open invoice instead. The mock keeps mandates in memory and treats one it has forgotten (a restart) as the database says | Owner decision (real mandates) |
| K-50 | Low | `apps/api/src/services/access-decision.ts` `judgeMember`, `services/access.ts` `decideScan`, `routes/admin/attendance.ts` (desk) | Three places gather the facts for `decideAccess` (devices and guests use `judgeMember`; the pass scan and the desk keep their own). They agree today and the S05 tests compare outcomes, but a new rule added to one and not the others would let a device or the desk be looser than the door. The desk and scan files were being changed by the offline-queue work in S05, so they were not folded in | S06 |
| K-51 | Low | `services/guests.ts`, Floor lists in `routes/admin/attendance.ts` | A guest's visit is a `check_ins` row with no member (`method: 'guest'`) so it counts toward capacity and the door feed. The Floor's inside-now and today lists come from the attendance routes, which expect a member, so a guest shows there as an entry with no name; the guest's own list is on the front desk panel. A guest has no check-out of their own: they leave the count at close-all or when the 6-hour inside window passes | S06 |
| K-52 | Low | `tenants.policy.staffClock.geofence`, `services/staff-clock.ts` | Clock-in by location is stored off and cannot be turned on (412 `CLOCK_GEOFENCE_UNAVAILABLE`): branches hold no location and the console sends none | S06 |
| K-53 | Low | `services/devices/` | Door devices are mock adapters only (ADR 0008). Punches carry no direction, so a device never checks a member out; an exit relies on the desk, close-all or the stale-session sweep | Owner decision 6 |
| K-54 | Low | `services/staff-clock.ts` | A clock-in ties to a rostered shift that starts on the same branch-local day, or one already under way that began before midnight, and has not ended. An early clock-in the evening before a shift that starts after midnight is still recorded with no shift. Nothing is paid from the clock | S06 |
| K-57 | Low | `apps/api/src/services/renewals.ts` `lapsedMembers` | The lapsed list reads membership states as stored: a membership still `active` after its end date, because no job has expired it yet, is on neither the lapsed list nor the renewal list (which shows memberships ending today or later) until it is expired | S07 |
| K-59 | Low | `apps/api/src/services/referrals.ts` `recordReferralForLead` | Self-referral is detected by the friend giving the same phone or email as the referrer. A friend who uses a different number on the same household is not flagged unless the existing same-device rule catches it (website only; desk entries carry no device) | S10 |
| K-60 | Low | `apps/api/src/routes/admin/leads.ts` `POST /` (`ownerId`), console New lead form's Owner picker (`screens/Leads.tsx`) | Creating a lead with an owner other than yourself needs only `lead.manage`, so reception can still start a lead in a colleague's name. Since K-58 the edit route needs `lead.assign` for that; create was left as it was because the front desk and reception use the picker today and the role rule for it is the owner's | S06 follow-up (role decision) |
| K-62 | Medium | `apps/member-pwa` (no PT screen); API at `/v1/member/pt` and `/v1/member/training/diet-plan` | Members can see trainers, open slots and their PT sessions, and book or cancel ahead, through the API only. The member app has no screen for it yet, and no diet plan screen. S07 builder B was kept out of the member app while its main chunk sits at the precache limit (K-61) | S07 follow-up (after K-61) |
| K-65 | Low | `infrastructure/migrations/0034_s07_pt_trainer.sql` triggers `appointments_pt_no_double_booking_*` | The database refuses an overlapping PT row for a trainer only when it is a booking (`source = 'booking'`). Sessions logged after the fact (`source = 'log'`, the older billing route and its `/pt` alias) are not checked against bookings or each other, so a log can overlap a booked slot | S07 follow-up |

## Staff console

Found by the P08 test pass (26 Nov) and still open. File and line are as of that pass.

| # | Severity | Where | What | Owner |
|---|---|---|---|---|
| K-20 | Medium | `settings/BranchPane.tsx` ~307, ~400, ~541 | Saving hours, holidays or overrides clears the draft before the server answers; a failed save loses the edit without a message, and a failed room add is silent | S12 |
| K-22 | Low | `schedule/Series.tsx` ~109 | `?create=1` is read once from `window.location`; the palette's "Create class" does nothing when the Recurring tab is already open | S07 |
| K-23 | Low | `schedule/Series.tsx` ~145, ~196 | A failed rooms or trainers read shows no error; "New recurring class" turns into Close with no form | S07 |
| K-24 | Low | `members/BulkActions.tsx` ~283 | "Could not load trainers." has no retry | S12 |
| K-25 | Low | `Billing.tsx` ~774 | A failed dunning read makes the section disappear without a word | S04 |
| K-26 | Low | `Billing.tsx` ~165, `Schedule.tsx` ~362, `CommandCenter.tsx` ~103 | Error copy always says "The API did not answer", even when the server gave a reason (a 403, for example) | S12 |
| K-28 | Low (a11y) | `Schedule.tsx` ~416 | Day buttons are announced as "Thu26" | S12 |
| K-29 | Low (a11y) | `CommandCenter.tsx` ~149 | A button inside a link | S12 |
| K-30 | Low (a11y) | `ui/console.tsx` `Tabs`, loading placeholders (~523; `settings/Branches.tsx` ~54, `Privacy.tsx` ~68/219/350, `Setup.tsx` ~27, `staff/Commission.tsx` ~198) | `aria-controls` points at panels that are never rendered; loading placeholders are `aria-hidden` with no label | S12 |
| K-63 | Medium | `apps/admin-web` (no screen); API at `/v1/admin/pt/availability*` and `POST /v1/admin/pt/bookings` | The trainer console closes PT sessions and shows the day, but no console screen sets a trainer's weekly windows or days off, or books PT for a member. Until one exists a trainer has no open slots unless availability is added through the API, and the demo seed adds none | S07 follow-up |

## Tests and tooling

| # | Severity | Where | What | Owner |
|---|---|---|---|---|
| K-40 | Low | `e2e` (Playwright) | On a loaded or suspended machine some specs overrun their timeout on the first attempt and pass on retry (CI allows two). In the final S01 gate (9 Dec): `console-step-up` webhook (a 10.9-minute attempt), `mobile/offline-and-updates` offline reload, and the `exclusive` build-update spec. Console specs also sign the owner in through the UI, one 30-second TOTP step each, so two workers can wait on each other. A saved, shared console session and a quieter runner would remove most of it | S11 |
| K-41 | Low | `apps/admin-web` `ui/__tests__/CommandPalette.test.tsx` ~131 | Races the palette's real search debounce; has failed once in a full run | S12 |
| K-42 | Low | `e2e/specs` | No Playwright spec covers class booking, waitlist offers, membership freeze or plan purchase end to end (they are covered by API integration tests and component tests) | S04, S07 |
| K-43 | Low | `docs/PERFORMANCE-BASELINE.md` | The committed p50/p95 numbers were measured on 27 Aug 2026 and were not re-run on this branch | S11 |
| K-61 | Medium | `apps/member-pwa` main chunk (`dist/assets/index-*.js`), `vite.config.ts` `maximumFileSizeToCacheInBytes` | The main chunk is 255,870 bytes against the 256,000-byte (250 KiB) per-file precache limit, so the next few hundred bytes of strings in the main catalogues fail the build. It was about 253 KB before S06; the K-56 referral strings (English and Hindi) took most of the rest after they were folded into two messages. Fix by moving screen-only messages (or the Hindi catalogue) out of the main chunk, not by raising the limit | S06 follow-up |
| K-64 | Low | `apps/admin-web/src/screens/__tests__/Trainer.test.tsx` | The trainer console's 360 px layout is checked in jsdom by class assertions (no table, nothing fixed wider than 360 px, 44 px targets), not by a browser that lays the page out. No Playwright spec covers it | S07 follow-up |
