# Phase S08 (half B): Member app v2, community

Branch `feat/s08-community` (from `main` ba1fdfd). 15 Dec 2026 (IST). Builder B of S08. Builder A works on
`feat/s08-member-app-v2` (language switch on Profile, locale-aware formatting, moving existing member screens into
catalogues, Home "today", 360 px e2e and Lighthouse). This file covers the gym board (announcements with read
tracking and polls), the opt-in leaderboards and PR board, wearable imports, the member's privacy centre with
correction requests, and per-member notification preferences (migration 0035).

Every business number here belongs to the gym owner (PRD-v3 §13). Nothing new invents a price, a rate or a window.
New mechanisms default off or to nothing: no preference row means every switch is on as before, no quiet hours of
the member's own, no poll, no leaderboard entry without the member's yes. The seed adds one SAMPLE announcement
(`pst_sample_s08_announcement`) and one SAMPLE poll (`pol_sample_s08`) at Koramangala, and nothing else.

## Pieces

| Piece | Where |
|---|---|
| Domain rules: poll state and result visibility, board ranking (`rankBoard`, `privateRank`), preference matrix and quiet-hours union, wearable day aggregation and collision rules | `packages/domain/src/member-community.ts`, `wearables.ts` (+ tests) |
| Contracts | `packages/contracts/src/schemas/community.ts`. The index re-exports **types only**; the API and apps import schemas from `@shark/contracts/community`, so the member main chunk does not carry them |
| Migration 0035 | See below |
| Gym board, leaderboards, PR board | `services/member-community.ts`; `routes/member/community-board.ts` at `/v1/member/engagement` (`engagement` licence); `routes/admin/community-board.ts` at `/v1/admin/community` (`engagement`) |
| Wearable imports | `services/wearables/` (`zip.ts`, `apple-health.ts`, `health-connect.ts`, `index.ts`); `routes/member/wearables.ts` at `/v1/member/progress/wearables` (`training`) |
| Privacy centre | `services/privacy-centre.ts`, `services/privacy.ts` (`decideCorrection`); `routes/me-privacy.ts` at `/v1/me/privacy` (core); staff decision at `POST /v1/admin/privacy/requests/:id/correction` (`settings.manage`) |
| Notification preferences | `services/notification-preferences.ts`; `routes/notification-preferences.ts` at `/v1/me/notification-preferences` (core); enforced in `services/notifications/service.ts` and the push queue in `services/notifications.ts` |
| Permission | New `community.announce` (owner, regional manager, branch manager) |
| Member app | `screens/Board.tsx` (`/pack/board`), `Leaderboards.tsx` (`/pack/leaderboards`), `Wearables.tsx` (`/progress/wearables`), `Privacy.tsx` (`/privacy`), `NotificationPreferences.tsx` (`/notifications/preferences`); entry links in `screens/community/Links.tsx` (one block each on Pack, Progress and Profile); states in `ui/CommunityStates.tsx` |
| Console | Community → Gym board tab (`screens/community/GymBoard.tsx`), correction decisions in Settings → Privacy (`screens/settings/CorrectionDecision.tsx`) |
| Copy | Member: `i18n/en-community.ts` / `hi-community.ts` loaded by `lib/i18n-community.ts`. Console: `i18n/en-community.ts` / `hi-community.ts`. The Hindi is a **draft** for a native speaker's review |

### Migration 0035 (`0035_s08_community.sql`)

- **New tables:** `polls`, `poll_options`, `poll_votes` (one per member per poll, changeable), `announcement_reads`,
  `pr_high_fives`, `wearable_imports` (one per file checksum per member), `notification_preferences`.
- **`privacy_requests`** gains `correction_field` and `correction_value`; `kind` admits `correction`.
- Tenant guard triggers on every new table (`tenant-guards` count 143 → 150); seed-table registry updated.

## Decisions

- **Polls.** Staff ask a question with 2 to 6 answers, a closing time and an audience (one branch, or the whole
  gym for someone who covers every branch). A member votes once and can change the vote until the poll closes.
  Results show to a member after they vote, or to everyone once it closes; staff always see them. A withdrawn poll
  stays listed as withdrawn with the reason in the audit log. The console's closing time is entered in the device's
  time zone (K-85).
- **Announcements** have read tracking (staff see "3 of 40 read"); posting one sends **no** notification. Opening the
  board marks nothing; the member marks each one read (online only).
- **Leaderboards** count turning up only: visit days and finished workouts this month. Appearing by name needs the
  member's existing `community_visibility` consent, given or withdrawn on the screen. Under-18s are never shown. A
  member who has not opted in sees their own private rank ("you would be 4th") and is never counted against
  anyone. Display names are first name and initial. The PR board shows opted-in members' records of the last 90
  days; a high-five is one per person per record and can be taken back.
- **Wearables.** See the next section. Steps and sleep only; a figure the member typed is never overwritten.
- **Privacy centre.** A member sees their consents (with history), asks for a copy of their data and downloads it
  when built, asks to erase the account, files a correction request (which detail, what it should say), and sees
  every request with its state and the gym's note. Corrections are **applied by hand**: staff change the record and
  then record "corrected" or "refused" with a note the member sees. Nothing is rewritten from the member's text.
  A support session cannot file, decide or change any of this.
- **Notification preferences.** A switch per category (operational, coaching, community, marketing) and channel
  (push, SMS, email, WhatsApp). Turning one off suppresses that category on that channel in both send paths.
  Marketing still needs the channel's marketing consent; switching it on here does not grant it. The member's quiet
  hours are added to the branch's (a union), never instead of them. **Cannot be turned off:** in-app messages (the
  inbox is the record) and transactional messages (receipts, payment problems, booking confirmations the member just
  asked for, sign-in codes). The screen says so.
- **Member screens are online-only** (`ONLINE_ONLY_SCREENS`), each lazy. The member main chunk went from 231,541 to
  232,641 bytes (the five route entries); the community catalogue is its own chunk (about 28 kB, precached, because
  the links on Pack and Profile use it).

## Wearable imports: format assumptions

Nothing here was checked against a file from a real phone (K-80). The test files in
`apps/api/src/__tests__/s08-wearables.integration.test.ts` are SAMPLE exports the test builds to these assumptions.

- **Apple Health:** `export.zip` from Health → profile → Export All Health Data, holding
  `apple_health_export/export.xml` (a bare `export.xml` is also accepted). Steps are `Record` elements of type
  `HKQuantityTypeIdentifierStepCount` with `startDate`/`endDate` like `2024-01-01 07:00:00 +0530` and `value`. Sleep is
  `HKCategoryTypeIdentifierSleepAnalysis` with an `…Asleep…` value; `InBed` and `Awake` are skipped. `export_cda.xml`
  and workout routes are ignored. Parsed by saxes (streaming, non-validating, never reads a DTD); a DOCTYPE that
  declares an entity is refused as unsafe.
- **Health Connect:** the Android 14+ "Export data" zip holding one `*.db` SQLite file. Steps from
  `steps_record_table` (`count`, `start_time`/`end_time` in epoch ms, `start_zone_offset` in seconds); sleep from
  `sleep_session_record_table`, counting only asleep stages from `sleep_stages_table` when present (types 2, 4, 5, 6),
  else the whole session. The database is opened read-only from a private temporary directory with
  `trusted_schema` off and a quick integrity check first; only catalogue-checked table names are read.
- **Limits:** upload 20 MB; inflated XML 200 MB, database 100 MB (counted while inflating, so a zip bomb stops
  early); 1,000,000 samples; the last 365 days up to today; 10 imports per member per hour. zip64 and encrypted
  archives are refused. The same file twice is one import (checksum). A refused file is recorded with a stable code
  the screen explains. Nothing is read without the `health_data` consent.

## Not run here

- The e2e spec `e2e/specs/member-community-board.spec.ts` (@member) is CI-only: typechecked and linted, not run in a
  browser.
- No real phone export was imported.
