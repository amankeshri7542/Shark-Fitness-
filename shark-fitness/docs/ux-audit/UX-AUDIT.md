# UI/UX and accessibility audit: findings report (phase S01)

Run on 8–9 Dec 2026 (IST) against the production build of `phase/S01-integrate-baseline`, with SAMPLE seed data, by the
harness in `e2e/audit/` (`pnpm -F @shark/e2e run audit`). This is the **automated** audit, triaged: every number below
was measured in a browser, and every finding in `findings.json` cites its measurement and a screenshot. It is not a
conformance claim and it is not the per-screen expert review (heuristics, copy, information architecture) that phase
S12 owns. axe finds roughly a third of WCAG failures; a clean scan is necessary, not sufficient.

Standards measured against: `docs/platform/ENGINEERING-STANDARDS.md` §8 (mobile-first 360 px, all states, WCAG 2.2 AA,
44 px targets, keyboard, reduced motion) and PRD-v3 §11.

## Result in one paragraph
The public website is the healthiest surface: 60 axe scans clean, Lighthouse 100 for performance, accessibility (one
page at 98) and best practices, no undersized targets; its one real defect is a header that overflows at 320 px. The
member app and the staff console do **not** meet WCAG 2.2 AA today. The causes are few and systemic: two muted text
tokens below 4.5:1 used for small labels on every screen; no skip link and (console) no `main` landmark; a handful of
keyboard traps in core tasks (a member cannot book a class from the keyboard; the console cannot book a member onto a
class by member number); screens that do not explain a 403; and progress bars without names. None blocks a sighted
touch user from a core task, so nothing is rated blocker; 22 findings are major.

## Findings by severity
<!-- severity-counts:start -->
| Severity | Admin | Member | Website | Total |
|---|---:|---:|---:|---:|
| Blocker | 0 | 0 | 0 | 0 |
| Major | 12 | 9 | 1 | 22 |
| Minor | 6 | 7 | 3 | 16 |
| Polish | 1 | 1 | 1 | 3 |
| **Total** | 19 | 17 | 5 | 41 |
<!-- severity-counts:end -->

`findings.json` holds all of them (id, route, title, severity, effort, WCAG criterion, standards reference,
recommendation, evidence). `findings-draft.json` is the machine draft they were curated from; curation merged the
per-screen Lighthouse items, lowered three severities with a stated reason, sharpened recommendations where the data
showed a single cause, and added two findings from the 360 px walkthrough.

## What was measured
<!-- coverage:start -->
| App | Routes | With screenshots | With axe | With adaptation checks | With forced states | With structure |
|---|---:|---:|---:|---:|---:|---:|
| Website | 15 | 15 | 15 | 15 | 0 of 0 | 15 |
| Member app | 21 | 21 | 21 | 21 | 20 of 20 | 21 |
| Console | 49 | 49 | 49 | 49 | 42 of 48 | 49 |
<!-- coverage:end -->

1,095 full-page screenshots (85 routes × 5 viewports × 2 themes, the console also in compact density), 249 axe scans,
7,880 interactive targets, 85 routes at 320 px, at 200 % zoom and with the WCAG text-spacing override, forced
loading/empty/error/403/offline states on 62 signed-in routes, page structure on 85 routes, two keyboard-only
walkthroughs and 19 Lighthouse runs. `coverage.md` lists every route against every check.

**Not measured in this run** (the build machine was overloaded and suspended several times):
- Console, reduced motion: 6 of 49 routes; the browser crashed during that pass. Website and member app were measured
  (nothing keeps animating under reduced motion on either).
- Console, forced states: 42 of 48 signed-in routes. Missing: `tasks-open`, `tasks-done`, `coaching`, `marketing`,
  `community`, `account`.
- The "not licensed" state does not exist in the product yet (module licences are S03), so it could not be forced.
- Lighthouse SEO is shown but not judged: this build is deliberately `noindex`, and the two apps are private.
Re-run a part with `pnpm -F @shark/e2e run audit -- --grep "console: forced"` (or `"admin: reflow"`).

## The systemic causes (fix these first)
| Cause | Where it shows | Findings | Suggested owner |
|---|---|---|---|
| Muted text tokens under 4.5:1 (`text-foam-45`: 4.05–4.09:1 dark, 3.6–4.2:1 light; `text-foam-35`: 2.89:1 dark, 2.75:1 light) used for 10–11 px labels | 247 nodes on 20 member routes, 1,563 nodes on all 49 console routes; `contrast.md` has every token pair | UX-MEM-001, UX-ADM-002 | S12 (token change in `packages/design-tokens`, both themes) |
| No skip link; console content pane is not a `main` landmark | First Tab stop is the bell (member) or the first module (console, 28 Tab presses to the first action); 70 of 85 routes have a structure problem | UX-ADM-011, -016, -017; UX-MEM-007, -013, -014, -015 | S12 (two shell components) |
| Keyboard paths that stop | Member: the Book button is not reachable and focus does not move into the finish-session sheet. Console: booking a member onto a class by member number fails ("That member could not be found") | UX-MEM-008, -009; UX-ADM-012 | S07 (classes), S12 |
| A 403 is shown as a generic failure, or not at all | 21 of 42 console routes and 12 of 20 member routes do not say access is restricted; 5 console and 2 member routes show no error text for a failed request | UX-ADM-009, -010; UX-MEM-006, -012 | S03 (no-permission and not-licensed states together), S12 |
| Unnamed progress bars; tabs pointing at panels that are not rendered | `role="progressbar"` without a name on 11 member routes; `aria-controls` to missing panels on 18 console routes | UX-MEM-002; UX-ADM-001 | S12 |
| Small targets | 10 member targets (the muscle map on Progress) and 48 console targets (tag chips on Members) fail WCAG 2.5.8; 84 member and 268 website targets are under our 44 px touch standard | UX-MEM-003, -005, -010; UX-ADM-004, -006, -013; UX-WEB-002 | S12 |

## By surface
**Website (15 pages).** axe clean in both themes at phone and desktop width. Lighthouse 100/100/100 (one page 98 for
accessibility). 545 targets, none under 24 px. Fails reflow at 320 px on every page because of the header row (373 px
wide): UX-WEB-001. The 200 % zoom result is the collapsed mobile menu and needs a look by hand: UX-WEB-003.

**Member app (21 routes).** No sideways overflow at 320 px or at 200 % zoom on any route, and nothing animates under
reduced motion (system or in-app setting). Forced states on 20 routes: offline is announced on all 14 that could be
captured, loading shows skeletons on 13. Keyboard walkthrough: 4 of 7 steps pass. Lighthouse: Home 100 performance;
Book and Workout 83 (floor 90).

**Staff console (49 routes).** No axe-clean screen, almost entirely from the contrast tokens. One route overflows at
320 px and at 200 % zoom (Leads: the pipeline board is 1,072 px wide with no scrolling region of its own). Forced
states on 42 routes: every route announces offline, 37 show an error with retry, 21 explain a 403. Keyboard
walkthrough: 7 of 9 steps pass, including finding a member, recording a payment and exporting a report. At 360 px the
console is usable but not designed for a phone: UX-ADM-018.

## Status after S12: console and website

`findings.json` now carries a `status` and a one-line `note` for each finding (`needs-owner` was added for a call only
the owner can make). Console and website, 24 findings:

| Status | Count | Findings |
|---|---|---|
| fixed | 21 | UX-ADM-001 to -013, -016, -017, -019; UX-WEB-001 to -005 |
| wontfix | 2 | UX-ADM-014 (the remaining ellipses are deliberate one-line truncation in dense lists, with the full text on the detail screen), UX-ADM-015 (the empty-state capture is the app's boot splash, not the Tasks screen) |
| needs-owner | 1 | UX-ADM-018 (phone navigation for the console: the rail is now labelled; a bottom navigation per role is a design decision) |

Two causes behind several findings. The console's muted text sat under 4.5:1 (UX-ADM-002). Screen-reader-only text
had no positioned ancestor, so it widened the page at 320 px and 200 % (UX-ADM-007/-008). "Fixed" means fixed in
code and covered by component or built-site tests. The harness and Lighthouse need browsers and have not been re-run
(KNOWN-ISSUES K-156).

## Status after S12: member app

Member app, 17 findings (details in `docs/phases/S12/PHASE-NOTES-member.md`):

| Status | Count | Findings |
|---|---|---|
| fixed | 15 | UX-MEM-001 to -005, -007 to -015, -017 |
| wontfix | 1 | UX-MEM-006 (a measurement artefact: the "could not load" panels exist but fall after the 600 characters the report reads) |
| needs-owner | 1 | UX-MEM-016 (Lighthouse scores: pending the CI run) |

"Fixed" means fixed in code and covered by component tests; the Hindi overflow spec and the harness need browsers
and run in CI (KNOWN-ISSUES K-161). Until K-160 was fixed, the CI Lighthouse job scored the member sign-in screen
in place of Home, Pass, Book and Workout.

## Measurement artefacts that were filtered
So the numbers can be trusted, two false signals were removed in the report logic (with unit tests):
screen-reader-only text (a 1 × 1 px clipped box by design) is not counted as clipped content, and Lighthouse SEO is
not judged on a `noindex` build or for the private apps. A forced state the automated signal cannot decide is reported
as "review", never as a pass: every empty state is "review" (whether it names the next action needs a person).

## Files
| File | What |
|---|---|
| `findings.json` | The curated findings (validated by `e2e/audit/validate-findings.mjs`) |
| `findings-draft.json` | The machine draft, regenerated by every run |
| `axe-summary.md`, `automated-checks.md`, `coverage.md`, `contrast.md` | Generated summaries |
| `data/*.json` | The measurements |
| `aria/*.yml` | Accessibility-tree snapshots of 19 key screens |
Screenshots are not committed (`e2e/audit/.out/screens`, about 240 MB); findings cite them as `screens/<app>/<route>/<file>.png`.
