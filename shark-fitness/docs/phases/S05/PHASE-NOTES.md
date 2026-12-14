# Phase S05: Front desk, access control and kiosk

Branch `build/S05-front-desk` (from `main` 77fc1c2). 14 Dec 2026 (IST). Two builders worked in parallel: one on door
devices, guest passes, the staff clock, the quick sale and walk-in panel, and every schema change (first half of this
file); one on the offline check-in queue, kiosk mode and Floor/ScanPass fixes (section "Offline queue and kiosk",
written by that work). Both halves are on the branch (commit 2735721).

Every business rule here is the gym owner's (PRD-v3 §13). Each is stored per plan or per gym, and its default allows
nothing, requires nothing or is off. The seed sets only clearly labelled SAMPLE rows (one mock device, two clock
entries).

## Devices, guests, staff clock, quick sale and walk-ins

| Piece | Where |
|---|---|
| Door and biometric device adapter (ADR 0008): interface, registry, mock eSSL and ZKTeco adapters | `apps/api/src/services/devices/adapter.ts`, `registry.ts`, `mock.ts` |
| Devices, enrolment, punch intake, sync | `services/devices/service.ts`, `routes/device-intake.ts` (`/v1/devices`), job `sync-devices` (every 15 min) in `jobs/scheduler.ts` |
| One access judgement for devices and guests | `services/access-decision.ts` `judgeMember` (calls domain `decideAccess`, S04 network rules included), `recordMemberEntry` |
| Guest passes | `services/guests.ts`; domain `front-desk.ts` `guestAllowance` |
| Staff clock in/out, manager board, corrections, front-desk policy | `services/staff-clock.ts`; domain `front-desk.ts` |
| Console routes | `routes/admin/access.ts` at `/v1/admin/access` (access licence via `ADMIN_MOUNT_MODULES`) |
| Contracts | `packages/contracts/src/schemas/front-desk.ts`; `CheckInMethod` gains `device` and `guest` |
| Permissions | `staff.clock` (every staff role), `staff.attendance.manage` (owner, regional and branch manager) |
| Console | Floor: "My shift" card and "Front desk" panel (`screens/floor/FrontDesk.tsx`); Settings → "Doors, guests, clock" (`settings/FrontDeskSettings.tsx`, `settings/Devices.tsx`); Staff → Clock (`staff/ClockBoard.tsx`). English and Hindi (`i18n/en-front-desk.ts`, `hi-front-desk.ts`; the Hindi needs a native speaker's review) |
| Migration 0030 | `devices`, `device_enrollments`, `device_punches`, `guest_visits`, `staff_clock_entries`; a partial unique index allows one open clock entry per person; tenant guards for all five (now 134 guarded tables); `tenant-references.ts`, `SEED_WIPE_TABLES` child-first |

### Endpoints (refusals are 412 with `error.details.code`)

| Route | Who | Answer |
|---|---|---|
| `GET` / `POST /v1/admin/access/devices` `{branchId, vendor, name}` | `settings.manage` | `{devices}` / 201 `{device, key}` (key shown once) |
| `GET` / `PATCH /v1/admin/access/devices/:deviceId` `{name?, state?}` | `settings.manage` | `DeviceDetail` / `{device}` |
| `POST /v1/admin/access/devices/:deviceId/rotate-key` | `settings.manage` | `{device, key}` |
| `POST /v1/admin/access/devices/:deviceId/enrollments` `{memberId, deviceUserId?}`; `DELETE …/enrollments/:memberId` | `settings.manage` | 201 `{enrollment}` (409 `DEVICE_USER_ID_TAKEN`, 422 a user id the vendor refuses) / `{enrollment}` |
| `POST /v1/admin/access/devices/:deviceId/sync` (20 a minute) | `settings.manage` | `DeviceDetail` (412 `DEVICE_DISABLED`) |
| `POST /v1/devices/punches` `{punches: [{deviceUserId, punchedAt}]}` (1–100), headers `x-device-id`, `x-device-key` | the device | `{results: [{outcome, decision, duplicate}]}`; 401 for unknown, wrong or disabled alike; 403 without the access licence |
| `GET /v1/admin/access/guests?branchId&day` | `attendance.view` | `{visits}` |
| `GET /v1/admin/access/guests/allowance?hostMemberId&branchId` | `attendance.checkin` | `{allowance: {month, used, allowed}}` |
| `POST /v1/admin/access/guests` `{hostMemberId, branchId, guestName, guestPhone?, waiverRecorded?, idChecked?}` + `Idempotency-Key` | `attendance.checkin` | 201 `{visit, allowance}`; `GUEST_NOT_IN_PLAN`, `GUEST_ALLOWANCE_USED`, `GUEST_HOST_NOT_ELIGIBLE`, `GUEST_BRANCH_CLOSED`, `GUEST_BRANCH_FULL`, `GUEST_WAIVER_REQUIRED`, `GUEST_ID_CHECK_REQUIRED` |
| `GET /v1/admin/access/clock/me`; `POST …/clock/in` `{branchId}`; `POST …/clock/out` | `staff.clock` | `MyClockView`; `CLOCK_NOT_STAFF`, `CLOCK_GEOFENCE_UNAVAILABLE`; 409 `CLOCK_OPEN_ELSEWHERE` |
| `GET /v1/admin/access/clock/board`; `PATCH …/clock/entries/:entryId` `{clockInAt?, clockOutAt?, reason}` | `staff.attendance.manage` | `ClockBoard` / `{entry}` |
| `GET` / `PUT /v1/admin/access/settings` | `attendance.view` / `settings.manage` | `FrontDeskSettingsView` (`CLOCK_GEOFENCE_UNAVAILABLE` if geofence is turned on) |

Every write is audited: `device.created`, `.updated`, `.key_rotated`, `.member_enrolled`, `.member_unenrolled`,
`.synced`, `.sync_failed`, `.punches_received`; `attendance.checked_in` / `.denied` for punches; `guest.admitted`
(phone last four only); `staff.clocked_in`, `.clocked_out`, `.clock_corrected` (with reason, old and new times);
`shift.updated` when a clock moves a shift; `tenant.front_desk_settings_updated`.

### Policy fields and their defaults

| Field | Stored in | Default |
|---|---|---|
| `access.guestPassesPerMonth` (per host, per branch-local month, counted across branches) | plan | 0: no guests |
| `guests.waiverRequired`, `guests.idCheckRequired` | gym (`tenants.policy`) | `false`, `false` |
| `staffClock.lateAfterMinutes` (0–240) | gym | `null`: lateness not marked |
| `staffClock.geofence` `{enabled, radiusMeters}` | gym | `{false, 0}`; cannot be turned on (no branch locations) |

### Decisions and judgement calls

- **Devices** judge a punch at the time the device recorded it (hours, window, anti-passback) against the room as it is
  at intake. A punch older than 6 hours, or more than 5 minutes in the future, is recorded and not judged. A member
  already inside at that branch is `already_inside` and no second visit is written. Punches carry no direction, so
  devices never check out (K-53). Sync pushes only members who may enter today in eligibility mode (no clock, capacity
  or anti-passback) and removes the rest; it reads the device's list so a wiped device is refilled.
- **Guests** need a host who could come in now (host mode: anti-passback and capacity aside), or who is already inside
  at that branch. The guest is a `check_ins` row with no member and method `guest`, so capacity counts them; the
  allowance is checked inside the same transaction as the insert. The guest's ID number is never stored, only that
  reception ticked it. A day pass is not a new flow: it is a `day_pass` plan sold through quick add, at the price the
  owner set on that plan.
- **Staff clock** is licensed with the access module (PRD-v3 puts staff attendance under access). One open entry per
  person (database index); clock-in at the same branch again is idempotent, at another branch 409. It ties to the
  person's own planned or confirmed shift at that branch that starts on the branch-local day and has not ended,
  moving it to `in_progress`, and clock-out completes it (K-54). Nothing is paid or deducted.
- **Quick sale** opens the store register (`/store?tab=register`); **walk-in** posts `POST /v1/admin/leads` with
  `source: 'walk_in'`. Each part of the front desk panel shows only to someone who already holds its permissions
  (guest: `attendance.checkin`; walk-in: `lead.manage`; day pass: `member.edit`; sale: `inventory.view` and
  `billing.record_payment`) and whose gym has the module. **Reception's navigation and permissions were not changed**:
  reception already held those permissions before S05, so the panel shows to reception; whether reception should sell
  from the desk is the owner's decision, made in roles.
- Devices and the front-desk settings are owner-only (`settings.manage`), so branch managers do not see them.
- `decideScan` and the desk still gather their own facts (K-50); their files belonged to the parallel work.

### Owner decisions still needed

- Guest passes per plan (and whether guests pay); the day-pass plan and its price.
- Which door or biometric vendor to support, and where its bridge runs (open decision 6, ADR 0008).
- Staff clock rules: when someone counts as late, whether location clock-in is wanted (needs branch locations).
- Whether reception may sell from the desk (today it may, by the permissions it already had).
- Whether a guest must sign a waiver or show ID.

### Tests

- API: `s05-front-desk.integration.test.ts` (28: devices, keys, intake attacks, duplicates, refusals including the S04
  network rule, stale and future punches, sync and the job, guests, clock, corrections, RBAC, cross-gym 404, licence
  403); `device-adapter-contract.test.ts` (18, run against both mock vendors); domain `front-desk.test.ts` (12).
- Security gates updated for the new `:deviceId` and `:entryId` routes (route enumeration, authorization matrix,
  branch isolation, tenant isolation areas); tenant guards test counts 134 tables; route coverage 472 of 475 with
  every S05 route covered.
- Console: `floor/__tests__/FrontDesk.test.tsx` (12), `settings/__tests__/Devices.test.tsx` (8),
  `settings/__tests__/FrontDeskSettings.test.tsx` (6), `staff/__tests__/ClockBoard.test.tsx` (6).
- The S05 suite restores the branch hours and retires the members it creates, so suites that run after it (public
  site, automations) see the seed.

### Not done or not tested

- No real device: mock adapters only (ADR 0008, K-53). No Playwright e2e for devices, guests or the clock.
- Guests appear on the Floor's inside-now and door lists as an entry with no name, and leave only at close-all or after
  6 hours (K-51). Geofence is not enforceable (K-52). Shifts that cross midnight are not tied (K-54).
- The Floor test (`screens/__tests__/Floor.test.tsx`, from the parallel work) mocks the store; one line was added to its
  mock (`useAdmin`) so the new panel can read branches and licences there.

## Offline queue and kiosk

| Piece | Where |
|---|---|
| Desk outbox in IndexedDB, scoped to gym, person and branch; each attempt's id is its `Idempotency-Key` | `apps/admin-web/src/lib/desk-outbox.ts`, `desk-mode.ts`, `offline-boot.ts` |
| Idempotent `POST /v1/admin/attendance/check-in`; `POST /v1/admin/attendance/offline-sync` judges a capture as of `capturedAt` | `apps/api/src/services/desk-offline.ts`, `routes/admin/attendance.ts` |
| Kiosk: `POST /v1/admin/attendance/kiosk/unlock` (permission `attendance.kiosk`, fresh password check) issues a kiosk credential accepted only under `/v1/kiosk` (`/session`, `/scan`, `/search`, `/check-in`, `/sync`, `/exit`) | `services/kiosk.ts`, `routes/kiosk.ts`, `apps/admin-web/src/screens/Kiosk.tsx`, `floor/KioskLaunch.tsx` |
| Settings tab "Offline desk, kiosk" | `apps/admin-web/src/screens/settings/DeskModeSettings.tsx` |
| Service worker: only `/admin/floor` and `/admin/kiosk` fall back to a cached shell offline; API responses never cached | `apps/admin-web/src/sw/sw.ts` |
| Floor search checks members in at the desk's branch, not their home branch | `apps/admin-web/src/screens/Floor.tsx` |
| e2e (never run locally; CI only) | `e2e/specs/desk-offline-checkin.spec.ts` |

### Policy fields and their defaults (gym policy, owner only)

| Setting | Default |
|---|---|
| Admit offline on the member's saved pass | off: attempt is "recorded, not yet checked" |
| Oldest offline attempt accepted at sync | the branch's current day (1 to 72 hours allowed) |
| Kiosk name search | off: scan only |
| Kiosk shows the refusal reason | off: "Please see the front desk" |

### Judgement calls

- No device role: the kiosk borrows a narrow capability from the manager who unlocked it, through a revocable session.
  It locks after the 12-hour staff limit, the idle timeout, or when that person loses the permission or the branch.
  Leaving kiosk mode needs a manager or owner of that branch to sign in again.
- At sync, pass signature, code age, opening hours, plan hours, occupancy, anti-passback and visits elsewhere are judged
  as of capture time. Membership state, balance, branch state and code reuse are judged as of sync, and each sync
  result lists which.
- A refused sync is recorded and shown ("Synced: refused" with the reason); nothing is dropped silently.
- Waiting attempts are sent on reconnect, when the desk tab is shown again, and every 15 seconds while any wait,
  as the member app's outbox does. A sync only on the browser's `online` event left an attempt stuck when that one
  send went out a moment before the network was really back (seen as a flaky end-to-end run on PR #40).
- The console starts TanStack Query's online state from `navigator.onLine`, and the Floor shows the offline queue
  even when the floor itself cannot be read. Before this, a desk opened offline kept a failed floor read after the
  network returned and hid the queue, so a synced attempt showed no result for up to a minute (PR #41). The member
  app has the same default and is left for S06 (K-55).
- A staff clock-in during a night shift that began before midnight now ties to that shift (it was recorded with no
  shift after midnight).
- The console keeps the signed-in person for 12 hours so a desk that reloads offline keeps recording; not during
  support sessions, cleared at sign-out.

### Not done or not tested

- The offline e2e has not run in a real browser outside CI.
- After a new release, the desk or kiosk needs one online visit before it works offline again.
- A queued kiosk attempt is sent by the next kiosk unlocked at that branch.
- The page cannot stop someone using the browser's own controls; use the tablet's kiosk or app-pinning mode.
- Hindi copy (`hi-desk.ts`, `hi-front-desk.ts`) is a draft and needs a native speaker's review.
