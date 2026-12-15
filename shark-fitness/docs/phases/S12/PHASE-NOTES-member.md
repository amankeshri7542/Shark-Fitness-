# Phase S12: UI/UX polish and release candidate, member app

Branch `feat/s12-member` (from `main` 7c8e3ad). 15 Dec 2026 (IST). Builder B of S12. The console and website half
is on `feat/s12-console` and has its own notes.

Visual, UX and performance changes only: no migration, no route, no business feature, no business number. SAMPLE
data and mock providers throughout. The Hindi copy stays a draft (K-71); four new keys were added in Hindi as drafts
(`shell.skip`, `permission.denied`, `progress.recovery.pick`, `book.booked`).

## Findings (docs/ux-audit/findings.json)

All 17 member findings are triaged, each with a `note`:

- **Fixed (15):** UX-MEM-001 to 005 and 007 to 015, and 017. See the commits below.
- **Won't fix (1):** UX-MEM-006. This is a measurement artefact. Help makes no request, so it has no failed state.
  Profile shows its "could not load" panels with a retry, but they fall after the first 600 characters of body
  text, which is all the report reads.
- **Needs owner (1):** UX-MEM-016, Lighthouse. It is pending CI, and the CI run measures the sign-in screen until
  K-160 is fixed.

The findings contract (`e2e/audit/lib/findings.mjs`) now accepts `needs-owner` (with a test).

## Performance

Bundle sizes, gzipped, from `node scripts/bundle-budgets.mjs` on a production build:

| | First load | All scripts | Entry chunk | Largest lazy chunk |
|---|---:|---:|---:|---:|
| Before (S11) | 165.1 KiB | 314.8 KiB | 67.5 KiB | 13.3 KiB, Workout |
| After | 133.0 KiB | 282.5 KiB | about 34 KiB | 13.1 KiB, Workout |

The precache fell from 994 to 862 KiB (40 entries). The budgets were lowered to the measurement plus about 10%:
first load 182 → 147 KiB and all scripts 342 → 311 KiB. The largest lazy chunk stays at 15 KiB. The admin-web
entries were not touched.

What changed:

1. **Zod left the entry chunk.** Every value import from the `@shark/contracts` barrel ran the Zod schemas, so
   Zod and all the schemas loaded before first paint. The browser-safe values now live in
   `packages/contracts/src/client/*`: the error reporter, the realtime channel names and the privacy correction
   fields. They are exported as `@shark/contracts/browser`, and the barrel re-exports them, so the server code is
   unchanged. `client-errors.ts` keeps its Zod schema, with a compile-time check that it equals the plain type.
   `apps/member-pwa/src/__tests__/zod-free-imports.test.ts` fails if any member source imports values from the
   barrel or from `zod`.
2. **The opening screen's data loads at boot.** It is requested beside `/me` (`lib/opening-data.ts`) for Home, Book,
   Pass and Workout. The screen uses that answer once, if it is under 30 s old, and asks again if it failed. The
   prefetch is skipped when the address has a query string. A 401 on this early request does not raise the
   expiry banner (`beforeSession`).

Expected Lighthouse effect: the entry chunk is about half the size, and there is one less round trip before Home,
Book or Workout has data. That should take member performance from 83 to about 90 on Book and Workout. Fixing the
contrast, names and landmarks should take accessibility from 97 to 100. This is an estimate, not a measurement:
there is no browser on this machine. In CI the member scores are the sign-in screen's until K-160 is fixed. That
screen also benefits from the smaller entry chunk.

## Accessibility and layout

- **Skip link.** Every screen starts with a skip link that moves focus to its one `main`. Screens without a visible
  title get a hidden h1, and Pass and Sign in now render a `main`.
- **Contrast.** Small-label ink is raised to at least 4.5:1 on every surface and wash, in dark and light. This is a
  member-only override of the tokens; see K-162.
- **Progress bars.** A `Bar` with a label is a named progressbar. A `Bar` without one is hidden from assistive
  technology.
- **Body map.** The Progress body map is pointer-only. Its equivalent control is a 44 px Muscle select.
- **Errors.** A 403 reads as "not available to you", with no retry (`ErrorState`'s `error` prop, on every screen).
- **Booking.** A booking is announced in a status region that stays mounted. Workout uses the shared sheet, so focus
  moves in, stays trapped and returns to the opener.
- **Touch targets.** Small buttons, filter chips, billing links and feed actions are 44 px. Links no longer wrap
  buttons: `buttonClass` styles a link as a button.
- **Header.** The branch name sits under the wordmark and wraps. Below 390 px a live state shows as the dot alone;
  offline and queued keep their words.
- **Hindi at 360 px.** Hindi gets no letter-spacing (it pulled Devanagari apart) and long words break. Class,
  trainer and seat lines, plan days, thread titles and leaderboard names wrap instead of ending in an ellipsis.
  `e2e/specs/member-hindi-overflow.spec.ts` (`@member`) opens ten screens with `?lang=hi` at 360 px and fails on
  any sideways scroll or any element past the edge.

## Top tasks, 360 and 390 px

This walk was done from the code and component tests; it was not run on a device (K-161). Taps are counted after
the app is open and signed in. The counts are the same at both widths, because nothing moves into a menu at 360 px.

| Task | Taps | Path |
|---|---:|---|
| Show the pass | 1 | the Pass tab |
| Book a class | 2 (3 with a spot map, +1 for another day) | Home "Book a class" → Book |
| Log a set | 2 | Home "Strike now" → "Log set 1" |
| Finish a workout | 2 | Finish → Save session (effort and note are optional) |
| Pay an open invoice | 3 | Home "Pay now" → "Pay ₹… now" → the mock provider's confirm |

Other tasks:

- **Sign in:** three fields and one button.
- **Join a waitlist:** Book → Join waitlist → confirm, 3 taps.
- **Offline logging:** queues through the outbox, and the header shows "n queued" in words.
- **Messages:** one tap from Home's quick links. **PT and the privacy centre:** two taps, through Profile (the header
  initials), then More or Privacy.
- **Common to every screen:** targets of at least 44 px; a cyan focus ring (theme.css); safe areas through
  `sf-safe-top`, `-bottom` and `-x`; reduced motion through the OS setting or the member's own switch
  (styles.css).

## Checks

- **Component tests:** member-pwa 646 tests and contracts 28 tests, all passing. The audit helper tests (37) pass.
- **Lint and types:** eslint and tsc are clean.
- **Findings:** `validate-findings` reports a valid schema and counts that match UX-AUDIT.md.
- **verify-ci:** the per-step results are in the builder's report.

## What only CI can prove

- the Lighthouse scores (K-73, K-160);
- the Hindi overflow spec and the other Playwright specs touched by these changes (K-161);
- axe on real pages after the contrast change.

## Files likely to conflict with the console half

- `docs/ux-audit/findings.json`, `docs/KNOWN-ISSUES.md` (K-73, and rows next to K-150..K-159);
- `scripts/bundle-budgets.json` and `docs/PERFORMANCE-BASELINE.md` (the shared `$comment` and table);
- `e2e/audit/lib/findings.mjs` (statuses);
- `packages/contracts` (`package.json` exports, `envelope.ts`, `schemas/client-errors.ts`, `schemas/community.ts`).
