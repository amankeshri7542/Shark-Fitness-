# Phase S01: integrate P08–P10, green baseline, i18n foundation, CI gates

Branch `phase/S01-integrate-baseline` on `integration/features`. 8 Dec 2026 (IST). No schema change, no new route and no
new user flow. Merging P09 and the S01 review did change some behaviour and some visible text: see "Behaviour changes".

## What was built
- **Integration.** P08 (test suite), P09 (code review) and P10 (UX audit) merged; each had stopped half-way on 26 Nov.
  Finished: P09's single formatting module (member app migrated, lint rule added); P08's parallel Playwright projects
  (per-project members and records, `@single`, an `exclusive` project for the service-worker update spec, self-healing
  saved owner session, own-session targeting in the session spec); P08's route coverage (now a ratchet against a
  committed baseline, recorder fixed); P10's audit harness (report generator, unit tests, README, scope knobs,
  signed-out guard) and its first complete run. Dropped, with owner: `TEST-STRATEGY.md`, perf concurrency script and
  coverage thresholds (S11); P09's review report, bundle budgets, query-plan tests, gitleaks (S11).
- **i18n foundation.** `@shark/i18n` (ICU-subset messages, translator, locales, catalogue checks), typed catalogues and
  `useT()` in both apps, the app frames converted, Hindi as a scaffold (member 32/66 keys, console 0/50; preview with
  `/app/?lang=hi`), lint ratchet `shark/no-literal-copy`. Devanagari is set without letter-spacing.
- **CI.** `.github/workflows/ci.yml` gains: secrets scan, Conventional Commit subjects, route coverage ratchet, "every
  screen has a component test", i18n catalogue check, e2e report upload. No workflow deploys (`pilot-stack.yml`
  rehearses the deploy scripts on the runner; `android-twa.yml` is manual and builds an artifact).
- **Docs.** `docs/platform/GAP-ANALYSIS.md` rewritten from the code with evidence; `docs/KNOWN-ISSUES.md`;
  `docs/adr/` (index + 0005); `docs/ux-audit/` report and findings.

## Behaviour changes (what a member, a staff user or an API client will notice)
Corrected on 12 Dec 2026: earlier versions of these notes and of the PR said "no API change" and "English text
byte-identical". That held for the i18n conversion of the app frames, not for the phase as a whole.
- **Money** (P09 `@shark/domain/format`): amounts always show paise (`₹2,499.00`, was `₹2,499`); catalogue and website
  price tags keep whole rupees (`dropZeroDecimals`); negative amounts use the minus sign U+2212 (`−₹500.00`).
- **Dates and times** (P09, S01 review): formatted by one module in the branch's zone. Past a week, relative labels
  ("3d ago" → a date) are dated in the branch zone instead of UTC, so a 05:15 IST visit is no longer shown on the
  previous day (`relative-time-zone.integration.test.ts`). An impossible stored date (`2026-02-29`) shows `—`, not 1 March.
- **Sign-in and accounts** (P09): a desk activation link only works for an *invited* account (an active account
  without a password needs owner-verified account recovery), and redeeming one ends the account's other sessions; a
  one-time code is sent only to a full 10-digit phone number or an email (no suffix matching); in production the log
  sender no longer writes the recipient and provider errors go through the redacting logger.
- **Limits** (P09): every `/v1` body is capped at 1 MB while it streams (uploads keep their 10 MB); the Razorpay webhook
  limit is enforced while streaming; per-IP rate limits on `GET /v1/auth/tenants` (60/min), `GET /v1/auth/csrf` (600/min),
  `POST /v1/auth/sign-out` (120/min), `GET /v1/mfa` (120/min) and `/metrics` (60/min).
- **Permissions** (P09): raising a privacy request on a member's behalf needs `settings.manage` (any staff role could).
- **Member app** (S01 review): Home's quick actions are one link each (were a button inside a link: two Tab stops);
  Progress error states show the request reference. Devanagari is set without letter-spacing.

## Decisions (details in `docs/adr/0005-i18n-foundation.md` and the PR)
In-house ICU subset rather than a library; Hindi hidden until complete and reviewed; language stored on the device
until S08; route coverage as a ratchet, not 100 % by fiat; ADRs in `docs/adr/NNNN-*.md` from 0005 (legacy four stay put);
two e2e retries in CI because owner sign-ins depend on 30-second TOTP steps.

## Standards covered and how verified
| ENGINEERING-STANDARDS item | Evidence |
|---|---|
| §5 unit, deterministic domain | `pnpm test`: 2,878 passed, 0 failed (api 1,423; console 600; member 342; domain 319; i18n 59; contracts 28; website 25 + 1 conditional skip; audit harness 36; lint rules 46) |
| §5 integration over HTTP (auth, RBAC matrix, isolation, CSRF, rate limits, closed bodies) | API suite in `pnpm test`; route coverage 385 of 400 routes reached; the 15 left are the committed baseline (K-10) |
| §5 e2e per role at phone, tablet, desktop; no arbitrary reliance on one-time state | `pnpm e2e`: 96 passed, 0 failed, 3 flaky (passed on retry after timeouts while the box was overloaded; K-40), 28.2 min, 2 workers |
| §6 strict TS, lint `--max-warnings=0`, module boundaries, Conventional Commits, ADRs, secrets | `pnpm typecheck`, `pnpm lint` (new rules: one formatting module, package boundaries, literal copy), CI steps |
| §8 EN + HI catalogue, `Intl` formatting | `pnpm i18n:check`; e2e `member-hindi-preview`; format module lint rule |
| §8 states, 360 px, WCAG 2.2 AA | Measured, not yet met: `docs/ux-audit/UX-AUDIT.md` (41 findings: 0 blocker, 22 major, 16 minor, 3 polish) |
| §9 Sonar kept; SAMPLE data | Sonar unchanged; frame copy unchanged in English (visible format changes listed above); walkthrough screenshots; seed untouched |

Not touched by this phase (unchanged, see GAP-ANALYSIS): §1 problem+json, cursor pagination; §2 tenant keys and RLS;
§4 Standard Webhooks; §7 runbooks.

## Tap counts (unchanged flows; measured by `e2e/specs/mobile/reachability.spec.ts`)
Member, from Home: Notifications 1 tap; Billing, Library, Messages, Help 2 taps; Pass, Train, Progress, Community 1 tap
(bottom navigation). Staff core tasks (check-in, walk-in lead, record payment, renew) were not re-measured: S01 changed
no staff flow; S05 owns them.

## UX walkthrough
20 screenshots in `phases/S01-screens/` (member, owner, reception; 360 and 1440 px; English and the Hindi preview).
No sideways overflow on any. Found and fixed: tracked uppercase label styles pulled Devanagari apart ("औ र"); Hindi
documents are now set without letter-spacing (re-shot). Side effect, accepted: untranslated English labels on a Hindi
preview screen lose their tracking too.
Observed, not changed (S12, S05): at 360 px the console's module rail is an icon-only strip and the status strip wraps
to three rows; the member header truncates the branch name; display type (Anton) has no Devanagari.

## Known gaps
`docs/KNOWN-ISSUES.md` (API and data K-01…K-11, console K-20…K-30, tooling K-40…K-43) and
`docs/ux-audit/findings.json`. Hindi strings are unreviewed drafts. Floor access ignores the plan's branch rules (K-11, S05). Audit not measured: console reduced motion on 43 routes, console forced states on 6 routes.

## Open decisions for Aman
1. ~~PostgreSQL + RLS in S02, or stay on SQLite~~ **Decided by Aman (8 Dec 2026, 10:39 IST): stay on SQLite.** S02 builds
   the tenant-scoped repository layer, enforced tenant/branch scoping and two-tenant isolation tests on SQLite
   (Drizzle), portable for a later Postgres move. No longer open.
2. Hindi: is there a "predator" voice in Hindi or plain only; who reviews Hindi copy; which Devanagari display typeface.
3. Unchanged from PRD-v3 §13: module pricing and trial length; Razorpay live account and GST series; WhatsApp/SMS
   providers and DLT; hosting region and domains; biometric devices and first adapters; iOS and white-label; legal texts.
4. The old open PRs #27–#35: close them once this stack is reviewed, or keep?

## Hardening pass (12 Dec 2026): attacked, fixed, re-attacked

The adversarial pass attacked the API (OTP sign-in, per-IP limits, the body cap, branch time zones), the formatting
and i18n modules, the CI workflow, the route-coverage and UX-audit tooling, and the member app UI, and committed a
failing test for each break (`6e35f0d`: 187 tests, 51 red). Every one of the 51 is now fixed at the cause, with no test
skipped or weakened. Fixing them turned up five more breaks of the same kinds (round 2), each with a failing test first.

**Round 1: the 51 committed findings**

| Severity | Finding | Test file | Fixed in |
|---|---|---|---|
| Major (security) | OTP start answered a member 429 and a stranger 200 inside the resend cooldown: an account-existence oracle for any email or phone (2 tests) | `apps/api/.../s01-harden-otp.test.ts` | `4bc2258` |
| Major (security, availability) | 120 cookie-less sign-outs from a shared address (gym Wi-Fi) made a real sign-out 429, leaving the session live and its cookie set; 600 cookie-less CSRF boots blocked every app boot (2) | `s01-harden-shared-ip-limits.test.ts` | `535e3e0` |
| Major (correctness) | Money: `constructor`/`__proto__` printed "undefinedNaN", `usd`/`EUR` printed as ₹, a negative half-paisa rounded differently from its charge; instants: null and booleans as 1 Jan 1970, a missing zone or a zone-less date-time read in the host zone; `formatCalendarDate` printed an instant's UTC day and read trailing digits; `formatClock` showed 25:00 as 01:00, 18:60 and 18:75 as times, "1:30 pm" as 1:30 am; booking sentences punctuated dates their own way (24) | `packages/domain/.../s01-harden-format.test.ts` | `365155b` |
| Major (gate) | `ci.yml`: the image smoke's `! head … \| grep '<html'` and the static smoke's `&&` asset guard were skipped by `set -e`; an empty Playwright cache key passed (3) | `s01-harden-ci.test.ts` | `711bda8` |
| Minor | i18n: negatives with ASCII "-", `=0` missed for a value shown as 0, `#` substituted inside a select nested in a plural, null params / text-less values threw, coverage 56 % for 57/100, dropped select branches unreported, white-space-only text counted as translated (13) | `packages/i18n/.../s01-harden-{message,translator}.test.ts` | `faeea9c` |
| Minor | A chunked over-size body got 422 "not valid JSON" (validated route) or a 413 reported to the team as an exception (webhook) (2) | `s01-harden-body-limit.test.ts` | `97329d1` |
| Minor (gate) | Route coverage counted a 403 foreign-branch refusal and the 413 body cap as covering a route (2) | `s01-harden-route-coverage.test.ts` | `8a795d8` |
| Minor | Members list and profile dated one visit differently; "yesterday" was 24–48 h elapsed; broadcasts looked the zone up once per row (3) | `s01-harden-branch-time.test.ts` | `ab41af5` |

**Round 2: found while fixing (failing test first)**

| Severity | Finding | Fixed in |
|---|---|---|
| Major (availability) | `protectedApiIpLimit` (2,000/min per address) ran before `authenticate` on every `/v1/me`, `/v1/member`, `/v1/admin`, `/v1/files`, `/v1/attachments`, `/v1/platform` route: session-less junk from the gym Wi-Fi, or a busy floor's own traffic, refused every signed-in member and desk behind it. Now the session is resolved first; only requests without a live session spend the address budget (signed-in requests already had 600/min per person, 5,000 per gym). `s01-harden-shared-ip-protected.test.ts` | `535e3e0` |
| Minor (ops) | Roster import (300 KB cap, Hono's default error): a 400 KB body was a 500 reported as an exception; chunked, a 422. Message attachment: a chunked file over 10 MB was 422 "Choose a photo or PDF". Progress-photo upload: 413 but reported as an exception. All capped routes now share one streamed cap. `s01-harden-route-body-limits.test.ts` | `97329d1` |
| Minor (tooling) | Five leftover `apps/api/data/test-<name>/media` scratch runs left the tree dirty (the gate's `tree-clean` FAIL); per-run test directories are now ignored | `8f7ea12` |
| Minor | The earlier, uncommitted currency work printed `XYZ` as "XYZ 10.00", breaking P09's `format.test.ts` (unknown non-currency strings stay ₹); real ISO codes print as their code | `365155b` |
| Minor | The member app's photo-deletion notice dated an instant by its UTC day (02:00 IST on 11 Jan read "10 Jan") | `365155b` |

**Test changes, and why.** No test was skipped, deleted or loosened. Two were edited:
- `s01-harden-message.test.ts`: a "held" line expected `Number.MIN_VALUE` (shown "0") to render "0 classes". It recorded
  the raw-value `=N` match that the finding in the same file ("a value shown as 0 takes the =0 branch", 0.004 → "No
  classes") identifies as the bug; no rule can send 0.004 to `=0` and 5e-324 elsewhere. It now expects "No classes".
- `rate-limit.integration.test.ts`: the junk-token test's title said "before session resolution"; its assertions (2,000
  bad tokens are 401, the next is 429) are unchanged, the title now says "per address".

**Re-attack of the fixes.** Refusals through the new session-first chain keep their status and sentence (401 "Sign in
to continue.", 401 session ended, 403 foreign branch, 403 staff area) and set no cookie; a cross-site page still cannot
sign anyone out (CSRF refuses a foreign Origin, or a cookie without its token, before the cookie is cleared); a
member's and a stranger's OTP responses are byte-identical in status, body, `Retry-After` and header set; nested body
caps answer with whichever refused first; a handler that swallows the read failure still gets 413.

**Ratings** (0–10; "before" is `72da02c`, the attacked branch with 51 open findings; "after" is HEAD)

| Dimension | Before | After | Evidence |
|---|---|---|---|
| Correctness | 6 | 8.5 | Before: money, instant, calendar-date and clock bugs that print wrong values silently; one visit, two dates. After: all 51 + 5 fixed with tests. Left: a currency missing from the table is assumed to have 100 minor units (JPY would be wrong); an instant at exactly 00:00 UTC is read as that calendar day. |
| Security and tenant isolation | 6 | 8.5 | Before: OTP account oracle on email and phone; shared-address sign-out lockout leaving sessions live; anyone could page the team with an over-size webhook body. Tenant isolation held (authorization matrix, cross-tenant 403s, foreign `x-branch-id`). After: all fixed, plus the protected-route lockout. Left: a member's first OTP waits on the provider and a stranger's does not (timing); counters are per instance. |
| UX and visual quality | 7 | 7.5 | Dates now agree between list and profile, "yesterday" means the previous date, booking sentences read like every other date. No visual change in this pass; Hindi stays hidden. |
| Accessibility | 6 | 6 | Unchanged by this pass: the audit's 41 WCAG 2.2 AA findings (22 major) are open and owned by later phases (S12 and each screen's phase); not in a fix-the-findings pass. |
| Performance | 7 | 8 | N+1 zone lookups gone (broadcasts 12 rows → 1 lookup, tasks 17 → 3). A junk token now costs one indexed lookup before it is counted. |
| Test depth | 6 | 8.5 | Before: 51 red, a coverage gate that counted edge refusals, CI smoke checks that could not fail. After: all green, 5 more attack tests, stricter gate, 387 of 400 routes reached (baseline 15 → 13). |
| Code quality and maintainability | 7 | 8 | One streamed body cap instead of three hand-rolled ones, one session-first helper, booking sentences through the one formatting module. |
| Honesty of content | 8 | 8.5 | Every behaviour change listed below; the one changed test expectation explained. Two commit messages state wrong test counts (`ab41af5` says 7/7, the file has 8; `4bc2258` says 3/3, the file has 6); all pass. |
| **Overall** | **6** | **8** | Below 8.5 because accessibility is 6: the audit's findings are planned work for later phases, not fixable inside this pass. Every other dimension is at least 7.5, and every blocker and major finding is fixed. |

**Remaining gaps (named, not fixed here)**
- OTP: a member's first request waits for the SMS/email provider and a stranger's does not, and a failing provider errors for a member only. Closing it needs background delivery (S03, with the provider work).
- OTP and rate-limit counters live in memory per API instance (pre-existing; a second instance needs a shared store).
- A handler's own `requireBranch` refusal uses the same sentence as `authenticate`'s, so it no longer counts as route coverage either; no route lost coverage.
- `formatClock("1:30 pm")` shows "—" rather than 13:30 (the module takes 24-hour times only).
- The 41 UX-audit findings (accessibility), as above.
- Test isolation (pre-existing, tooling): `razorpay-reconciliation` "records a provider outage" expects exactly one
  provider error, but intents other files leave in "processing" become "stuck" (15 minutes) if the box suspends during
  the suite; it then counts one error per intent. It failed twice in this round, each time across a 33–35 minute
  suspension, and passes alone and in an unsuspended full run.
- Test timing (pre-existing): `razorpay-webhooks` "processed again when Razorpay redelivers it" makes the capture
  call hang 2 s on purpose inside vitest's 5 s budget; it timed out once in a gate run while the box stalled (13 s wall
  time) and takes about 425 ms otherwise (3/3 alone).
