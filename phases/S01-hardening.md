# S01 hardening record

## Hardening pass (12 Dec 2026): attack done, fixes and ratings not done

The adversarial pass attacked the API (OTP sign-in, per-IP limits, the body cap, branch time zones), the formatting
and i18n modules, the CI workflow, the route-coverage and UX-audit tooling, and the member app UI. It wrote a test for
each break, then stopped before fixing anything or rating the phase. No before/after ratings exist. The tests are
committed as written (`6e35f0d`): 187 tests, of which 136 pass (attacks that held) and **51 fail by design**, one per
open finding, labelled `[S01-QA-BUG]` or `BREAK`. `pnpm test` is red on this branch until they are fixed.

| Area | Test file | Open (failing) |
|---|---|---|
| Formatting (`packages/domain/src/format.ts`): currency codes read through the prototype, lower-case/unknown codes shown as ₹, asymmetric rounding of negative half-paise, null instants as 1 Jan 1970, host-zone dependence, invalid clock times accepted | `packages/domain/src/__tests__/s01-harden-format.test.ts` | 24 |
| i18n message formatter and translator: negative numbers, coverage arithmetic, fallback edges | `packages/i18n/src/__tests__/s01-harden-{message,translator}.test.ts` | 13 |
| OTP start answers a member and a stranger differently inside the resend cooldown (email and phone account oracle) | `apps/api/src/__tests__/s01-harden-otp.test.ts` | 2 |
| Session-less sign-out/CSRF requests from a shared address (gym Wi-Fi) lock real users out; a blocked sign-out leaves the session live | `apps/api/src/__tests__/s01-harden-shared-ip-limits.test.ts` | 2 |
| Chunked over-size bodies get 422 or an exception report instead of 413 | `apps/api/src/__tests__/s01-harden-body-limit.test.ts` | 2 |
| Route-coverage gate counts 403/413 edge refusals as covering a route | `apps/api/src/__tests__/s01-harden-route-coverage.test.ts` | 2 |
| `ci.yml` smoke checks that `set -e` never stops on; empty Playwright cache key | `apps/api/src/__tests__/s01-harden-ci.test.ts` | 3 |
| Branch-zone dating: list vs profile disagree, "yesterday" is elapsed time, per-row zone lookup in broadcasts (labelled minor/perf in the tests) | `apps/api/src/__tests__/s01-harden-branch-time.test.ts` | 3 |

Account-takeover fixes (`s01-harden-activation-privacy`) and the UX-audit tooling (`s01-harden-audit`) held: no
failures. Fix first: the OTP account oracle and the shared-address sign-out lockout (security), then the money
formatting and the CI smoke guards (silent wrong output or a gate that cannot fail).

## Housekeeping after the pass
- The pass left its UI scratch run in the repo at `e2e/.state-ui/`, including a live session cookie and the owner TOTP
  secret for a throwaway database. The specs and configs were moved to `phases/S01-harden-ui-scratch/` (outside the
  repo). The `run/` state with the cookie and secret was deleted. Nothing from it was committed.
- The scratch server it left running (port 3600, pid 39919, database `/tmp/shark-e2e-PbaN3Z`) was stopped and its temp directory removed.
