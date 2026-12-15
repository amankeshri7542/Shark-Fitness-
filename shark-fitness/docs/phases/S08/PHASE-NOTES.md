# Phase S08: Member app v2 (English and Hindi)

Branch `feat/s08-member-app-v2` (from `main` ba1fdfd). 15 Dec 2026 (IST). Builder A of S08. Builder B's community,
polls, announcements, PR board, wearables, privacy centre and notification preferences are on `feat/s08-community`
and are described in `PHASE-NOTES-community.md`.

No migration. The language lives in the existing `users.preferences` JSON. No business number is added (PRD-v3 §13).
The seed is unchanged; the e2e harness names one more SAMPLE member per pool (`locale` in `e2e/support/accounts.ts`).

## Pieces

| Piece | Where |
|---|---|
| Saved language | `SavedLocale` (`'en' \| 'hi'`) and `Viewer.preferences.locale` in `packages/contracts`. `PATCH /v1/me/preferences` takes `locale` (`null` clears it). Any other value is a 400, and `services/auth.ts` `viewerFor` only returns a known code. Tests: `apps/api/test/s08-member-locale.integration.test.ts` |
| Which language shows | `apps/member-pwa/src/lib/i18n.ts` and `lib/locale-preference.ts`. When signed in, the account's saved choice wins over the phone's, unless this person has an unsent choice of their own. A choice made offline stays on the phone, is marked unsent for that person (`shark.member.locale.pending`), and is sent once the phone is back online or on the next start. With nothing saved, the phone keeps its own choice. The browser's language never picks Hindi while it is a scaffold. `?lang=hi` still lasts for the tab only |
| Language switch | `ui/LanguageSwitch.tsx` on Profile. It is a radio group of two 44 px buttons, English and हिन्दी, each written in its own language. A line under it says whether the choice was saved to the account, to this phone only, or failed. Hindi carries a draft note for as long as `LOCALES.hi.status` is `scaffold` |
| Locale-aware formatting | `packages/domain/src/format.ts` takes an optional last `locale` argument (`en-IN` or `hi-IN`). The member app formats only through `lib/format.ts`, which passes the current language; a lint rule bans importing `@shark/domain/format` there. In `hi-IN`, digits stay Latin with lakh grouping, money reads the same as in `en-IN`, and month and day names are in Devanagari. Tests: `packages/domain/src/s08-format-locale.test.ts` |
| Home "today" | `GET /v1/member/home` puts `today` first, with a blocking membership issue ahead of it. Today's class is not repeated as a separate card. Training adds the block and the week. On the screen, `TodayCard` in `screens/Home.tsx` shows the pass, the next class, the workout and dues, each as a 44 px row that wraps at 360 px. It has loading, empty, error, no-permission and not-licensed states |
| Every member screen in English and Hindi | Each lazy screen has its own catalogue pair, `src/i18n/en-<area>.ts` and `hi-<area>.ts`: home, profile, messages, help, install, billing, pack, pass, book, train, progress and workout (PT keeps its own from S07). Each is read through `screenCatalogue` (`lib/i18n-screen.ts`), and the catalogue loads with its screen. Words every screen uses (`common.*`), sign-in, the recovery screen, sign-out, the sheet, the permission state and the route spinner stay in the main catalogue. `book.*` moved out of it into `en-book.ts`. Every member screen and shared piece is now under `shark/no-literal-copy` (`eslint.config.js`, the "S08 member app v2" block). The local-development demo accounts are in `screens/sign-in/DemoAccounts.tsx` and stay in English; production builds leave that file out |
| Catalogue gate | `src/i18n/__tests__/screens.test.ts`. Every screen area has a Hindi file, and no key is defined twice across the main catalogue and the screens. Every message parses. Hindi has the same arguments as English, every key translated (PT is at 98 %, K-71), and Devanagari wherever Latin letters remain outside `{…}`. The one exception is the word "English" on the switch |
| Photo preparation errors | `lib/photo.ts` `PhotoPreparationError` carries a `reason`, so the photos section words it in the member's language |
| Opening a screen from a link | `router.tsx` `preloadOpeningScreen`, called from `main.tsx` when the browser holds a member session hint. It starts the chunk for Home, the pass, Book or Workout beside the main one, so it is not requested only after the router has run. This is the cheap step towards Book and Workout's Lighthouse 83 (floor 90). Not measured yet (K-73) |

## Hindi is a draft

Every Hindi string was written by the build. A native speaker has not reviewed them (K-71). The app says so beside the
switch. Hindi is never chosen for a member: only an explicit choice on Profile (saved to the account) or `?lang=hi`
(for one tab) shows it. Words the API writes stay in English in both languages (K-70).

## Main chunk

`index-*.js` is 234,959 bytes against the 256,000-byte precache limit (`vite.config.ts`). It was 231,541 before S08.
The growth is the language switch's plumbing and the sign-in, recovery, sign-out and permission strings. Moving
`book.*` out paid for part of it.

## Tests

- API: the saved locale, including bad input, another member and another gym (17), and Home today (7).
- Domain: formatting in both locales (9).
- Member app components:
  - The switch (6) and the locale preference (9).
  - Home today's states in both languages (9).
  - Progress in Hindi (2).
  - The opening-screen matcher (2).
  - The catalogue gate.
- E2E: `e2e/specs/member-locale.spec.ts` (`@member @single`). The language chosen on Profile lasts a reload and
  follows the member to a new browser context. Home today, the pass, Book and Profile show in EN and HI at 360 and
  390 px with no sideways scroll, each scanned with axe. The pass is in the Lighthouse audit. **None of the e2e was
  run here** (no browsers on this machine; K-73).

## For the merge with part B

Files both branches are likely to touch: `screens/Profile.tsx`, `src/i18n/en.ts` and `hi.ts`, the i18n index and
screen catalogues, `packages/contracts/src/index.ts`, `apps/api/route-coverage.json`, `eslint.config.js`
(`I18N_CONVERTED`), `e2e/support/accounts.ts`, `docs/KNOWN-ISSUES.md`, and `screens/Pack.tsx` and
`pack/FeedPostCard.tsx` (now on `usePackT` and `src/i18n/en-pack.ts`). Any new member screen from part B joins the
lint list and needs an `en-*`/`hi-*` pair, or the catalogue gate and the lint fail.
