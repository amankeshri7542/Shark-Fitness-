# Phase S07: Classes, PT and the trainer app

Branch `feat/s07-classes-pt-trainer` (from `main` e6ceb81). 14 Dec 2026 (IST). Two builders worked in parallel: one on
class booking rules, spots and the calendar feed (this section, migration 0033); one on PT packages and booking, trainer
availability, the trainer view, diet plans, notes, measurements and commission (its own section, migration 0034).

## Class booking rules, spots, calendar feed

| Piece | Where |
|---|---|
| Rules (pure): plan window, cap on upcoming classes, waitlist order by tier, no-show pause, tax-inclusive fee, spot layouts | `packages/domain/src/class-rules.ts`; eligibility codes in `booking.ts` (`evaluateEligibility` now returns `code` on every answer) |
| iCalendar writer (RFC 5545 escaping, UTC times, 75-octet folding that never splits a UTF-8 character) | `packages/domain/src/ics.ts` |
| Gym policy, fees, pauses | `apps/api/src/services/class-rules.ts` |
| Spot maps (room, class, series) | `apps/api/src/services/spot-layouts.ts`; booking picks or assigns a spot in `services/booking.ts` |
| Calendar feed | `apps/api/src/services/calendar-feed.ts`, `routes/calendar.ts` (mounted at `/v1/calendar` in `app.ts`) |
| Contracts | `packages/contracts/src/schemas/class-rules.ts`; `AccessRules.maxUpcomingBookings`; `BookingEligibilityCode` |
| Permission | `booking.rules_override` (owner, regional manager, branch manager): waive a fee, lift a pause |
| Licence | every route below sits under the `classes` module (`/schedule` mounts); the feed checks `assertLicensed(classes)` itself after it finds the gym from the token |
| Member app | `screens/Book.tsx` (refusal titles, spot flow, cancel notice), `screens/book/SpotPicker.tsx`, `screens/book/CalendarFeed.tsx`; strings `book.*` in `i18n/en.ts` and `hi.ts` (Hindi is a draft) |
| Console | Schedule → "Rules and spots" tab, `screens/schedule/ClassRules.tsx`; plan cap in `billing/PlanRules.tsx`; strings `i18n/en-classes.ts`, `hi-classes.ts` (Hindi is a draft) |
| Migration 0033 | `rooms`, `class_series`, `class_sessions` gain `spot_layout` (JSON); `bookings.spot_id` with the partial unique index `bookings_live_spot_uq` (session, spot) over held, confirmed and attended bookings; `waitlist_entries.priority_tier` (default 0); new `class_fees` (unique per gym, booking and kind), `booking_blocks` (unique per gym and triggering booking) and `calendar_feeds` (unique `token_hash`; one live feed per member); tenant guards for the three new tables (139 guarded tables) |

### Endpoints (refusals carry `error.details.code`)

| Route | Who | Answer |
|---|---|---|
| `GET` / `PUT /v1/admin/schedule/rules` | `schedule.view` / `settings.manage` | `ClassRulesView` `{planBookingWindow, waitlistByPlanTier, invoiceLateCancelFees, noShow, source, canEdit}`; 422 numbers out of range; audited `tenant.class_rules_updated` |
| `GET /v1/admin/schedule/class-fees?state&branchId` | `schedule.view` + `billing.view` | `{items, canWaive}`, branch-scoped |
| `POST /v1/admin/schedule/class-fees/:feeId/waive` `{reason}` | `booking.rules_override` | voids the invoice, audited `class_fee.waived`; `{alreadyWaived: true}` on a repeat; 409 `CLASS_FEE_PAID`; 404 another gym's or branch's fee |
| `GET /v1/admin/schedule/blocks?branchId&memberId` | `schedule.view` + `member.view` | `{items, canClear}`, the last 30 days |
| `POST /v1/admin/schedule/blocks/:blockId/clear` `{reason}` | `booking.rules_override` | audited `booking_block.cleared`; 409 `BLOCK_ALREADY_CLEARED`, `BLOCK_ENDED` |
| `PUT /v1/admin/schedule/rooms/:roomId/spot-layout` `{layout \| null}` | `schedule.manage` | grid `{rows, cols, missing}` or named `{names}`; 422 fewer spots than the room's capacity |
| `PUT /v1/admin/schedule/session/:id/spot-layout`, `/series/:id/spot-layout` `{source: room \| custom \| none, layout?}` | `schedule.manage` | the series form applies to its future classes and answers `{applied, skipped}`; 409 `SPOT_IN_USE` to drop a spot someone holds or turn spots off while any are held |
| `POST /v1/admin/schedule/session/:id/book` (changed) | `booking.manage_others` | takes `spotId`; the override assigns a free spot |
| `POST /v1/member/schedule/book` (changed) | member | takes `spotId`; 409 `SPOT_TAKEN`, 422 `SPOT_UNKNOWN`; 403 `BOOKING_BLOCKED` (with `blockedUntil`), 409 `LIMIT_REACHED`/`BOOKING_CAP_REACHED`, 409 `BOOKING_WINDOW_CLOSED`/`PLAN_BOOKING_WINDOW` |
| `POST /v1/member/schedule/waitlist` (changed) | member | the same three refusals; records the plan's tier |
| `DELETE /v1/member/schedule/booking/:id` (changed) | member | `cancellation.feeInvoiced` and a sentence that says a fee was added to the account |
| `GET` / `POST` / `DELETE /v1/member/schedule/calendar-feed` | member | view `{active, createdAt, lastUsedAt}`; POST makes a new link and stops the old one, answering `path` once; DELETE turns it off |
| `GET /v1/calendar/:token` (`cal_…` + `.ics`) | anyone with the link | `text/calendar`, 30 a minute per address (429 after); 404 an unknown or replaced token; 403 `MODULE_NOT_LICENSED` |
| `PATCH /v1/admin/billing/products/:id` (changed) | `product.manage` | `access.maxUpcomingBookings` 1 to 100, or null |

### Policy fields and their defaults (gym policy, owner only)

`tenants.policy.classRules`: `planBookingWindow` false, `waitlistByPlanTier` false, `invoiceLateCancelFees` false,
`noShow` null (`{strikes 1–20, withinDays 1–365, blockDays 1–90}` when set). A plan's `maxUpcomingBookings` is null.
Seeded and console-made plans already carry `bookingWindowHours` and `classPriorityTier` (K-05), so enforcing them
unconditionally would have changed every gym's booking overnight; the switches let the owner opt in. The console's
pause rule starts with empty numbers that the gym must fill; nothing is assumed.

### Decisions and judgement calls

- **Late fee** is invoiced at the class's `lateCancelFeeMinor`, with the tax inside it at the member's plan tax rate,
  so the invoice total is the amount the member was shown (`refType` `class_fee`). One fee per booking, inside the
  same transaction as the cancellation, for member and desk releases alike. Waiving voids the invoice and is refused
  once it is paid (refund it in Billing). Whether the fee should be tax-inclusive is an owner and accountant call.
- **No-show pause** counts no-shows since the last pause started, at the member's home branch; one pause per
  triggering booking. It blocks booking, joining a waitlist and being offered a seat; the staff override is not
  blocked. Correcting a no-show back to attended does not lift the pause (K-62); a manager lifts it with a reason.
- **Waitlist by tier**: higher tier first, first come first served within a tier; off means exactly the old order.
- **Spots**: the class's own copy of the map is what counts. A room's map is copied when a class is created (if it
  has at least as many spots as seats); a series copies its own map or else the room's. Raising a class's capacity
  above its spots is refused. Spots are assigned in seat order to live bookings that have none when a map is added.
  The database's partial unique index is the last word in a race; the API turns its violation into `SPOT_TAKEN`.
- **Calendar feed**: the token is shown once (only its SHA-256 is stored) and is the whole credential, so the feed
  carries no names, phone numbers or member ids: SUMMARY is the class name, LOCATION the room and branch, UID
  `<bookingId>@classes.sharkfitness`, 30 days back to 60 days ahead, confirmed and attended bookings only. The member
  app builds the address from `VITE_API_ORIGIN` or the page's origin, because the API has no public-origin setting
  (K-63).
- K-22 and K-23 (Recurring tab) are fixed: the palette's `create=1` is passed in by the screen and cleared once
  handled; a failed rooms read shows an error with a retry.

### Owner decisions still needed

- Whether to turn on any of the four switches, and the pause numbers. Whether a late fee includes tax.
- Plan caps (`maxUpcomingBookings`) for each plan, if any.

### Tests

- Domain: `class-rules.test.ts`, `ics.test.ts` (the RFC 5545 examples for TEXT escaping, DATE-TIME in UTC and line
  folding, plus multibyte folding).
- API: `s07-class-rules.integration.test.ts` (18: defaults and permissions, licence off, plan window, cap, waitlist
  refusals, the product cap, tier order off and on, fees off, invoiced once with tax inside, desk release, waive and
  its refusals, pauses off, on, lifted, and the override) and `s07-spots-calendar.integration.test.ts` (14: map
  permissions, no map, named spots, taken and auto-assigned, `SPOT_IN_USE`, capacity, late assignment, series, desk
  spot, races for the last seat and the last named spot, the unique index, and the feed: hashed at rest, CRLF and
  folding, no PII, reset and revoke give 404 to the old link, cancelled and other members' bookings left out, staff
  refused, licence off, 429 on the 31st call). Both restore every row they change in `afterAll`. The security
  route-enumeration, authorization matrix and branch-isolation suites know the new `feeId` and `blockId` parameters.
- Member app: `BookRules.test.tsx` (15: refusal titles in English and Hindi, a server refusal, one-tap booking with
  no map, the labelled and keyboard-ready spot group with taken spots disabled, any free spot, a lost race, the
  member's spot, drop-in after a spot, and the calendar link made, shown once, replaced on a second yes, turned off,
  and a failed load).
- Console: `schedule/__tests__/ClassRules.test.tsx` (16: no permission, loading, not licensed, empty, no billing
  access, error and retry, saving rules, the pause numbers, read-only, Hindi, waive, a paid fee, no override, lift,
  grid and named maps); `PlanRules.test.tsx` gains the cap; `Series.test.tsx` gains K-22 and K-23.
- e2e: `e2e/specs/member-class-booking.spec.ts` (K-42): book, join a full class's waitlist, cancel. Typechecked and
  linted only; Playwright browsers are not installed in this build environment.

### Not done or not tested

- The console has no editor for one class's or one series's own map (the API routes exist and are tested); rooms
  only.
- The e2e spec has not been run (above). No 360 px screenshot was taken; the spot grid keeps 44 px targets and
  scrolls sideways inside its sheet beyond seven columns.
- `lastUsedAt` on a feed is written at most hourly.

### Member app main chunk (K-61, closed)

`apps/member-pwa/src/lib/i18n.ts` keeps only the English catalogue in the main chunk. Hindi is its own chunk
(`assets/hi-*.js`, 29,305 bytes; 32,938 after the S07 Book strings), fetched by `loadCatalogue()`: before the first render when Hindi is the starting
language (`main.tsx` awaits `localeReady`, which never rejects, so a failed load leaves the app in English), and when
the member switches (`setLocale` remembers the choice at once and changes the screen when the text is in memory; a later
choice wins over a slower earlier one). The chunk is not in `ONLINE_ONLY_SCREENS`, so the service worker precaches it
and a Hindi member who opens the app offline still gets Hindi. The main chunk went from 255,870 to 227,257 bytes:
**28,743 bytes of headroom** under the unchanged 256,000-byte (250 KiB) per-file limit. The S07 Book strings below
add about 4 KB of English to it: 231,225 bytes at the end of this work, **24,775 bytes of headroom**. The PT screen
(K-66) keeps its strings in its own lazy chunk; the main chunk is 231,541 bytes after it (24,459 of headroom). Component tests load every
catalogue in `src/test/setup.ts` (they switch language synchronously); `src/lib/__tests__/i18n.test.tsx` adds five
tests on a fresh module for the on-demand path (English fallback before the load, switch after it, a later choice
wins, a remembered Hindi choice before the first render, one load however many callers).
