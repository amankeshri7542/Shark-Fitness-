import { and, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { AutopayDebitRecord, AutopayMandateRecord, AutopaySettings, AutopaySettingsView, AutopayView, Product } from '@shark/contracts';
import { autopaySettingsOf, autopayStep, checkDebit, formatMoney, renewalDueOn, totalsFor } from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchTimeZone } from '../lib/branch-time.js';
import { requirePermission, type RequestContext } from '../lib/context.js';
import { AppError, notFound } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { log } from '../lib/observability.js';
import { resolveMandateProvider, type MandateProvider } from '../lib/payment-provider.js';
import { addDays, isoDate, now } from '../lib/time.js';
import { createInvoiceForProduct, findIdempotentPayment, settleInvoicePayment } from './billing.js';
import { validateMembershipProduct } from './billing-membership.js';
import { openDunning } from './dunning.js';
import { assertNotDependent } from './family-links.js';
import { licenceCheckerFor } from './licences.js';
import { currentMembership, refusal, systemContext } from './membership-pauses.js';
import { reconcileMembershipDates } from './membership-dates.js';
import { queueNotification } from './notifications/service.js';

/**
 * UPI autopay, test mode only (S04 round 2, ADR 0007).
 *
 * The member gives a mandate (pending until they approve it, which the mock
 * lets them do on the spot); the renewal job tells them the amount the day
 * before their next term is due and, at least 24 hours later, buys the next
 * term and debits it through the mock provider. The money path is the
 * ordinary one: a membership in `pending_payment`, an invoice, and
 * `settleInvoicePayment` when the provider says yes. A refusal leaves the
 * invoice unpaid and opens dunning, which chases it as it chases any other.
 *
 * Off until the owner turns it on (`tenants.policy.autopay`), with a per-debit
 * limit of zero until they set one. In production there is no mandate provider
 * at all (lib/payment-provider.ts), so nothing here can run there.
 */

type MemberRow = typeof schema.members.$inferSelect;
type MandateRow = typeof schema.autopayMandates.$inferSelect;
type DebitRow = typeof schema.autopayDebits.$inferSelect;
type MembershipRow = typeof schema.memberships.$inferSelect;

const POLICY_KEY = 'autopay';
const LIVE_MANDATE_STATES = ['pending', 'active'];
/** A term in one of these states is not renewed by autopay. */
const NOT_RENEWED_STATES = ['cancelled', 'cancel_scheduled', 'suspended', 'pending_payment', 'draft'];

function tenantRow(tenantId: string): { policy: Record<string, unknown>; currency: string } {
  const tenant = db
    .select({ policy: schema.tenants.policy, currency: schema.tenants.currency })
    .from(schema.tenants)
    .where(eq(schema.tenants.id, tenantId))
    .get();
  if (!tenant) throw notFound('That gym');
  return { policy: (tenant.policy ?? {}) as Record<string, unknown>, currency: tenant.currency };
}

export function autopaySettingsFor(tenantId: string): AutopaySettings {
  return autopaySettingsOf(tenantRow(tenantId).policy);
}

/* ——— Settings ——————————————————————————————————————————————— */

export function autopaySettings(ctx: RequestContext): AutopaySettingsView {
  requirePermission(ctx, 'billing.view');
  const { policy, currency } = tenantRow(ctx.tenantId);
  return {
    ...autopaySettingsOf(policy),
    source: policy[POLICY_KEY] ? 'tenant' : 'default',
    provider: 'mock',
    testMode: true,
    currency,
  };
}

export function updateAutopaySettings(ctx: RequestContext, input: AutopaySettings): AutopaySettingsView {
  requirePermission(ctx, 'settings.manage');
  if (input.enabled && !resolveMandateProvider()) {
    throw refusal('Autopay has no mandate provider on this server. Only the test-mode mock exists, and it is not available in production.', 'AUTOPAY_NO_PROVIDER');
  }
  const { policy } = tenantRow(ctx.tenantId);
  const before = autopaySettingsOf(policy);
  const next: AutopaySettings = { enabled: input.enabled, maxDebitMinor: input.maxDebitMinor };
  transact(() => {
    db.update(schema.tenants)
      .set({ policy: { ...policy, [POLICY_KEY]: next } as never, updatedAt: now() })
      .where(eq(schema.tenants.id, ctx.tenantId))
      .run();
    audit(ctx, {
      action: 'tenant.autopay_settings_updated',
      entityType: 'tenant',
      entityId: ctx.tenantId,
      entityLabel: 'UPI autopay (test mode)',
      before,
      after: { ...next, provider: 'mock', testMode: true },
    });
  });
  return autopaySettings(ctx);
}

/* ——— Reading ———————————————————————————————————————————————— */

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

function liveMandate(tenantId: string, memberId: string): MandateRow | undefined {
  return db
    .select()
    .from(schema.autopayMandates)
    .where(and(
      eq(schema.autopayMandates.tenantId, tenantId),
      eq(schema.autopayMandates.memberId, memberId),
      inArray(schema.autopayMandates.state, LIVE_MANDATE_STATES),
    ))
    .orderBy(desc(schema.autopayMandates.createdAt), desc(schema.autopayMandates.id))
    .get();
}

function latestMandate(tenantId: string, memberId: string): MandateRow | undefined {
  return (
    liveMandate(tenantId, memberId) ??
    db
      .select()
      .from(schema.autopayMandates)
      .where(and(eq(schema.autopayMandates.tenantId, tenantId), eq(schema.autopayMandates.memberId, memberId)))
      .orderBy(desc(schema.autopayMandates.createdAt), desc(schema.autopayMandates.id))
      .get()
  );
}

/** The member's latest own term (never a family dependent's linked one). */
function latestOwnTerm(tenantId: string, memberId: string): MembershipRow | undefined {
  return db
    .select()
    .from(schema.memberships)
    .where(and(
      eq(schema.memberships.tenantId, tenantId),
      eq(schema.memberships.memberId, memberId),
      isNull(schema.memberships.primaryMembershipId),
      ne(schema.memberships.state, 'draft'),
    ))
    .orderBy(desc(schema.memberships.startedOn), desc(schema.memberships.createdAt), desc(schema.memberships.id))
    .get();
}

function mandateRecord(row: MandateRow): AutopayMandateRecord {
  return {
    id: row.id,
    state: row.state as AutopayMandateRecord['state'],
    provider: 'mock',
    maxAmountMinor: row.maxAmountMinor,
    currency: row.currency,
    createdAt: new Date(row.createdAt).toISOString(),
    confirmedAt: iso(row.confirmedAt),
    cancelledAt: iso(row.cancelledAt),
    cancelReason: row.cancelReason,
  };
}

function debitRecord(row: DebitRow): AutopayDebitRecord {
  return {
    id: row.id,
    dueOn: row.dueOn,
    amountMinor: row.amountMinor,
    currency: row.currency,
    state: row.state as AutopayDebitRecord['state'],
    notifiedAt: new Date(row.notifiedAt).toISOString(),
    attemptedAt: iso(row.attemptedAt),
    invoiceId: row.invoiceId,
    paymentId: row.paymentId,
    failureCode: row.failureCode,
  };
}

export function autopayView(tenantId: string, memberId: string): AutopayView {
  const settings = autopaySettingsFor(tenantId);
  const mandate = latestMandate(tenantId, memberId);
  const term = latestOwnTerm(tenantId, memberId);
  const nextDueOn =
    mandate && LIVE_MANDATE_STATES.includes(mandate.state) && term?.endsOn && !NOT_RENEWED_STATES.includes(term.state)
      ? renewalDueOn(term.endsOn)
      : null;
  const debits = db
    .select()
    .from(schema.autopayDebits)
    .where(and(eq(schema.autopayDebits.tenantId, tenantId), eq(schema.autopayDebits.memberId, memberId)))
    .orderBy(desc(schema.autopayDebits.dueOn), desc(schema.autopayDebits.createdAt))
    .limit(12)
    .all();
  return {
    enabled: settings.enabled,
    testMode: true,
    mandate: mandate ? mandateRecord(mandate) : null,
    nextDueOn,
    debits: debits.map(debitRecord),
  };
}

/* ——— The member's mandate ——————————————————————————————————— */

function requireAutopayOn(tenantId: string): { settings: AutopaySettings; provider: MandateProvider } {
  const settings = autopaySettingsFor(tenantId);
  if (!settings.enabled) throw refusal('Autopay is not turned on at this gym.', 'AUTOPAY_DISABLED');
  const provider = resolveMandateProvider();
  if (!provider) throw refusal('Autopay has no mandate provider on this server.', 'AUTOPAY_NO_PROVIDER');
  return { settings, provider };
}

/**
 * The member gives a mandate. Idempotent twice over: the provider is asked
 * with a reference derived from the request's key, and a member who already
 * has a pending or active mandate gets that one back.
 */
export async function createMandate(
  ctx: RequestContext,
  member: MemberRow,
  idempotencyKey: string,
): Promise<{ created: boolean; view: AutopayView }> {
  const { settings, provider } = requireAutopayOn(ctx.tenantId);
  if (settings.maxDebitMinor <= 0) {
    throw refusal('The gym has not set the most autopay may take in one debit yet.', 'AUTOPAY_LIMIT_NOT_SET');
  }
  const existing = liveMandate(ctx.tenantId, member.id);
  if (existing) return { created: false, view: autopayView(ctx.tenantId, member.id) };

  const membership = currentMembership(ctx.tenantId, member.id);
  if (!membership) throw refusal('Autopay renews a membership, and you have none running.', 'AUTOPAY_NO_MEMBERSHIP');
  assertNotDependent(membership, 'use autopay');

  const { currency } = tenantRow(ctx.tenantId);
  // Network-shaped call first, outside any transaction (lib/payment-provider.ts).
  const providerMandate = await provider.createMandate({
    reference: `${ctx.tenantId}:${member.id}:${idempotencyKey}`,
    maxAmountMinor: settings.maxDebitMinor,
    currency,
  });

  const atMs = now();
  const created = transact(() => {
    if (liveMandate(ctx.tenantId, member.id)) return false;
    const mandateId = id('mdt');
    const inserted = db.insert(schema.autopayMandates)
      .values({
        id: mandateId,
        tenantId: ctx.tenantId,
        memberId: member.id,
        provider: provider.name,
        providerRef: providerMandate.providerRef,
        state: 'pending',
        maxAmountMinor: settings.maxDebitMinor,
        currency,
        activeOn: null,
        createdById: ctx.userId,
        confirmedAt: null,
        cancelledAt: null,
        cancelledById: null,
        cancelReason: null,
        createdAt: atMs,
        updatedAt: atMs,
      })
      .onConflictDoNothing()
      .run();
    if (inserted.changes === 0) return false;
    audit(ctx, {
      action: 'autopay.mandate_created',
      entityType: 'member',
      entityId: member.id,
      entityLabel: member.memberNo,
      after: { mandateId, provider: provider.name, testMode: true, maxAmountMinor: settings.maxDebitMinor, currency, consent: true },
    });
    return true;
  });
  return { created, view: autopayView(ctx.tenantId, member.id) };
}

/** The member approves the mandate. In the mock this stands in for their UPI app. */
export async function confirmMandate(ctx: RequestContext, member: MemberRow): Promise<AutopayView> {
  const { provider } = requireAutopayOn(ctx.tenantId);
  const mandate = liveMandate(ctx.tenantId, member.id);
  if (!mandate) throw notFound('Your autopay mandate');
  if (mandate.state === 'active') return autopayView(ctx.tenantId, member.id);

  const confirmed = await provider.confirmMandate(mandate.providerRef);
  if (confirmed.state !== 'active') {
    throw refusal('The mandate was not approved.', 'AUTOPAY_NOT_APPROVED');
  }
  const atMs = now();
  const activeOn = isoDate(atMs, branchTimeZone(ctx.tenantId, member.homeBranchId));
  transact(() => {
    const moved = db.update(schema.autopayMandates)
      .set({ state: 'active', activeOn, confirmedAt: atMs, updatedAt: atMs })
      .where(and(eq(schema.autopayMandates.id, mandate.id), eq(schema.autopayMandates.state, 'pending')))
      .run();
    if (moved.changes === 0) return;
    audit(ctx, {
      action: 'autopay.mandate_confirmed',
      entityType: 'member',
      entityId: member.id,
      entityLabel: member.memberNo,
      before: { state: 'pending' },
      after: { mandateId: mandate.id, state: 'active', activeOn },
    });
  });
  return autopayView(ctx.tenantId, member.id);
}

/**
 * Cancel the live mandate. Works whether or not autopay is still turned on: a
 * member can always withdraw consent. Debits already notified but not yet
 * taken are skipped.
 */
export async function cancelMandate(
  ctx: RequestContext,
  member: MemberRow,
  input: { reason: string | null; by: 'member' | 'staff' },
): Promise<AutopayView> {
  const mandate = liveMandate(ctx.tenantId, member.id);
  if (!mandate) throw notFound('An autopay mandate');
  const provider = resolveMandateProvider();
  if (provider) await provider.cancelMandate(mandate.providerRef);

  const atMs = now();
  const reason = input.reason ?? (input.by === 'member' ? 'Cancelled by the member' : 'Cancelled by staff');
  transact(() => {
    const moved = db.update(schema.autopayMandates)
      .set({ state: 'cancelled', cancelledAt: atMs, cancelledById: ctx.userId, cancelReason: reason, updatedAt: atMs })
      .where(and(eq(schema.autopayMandates.id, mandate.id), inArray(schema.autopayMandates.state, LIVE_MANDATE_STATES)))
      .run();
    if (moved.changes === 0) return;
    db.update(schema.autopayDebits)
      .set({ state: 'skipped', failureCode: 'mandate_cancelled', updatedAt: atMs })
      .where(and(eq(schema.autopayDebits.mandateId, mandate.id), eq(schema.autopayDebits.state, 'notified')))
      .run();
    audit(ctx, {
      action: 'autopay.mandate_cancelled',
      entityType: 'member',
      entityId: member.id,
      entityLabel: member.memberNo,
      reason,
      before: { state: mandate.state },
      after: { mandateId: mandate.id, state: 'cancelled', by: input.by },
    });
  });
  return autopayView(ctx.tenantId, member.id);
}

/* ——— The renewal job ——————————————————————————————————————— */

export interface AutopayRunSummary {
  provider: boolean;
  tenants: number;
  notified: number;
  debited: number;
  failed: number;
  skipped: number;
  errors: number;
}

/** What the member would pay for their next term now: the plan's price and tax today. */
function renewalAmount(product: typeof schema.products.$inferSelect): number {
  return totalsFor([{ quantity: 1, unitMinor: product.priceMinor, taxRateBp: product.taxRateBp }]).totalMinor;
}

function skipDebit(debitId: string, code: string, atMs: number): void {
  db.update(schema.autopayDebits)
    .set({ state: 'skipped', failureCode: code, updatedAt: atMs })
    .where(eq(schema.autopayDebits.id, debitId))
    .run();
}

function noticeText(amountMinor: number, currency: string, dueOn: string, planName: string): { title: string; body: string } {
  return {
    title: `Autopay on ${dueOn}`,
    body:
      `Your autopay mandate (test mode) will take ${formatMoney(amountMinor, currency)} on ${dueOn} to renew ${planName}. ` +
      'Cancel autopay in the app before then if you do not want this.',
  };
}

/**
 * One pass over every gym with autopay on and the billing module licensed.
 * Safe to run again at any moment: each debit is one row per mandate and due
 * date, claimed by a conditional update before anything is bought, and the
 * provider is asked with the debit's id as its key.
 */
export async function runAutopay(atMs = now()): Promise<AutopayRunSummary> {
  const summary: AutopayRunSummary = { provider: false, tenants: 0, notified: 0, debited: 0, failed: 0, skipped: 0, errors: 0 };
  const provider = resolveMandateProvider();
  if (!provider) return summary;
  summary.provider = true;
  const billingLicensed = licenceCheckerFor('billing', atMs);

  const tenants = db.select({ id: schema.tenants.id, policy: schema.tenants.policy }).from(schema.tenants).all();
  for (const tenant of tenants) {
    const settings = autopaySettingsOf((tenant.policy ?? {}) as Record<string, unknown>);
    if (!settings.enabled || !billingLicensed(tenant.id)) continue;
    summary.tenants += 1;
    const mandates = db
      .select()
      .from(schema.autopayMandates)
      .where(and(eq(schema.autopayMandates.tenantId, tenant.id), eq(schema.autopayMandates.state, 'active')))
      .all();
    for (const mandate of mandates) {
      try {
        const outcome = await runMandate(provider, settings, mandate, atMs);
        if (outcome) summary[outcome] += 1;
      } catch (err) {
        summary.errors += 1;
        log('error', 'autopay_mandate_failed', { tenantId: tenant.id, mandateId: mandate.id, error: String(err) });
      }
    }
  }
  return summary;
}

type MandateOutcome = 'notified' | 'debited' | 'failed' | 'skipped' | null;

async function runMandate(
  provider: MandateProvider,
  settings: AutopaySettings,
  mandate: MandateRow,
  atMs: number,
): Promise<MandateOutcome> {
  const tenantId = mandate.tenantId;
  const member = db.select().from(schema.members)
    .where(and(eq(schema.members.tenantId, tenantId), eq(schema.members.id, mandate.memberId))).get();
  if (!member || !mandate.activeOn) return null;

  // A debit claimed on an earlier pass whose provider answer never landed.
  const stuck = db.select().from(schema.autopayDebits)
    .where(and(eq(schema.autopayDebits.mandateId, mandate.id), eq(schema.autopayDebits.state, 'charging'))).get();
  if (stuck) return charge(provider, mandate, member, stuck);

  reconcileMembershipDates(member.id);
  const term = latestOwnTerm(tenantId, member.id);
  const zone = branchTimeZone(tenantId, member.homeBranchId);
  const today = isoDate(atMs, zone);

  if (!term?.endsOn || NOT_RENEWED_STATES.includes(term.state)) {
    // The member cancelled, a renewal is already waiting for payment, or the
    // plan has no end: a notice already given is not followed by a debit.
    db.update(schema.autopayDebits)
      .set({ state: 'skipped', failureCode: 'nothing_to_renew', updatedAt: atMs })
      .where(and(eq(schema.autopayDebits.mandateId, mandate.id), eq(schema.autopayDebits.state, 'notified')))
      .run();
    return null;
  }

  const dueOn = renewalDueOn(term.endsOn);
  // A pause moved the end date after the notice: that notice no longer holds.
  db.update(schema.autopayDebits)
    .set({ state: 'skipped', failureCode: 'due_date_moved', updatedAt: atMs })
    .where(and(
      eq(schema.autopayDebits.mandateId, mandate.id),
      eq(schema.autopayDebits.state, 'notified'),
      ne(schema.autopayDebits.dueOn, dueOn),
    ))
    .run();

  const debit = db.select().from(schema.autopayDebits)
    .where(and(eq(schema.autopayDebits.mandateId, mandate.id), eq(schema.autopayDebits.dueOn, dueOn))).get();
  if (debit && debit.state !== 'notified') return null;

  const step = autopayStep({ dueOn, today, atMs, mandateActiveOn: mandate.activeOn, notifiedAtMs: debit?.notifiedAt ?? null });
  if (step.kind === 'wait') return null;

  const product = db.select().from(schema.products)
    .where(and(eq(schema.products.tenantId, tenantId), eq(schema.products.id, term.productId))).get();
  const limit = Math.min(mandate.maxAmountMinor, settings.maxDebitMinor);
  const sys = systemContext(tenantId, 'Autopay (test mode)');

  if (step.kind === 'notify') return notify({ mandate, member, term, product, dueOn, limit, atMs, sys });

  // step.kind === 'debit'
  const current = debit!;
  if (!product || product.status !== 'active') {
    skipDebit(current.id, 'plan_unavailable', atMs);
    return 'skipped';
  }
  const amountMinor = renewalAmount(product);
  const check = checkDebit({ amountMinor, notifiedAmountMinor: current.amountMinor, maxAmountMinor: limit });
  if (!check.ok) {
    skipDebit(current.id, check.code, atMs);
    return 'skipped';
  }

  // Claim the debit and buy the next term in one transaction. The next term
  // starts the day the old one's successor is due, not today, so a debit
  // that runs a day late does not shorten what was paid for.
  type Claim = { ok: true } | { ok: false; code: string };
  let claim: Claim;
  try {
    claim = transact((): Claim => {
      const claimed = db.update(schema.autopayDebits)
        .set({ state: 'charging', attemptedAt: atMs, updatedAt: atMs })
        .where(and(eq(schema.autopayDebits.id, current.id), eq(schema.autopayDebits.state, 'notified')))
        .run();
      if (claimed.changes === 0) return { ok: false, code: 'claimed' };
      validateMembershipProduct(member, product, true);
      const membershipId = id('msh');
      db.insert(schema.memberships)
        .values({
          id: membershipId,
          tenantId,
          memberId: member.id,
          productId: product.id,
          productName: product.name,
          productSnapshot: product as unknown as Product,
          state: 'pending_payment',
          startedOn: dueOn,
          endsOn: product.durationDays ? addDays(dueOn, product.durationDays) : null,
          autoRenew: true,
          priceMinor: product.priceMinor,
          currency: product.currency,
          freezeDaysUsed: 0,
          freezeStartedOn: null,
          graceEndsOn: null,
          cancelEffectiveOn: null,
          previousMembershipId: term.id,
          version: 1,
          createdAt: atMs,
          updatedAt: atMs,
        })
        .run();
      const invoice = createInvoiceForProduct({
        ctx: sys,
        memberId: member.id,
        branchId: member.homeBranchId,
        product: product as unknown as Product,
        refType: 'membership',
        refId: membershipId,
      });
      if (invoice.totalMinor !== current.amountMinor) throw new AmountChanged();
      db.update(schema.autopayDebits)
        .set({ invoiceId: invoice.invoiceId, newMembershipId: membershipId, updatedAt: atMs })
        .where(eq(schema.autopayDebits.id, current.id))
        .run();
      audit(sys, {
        action: 'membership.renewed',
        entityType: 'member',
        entityId: member.id,
        entityLabel: member.memberNo,
        after: { productId: product.id, invoiceId: invoice.invoiceId, previousMembershipId: term.id, autopayDebitId: current.id, startedOn: dueOn },
      });
      return { ok: true };
    });
  } catch (err) {
    if (err instanceof AmountChanged) {
      skipDebit(current.id, 'amount_changed', atMs);
      return 'skipped';
    }
    if (err instanceof AppError) {
      skipDebit(current.id, 'plan_unavailable', atMs);
      return 'skipped';
    }
    throw err;
  }
  if (!claim.ok) return null;

  const claimed = db.select().from(schema.autopayDebits).where(eq(schema.autopayDebits.id, current.id)).get()!;
  return charge(provider, mandate, member, claimed);
}

class AmountChanged extends Error {}

function notify(input: {
  mandate: MandateRow;
  member: MemberRow;
  term: MembershipRow;
  product: typeof schema.products.$inferSelect | undefined;
  dueOn: string;
  limit: number;
  atMs: number;
  sys: RequestContext;
}): MandateOutcome {
  const { mandate, member, term, product, dueOn, limit, atMs, sys } = input;
  const amountMinor = product ? renewalAmount(product) : 0;
  const limitCheck = checkDebit({ amountMinor, notifiedAmountMinor: amountMinor, maxAmountMinor: limit });
  const skipCode: string | null =
    !product || product.status !== 'active'
      ? 'plan_unavailable'
      : !member.userId
        ? 'no_notice_recipient'
        : limitCheck.ok
          ? null
          : limitCheck.code;

  return transact((): MandateOutcome => {
    const debitId = id('apd');
    const inserted = db.insert(schema.autopayDebits)
      .values({
        id: debitId,
        tenantId: mandate.tenantId,
        mandateId: mandate.id,
        memberId: member.id,
        membershipId: term.id,
        dueOn,
        amountMinor,
        currency: product?.currency ?? mandate.currency,
        state: skipCode ? 'skipped' : 'notified',
        notificationDeliveryId: null,
        notifiedAt: atMs,
        attemptedAt: null,
        invoiceId: null,
        newMembershipId: null,
        paymentId: null,
        providerRef: null,
        failureCode: skipCode,
        createdAt: atMs,
        updatedAt: atMs,
      })
      .onConflictDoNothing()
      .run();
    if (inserted.changes === 0) return null;

    if (member.userId) {
      const text = skipCode
        ? {
            title: 'Autopay will not renew this time',
            body: `Your membership ends on ${term.endsOn}. Autopay (test mode) cannot renew it this time, so please renew at the desk or in the app.`,
          }
        : noticeText(amountMinor, product!.currency, dueOn, product!.name);
      const queued = queueNotification({
        tenantId: mandate.tenantId,
        userId: member.userId,
        memberId: member.id,
        branchId: member.homeBranchId,
        channel: 'in_app',
        purpose: 'transactional',
        source: 'autopay',
        sourceId: debitId,
        dedupeKey: `autopay:${debitId}:pre_debit`,
        kind: 'billing',
        title: text.title,
        body: text.body,
        link: '/billing',
      }, atMs);
      db.update(schema.autopayDebits).set({ notificationDeliveryId: queued.deliveryId }).where(eq(schema.autopayDebits.id, debitId)).run();
      // No notice that reached nobody counts as notice.
      if (!skipCode && (queued.state === 'failed' || queued.state === 'suppressed')) {
        skipDebit(debitId, 'notice_not_delivered', atMs);
      }
    }
    audit(sys, {
      action: skipCode ? 'autopay.debit_skipped' : 'autopay.pre_debit_notified',
      entityType: 'member',
      entityId: member.id,
      entityLabel: member.memberNo,
      reason: skipCode,
      after: { debitId, mandateId: mandate.id, dueOn, amountMinor, testMode: true },
    });
    return skipCode ? 'skipped' : 'notified';
  });
}

/**
 * Ask the provider for the money (outside any transaction), then record the
 * answer. The provider is keyed by the debit's id, so a resumed debit can
 * never be charged twice.
 */
async function charge(provider: MandateProvider, mandate: MandateRow, member: MemberRow, debit: DebitRow): Promise<MandateOutcome> {
  if (!debit.invoiceId) return null;
  const result = await provider.chargeMandate({
    providerRef: mandate.providerRef,
    amountMinor: debit.amountMinor,
    currency: debit.currency,
    idempotencyKey: debit.id,
  });
  const atMs = now();
  const sys = systemContext(mandate.tenantId, 'Autopay (test mode)');

  return transact((): MandateOutcome => {
    const fresh = db.select().from(schema.autopayDebits).where(eq(schema.autopayDebits.id, debit.id)).get();
    if (!fresh || fresh.state !== 'charging') return null;
    const invoice = db.select().from(schema.invoices)
      .where(and(eq(schema.invoices.tenantId, mandate.tenantId), eq(schema.invoices.id, debit.invoiceId!))).get();
    if (!invoice) return null;

    if (!result.ok) {
      db.update(schema.autopayDebits)
        .set({ state: 'failed', failureCode: result.code, updatedAt: atMs })
        .where(eq(schema.autopayDebits.id, debit.id))
        .run();
      if (!invoice.voided && invoice.totalMinor > invoice.paidMinor) {
        openDunning(sys, { invoiceId: invoice.id, reason: `autopay_${result.code}` });
      }
      audit(sys, {
        action: 'autopay.debit_failed',
        entityType: 'invoice',
        entityId: invoice.id,
        entityLabel: invoice.number,
        reason: result.code,
        after: { debitId: debit.id, mandateId: mandate.id, dueOn: debit.dueOn, amountMinor: debit.amountMinor, dunning: true },
      });
      return 'failed';
    }

    const key = `autopay:${debit.id}`;
    let paymentId = findIdempotentPayment(mandate.tenantId, key)?.id ?? null;
    if (!paymentId && !invoice.voided && invoice.totalMinor > invoice.paidMinor) {
      paymentId = settleInvoicePayment({
        ctx: sys,
        invoice,
        amountMinor: invoice.totalMinor - invoice.paidMinor,
        method: 'upi',
        provider: 'mock',
        providerRef: result.paymentRef,
        idempotencyKey: key,
        recordedByName: 'Autopay (test mode)',
        note: 'UPI autopay, test mode: mock provider, no money moved',
        source: 'provider',
      }).paymentId;
    }

    // The renewal is paid: the term it renews is over (it may still be in its
    // grace days, which exist for members who have not paid).
    const previous = db.select().from(schema.memberships).where(eq(schema.memberships.id, debit.membershipId)).get();
    if (previous && ['active', 'grace'].includes(previous.state)) {
      db.update(schema.memberships)
        .set({ state: 'expired', graceEndsOn: null, updatedAt: atMs, version: previous.version + 1 })
        .where(eq(schema.memberships.id, previous.id))
        .run();
      db.insert(schema.membershipEvents)
        .values({
          id: id('mev'),
          tenantId: mandate.tenantId,
          membershipId: previous.id,
          fromState: previous.state,
          toState: 'expired',
          reason: 'Renewed by autopay (test mode)',
          actorId: null,
          actorName: sys.name,
          source: 'system',
          effectiveAt: atMs,
        })
        .run();
    }

    db.update(schema.autopayDebits)
      .set({ state: 'succeeded', paymentId, providerRef: result.paymentRef, failureCode: null, updatedAt: atMs })
      .where(eq(schema.autopayDebits.id, debit.id))
      .run();
    audit(sys, {
      action: 'autopay.debit_succeeded',
      entityType: 'invoice',
      entityId: invoice.id,
      entityLabel: invoice.number,
      after: { debitId: debit.id, mandateId: mandate.id, dueOn: debit.dueOn, amountMinor: debit.amountMinor, paymentId, testMode: true, member: member.memberNo },
    });
    return 'debited';
  });
}
