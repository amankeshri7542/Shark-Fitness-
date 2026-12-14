# Phase S07: Classes, PT and the trainer app

Branch `feat/s07-classes-pt-trainer` (from `main` e6ceb81). 14 Dec 2026 (IST). Two builders worked in parallel: one on
class booking rules, spots and the calendar feed (this section, migration 0033); one on PT packages and booking, trainer
availability, the trainer view, diet plans, notes, measurements and commission (its own section, migration 0034).

## Class booking rules, spots, calendar feed

### Member app main chunk (K-61, closed)

`apps/member-pwa/src/lib/i18n.ts` keeps only the English catalogue in the main chunk. Hindi is its own chunk
(`assets/hi-*.js`, 29,305 bytes), fetched by `loadCatalogue()`: before the first render when Hindi is the starting
language (`main.tsx` awaits `localeReady`, which never rejects, so a failed load leaves the app in English), and when
the member switches (`setLocale` remembers the choice at once and changes the screen when the text is in memory; a later
choice wins over a slower earlier one). The chunk is not in `ONLINE_ONLY_SCREENS`, so the service worker precaches it
and a Hindi member who opens the app offline still gets Hindi. The main chunk went from 255,870 to 227,257 bytes:
**28,743 bytes of headroom** under the unchanged 256,000-byte (250 KiB) per-file limit. Component tests load every
catalogue in `src/test/setup.ts` (they switch language synchronously); `src/lib/__tests__/i18n.test.tsx` adds five
tests on a fresh module for the on-demand path (English fallback before the load, switch after it, a later choice
wins, a remembered Hindi choice before the first render, one load however many callers).
