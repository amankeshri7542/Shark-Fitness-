/**
 * The payment provider boundary.
 *
 * One port, one resolver, and the refusals that name their reason.
 *
 * `resolvePaymentProvider()` returns the Razorpay adapter only when
 * `SHARK_PAYMENT_PROVIDER=razorpay` and every credential is configured (and
 * config has already refused anything but a `rzp_test_` key). Otherwise it
 * returns null, and every caller keeps today's honest answer: member checkout
 * refuses with 412, staff record independently received funds, dunning writes
 * `no_payment_provider_configured` on each attempt.
 *
 * Network methods are async and must never run inside `transact()` — the
 * adapter refuses (db/client.ts `assertNoOpenTransaction`). The pattern is:
 * commit an intent, call the provider, record the outcome in a new
 * transaction. Signature checks are pure HMAC and stay synchronous.
 *
 * There are no stored instruments (no mandates, no saved cards, no UPI
 * Autopay), so nothing here can charge a member who is not present. Dunning
 * still asks — `submitRetry` — and is told why not.
 */

import { runtimeConfig } from './config.js';
import { createRazorpayProvider } from '../services/payments/razorpay.js';
import { mockMandateProvider } from '../services/payments/mock-mandates.js';

export interface CreateOrderRequest {
  amountMinor: number;
  currency: string;
  /** ≤ 40 characters, unique per order (Razorpay treats it as an idempotency key). */
  receipt: string;
  notes: Record<string, string>;
}

export interface ProviderOrder {
  id: string;
  amountMinor: number;
  currency: string;
  /** created | attempted | paid */
  status: string;
  receipt: string | null;
}

export type ProviderPaymentStatus = 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';

export interface ProviderPayment {
  id: string;
  orderId: string | null;
  amountMinor: number;
  currency: string;
  status: ProviderPaymentStatus;
  /** True once money was captured, including after a later refund. */
  captured: boolean;
  method: string | null;
  amountRefundedMinor: number;
  errorCode: string | null;
  errorDescription: string | null;
  errorReason: string | null;
  notes: Record<string, string>;
  createdAtMs: number;
}

export interface RefundRequest {
  paymentId: string;
  amountMinor: number;
  /** 10+ characters of [A-Za-z0-9_-]; a retry with the same key and body returns the first refund. */
  idempotencyKey: string;
  receipt: string;
  notes: Record<string, string>;
}

export interface ProviderRefund {
  id: string;
  paymentId: string;
  amountMinor: number;
  currency: string;
  status: 'pending' | 'processed' | 'failed';
  notes: Record<string, string>;
}

export interface CreatePaymentLinkRequest {
  amountMinor: number;
  currency: string;
  description: string;
  /** ≤ 40 characters, unique per link. */
  referenceId: string;
  expiresAtMs: number;
  notes: Record<string, string>;
}

export interface ProviderPaymentLink {
  id: string;
  shortUrl: string;
  /** created | partially_paid | expired | cancelled | paid */
  status: string;
  referenceId: string | null;
  amountMinor: number;
  currency: string;
  expiresAtMs: number;
  notes: Record<string, string>;
}

export interface PaymentProvider {
  readonly name: 'razorpay';
  /** Public key id handed to the browser for Checkout. Never the secret. */
  readonly keyId: string;
  createOrder(request: CreateOrderRequest): Promise<ProviderOrder>;
  verifyCheckoutSignature(input: { orderId: string; paymentId: string; signature: string }): boolean;
  verifyWebhookSignature(rawBody: string, signature: string): boolean;
  fetchPayment(paymentId: string): Promise<ProviderPayment>;
  fetchOrderPayments(orderId: string): Promise<ProviderPayment[]>;
  capturePayment(paymentId: string, amountMinor: number, currency: string): Promise<ProviderPayment>;
  refundPayment(request: RefundRequest): Promise<ProviderRefund>;
  createPaymentLink(request: CreatePaymentLinkRequest): Promise<ProviderPaymentLink>;
  /** The link and the ids of payments made through it. */
  fetchPaymentLink(linkId: string): Promise<ProviderPaymentLink & { paymentIds: string[] }>;
  fetchPaymentsForReconciliation(window: { fromMs: number; toMs: number }): Promise<ProviderPayment[]>;
}

/** What went wrong talking to the provider. `timeout` and `network` mean the
 *  outcome is unknown; `http` means the provider answered and refused. */
export class ProviderError extends Error {
  readonly kind: 'timeout' | 'network' | 'http';
  readonly status: number | null;
  readonly providerCode: string | null;
  readonly description: string | null;

  constructor(
    kind: ProviderError['kind'],
    message: string,
    details: { status?: number; providerCode?: string | null; description?: string | null } = {},
  ) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.status = details.status ?? null;
    this.providerCode = details.providerCode ?? null;
    this.description = details.description ?? null;
  }
}

let configured: PaymentProvider | null | undefined;
let override: PaymentProvider | null | undefined;

/** The configured provider, or null. */
export function resolvePaymentProvider(): PaymentProvider | null {
  if (override !== undefined) return override;
  if (configured === undefined) {
    configured = runtimeConfig.payments ? createRazorpayProvider(runtimeConfig.payments.razorpay) : null;
  }
  return configured;
}

/** Tests install an adapter pointed at a local fake server (or null), and
 *  pass `undefined` to go back to configuration. */
export function setPaymentProviderForTests(provider: PaymentProvider | null | undefined): void {
  override = provider;
}

/** The reason code written onto an attempt when there is nothing to submit to.
 *  A code rather than a sentence so the console and the tests can both match
 *  on it without depending on wording. */
export const NO_PROVIDER = 'no_payment_provider_configured';

/** A provider is connected, but the member has no stored mandate or saved
 *  instrument, so there is nothing it could charge without them present. */
export const NO_STORED_MANDATE = 'no_stored_mandate';

export interface ChargeRequest {
  tenantId: string;
  invoiceId: string;
  memberId: string;
  amountMinor: number;
  currency: string;
  /** Stable per logical retry, so a provider that supports it can dedupe. */
  idempotencyKey: string;
}

export type ChargeResult =
  | { submitted: true; providerRef: string; provider: string }
  /** The provider was asked and refused, or is not there to ask. */
  | { submitted: false; reason: string; provider: string | null };

/**
 * Ask the provider to retry a charge.
 *
 * The one function the dunning worker calls. It cannot return a success that
 * did not happen, and it never touches the network: an automatic retry needs a
 * stored mandate (UPI Autopay, eMandate, saved card), and this product stores
 * none (ADR-003). With no provider the code is `no_payment_provider_configured`
 * exactly as before; with Razorpay connected it is `no_stored_mandate`, and the
 * member is pointed at Pay now in the app or a payment link instead.
 */
export function submitRetry(_request: ChargeRequest): ChargeResult {
  const provider = resolvePaymentProvider();
  if (!provider) return { submitted: false, reason: NO_PROVIDER, provider: null };
  return { submitted: false, reason: NO_STORED_MANDATE, provider: provider.name };
}

/* ——— Mandates (S04 round 2, ADR 0007) ———————————————————————————
 *
 * The mandate side of the provider boundary. ADR 0007 supersedes ADR-003's
 * "no mandates" for one thing only: a **test-mode mock** behind the gym's
 * `autopay` setting, off by default. No real mandate provider is wired up;
 * connecting one needs the owner's decision, a provider choice, the RBI
 * e-mandate rules (additional factor of authentication above the limit RBI
 * sets, pre-debit notice) checked against their current text, and a legal
 * review. Until then `resolveMandateProvider()` answers the mock outside
 * production and null in production, so a mock "debit" can never settle a
 * real gym's invoice.
 *
 * Methods are async, as a real provider's would be, and must never run inside
 * `transact()`. Each is idempotent on the reference or key it is given.
 */

export type MandateProviderState = 'pending' | 'active' | 'cancelled';

export interface CreateMandateRequest {
  /** Stable per logical request: the same reference returns the same mandate. */
  reference: string;
  maxAmountMinor: number;
  currency: string;
}

export interface ProviderMandate {
  providerRef: string;
  state: MandateProviderState;
  maxAmountMinor: number;
  currency: string;
}

export interface MandateChargeRequest {
  providerRef: string;
  amountMinor: number;
  currency: string;
  /** One debit: a second call with the same key returns the first outcome and moves no money. */
  idempotencyKey: string;
}

export type MandateChargeResult =
  | { ok: true; paymentRef: string }
  | { ok: false; code: string };

export interface MandateProvider {
  readonly name: 'mock';
  readonly testMode: true;
  createMandate(request: CreateMandateRequest): Promise<ProviderMandate>;
  /** The member approving in their UPI app; the mock lets a test or the member screen do it. */
  confirmMandate(providerRef: string): Promise<ProviderMandate>;
  cancelMandate(providerRef: string): Promise<ProviderMandate>;
  chargeMandate(request: MandateChargeRequest): Promise<MandateChargeResult>;
}

let mandateOverride: MandateProvider | null | undefined;

/** The mock outside production; null in production. */
export function resolveMandateProvider(): MandateProvider | null {
  if (mandateOverride !== undefined) return mandateOverride;
  return runtimeConfig.isProduction ? null : mockMandateProvider;
}

/** Tests may take the provider away (null) and pass `undefined` to restore it. */
export function setMandateProviderForTests(provider: MandateProvider | null | undefined): void {
  mandateOverride = provider;
}
