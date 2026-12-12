# S01 hardening record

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

## Housekeeping after the pass
- The pass left its UI scratch run in the repo at `e2e/.state-ui/`, including a live session cookie and the owner TOTP
  secret for a throwaway database. The specs and configs were moved to `phases/S01-harden-ui-scratch/` (outside the
  repo). The `run/` state with the cookie and secret was deleted. Nothing from it was committed.
- The scratch server it left running (port 3600, pid 39919, database `/tmp/shark-e2e-PbaN3Z`) was stopped and its temp directory removed.
- Fix round (12 Dec 2026, evening): an earlier fix session had left uncommitted work (format, time, i18n) and five
  scratch API runs under `apps/api/data/test-<name>/` (databases and seeded SAMPLE photos), which failed the gate's
  tree-clean step. The work was reviewed, finished and committed; the scratch runs were deleted and `data/test-*/` is
  now ignored (`8f7ea12`). Fix agents ran the API suite against databases under `/tmp` and removed them.
- One full API run in this round failed 5 tests across a 33-minute suspension of the box (request log jumps from
  14:21:57Z to 14:54:54Z): two timeouts and a 30-minute staff session that expired mid-file. The three files pass alone
  (44/44); the gate run below is the evidence.
