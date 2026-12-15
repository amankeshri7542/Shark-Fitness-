# Phase S07 (part B): Personal training and the trainer console

Branch `feat/s07-pt-trainer` (from `main` e6ceb81). 14 Dec 2026 (IST). Builder B of S07. Builder A's class booking
rules, spot booking, the ICS feed and the member app are on their own branch with migration 0033. This file covers
PT packages bound to a trainer, trainer availability, PT booking ahead with a reserved credit, the PT session log,
`session` commission, and the trainer console in the staff console (migration 0034).

Every business number here belongs to the gym owner (PRD-v3 §13). Nothing new invents a price, a rate or a window:
- PT pack prices stay on the owner's products.
- The PT late-cancel window defaults to `null`, which means a cancel always refunds the credit.
- Commission uses the owner's existing `session` rate, and only when one exists.
- The seed adds no bookings, diet plans or notes. Test fixtures write their own rows and remove them. The follow-up
  below seeds SAMPLE weekly availability for one trainer (Priya), with no prices.

Part B did not touch `apps/member-pwa`; the follow-up below adds the member's PT screen (K-66) and the console's PT
desk (K-67).

## Pieces

| Piece | Where |
|---|---|
| Domain rules: slots for a day from windows and exceptions, cancel outcome under the policy, bookable notice, pack covers trainer, `PT_POLICY_DEFAULT` (`null`/`null`) | `packages/domain/src/pt.ts` (+ test) |
| Contracts (bodies and views) | `packages/contracts/src/schemas/pt.ts`. The package index re-exports its **types only**; the API imports the request schemas from `@shark/contracts/pt`. The member app's main chunk keeps every schema in the index, and it is at its precache limit (K-61), so these stay out of it |
| Migration 0034 | See below |
| Availability, open slots, booking, cancel, complete, the session list, member reads | `apps/api/src/services/pt.ts`; `routes/admin/pt.ts` at `/v1/admin/pt` (`pt` licence); `routes/member/pt.ts` at `/v1/member/pt` (`pt` licence) |
| Trainer console reads and writes: today, clients, diet plans, private notes, trainer measurements | `services/trainer.ts`; `routes/admin/trainer.ts` at `/v1/admin/trainer` (`training` licence; the PT parts inside answer `ptLicensed: false` / `null` when PT is off) |
| Member's diet plan | `routes/member/diet-plan.ts` at `/v1/member/training/diet-plan` (`training` licence) |
| Reserve, spend and refund of a PT credit | `services/credit-ledger.ts` (`spendCredits` takes a lot filter; `balanceOfLots`); a reserve is a spend with `refType: 'appointment'`; a refund is `restoreSpend` |
| Packs bound to a trainer | `products.trainer_id` → `credit_packs.trainer_id` at sale (`services/billing.ts`, `checkPackTrainer`; only a `pt_credits` product may carry one) |
| `session` commission and "my commission" | `services/commission.ts` (`ptSessionEarnings`, `myCommission`); `GET /v1/admin/staff/commission/mine` |
| Permissions | New `pt.manage` (owner, regional and branch manager, reception, trainer) and `staff.commission.own` (trainer, plus the owner through `ALL`). Regional and branch managers gain `training.notes.private` |
| Console | `screens/Trainer.tsx` (Today, My clients, My commission) and `screens/TrainerClient.tsx` (a client's page). The rail shows "Today" to the trainer role only (`NavModule.onlyRoles`), and a trainer opening `/` lands on `/trainer?tab=today`. Copy is in `i18n/en-trainer.ts`; `hi-trainer.ts` is a **draft** and needs a native speaker's review |

### Migration 0034 (`0034_s07_pt_trainer.sql`)

- **New tables:** `trainer_availability` (weekly windows per trainer per branch), `trainer_availability_exceptions` (a
  day off, part of a day off, or extra hours on a date), `diet_plans` (versioned per member; one active), and
  `trainer_notes` (private notes).
- **`appointments` gains booking columns:**
  - `source` (default `log`, so existing rows stay logs), `booked_by`, `booked_by_user_id`, `idempotency_key` (unique
    per gym), `credit_state`, `booking_note`;
  - the cancel and complete stamps, `updated_at`, and an index on the member.
- **`credit_packs.trainer_id`, `products.trainer_id`.**
- **`measurements`:** gains `recorded_by_staff_id`. Its unique key is now `(member_id, taken_on, source)`, so a
  trainer reading sits beside the member's own on the same day.
- **Hand-written:**
  - Tenant guards for the four tables and every new reference. There are now 140 guarded tables.
  - Two triggers, `appointments_pt_no_double_booking_insert` and `_update`. They abort with `PT_TRAINER_DOUBLE_BOOKED`
    when a `booking`-source PT row overlaps another for the same trainer in `booked`, `attended` or `no_show`. This
    is the race guard: two requests for one slot cannot both land, whatever the API checked first.
- **Housekeeping:** `SEED_WIPE_TABLES` lists the four tables before `appointments`, and `TENANT_REFERENCES` has the new
  references.

## Endpoints

Refusals carry their reason in `error.details.code`.

| Route | Who | Answer |
|---|---|---|
| `GET /v1/admin/pt/policy`; `PUT` `{lateCancelWindowHours: 0–168 \| null, minNoticeHours: 0–168 \| null}` | `pt.manage` / `settings.manage` | `{policy}`; audited `tenant.pt_policy_updated` |
| `GET /v1/admin/pt/trainers?branchId` | `pt.manage` | trainers at the branch, with whether they have availability |
| `GET /v1/admin/pt/availability?trainerId&branchId` | `pt.manage`; a trainer reads only their own (404 for another's) | `{trainerId, windows, exceptions, canEdit, timeZone}` |
| `POST …/availability/windows` `{trainerId?, branchId, weekday, startMinute, endMinute, slotMinutes}`; `DELETE …/windows/:windowId` | `pt.manage`; trainer for self, manager for anyone in branch scope | 201 `{window}`; 409 `PT_WINDOW_OVERLAP` (also across branches: one trainer, one place); 422 `PT_WINDOW_INVALID` |
| `POST …/availability/exceptions` `{trainerId?, branchId, onDate, kind: off\|extra, startMinute?, endMinute?, slotMinutes?, reason?}`; `DELETE …/exceptions/:exceptionId` | as above | 201 `{exception}`; 422 `PT_EXCEPTION_IN_PAST` |
| `GET /v1/admin/pt/slots?trainerId&branchId&from&days` | `pt.manage` | `PtOpenSlots` |
| `GET /v1/admin/pt/bookings?trainerId&memberId&branchId&from&to&state` | `pt.manage`; a trainer sees their own sessions only | `{items: PtBookingView[]}` (the session log per trainer and per member) |
| `POST /v1/admin/pt/bookings` `{memberId, trainerId, branchId, startsAt, note}` + `Idempotency-Key` | `pt.manage` | 201 `{booking, replayed:false}`; a replay is 200 `replayed:true`; see the refusals below |
| `POST …/bookings/:appointmentId/cancel` `{reason}` | `pt.manage` | `{booking}`. A staff cancel always refunds |
| `POST …/bookings/:appointmentId/complete` `{outcome: attended\|no_show, notes}` | `pt.manage`; a trainer only their own | `{booking}`; 412 `PT_NOT_STARTED`; 409 `PT_NOT_COMPLETABLE` (not booked, or already closed); audited `pt_session.completed` |
| `POST /v1/admin/pt/members/:memberId/sessions` | `pt.manage` | Alias of the billing pt-sessions log (`/v1/admin/billing/members/:memberId/pt-sessions` is unchanged). It checks a trainer's client and bound packs |
| `GET /v1/admin/staff/commission/mine?periodStart&periodEnd` | `staff.commission.own`, self only (`staffId` is refused, 422) | `MyCommissionView`; 412 for an account with no staff record |
| `GET /v1/admin/trainer/today?date` | `staff.commission.own` | `TrainerTodayView`: the trainer's classes and PT sessions for the branch-local day |
| `GET /v1/admin/trainer/clients`; `GET …/clients/:memberId` | `training.view`. A trainer sees members assigned to them or with PT with them; a manager sees branch scope | `TrainerClientsView` / `TrainerClientDetail` (`via`, `canAssignProgram`, `canReadNotes`, the diet plan, measurements, PT sessions); 404 for anyone else's member |
| `GET` / `POST …/clients/:memberId/diet-plans` (`DietPlanBody`) | `training.view` / `training.assign` | history / 201 `{dietPlan}` (a new version; the last one is superseded); audited `diet_plan.saved` |
| `GET` / `POST …/clients/:memberId/notes` `{body}` | `training.notes.private`. A trainer reads and writes their own notes; a manager reads every trainer's | `{items, scope}` / 201 `{note}`. Reading is audited `trainer_notes.viewed`; writing `trainer_note.created`. The audit has no note text |
| `POST …/clients/:memberId/measurements` `{takenOn, weightKg?, waistCm?, bodyFatPct?, …}` | `training.assign` | 201 `{measurement, replaced:false}`, or 200 when the trainer's reading for that day is replaced; `source: 'trainer'` |
| `GET /v1/member/pt/trainers?branchId` | member, `pt` licence | `{branchId, items: [{trainerId, name}]}`: only trainers with availability |
| `GET /v1/member/pt/availability?trainerId&branchId&from&days(1–28)` | member | `{trainerId, trainerName, branchId, timeZone, days: [{date, slots: [{startsAt, endsAt}]}]}` |
| `GET /v1/member/pt/bookings` | member | `{items: PtBookingView[], credits: {usable, byTrainer: [{trainerId \| null, usable}]}}` |
| `POST /v1/member/pt/bookings` `{trainerId, branchId, startsAt, note}` + `Idempotency-Key` | member | 201 / 200 `{booking, replayed}` |
| `POST /v1/member/pt/bookings/:appointmentId/cancel` `{reason}` | member, own sessions | `{booking}`: `cancelled` with `creditState: refunded`, or `late_cancelled` with `forfeited` inside the owner's window |
| `GET /v1/member/training/diet-plan` | member, `training` licence | `{dietPlan: DietPlanView \| null}`. No member route returns private notes |

Booking refusals (staff and member alike):

| Code | Status | Meaning |
|---|---|---|
| `PT_NO_CREDIT` | 402 | No usable PT credit, including credit that has expired |
| `PT_CREDIT_BOUND_TO_OTHER_TRAINER` | 402 | The only credit belongs to a pack bound to another trainer |
| `PT_CREDIT_EXPIRES_BEFORE_SESSION` | 402 | The credit would expire before the session |
| `PT_BRANCH_NOT_MEMBERS` | 422 | The branch is not one of the member's branches |
| `PT_TRAINER_NOT_AT_BRANCH` | 422 | The trainer does not work at that branch |
| `PT_SLOT_UNAVAILABLE` | 409 | The time is not an open slot, including slots inside the minimum notice |
| `PT_MEMBER_DOUBLE_BOOKED` | 409 | The member already has a session at that time |
| `PT_TRAINER_DOUBLE_BOOKED` | 409 | The trigger refused it: the race was lost |
| `IDEMPOTENCY_MISMATCH` | 409 | The same key came with a different body |

## Credits, cancels and commission

- **Booking.** A booking reserves one credit by spending it against the appointment. It takes the bound trainer's pack
  first and then an unbound one, and uses the soonest-expiring lot that is still valid at the session's start. The
  balance drops at once, so a reserved credit cannot be booked twice.
- **Completing.** Attended and no-show both keep the credit (`creditState: spent`). The owner has not said that a
  no-show refunds.
- **Cancelling.** A cancel restores the spend (`refunded`). The one exception is a member's cancel inside
  `lateCancelWindowHours`, which keeps it (`forfeited`, state `late_cancelled`). A staff cancel always refunds.
- **Commission.** Only `attended` sessions with a `session` commission rule in force earn. The basis is the pack's net
  invoice (subtotal less discount) per unit, times the units spent. It counts paid, unvoided invoices only, so a
  free, gifted or unpaid pack earns nothing. The line's evidence names the appointment, pack and invoice. The admin
  rules view no longer lists `session` as an unsourced kind.

## Owner decisions still needed

- Whether a no-show refunds, and whether a late cancel by staff forfeits. Today: no and no.
- The late-cancel window (`null` = always refund) and the minimum booking notice (`minNoticeHours`, `null` = none).
- Whether a no-show earns commission. Today it does not.

## Tests

- `apps/api/src/__tests__/s07-pt-booking.integration.test.ts` (19): availability rules and ownership, member reads,
  each booking refusal, idempotency, the double-booking race (three at once: one 201, two 409) and the trigger on
  insert and update, cancel under a null and a set policy, completion rules, commission for the trainer and only the
  trainer, the log alias, cross-branch and cross-tenant (404), and the `pt` licence off (403 `MODULE_NOT_LICENSED`
  while the trainer console still answers).
- `s07-trainer-console.integration.test.ts` (8):
  - Today, clients and client pages are own-only.
  - Diet plan versions, which the member reads.
  - Private notes: trainer-only and manager-only access, cross-tenant 404, the audit without the text, and the
    note never appearing on any member route.
  - Trainer measurements beside the member's own; a member cannot claim `source: 'trainer'`.
  - The `training` licence off.
- **Security maps:**
  - `authorization-matrix` and `security-route-enumeration` know `:windowId`, `:appointmentId` and the PT
    `:exceptionId`.
  - `tenant-isolation-http` lists the `/pt` and `/trainer` routes and canaries the four new tables.
  - `tenant-guards` counts 140.
- **Changed assertions:**
  - `admin-staff-routes` now expects no unsourced commission kinds.
  - `route-coverage.json` adds 44 routes, all exercised.
- **Console:**
  - `screens/__tests__/Trainer.test.tsx` (18) covers each screen's states: no permission, loading, error,
    not licensed, empty, data and offline.
  - It also checks closing a session, saving a diet plan, adding a note, recording a measurement, assigning a
    program, the PT-only client and the 404 client.
  - Every screen is checked at a 360 px window: no table, nothing fixed wider than 360 px, 44 px targets.
  - `src/__tests__/trainer-landing.test.ts` covers the landing redirect, and `Rail.test.tsx` covers the
    trainer-only entry.
- **K-21 and K-27 are fixed in `TrainingBuilder.tsx`.**
  - An add-day error shows inside its dialog, which stays open with a pending button. An add-exercise error shows
    beside its form.
  - "1 exercise" is now singular.
  - Two tests were added. The old assertion of "1 exercises" was corrected.

## Follow-up: the member's PT screen, the console's PT desk, SAMPLE availability (15 Dec)

- **Member app (K-66, closed).** `/pt` (`screens/Pt.tsx`, lazy, online only): choose a trainer at my branch, the next
  seven days of open times in the branch's clock, a confirmation sheet, then `POST /v1/member/pt/bookings` with one
  Idempotency-Key per confirmation. Usable credits show up front, including those bound to one trainer; times are
  disabled when no credit covers the chosen trainer, with the reason. Each refusal code is named in English and Hindi
  with the server's sentence below it. "Your sessions" lists what is booked, each with Cancel (a sheet with a reason);
  the notice says whether the credit came back. Loading, error with retry, offline and not-licensed states. Train shows
  the coach's diet plan read only (`screens/pt/DietPlanCard.tsx`) and a link to PT; the More menu links to PT.
  `/pt` maps to the `pt` module for the licence gate. The strings are `i18n/en-pt.ts` and `hi-pt.ts` (draft), loaded
  with the screen through `lib/i18n-pt.ts`, so the main chunk only gained the More menu's two lines and the route:
  **231,541 of 256,000 bytes** (the limit is unchanged).
- **Console (K-67, closed).** `/pt` (`screens/Pt.tsx`, "PT" in the rail for `pt.manage`; reception's rail stays seven
  and reaches it from the command palette):
  - Book PT: member search, trainer (one without weekly times says so), day and open time in branch time, note,
    `POST /v1/admin/pt/bookings` with an Idempotency-Key per chosen time; refusals named with the server's sentence.
    Below, upcoming booked sessions, each cancellable before it starts.
  - Availability: weekly times and dated changes (a day off, part of a day, extra times), added and removed. A trainer
    opens on their own; the server's `canEdit` decides, and the screen is read only otherwise.
  - Today on the trainer console moves to another day (previous, next or a date field) and the shared session card
    cancels a session that has not started (staff cancels always refund).
  - Strings in `i18n/en-pt.ts` / `hi-pt.ts` (draft) and `en-trainer.ts`.
- **Seed.** Priya (Koramangala) has SAMPLE weekly windows Monday to Saturday, 07:00–11:00 and 17:00–20:00, 60-minute
  sessions. Times her own classes take are not offered. Rehan and Nikhil stay without windows: the PT API tests add
  and remove theirs.
- **K-69 (left open, with reasons).** A logged session has no time of its own: the log route stamps the moment it is
  recorded and an hour after. Refusing a log that overlaps a booking would refuse a trainer who records a session just
  delivered while a booked one is still open, and the record is of something that already happened. The fix belongs
  with a log that carries the session's real time, which the API does not take yet.
- **Tests.** Member: `screens/__tests__/Pt.test.tsx` (23: every state, credits per trainer, the branch's clock, the
  booking body and key, each refusal, cancel refunded and forfeited, a refused cancel, Hindi) and `PtExtras.test.tsx`
  (5: the diet plan card, the link and its licence). The catalogue test covers the PT catalogue in both languages.
  Console: `screens/__tests__/PtDesk.test.tsx` (19: each refusal name, no permission, loading, empty, error, not licensed, offline, booking
  with its key, a refusal, cancel, a trainer's own list, availability list, remove, add with an overlap, extra times,
  read only, Today's day navigation and cancel, Hindi) at 360 px. Domain: the rail and module maps for `pt`.
  e2e: `e2e/specs/pt-booking.spec.ts` (below).

## Not done or not tested

- **The e2e spec has not been run here.** `e2e/specs/pt-booking.spec.ts` (`@member`, both phone projects) is
  typechecked and linted only; Playwright browsers are not installed in this environment. CI runs it. It is the first
  browser check of the trainer console at 360 px, for Today only (K-68 narrowed).
- **Console form controls are the console's compact height.** Buttons on the PT desk and Today are 44 px; the text,
  date, time and select fields use the console's shared 36 px control.
- **The PT desk lists upcoming sessions from the moment the screen opened**, up to 50, across the branches in scope.
  There is no history view or filter by trainer.
- **The Hindi strings are a draft.**
