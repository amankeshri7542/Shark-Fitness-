# UI/UX and accessibility audit (`e2e/audit`)

Measures every route of the website, the member app and the staff console in the production build and writes the
evidence to `docs/ux-audit/`. It records; it does not assert. A run produces data and summaries, and a person turns the
measured failures into `findings.json` and `UX-AUDIT.md`. It is not part of `pnpm e2e` or `pnpm test` (it takes one to
two hours); its pure logic is unit-tested by `pnpm -F @shark/e2e test`.

```bash
pnpm build                                   # the audit drives the built apps, like pnpm e2e
pnpm -F @shark/e2e run audit                     # everything: contrast table → Playwright audit specs → report
pnpm -F @shark/e2e run audit -- --grep "member"  # only the specs whose title matches; the report is rebuilt from what is on disk
node e2e/audit/report.mjs                    # rebuild the summaries only (no browser)
node e2e/audit/validate-findings.mjs docs/ux-audit/findings.json   # schema + severity counts vs UX-AUDIT.md
```

(`run` is required: without it pnpm takes `audit` for its own dependency-audit command.)

The server, database and sign-ins come from `e2e/global-setup.ts`: a temporary seeded SQLite database with SAMPLE data,
the API serving all three apps on one origin (`SHARK_E2E_PORT` pins the port), the demo owner enrolled in two-step
sign-in. Nothing real is contacted. Do not run it while `pnpm e2e` is running: they share `e2e/.state/`.

## What each step measures

| Step | File | Measures | Data written (`docs/ux-audit/data/`) |
|---|---|---|---|
| Contrast | `contrast.mjs` | Every text and non-text Sonar token on every surface, both themes, alpha composited (WCAG 1.4.3, 1.4.11). No browser | `contrast.json`, `../contrast.md` |
| Setup | `auth.setup.ts` | Signs the owner and a member in once, finds real record ids for detail routes, records the route catalogue and the run's scope | `routes.json` |
| Screens | `screens.audit.ts` | Full-page screenshot of every route at each viewport in each theme (console also in compact density); h1, title, landmarks, console errors | `coverage-{website,member,admin}.json` |
| axe + targets | `axe.audit.ts` | axe-core (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`) per route per theme; size of every interactive element (WCAG 2.5.8 24 px, our 44 px touch standard) | `axe-*.json`, `targets-*.json` |
| Adaptation | `adapt.audit.ts` | 320 px reflow (1.4.10), 200 % zoom (1.4.4), text-spacing override (1.4.12), what still animates under reduced motion | `adapt-*.json` |
| States | `states.audit.ts` | Loaded (with layout shift), loading, empty, error (500), no permission (403) and offline, forced by intercepting each screen's own data requests | `states-{member,admin}.json` |
| ARIA | `aria.audit.ts` | Page structure of every route; accessibility-tree snapshot of key screens | `structure.json`, `../aria/*.yml` |
| Keyboard | `keyboard.audit.ts` | Step-by-step keyboard-only walkthroughs: the console's scenario 17, and member check-in, booking and workout with reduced motion | `keyboard-scenario-17.json`, `keyboard-scenario-18.json` |
| Lighthouse | `lighthouse.audit.ts` | Lighthouse 13 on the website pages, member Home/Pass/Book/Workout, console sign-in and Command Center. Each page gets its own Chromium with the saved session (cookies and localStorage) in its profile; a page Lighthouse did not end on (a redirect to sign-in) is recorded as not measured | `lighthouse.json` |
| Report | `report.mjs` | Nothing: turns the data into Markdown and a findings draft | `../axe-summary.md`, `../automated-checks.md`, `../coverage.md`, `../findings-draft.json` |

Every spec writes its data file after each route, so an interrupted run still leaves what it measured, and
`report.mjs` says "not run" for anything without data rather than showing stale or empty results as a pass.

A full run loads about 1,500 pages: 219 for screenshots (85 routes × 2 themes, the console also in compact density, each
resized through 5 viewports), about 350 for axe and targets, about 450 for adaptation, about 400 for the forced states,
85 for structure, the two keyboard walkthroughs and 19 Lighthouse runs.

## Running part of the audit (slow or shared machines)

| Variable | Default | Effect |
|---|---|---|
| `SHARK_AUDIT_VIEWPORTS` | all five (`1440x900,1024x768,768x1024,390x844,360x800`) | Screenshot viewports, by name or width: `1440,360`. Measurements (axe, targets, reflow, states) keep their fixed viewports |
| `SHARK_AUDIT_THEMES` | `dark,light` | Themes for screenshots and axe |
| `SHARK_AUDIT_LIGHTHOUSE` | on | `off` skips Lighthouse and records why. Lighthouse is fetched with `pnpm dlx lighthouse@13.6.0`; with no network it records itself as skipped |
| `SHARK_AUDIT_TEST_TIMEOUT_MIN` | `45` | Ceiling for one spec (one app's walk) |
| `SHARK_AUDIT_SCREENS_DIR` | `e2e/audit/.out/screens` | Where screenshots and raw axe/Lighthouse output go |
| `SHARK_E2E_PORT`, `SHARK_E2E_RAZORPAY_PORT` | a free port | Pin the server and fake-Razorpay ports |

`routes.json` records the viewports and themes a run used, and `coverage.md` prints them, so a narrowed run can never
pass for a full one.

## What is committed and what is not

- Committed: `docs/ux-audit/data/*.json` (compact measurements), the generated Markdown, `aria/*.yml`, and the
  hand-written `UX-AUDIT.md` and `findings.json`.
- Not committed: screenshots and raw tool output (`e2e/audit/.out/`, git-ignored; about a thousand full-page PNGs).
  Data files and findings cite a screenshot as `screens/<app>/<route>/<file>.png`, relative to the screens folder, so a
  citation names the same file on any machine that has run the audit.

## From measurements to findings

1. `report.mjs` drafts `findings-draft.json`: one entry per distinct defect per app (an axe rule, targets under 24 px,
   reflow, a missing state, a failed keyboard step, a low Lighthouse score), each with the measurement and a screenshot.
   Ids and order are deterministic. Severities in the draft are a starting point.
2. A person curates the draft into `findings.json` (merge duplicates, correct severities, add what only a human can
   see) and writes `UX-AUDIT.md`. `review` verdicts in `automated-checks.md` are not passes: they need eyes.
3. `validate-findings.mjs` checks the schema (id `UX-ADM|MEM|WEB-nnn`, severity `blocker|major|minor|polish`, effort,
   status, a standards/PRD reference or WCAG criterion, evidence with a screenshot and a selector or measurement), that
   cited screenshots exist when this machine has them, and that the severity table in `UX-AUDIT.md` (between
   `<!-- severity-counts:start -->` and `<!-- severity-counts:end -->`) matches the JSON. `report.mjs` rewrites that
   table and the `<!-- coverage:start -->` section on every run.

axe finds roughly a third of WCAG failures. A clean axe run is necessary, not sufficient.
