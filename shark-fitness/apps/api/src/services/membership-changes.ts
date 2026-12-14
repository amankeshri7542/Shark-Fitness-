import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { channels, type ChangeQuote, type Product } from '@shark/contracts';
import {
  checkBranchTransfer,
  checkPersonTransfer,
  creditNoteAmounts,
  daysRemainingInTerm,
  planChangeRulesOf,
  planSoldAt,
  prorateChange,
  totalsFor,
  transferRulesOf,
} from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchTimeZone } from '../lib/branch-time.js';
import type { RequestContext } from '../lib/context.js';
import { requestHash } from '../lib/crypto.js';
import { conflict, notFound } from '../lib/errors.js';
import { emit } from '../lib/events.js';
import { id } from '../lib/ids.js';
import { isoDate, now } from '../lib/time.js';
import { createInvoiceForCharges, type InvoiceCharge } from './billing.js';
import { creditableTaxableMinor, invoiceTaxRateBp, issueCreditNote } from './credit-notes.js';
import { actorOf, currentMembership, refusal } from './membership-pauses.js';
import { validateMembershipProduct } from './billing-membership.js';
import { assertNoDependents, assertNotDependent } from './family-links.js';

/**
 * Moving a membership (S04, PRD-v3 §5): to another branch, to another person,
 * or to another plan mid-term.
 *
 * What is allowed, how often and for what fee is the owner's decision, stored
 * on the plan (`products.transfer`, `products.plan_change`) and read from the
 * membership's frozen snapshot: a member keeps the terms they bought. Every
 * default allows nothing and charges nothing.
 *
 * Money follows proration of the days left in the term. A higher price raises
 * an invoice through the ordinary invoice path, tax split and frozen at issue;
 * a lower one issues a GST credit note against the plan's paid invoice. No
 * cash is paid out automatically.
 */

type MemberRow = typeof schema.members.$inferSelect;
type MembershipRow = typeof schema.memberships.$inferSelect;
type ProductRow = typeof schema.products.$inferSelect;
type BranchRow = typeof schema.branches.$inferSelect;
type InvoiceRow = typeof schema.invoices.$inferSelect;
type Source = 'staff' | 'member';

function memberToday(member: MemberRow): string {
  return isoDate(now(), branchTimeZone(member.tenantId, member.homeBranchId));
}

function requireMembership(member: MemberRow): MembershipRow {
  const membership = currentMembership(member.tenantId, member.id);
  if (!membership) throw notFound('A current membership');
  // A family dependent's membership follows the payer's (S04 round 2).
  assertNotDependent(membership, 'move or change plan');
  return membership;
}

function productById(tenantId: string, productId: string): ProductRow | undefined {
  return db.select().from(schema.products)
    .where(and(eq(schema.products.tenantId, tenantId), eq(schema.products.id, productId))).get();
}

function memberName(member: MemberRow): string {
  return `${member.firstName} ${member.lastName}`.trim();
}

/** The plan's own paid invoice, the one a downgrade credits. */
function creditableInvoice(tenantId: string, membershipId: string): InvoiceRow | undefined {
  return db.select().from(schema.invoices).where(and(
    eq(schema.invoices.tenantId, tenantId),
    eq(schema.invoices.refType, 'membership'),
    eq(schema.invoices.refId, membershipId),
    eq(schema.invoices.voided, false),
  )).orderBy(desc(schema.invoices.createdAt), desc(schema.invoices.id)).get();
}

function grossOf(charges: InvoiceCharge[]): number {
  if (charges.length === 0) return 0;
  return totalsFor(charges.map((charge) => ({ quantity: 1, unitMinor: charge.unitMinor, taxRateBp: charge.taxRateBp }))).totalMinor;
}

interface PricedChange {
  quote: ChangeQuote;
  charges: InvoiceCharge[];
  creditTaxableMinor: number;
  creditInvoice: InvoiceRow | null;
}

/**
 * Prices the move from the membership's plan to `target` for the days left,
 * plus any fee. A credit is capped at what the plan's paid invoice can still
 * be credited, and needs that invoice settled.
 */
function priceChange(input: {
  kind: ChangeQuote['kind'];
  member: MemberRow;
  membership: MembershipRow;
  target: ProductRow;
  fromBranchId: string | null;
  toBranchId: string | null;
  feeMinor: number;
  feeLabel: string;
}): PricedChange {
  const { member, membership, target } = input;
  const today = memberToday(member);
  const current = membership.productSnapshot;
  const samePlan = target.id === membership.productId;
  const fixedTerm = membership.endsOn !== null && current.durationDays !== null && target.durationDays !== null;
  if (!samePlan && !fixedTerm) {
    throw refusal('Only fixed-term plans can move to another plan mid-term.', 'PLAN_CHANGE_TERM');
  }
  const daysRemaining = membership.endsOn ? daysRemainingInTerm(today, membership.endsOn) : 0;
  const proration = samePlan || !fixedTerm
    ? { chargeMinor: 0, creditMinor: 0, direction: 'none' as const }
    : prorateChange({
        currentPriceMinor: membership.priceMinor,
        currentTermDays: current.durationDays!,
        newPriceMinor: target.priceMinor,
        newTermDays: target.durationDays!,
        daysRemaining,
      });

  const charges: InvoiceCharge[] = [];
  if (proration.chargeMinor > 0) {
    charges.push({
      description: `${target.name}: price difference for ${daysRemaining} remaining ${daysRemaining === 1 ? 'day' : 'days'}`,
      unitMinor: proration.chargeMinor,
      taxRateBp: target.taxRateBp,
      productId: target.id,
    });
  }
  if (input.feeMinor > 0) {
    charges.push({ description: input.feeLabel, unitMinor: input.feeMinor, taxRateBp: target.taxRateBp, productId: null });
  }

  let creditTaxableMinor = 0;
  let creditInvoice: InvoiceRow | null = null;
  let creditNoteTotalMinor = 0;
  if (proration.creditMinor > 0) {
    const invoice = creditableInvoice(member.tenantId, membership.id);
    if (!invoice || invoice.paidMinor < invoice.totalMinor) {
      throw refusal("Settle the current plan's invoice before moving to a cheaper plan.", 'CREDIT_NEEDS_PAID_INVOICE');
    }
    creditInvoice = invoice;
    creditTaxableMinor = Math.min(proration.creditMinor, creditableTaxableMinor(member.tenantId, invoice));
    creditNoteTotalMinor = creditNoteAmounts(creditTaxableMinor, invoiceTaxRateBp(member.tenantId, invoice.id)).totalMinor;
  }

  const invoiceTotalMinor = grossOf(charges);
  const consequence = [
    invoiceTotalMinor > 0 ? `An invoice for ${(invoiceTotalMinor / 100).toFixed(2)} ${target.currency} is raised and stays payable.` : null,
    creditTaxableMinor > 0 ? `A credit note for ${(creditNoteTotalMinor / 100).toFixed(2)} ${target.currency} is issued against invoice ${creditInvoice!.number}. No cash is refunded automatically.` : null,
    membership.endsOn ? `The end date stays ${membership.endsOn}.` : null,
  ].filter(Boolean).join(' ') || 'Nothing is charged or credited.';

  const quoteBasis = {
    kind: input.kind,
    membershipId: membership.id,
    membershipVersion: membership.version,
    memberVersion: member.version,
    fromProductId: membership.productId,
    toProductId: target.id,
    targetVersion: target.version,
    targetPrice: target.priceMinor,
    fromBranchId: input.fromBranchId,
    toBranchId: input.toBranchId,
    today,
    endsOn: membership.endsOn,
    charges,
    creditTaxableMinor,
    creditInvoiceId: creditInvoice?.id ?? null,
  };
  return {
    quote: {
      quoteToken: requestHash(quoteBasis),
      kind: input.kind,
      membershipId: membership.id,
      fromProductId: membership.productId,
      toProductId: target.id,
      fromBranchId: input.fromBranchId,
      toBranchId: input.toBranchId,
      today,
      endsOn: membership.endsOn,
      daysRemaining,
      direction: proration.direction,
      chargeMinor: proration.chargeMinor,
      creditMinor: creditTaxableMinor,
      feeMinor: input.feeMinor,
      invoiceTotalMinor,
      creditNoteTotalMinor,
      currency: target.currency,
      consequence,
    },
    charges,
    creditTaxableMinor,
    creditInvoice,
  };
}

function requireQuote(priced: PricedChange, quoteToken: string): void {
  if (priced.quote.quoteToken !== quoteToken) {
    throw conflict('The terms changed since this was quoted. Review the new figures and confirm again.', { quote: priced.quote });
  }
}

/** Raises the invoice and the credit note a change priced, inside the caller's transaction. */
function settleMoney(ctx: RequestContext, input: {
  priced: PricedChange;
  member: MemberRow;
  branchId: string;
  membershipId: string;
  changeId: string;
  reason: string;
}): { invoiceId: string | null; creditNoteId: string | null; creditNoteNumber: string | null } {
  const { priced } = input;
  let invoiceId: string | null = null;
  if (priced.charges.length > 0) {
    invoiceId = createInvoiceForCharges({
      ctx,
      memberId: input.member.id,
      branchId: input.branchId,
      currency: priced.quote.currency,
      charges: priced.charges,
      refType: 'membership_change',
      refId: input.changeId,
    }).invoiceId;
  }
  let creditNoteId: string | null = null;
  let creditNoteNumber: string | null = null;
  if (priced.creditTaxableMinor > 0 && priced.creditInvoice) {
    const note = issueCreditNote({
      ctx,
      invoice: priced.creditInvoice,
      membershipId: input.membershipId,
      taxableMinor: priced.creditTaxableMinor,
      reason: input.reason,
    });
    creditNoteId = note.id;
    creditNoteNumber = note.number;
  }
  return { invoiceId, creditNoteId, creditNoteNumber };
}

function recordEvent(ctx: RequestContext, membership: MembershipRow, from: string, to: string, reason: string, source: string): void {
  db.insert(schema.membershipEvents).values({
    id: id('mev'), tenantId: membership.tenantId, membershipId: membership.id, fromState: from, toState: to,
    reason, ...actorOf(ctx), source, effectiveAt: now(),
  }).run();
}

/* ——— Branch transfer ——————————————————————————————————————— */

function priorBranchTransfers(tenantId: string, membershipId: string): string[] {
  return db.select({ effectiveOn: schema.membershipChanges.effectiveOn }).from(schema.membershipChanges).where(and(
    eq(schema.membershipChanges.tenantId, tenantId),
    eq(schema.membershipChanges.membershipId, membershipId),
    eq(schema.membershipChanges.kind, 'branch_transfer'),
  )).all().map((row) => row.effectiveOn);
}

/** The live plan is on sale at the branch, and the bought terms give access there. */
function samePlanWorksAt(membership: MembershipRow, live: ProductRow | undefined, branchId: string): boolean {
  return Boolean(live && live.status === 'active'
    && planSoldAt(live.access, branchId)
    && planSoldAt(membership.productSnapshot.access, branchId));
}

/** What the member's plan allows, and where it could go. */
export function branchTransferOptions(member: MemberRow) {
  const membership = requireMembership(member);
  const rules = transferRulesOf(membership.productSnapshot).branch;
  const live = productById(member.tenantId, membership.productId);
  const prior = priorBranchTransfers(member.tenantId, membership.id);
  const branches = db.select().from(schema.branches).where(and(
    eq(schema.branches.tenantId, member.tenantId), eq(schema.branches.state, 'active'), ne(schema.branches.id, member.homeBranchId),
  )).all();
  const plans = db.select().from(schema.products).where(and(
    eq(schema.products.tenantId, member.tenantId), eq(schema.products.status, 'active'),
    eq(schema.products.kind, membership.productSnapshot.kind),
  )).all().filter((product) => product.durationDays !== null);
  return {
    membershipId: membership.id,
    homeBranchId: member.homeBranchId,
    rules: { ...rules, used: prior.length },
    branches: branches.map((branch) => ({
      id: branch.id,
      name: branch.name,
      samePlan: samePlanWorksAt(membership, live, branch.id),
      plans: plans.filter((product) => planSoldAt(product.access, branch.id)).map((product) => ({
        id: product.id, name: product.name, priceMinor: product.priceMinor, durationDays: product.durationDays, currency: product.currency,
      })),
    })),
  };
}

function priceBranchTransfer(ctx: RequestContext, member: MemberRow, input: { targetBranchId: string; targetProductId?: string | undefined }) {
  const membership = requireMembership(member);
  const rules = transferRulesOf(membership.productSnapshot).branch;
  const target: BranchRow | undefined = db.select().from(schema.branches).where(and(
    eq(schema.branches.tenantId, ctx.tenantId), eq(schema.branches.id, input.targetBranchId),
  )).get();
  if (!target) throw notFound('That branch');
  const check = checkBranchTransfer({
    rules,
    membershipState: membership.state,
    fromBranchId: member.homeBranchId,
    toBranchId: target.id,
    targetTrades: target.state === 'active',
    priorTransfers: priorBranchTransfers(ctx.tenantId, membership.id),
    today: memberToday(member),
  });
  if (!check.ok) throw refusal(check.message, check.code);

  const live = productById(ctx.tenantId, membership.productId);
  let product: ProductRow;
  if (!input.targetProductId || input.targetProductId === membership.productId) {
    if (!samePlanWorksAt(membership, live, target.id)) {
      throw refusal(`${target.name} does not sell this plan. Choose a plan sold there.`, 'TRANSFER_PLAN_NOT_SOLD');
    }
    product = live!;
  } else {
    assertNoDependents(membership, 'change plan');
    const chosen = productById(ctx.tenantId, input.targetProductId);
    if (!chosen) throw notFound('That plan');
    if (chosen.status !== 'active' || chosen.kind !== membership.productSnapshot.kind || !planSoldAt(chosen.access, target.id)) {
      throw refusal(`${target.name} does not sell that plan.`, 'TRANSFER_PLAN_NOT_SOLD');
    }
    product = chosen;
  }
  const priced = priceChange({
    kind: 'branch_transfer',
    member,
    membership,
    target: product,
    fromBranchId: member.homeBranchId,
    toBranchId: target.id,
    feeMinor: rules.feeMinor,
    feeLabel: `Branch transfer fee: to ${target.name}`,
  });
  return { membership, target, product, priced };
}

export function branchTransferQuote(ctx: RequestContext, member: MemberRow, input: { targetBranchId: string; targetProductId?: string | undefined }): ChangeQuote {
  return priceBranchTransfer(ctx, member, input).priced.quote;
}

export function applyBranchTransfer(ctx: RequestContext, input: {
  member: MemberRow;
  targetBranchId: string;
  targetProductId?: string | undefined;
  quoteToken: string;
  reason: string;
  source: Source;
}) {
  const { member } = input;
  const { membership, target, product, priced } = priceBranchTransfer(ctx, member, input);
  requireQuote(priced, input.quoteToken);
  if (input.source === 'member' && priced.creditTaxableMinor > 0) {
    throw refusal('Moving to a cheaper plan is done at the front desk.', 'TRANSFER_NEEDS_STAFF');
  }
  const changeId = id('mch');
  const today = priced.quote.today;
  const planChanged = product.id !== membership.productId;
  const money = transact(() => {
    const settled = settleMoney(ctx, { priced, member, branchId: target.id, membershipId: membership.id, changeId, reason: input.reason });
    db.update(schema.memberships).set({
      ...(planChanged ? {
        productId: product.id, productName: product.name, productSnapshot: product as unknown as Product, priceMinor: product.priceMinor,
      } : {}),
      updatedAt: now(), version: membership.version + 1,
    }).where(eq(schema.memberships.id, membership.id)).run();
    db.update(schema.members).set({ homeBranchId: target.id, updatedAt: now(), version: member.version + 1 })
      .where(eq(schema.members.id, member.id)).run();
    db.insert(schema.membershipChanges).values({
      id: changeId, tenantId: ctx.tenantId, kind: 'branch_transfer', membershipId: membership.id, memberId: member.id,
      fromBranchId: member.homeBranchId, toBranchId: target.id, fromProductId: membership.productId, toProductId: product.id,
      toMemberId: null, newMembershipId: null, invoiceId: settled.invoiceId, creditNoteId: settled.creditNoteId,
      chargeMinor: priced.quote.chargeMinor, creditMinor: priced.quote.creditMinor, feeMinor: priced.quote.feeMinor,
      daysRemaining: priced.quote.daysRemaining, effectiveOn: today, reason: input.reason, source: input.source,
      ...actorOf(ctx), createdAt: now(),
    }).run();
    recordEvent(ctx, membership, membership.state, membership.state,
      `Moved to ${target.name}${planChanged ? ` on ${product.name}` : ''}: ${input.reason}`, input.source);
    audit(ctx, {
      action: 'membership.branch_transferred',
      entityType: 'member',
      entityId: member.id,
      entityLabel: membership.productName,
      reason: input.reason,
      branchId: target.id,
      before: { homeBranchId: member.homeBranchId, productId: membership.productId },
      after: { homeBranchId: target.id, productId: product.id, invoiceId: settled.invoiceId, creditNoteId: settled.creditNoteId },
    });
    return settled;
  });
  emit({ tenantId: ctx.tenantId, channel: channels.member(member.id), topic: 'member.profile_updated', payload: { memberId: member.id } });
  return {
    changeId,
    homeBranchId: target.id,
    productId: product.id,
    invoiceId: money.invoiceId,
    creditNoteId: money.creditNoteId,
    quote: priced.quote,
    message: `Home branch is now ${target.name}.${money.invoiceId ? ' An invoice was raised for the difference.' : ''}${money.creditNoteNumber ? ` Credit note ${money.creditNoteNumber} was issued.` : ''}`,
  };
}

/* ——— Person transfer ——————————————————————————————————————— */

function owes(tenantId: string, memberId: string): boolean {
  return Boolean(db.select({ id: schema.invoices.id }).from(schema.invoices).where(and(
    eq(schema.invoices.tenantId, tenantId), eq(schema.invoices.memberId, memberId), eq(schema.invoices.voided, false),
    sql`${schema.invoices.totalMinor} > ${schema.invoices.paidMinor}`,
  )).get());
}

/**
 * Gives the rest of a membership to another person: the giver's term ends
 * today and the recipient gets a new membership on the same bought terms,
 * ending when the giver's would have, with the pause days already used.
 * Staff only. The fee, if the plan sets one, is invoiced to the giver.
 */
export function applyPersonTransfer(ctx: RequestContext, input: { giver: MemberRow; recipient: MemberRow; reason: string }) {
  const { giver, recipient } = input;
  const membership = requireMembership(giver);
  assertNoDependents(membership, 'give this membership away');
  const rules = transferRulesOf(membership.productSnapshot).person;
  const check = checkPersonTransfer({
    rules,
    membershipState: membership.state,
    fromMemberId: giver.id,
    toMemberId: recipient.id,
    recipientHasLiveMembership: Boolean(currentMembership(ctx.tenantId, recipient.id)),
    giverOwes: owes(ctx.tenantId, giver.id),
  });
  if (!check.ok) throw refusal(check.message, 'PERSON_TRANSFER_REFUSED');
  if (!planSoldAt(membership.productSnapshot.access, recipient.homeBranchId)) {
    throw refusal("This plan does not cover the recipient's home branch.", 'PERSON_TRANSFER_REFUSED');
  }
  const scheduledPause = db.select({ id: schema.membershipPauses.id }).from(schema.membershipPauses).where(and(
    eq(schema.membershipPauses.tenantId, ctx.tenantId), eq(schema.membershipPauses.membershipId, membership.id),
    eq(schema.membershipPauses.state, 'scheduled'),
  )).get();
  if (scheduledPause) throw refusal('Cancel the scheduled pause before giving this membership away.', 'PERSON_TRANSFER_REFUSED');

  const today = memberToday(giver);
  const changeId = id('mch');
  const newMembershipId = id('msh');
  const result = transact(() => {
    let invoiceId: string | null = null;
    if (rules.feeMinor > 0) {
      invoiceId = createInvoiceForCharges({
        ctx, memberId: giver.id, branchId: giver.homeBranchId, currency: membership.currency,
        charges: [{ description: `Membership transfer fee: to ${memberName(recipient)}`, unitMinor: rules.feeMinor, taxRateBp: membership.productSnapshot.taxRateBp, productId: null }],
        refType: 'membership_change', refId: changeId,
      }).invoiceId;
    }
    db.update(schema.memberships).set({ state: 'cancelled', cancelEffectiveOn: today, updatedAt: now(), version: membership.version + 1 })
      .where(eq(schema.memberships.id, membership.id)).run();
    db.insert(schema.memberships).values({
      id: newMembershipId, tenantId: ctx.tenantId, memberId: recipient.id, productId: membership.productId,
      productName: membership.productName, productSnapshot: membership.productSnapshot, state: 'active',
      startedOn: today, endsOn: membership.endsOn, autoRenew: false, priceMinor: membership.priceMinor,
      currency: membership.currency, freezeDaysUsed: membership.freezeDaysUsed, freezeStartedOn: null, freezeEndsOn: null,
      graceEndsOn: null, cancelEffectiveOn: null, previousMembershipId: membership.id, version: 1, createdAt: now(), updatedAt: now(),
    }).run();
    db.update(schema.members).set({ lifecycle: 'former', updatedAt: now() }).where(eq(schema.members.id, giver.id)).run();
    db.update(schema.members).set({ lifecycle: 'active', updatedAt: now() }).where(eq(schema.members.id, recipient.id)).run();
    db.insert(schema.membershipChanges).values({
      id: changeId, tenantId: ctx.tenantId, kind: 'person_transfer', membershipId: membership.id, memberId: giver.id,
      fromBranchId: giver.homeBranchId, toBranchId: recipient.homeBranchId, fromProductId: membership.productId,
      toProductId: membership.productId, toMemberId: recipient.id, newMembershipId, invoiceId, creditNoteId: null,
      chargeMinor: 0, creditMinor: 0, feeMinor: rules.feeMinor,
      daysRemaining: membership.endsOn ? daysRemainingInTerm(today, membership.endsOn) : 0,
      effectiveOn: today, reason: input.reason, source: 'staff', ...actorOf(ctx), createdAt: now(),
    }).run();
    recordEvent(ctx, membership, membership.state, 'cancelled', `Transferred to ${memberName(recipient)}: ${input.reason}`, 'staff');
    db.insert(schema.membershipEvents).values({
      id: id('mev'), tenantId: ctx.tenantId, membershipId: newMembershipId, fromState: 'draft', toState: 'active',
      reason: `Received from ${memberName(giver)}: ${input.reason}`, ...actorOf(ctx), source: 'staff', effectiveAt: now(),
    }).run();
    audit(ctx, {
      action: 'membership.person_transferred', entityType: 'member', entityId: giver.id, entityLabel: membership.productName,
      reason: input.reason, before: { membershipId: membership.id, state: membership.state },
      after: { state: 'cancelled', toMemberId: recipient.id, newMembershipId, invoiceId },
    });
    audit(ctx, {
      action: 'membership.person_received', entityType: 'member', entityId: recipient.id, entityLabel: membership.productName,
      reason: input.reason, after: { membershipId: newMembershipId, fromMemberId: giver.id, endsOn: membership.endsOn },
    });
    return { invoiceId };
  });
  emit({ tenantId: ctx.tenantId, channel: channels.member(giver.id), topic: 'membership.state_changed',
    payload: { membershipId: membership.id, from: membership.state, to: 'cancelled' } });
  emit({ tenantId: ctx.tenantId, channel: channels.member(recipient.id), topic: 'membership.state_changed',
    payload: { membershipId: newMembershipId, from: 'draft', to: 'active' } });
  return {
    changeId,
    membershipId: membership.id,
    newMembershipId,
    toMemberId: recipient.id,
    endsOn: membership.endsOn,
    invoiceId: result.invoiceId,
    message: `${memberName(recipient)} now holds this membership until ${membership.endsOn ?? 'it is cancelled'}.`,
  };
}

/* ——— Plan change ————————————————————————————————————————— */

function pricePlanChange(ctx: RequestContext, member: MemberRow, productId: string) {
  const membership = requireMembership(member);
  assertNoDependents(membership, 'change plan');
  if (membership.state !== 'active') {
    throw refusal(`Only an active membership can change plan. This one is ${membership.state.replace('_', ' ')}.`, 'PLAN_CHANGE_STATE');
  }
  if (productId === membership.productId) throw refusal('That is the current plan.', 'PLAN_CHANGE_SAME');
  const target = productById(ctx.tenantId, productId);
  if (!target) throw notFound('That plan');
  if (target.kind !== membership.productSnapshot.kind) {
    throw refusal('A plan can only change to another plan of the same kind.', 'PLAN_CHANGE_KIND');
  }
  validateMembershipProduct(member, target, true);
  const priced = priceChange({
    kind: 'plan_change', member, membership, target,
    fromBranchId: member.homeBranchId, toBranchId: member.homeBranchId, feeMinor: 0, feeLabel: '',
  });
  const rules = planChangeRulesOf(membership.productSnapshot);
  const allowed = priced.quote.direction === 'upgrade' ? rules.upgradeAllowed
    : priced.quote.direction === 'downgrade' ? rules.downgradeAllowed
      : rules.upgradeAllowed || rules.downgradeAllowed;
  if (!allowed) {
    throw refusal(
      priced.quote.direction === 'downgrade' ? 'This plan does not allow moving to a cheaper plan mid-term.'
        : priced.quote.direction === 'upgrade' ? 'This plan does not allow upgrading mid-term.'
          : 'This plan does not allow changing plan mid-term.',
      'PLAN_CHANGE_NOT_ALLOWED',
    );
  }
  return { membership, target, priced };
}

export function planChangeQuote(ctx: RequestContext, member: MemberRow, productId: string): ChangeQuote {
  return pricePlanChange(ctx, member, productId).priced.quote;
}

export function applyPlanChange(ctx: RequestContext, input: { member: MemberRow; productId: string; quoteToken: string; reason: string }) {
  const { member } = input;
  const { membership, target, priced } = pricePlanChange(ctx, member, input.productId);
  requireQuote(priced, input.quoteToken);
  const changeId = id('mch');
  const money = transact(() => {
    const settled = settleMoney(ctx, { priced, member, branchId: member.homeBranchId, membershipId: membership.id, changeId, reason: input.reason });
    db.update(schema.memberships).set({
      productId: target.id, productName: target.name, productSnapshot: target as unknown as Product, priceMinor: target.priceMinor,
      updatedAt: now(), version: membership.version + 1,
    }).where(eq(schema.memberships.id, membership.id)).run();
    db.insert(schema.membershipChanges).values({
      id: changeId, tenantId: ctx.tenantId, kind: 'plan_change', membershipId: membership.id, memberId: member.id,
      fromBranchId: member.homeBranchId, toBranchId: member.homeBranchId, fromProductId: membership.productId, toProductId: target.id,
      toMemberId: null, newMembershipId: null, invoiceId: settled.invoiceId, creditNoteId: settled.creditNoteId,
      chargeMinor: priced.quote.chargeMinor, creditMinor: priced.quote.creditMinor, feeMinor: 0,
      daysRemaining: priced.quote.daysRemaining, effectiveOn: priced.quote.today, reason: input.reason, source: 'staff',
      ...actorOf(ctx), createdAt: now(),
    }).run();
    recordEvent(ctx, membership, membership.state, membership.state,
      `Plan changed from ${membership.productName} to ${target.name} (${priced.quote.direction}): ${input.reason}`, 'staff');
    audit(ctx, {
      action: 'membership.plan_changed', entityType: 'member', entityId: member.id, entityLabel: target.name, reason: input.reason,
      before: { productId: membership.productId, priceMinor: membership.priceMinor },
      after: { productId: target.id, priceMinor: target.priceMinor, direction: priced.quote.direction, invoiceId: settled.invoiceId, creditNoteId: settled.creditNoteId },
    });
    return settled;
  });
  emit({ tenantId: ctx.tenantId, channel: channels.member(member.id), topic: 'member.profile_updated', payload: { memberId: member.id } });
  return {
    changeId,
    membershipId: membership.id,
    productId: target.id,
    direction: priced.quote.direction,
    invoiceId: money.invoiceId,
    creditNoteId: money.creditNoteId,
    quote: priced.quote,
    message: money.invoiceId
      ? `Plan changed to ${target.name}. The prorated difference is on a new invoice.`
      : money.creditNoteNumber
        ? `Plan changed to ${target.name}. Credit note ${money.creditNoteNumber} records the credit; no cash is refunded automatically.`
        : `Plan changed to ${target.name}.`,
  };
}

export function listMembershipChanges(tenantId: string, memberId: string) {
  return db.select().from(schema.membershipChanges).where(and(
    eq(schema.membershipChanges.tenantId, tenantId),
    sql`(${schema.membershipChanges.memberId} = ${memberId} or ${schema.membershipChanges.toMemberId} = ${memberId})`,
  )).orderBy(desc(schema.membershipChanges.createdAt)).all().map((row) => ({
    id: row.id, kind: row.kind, membershipId: row.membershipId, fromBranchId: row.fromBranchId, toBranchId: row.toBranchId,
    fromProductId: row.fromProductId, toProductId: row.toProductId, toMemberId: row.toMemberId,
    invoiceId: row.invoiceId, creditNoteId: row.creditNoteId, chargeMinor: row.chargeMinor, creditMinor: row.creditMinor,
    feeMinor: row.feeMinor, daysRemaining: row.daysRemaining, effectiveOn: row.effectiveOn, reason: row.reason, source: row.source,
    actorName: row.actorName,
  }));
}
