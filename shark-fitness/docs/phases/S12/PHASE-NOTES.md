# Phase S12: UI/UX polish and release candidate

## Builder A: staff console and public website

Branch `feat/s12-console`, cut from `main` 7c8e3ad on 15 Dec 2026 (IST). Builder B's member-app half is on
`feat/s12-member` and has its own section. This half added no migration, no route and no business feature. Every
change is to markup, styles, copy structure or tests. SAMPLE data only.

### Audit findings

All 19 console findings and all 5 website findings have a status and a note in `docs/ux-audit/findings.json`: 21
fixed, 2 won't fix, 1 needs the owner. The summary is in `docs/ux-audit/UX-AUDIT.md`, "Status after S12". The
validator (`e2e/audit/lib/findings.mjs`) now accepts `needs-owner` and an optional `note`, with a test.

| Piece | Where |
|---|---|
| Error, permission, empty states | `ui/console.tsx` `ErrorState` takes the failed query's `error`. A 403 that is not about licensing becomes `PermissionState` (what is blocked, who can change it, the server's reason, retry). An offline error says so, and a 4xx shows the server's words. It is `role="alert"` with the request ref. About 100 screens pass `error`. Closes K-26 |
| Landmarks and skip link | `ui/shell.tsx` `SkipLink` (first Tab stop, focuses `main` without touching the route); the console pane is the single `main`; sign-in has its own |
| Contrast | Console-only muted tokens in `apps/admin-web/src/styles.css`, at least 4.5:1 on every surface in both themes (`__tests__/contrast.test.ts`). Kept out of `packages/design-tokens` so the member half's token change does not collide (K-152) |
| Tabs | `aria-controls` only when a `TabPanel` is rendered (`Tabs panelled`, `TabPanel`). Closes the Tabs half of K-30 |
| Scroll regions, reflow | `TableScroll` and the leads board become named, focusable regions when they overflow. Page and scroll boxes are `relative`, so `sr-only` text no longer widens the page |
| Targets | Coarse-pointer 44 px floor for console controls (`styles.css`); tag filters 24 px with spacing |
| Booking from Schedule | Search by name or member number, not the internal id; the refusal is `role="alert"` under the field; day buttons read "Thu 26" (closes K-28) |
| Smaller fixes | Link-styled buttons instead of buttons inside links (closes K-29); labelled section skeletons (closes the rest of K-30); trainer-list retry (closes K-24); `dl` groups in Store insights; meta description; labelled phone rail |
| Website | Header wraps and tightens under 360 px; closed menu is `display:none`; 44 px wordmark, footer, breadcrumb and card-title targets; `/locations` cards are `h2`. `built-site.test.ts` checks heading order on every page and the reflow rules |

### Role walk

No browser can run here, so the walk was done in code and component tests, not on screen.
`ui/__tests__/role-walk.test.tsx` mounts the console frame for owner, regional manager, branch manager, reception,
trainer and accountant. For each role it checks that the skip link comes first, that there is one `main`, that the
rail holds exactly that role's modules, that every name matches its visible words, and that no id repeats. Each role's
top screens already have component tests for loading, error and permission states (role sign-ins across test files:
owner 37, reception 25, branch manager 23, trainer 17, accountant 13, regional manager 4; the last is thin). The
licence gate is in `router.tsx` for every module. Reduced motion is global in `sonar.css`. What the walk found and
fixed is the table above. The 768 and 1440 px layouts, the 360 px trainer view and real focus order are for the CI
harness (K-156).

### Lighthouse (console sign-in and Command Center)

The 9 Dec reports failed on contrast, a missing `main`, heading order (h1 then h3), label-in-name on the strip toggles
and the tasks link, and a missing meta description. All of these are fixed and tested. What is left is
best-practices and SEO only: the `/me` 401 in the console on the sign-in page (K-151), bfcache, and `noindex`, which is
intended. `scripts/lighthouse-floors.json` is **not** changed. The admin accessibility floor stays at 84 until a CI run
shows the new scores.

### Hindi

The catalogue covers 96 % of keys, but 57 of 129 console screen files never read it and stay English in Hindi (K-150).
Overflow was checked by string length only. Short labels are 1.09 times their English length on average, but 159
short labels exceed 22 characters in Hindi; the Settings tab row is the longest. Tab rows scroll rather than wrap, and
Devanagari is set without tracking (`theme.css`). The risk is clipped vowel signs under `leading-none` (K-153). New S12
keys carry draft Hindi. The wording was not polished.

### Website conversion

The calls to action are already clear (trial in the header, the hero and every page's closing band), the trial form
is labelled, asks for no payment details, and keeps its errors and status in live regions, and SEO basics (canonical, Open
Graph, JSON-LD, sitemap) stay intact with `noindex` controlled by `SITE_INDEXABLE`. No copy was added. The facts the
site already states without the gym's system behind them are listed for Aman in K-154. Budgets: the built-site tests
pass.

### Only CI can prove

The audit harness at 320/768/1440 and 200 %, axe, forced states, keyboard scenario 17 and Lighthouse; whether the
admin accessibility floor can rise; the 360 px phone rail by eye.
