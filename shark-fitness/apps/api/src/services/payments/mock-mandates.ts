import { createHash } from 'node:crypto';
import type {
  CreateMandateRequest,
  MandateChargeRequest,
  MandateChargeResult,
  MandateProvider,
  ProviderMandate,
} from '../../lib/payment-provider.js';

/**
 * The mock UPI autopay provider (S04 round 2, ADR 0007). Test mode only.
 *
 * It never touches the network and never moves money. It remembers mandates
 * and debits in process memory, keyed exactly as a real provider would key
 * them, so the code that calls it has to be idempotent for the same reasons:
 *
 * - `createMandate` with a reference it has seen returns that mandate;
 * - `chargeMandate` with a key it has seen returns the first outcome and does
 *   not count a second charge.
 *
 * Tests steer the next outcomes (`setMockMandateOutcomeForTests`) and read how
 * many charges really happened (`mockMandateChargesForTests`).
 */

type ChargeOutcome = 'succeed' | 'decline';

const mandates = new Map<string, ProviderMandate>();
const byReference = new Map<string, string>();
const charges = new Map<string, MandateChargeResult>();
let chargeCount = 0;
let nextOutcome: ChargeOutcome = 'succeed';

function refFor(reference: string): string {
  return `mock_mdt_${createHash('sha256').update(reference).digest('hex').slice(0, 20)}`;
}

function known(providerRef: string): ProviderMandate {
  const mandate = mandates.get(providerRef);
  if (!mandate) throw new Error(`mock mandate provider: unknown mandate ${providerRef}`);
  return mandate;
}

export const mockMandateProvider: MandateProvider = {
  name: 'mock',
  testMode: true,

  async createMandate(request: CreateMandateRequest): Promise<ProviderMandate> {
    const existing = byReference.get(request.reference);
    if (existing) return { ...known(existing) };
    const providerRef = refFor(request.reference);
    const mandate: ProviderMandate = {
      providerRef,
      state: 'pending',
      maxAmountMinor: request.maxAmountMinor,
      currency: request.currency,
    };
    mandates.set(providerRef, mandate);
    byReference.set(request.reference, providerRef);
    return { ...mandate };
  },

  async confirmMandate(providerRef: string): Promise<ProviderMandate> {
    const mandate = known(providerRef);
    if (mandate.state === 'pending') mandate.state = 'active';
    return { ...mandate };
  },

  async cancelMandate(providerRef: string): Promise<ProviderMandate> {
    const mandate = mandates.get(providerRef);
    // A mandate this process never saw (a restart) is cancelled all the same.
    if (!mandate) return { providerRef, state: 'cancelled', maxAmountMinor: 0, currency: 'INR' };
    mandate.state = 'cancelled';
    return { ...mandate };
  },

  async chargeMandate(request: MandateChargeRequest): Promise<MandateChargeResult> {
    const seen = charges.get(request.idempotencyKey);
    if (seen) return seen;
    const mandate = mandates.get(request.providerRef);
    let result: MandateChargeResult;
    // A mandate this process has no memory of (the server restarted) is taken
    // as the database says it is: the service only charges active mandates.
    if (mandate && mandate.state !== 'active') {
      result = { ok: false, code: 'mandate_not_active' };
    } else if (mandate && request.amountMinor > mandate.maxAmountMinor) {
      result = { ok: false, code: 'over_mandate_limit' };
    } else if (nextOutcome === 'decline') {
      result = { ok: false, code: 'declined' };
    } else {
      chargeCount += 1;
      result = { ok: true, paymentRef: `mock_pay_${createHash('sha256').update(request.idempotencyKey).digest('hex').slice(0, 20)}` };
    }
    charges.set(request.idempotencyKey, result);
    return result;
  },
};

/** Tests: the outcome of every charge from now on that the mandate allows. */
export function setMockMandateOutcomeForTests(outcome: ChargeOutcome): void {
  nextOutcome = outcome;
}

/** Tests: how many charges actually succeeded (a replayed key is not counted). */
export function mockMandateChargesForTests(): number {
  return chargeCount;
}

/** Tests: forget everything, as a server restart would. */
export function resetMockMandatesForTests(): void {
  mandates.clear();
  byReference.clear();
  charges.clear();
  chargeCount = 0;
  nextOutcome = 'succeed';
}
