# Phase S04: Memberships and billing v2

Branch `build/S04-billing-v2`. Round 1 is commit 9caa3e8; round 2 (this file's second half) is on top of it.
14 Dec 2026 (IST). Status: **round 2 backend and screens built; 15 of 16 `scripts/verify-ci.sh` steps pass locally.
The whitespace step fails on a blank line at the end of `apps/api/src/db/schema/payments.ts`, committed in d0350ec;
it needs a commit that removes it.** The e2e job is not part of that script (see "Not done or not tested").

Every business number here (fees, limits, rates, member counts) is the gym owner's decision (PRD-v3 §13). Each one is
stored per plan or per gym, and its default allows nothing, charges nothing or is off. Nothing in this phase invents a
value for the owner.

## Round 1 (commit 9caa3e8, migration 0028)

| Piece | Where |
|---|---|
| Pause-days wallet: scheduled pauses from a chosen day, booked classes released, unused days given back on early resume, member self-serve, owner override with a reason | `services/membership-pauses.ts`, `routes/admin/membership-changes.ts`, `routes/member/membership.ts` |
| Branch and person transfer; plan upgrade and downgrade with proration and frozen GST credit notes | `services/membership-changes.ts`, `services/credit-notes.ts`, domain `membership-changes.ts` |
| Plan network rules at the door and desk (home, listed, every branch, N visits elsewhere) and `visitsPerWeek` | domain `access-network.ts`, `services/access-network.ts` |
| Dues ageing report; per-gym dunning schedule that applies to new cases only | `services/dues-ageing.ts`, `services/dunning-schedule.ts` |

## Round 2

| Piece | Where |
|---|---|
| Family / couple plans | domain `family.ts`; `services/family-links.ts`, `services/family-plans.ts`; date sync in `services/membership-dates.ts`; dependent guards in `membership-pauses.ts`, `membership-changes.ts`, legacy freeze/unfreeze in `routes/admin/members.ts` |
| Cross-branch settlement ledger | domain `settlement.ts`; `services/settlement.ts`; written inside the check-in transaction in `services/access.ts` (door, desk scan) and `services/attendance.ts` (desk check-in) |
| UPI autopay, test-mode mock only (ADR 0007) | domain `autopay.ts`; `lib/payment-provider.ts` (`MandateProvider`), `services/payments/mock-mandates.ts`, `services/autopay.ts`, job `run-autopay` |
| Routes | `routes/admin/family-settlement-autopay.ts` (at `/v1/admin/billing`), `routes/member/family-autopay.ts` (at `/v1/member/billing`) |
| Migration 0029 | `settlement_entries`, `autopay_mandates`, `autopay_debits`; `memberships.primary_membership_id`; `products.family`; no-update/no-delete triggers on `settlement_entries`; tenant guards for the three new tables and the new membership reference |
| Tests | `s04-round2.integration.test.ts` (14); domain `family.test.ts` (20), `settlement.test.ts` (15), `autopay.test.ts` (9); tenant guards now count 129 tables; IDOR and authorization gates map `dependentMemberId` |

### Endpoints (all under the billing licence; refusals are 412 with `error.details.code`)

| Route | Who | Answer |
|---|---|---|
| `GET /v1/admin/billing/members/:memberId/family` | `member.view` | `FamilyView` |
| `POST /v1/admin/billing/members/:memberId/family/dependents` `{memberId, reason}` + `Idempotency-Key` | `membership.manage` | 201 `{family, linkedMembershipId, message}` |
| `POST /v1/admin/billing/members/:memberId/family/dependents/:dependentMemberId/remove` `{reason}` | `membership.manage` | `{family, message}` |
| `GET` / `PUT /v1/admin/billing/settlement-settings` `{mode, perVisitMinor}` | `billing.view` / `settings.manage` | `SettlementSettingsView` |
| `GET /v1/admin/billing/settlements?fromMonth=YYYY-MM&toMonth=YYYY-MM[&branchId]` (24 months at most) | `billing.view` and `report.view` | `SettlementReport` |
| `GET` / `PUT /v1/admin/billing/autopay-settings` `{enabled, maxDebitMinor}` | `billing.view` / `settings.manage` | `AutopaySettingsView` |
| `GET /v1/admin/billing/members/:memberId/autopay` | `billing.view` | `AutopayView` |
| `POST /v1/admin/billing/members/:memberId/autopay/cancel` `{reason?}` | `billing.record_payment` | `AutopayView` |
| `GET /v1/member/billing/membership/family` | the member | `FamilyView` |
| `GET /v1/member/billing/autopay` | the member | `AutopayView` |
| `POST /v1/member/billing/autopay` `{consent: true}` + `Idempotency-Key` | the member | 201 new, 200 existing: `AutopayView` |
| `POST /v1/member/billing/autopay/confirm` (mock approval) | the member | `AutopayView` |
| `POST /v1/member/billing/autopay/cancel` `{reason?}` | the member | `AutopayView` |

Refusal codes: `FAMILY_NOT_ALLOWED`, `FAMILY_FULL`, `FAMILY_HAS_MEMBERSHIP`, `FAMILY_SELF`, `FAMILY_PRIMARY_IS_DEPENDENT`,
`FAMILY_PRIMARY_STATE`, `FAMILY_TERM_ENDED`, `FAMILY_DEPENDENT`, `FAMILY_HAS_DEPENDENTS`, `AUTOPAY_DISABLED`,
`AUTOPAY_LIMIT_NOT_SET`, `AUTOPAY_NO_PROVIDER`, `AUTOPAY_NO_MEMBERSHIP`, `AUTOPAY_NOT_APPROVED`.

## Policy fields and their defaults

| Field | Stored in | Default | Round |
|---|---|---|---|
| `freeze.allowed`, `maxDaysPerTerm`, `minDaysPerFreeze`, `extendsExpiry`, `feeMinor` (pause-days wallet) | plan | as the plan was saved; a plan that allows no freeze allows no pause | 1 |
| `transfer.branch` `{allowed, maxPerTerm, minGapDays, feeMinor}` | plan | `{false, 0, 0, 0}` | 1 |
| `transfer.person` `{allowed, feeMinor}` | plan | `{false, 0}` | 1 |
| `planChange` `{upgradeAllowed, downgradeAllowed}` | plan | `{false, false}` | 1 |
| `access.network` `{mode, branchIds, visitsElsewhere}` | plan | absent: home branch only | 1 |
| `access.visitsPerWeek` | plan | null: no cap | 1 |
| `dunningSchedule` (offsets in days) | gym (`tenants.policy`) | `[0, 3, 7, 14]` | 1 |
| `family` `{allowed, maxMembers}` (payer counted; 1 to 20) | plan | `{false, 1}`: one person | 2 |
| `settlement` `{mode: 'off' \| 'per_visit', perVisitMinor}` | gym (`tenants.policy`) | `{off, 0}`: no entries | 2 |
| `autopay` `{enabled, maxDebitMinor}` | gym (`tenants.policy`) | `{false, 0}`: no mandates, no debits | 2 |

## Decisions and judgement calls (round 2)

- **Family.** A dependent's linked membership never has dates of its own: it copies the payer's state, end date, pause,
  grace and cancellation dates whenever dates are reconciled (reads, door, jobs), so pausing the payer pauses the
  family and the door follows. "Today" for a family is the payer's home-branch day. Only a payer whose membership is
  `active` or `frozen` can add someone. A linked membership costs 0 and has auto-renew off. A dependent cannot pause,
  freeze, transfer, change plan or take out autopay; a payer with dependents cannot give the plan away or change plan.
  Removal cancels the linked membership today, no refund, audited `membership.family_member_removed` with
  `refundMinor: 0`.
- **Settlement.** Written only for an admitted visit under a plan rule that lets the member in elsewhere (`listed_branch`,
  `all_branches`, `granted_branch`, `network_visit`). Overrides do not settle: reception let the member in against the
  rules, and the audit log is the record. The amount is fixed when the visit happens; the month is the visited branch's
  local month. The report needs `report.view` as well as `billing.view`, so reception (who has billing but not reports)
  does not see branch-to-branch money.
- **Autopay.** See ADR 0007. The next term starts on the due date (the day after the old term ends), not the day the
  debit ran. A paid renewal ends the old term (`expired`, event "Renewed by autopay") even if it was in its grace days.
  The debit limit is the lower of the mandate's and the gym's current setting. A notice that could not be delivered
  means no debit. Cancelling a mandate always works, even with autopay turned off.

## Owner decisions still needed

- Whether to sell family plans, on which plans, at what price and for how many people.
- Whether branches settle with each other, and the per-visit rate.
- Whether to offer real autopay at all; then a provider, limits, and a legal review (ADR 0007, "Revisit when").

## Not done or not tested

- Screens. Round 1: console pause, branch and person transfer, plan change and credit notes on the member page, and
  the plan rules editor; member app Pause days, Move branch and Credit notes. Round 2: console Family and Autopay
  sections on the member page (shown once the member has a membership that is not waiting for payment), family
  rules in the plan rules editor, a Branch settlement panel on the Billing screen (billing and reports permissions)
  and a Settings → Billing editor for settlement and autopay (owner only); member app "Who is on my plan" (read
  only) and Autopay (consent tick, test-mode approve step, cancel). Every one has component tests; all round 2 copy
  is in English and Hindi, and the Hindi was drafted in the build and needs a native speaker's review.
- Autopay screens say "Test mode only" everywhere and never touch money, because the mock is all there is (ADR 0007).
- Renewals do not carry dependents over (K-14). Settlement has no correcting entry or export, and its report is a
  panel on the Billing screen, not a Reports screen (K-15).
- Autopay is a mock only and absent in production (K-16). No real provider, webhooks, or RBI AFA flow.
- The settlement entry is tested on the desk check-in and the staff pass scan; the door reader route
  (`/v1/door/scan`) runs the same `scanSignedPass` code but has no settlement test of its own.
- Playwright e2e: round 1 has `e2e/specs/member-pause.spec.ts` and `e2e/specs/staff-transfer.spec.ts`. The round 2
  flows (family, settlement, autopay) have no e2e; they are covered by API and component tests only.
