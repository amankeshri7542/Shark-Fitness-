# ADR 0007: UPI autopay as a test-mode mock only, behind a setting that is off

Date: 14 Dec 2026 (IST). Status: accepted. Phase: S04 (round 2).
Supersedes, in part: [ADR-003](../ADR-003-payment-provider.md) decision 7 ("no stored instruments and no mandates"),
**only** for the test-mode mock described here. Everything else in ADR-003, including "no real mandates", stands.

## Context

PRD-v3 asks for automatic renewal. ADR-003 decided in P02 that the product stores no instruments and no mandates, and
said that adding mandates is a new decision needing stored-instrument consent, the RBI e-mandate rules and a charge
operation on the provider port. S04 asks for the renewal flow to exist end to end so it can be built, tested and shown,
without anyone being charged.

The parts of a real mandate that are **not** engineering decisions, and are not made here:

- **Whether to offer autopay at all**, at what limit, for which plans: the owner's (PRD-v3 §13).
- **Which provider** (Razorpay subscriptions/recurring payments, a bank's e-mandate, another aggregator), its fees and
  its contract.
- **The RBI e-mandate rules** as they stand when it goes live. They require a pre-debit notification and an additional
  factor of authentication (AFA) for debits above a limit RBI sets per category. Those limits have been changed by
  circular more than once; this record deliberately does not write any value down, and the code holds none. Whoever
  connects a real provider must read the current circulars and the provider's implementation of them.
- **A legal review** of the consent text, the notice, cancellation and refunds for failed or disputed debits.

## Decision

1. **A mandate port beside the payment port.** `lib/payment-provider.ts` gains `MandateProvider`
   (`createMandate`, `confirmMandate`, `cancelMandate`, `chargeMandate`), async like a real provider and never called
   inside a transaction. Each operation is idempotent on the reference or key it is given.
2. **One implementation: `mock`.** `services/payments/mock-mandates.ts` never touches the network and moves no money.
   Tests steer its outcome (`setMockMandateOutcomeForTests`) and count real charges (`mockMandateChargesForTests`).
   `resolveMandateProvider()` returns the mock outside production and **null in production**, so a mock "debit" can
   never settle a live gym's invoice. With no provider, turning autopay on is refused (412 `AUTOPAY_NO_PROVIDER`).
3. **Off by default, per gym.** `tenants.policy.autopay = { enabled: false, maxDebitMinor: 0 }` until the owner saves
   otherwise (`PUT /v1/admin/billing/autopay-settings`, `settings.manage`, audited). While off, creating or approving a
   mandate answers 412 `AUTOPAY_DISABLED`; with a zero limit, 412 `AUTOPAY_LIMIT_NOT_SET`. Cancelling always works.
4. **The flow** (`services/autopay.ts`, job `run-autopay` every 15 minutes, billing licence required):
   - the member ticks consent (`POST /v1/member/billing/autopay`, `{consent: true}`), approves (mock: `…/confirm`);
   - the renewal falls due the day after the term ends, on the home branch's calendar; the day before, an in-app
     transactional notice gives the amount and date (`autopay_debits` row `notified`);
   - no sooner than 24 hours after the notice and on or after the due date, the debit row is claimed (`charging`), the
     next term and its invoice are created in the same transaction, the mock is asked with the debit's id as the key,
     and a yes settles the invoice through the ordinary `settleInvoicePayment` path (`provider: 'mock'`);
   - a no leaves the invoice unpaid and opens dunning; nothing retries the debit;
   - a debit over the limit, a price that changed after the notice, a cancelled term or mandate, or a pause that moved
     the due date is skipped with a code and takes nothing.
5. **One debit per mandate and due date**, enforced by a unique index and the conditional claim, so two workers or a
   re-run cannot charge twice.

## Consequences

- The renewal path is built and tested (`s04-round2.integration.test.ts`, domain `autopay.test.ts`) and can be shown in
  a test or development build. No gym can use it for real money.
- `PaymentProvider` (Razorpay) is unchanged; dunning's `submitRetry` still answers `no_stored_mandate`.
- Family plans are not renewed with their dependents: a renewal buys the payer's next term only (see PHASE-NOTES).

## Revisit when

The owner decides to offer real autopay. That needs, in order: the owner's decision and limits; a provider choice and
contract; a real `MandateProvider` with webhooks for mandate and debit status; the current RBI e-mandate rules (notice,
AFA threshold) checked against the provider; and a legal review of consent, notice and refund wording. Then this
record is superseded by a new one.
