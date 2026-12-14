import { and, desc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { BookingBlockRow, ClassFeeRow, ClassRulesBody, ClassRulesView } from '@shark/contracts';
import {
  can,
  classRulesOf,
  formatDate,
  noShowBlockUntil,
  taxInclusiveBase,
  validateClassRules,
  type ClassRules,
} from '@shark/domain';
import { db, schema } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchScope, requirePermission, type RequestContext } from '../lib/context.js';
import { AppError, conflict, invalid, notFound } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { DAY, now } from '../lib/time.js';
import { branchTimeZone } from '../lib/branch-time.js';
import { createInvoiceForCharges } from './billing.js';
import { voidInvoiceSafely } from './billing-stabilization.js';

/**
 * The gym's class booking rules (S07), in `tenants.policy.classRules`, and the
 * two records they write: late cancellation fees (`class_fees`, K-07) and
 * booking pauses after missed classes (`booking_blocks`).
 *
 * Every rule is the owner's business decision, so each is off or null until
 * the owner sets it (read with `schedule.view`, changed with `settings.manage`,
 * audited before and after). The plan numbers the rules read
 * (`bookingWindowHours`, `classPriorityTier`, `maxUpcomingBookings`) live on
 * the plan and are frozen on each membership.
 */

function tenantPolicy(tenantId: string): Record<string, unknown> {
  const tenant = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get();
  if (!tenant) throw notFound('That gym');
  return (tenant.policy ?? {}) as Record<string, unknown>;
}

export function classRules(tenantId: string): ClassRules {
  return classRulesOf(tenantPolicy(tenantId).classRules);
}

function rulesView(ctx: RequestContext): ClassRulesView {
  const raw = tenantPolicy(ctx.tenantId).classRules;
  return {
    ...classRulesOf(raw),
    source: raw && typeof raw === 'object' ? 'tenant' : 'default',
    canEdit: can(ctx.role, 'settings.manage'),
  };
}

export function classRulesView(ctx: RequestContext): ClassRulesView {
  requirePermission(ctx, 'schedule.view');
  return rulesView(ctx);
}

export function updateClassRules(ctx: RequestContext, body: ClassRulesBody): ClassRulesView {
  requirePermission(ctx, 'settings.manage');
  const next: ClassRules = {
    planBookingWindow: body.planBookingWindow,
    waitlistByPlanTier: body.waitlistByPlanTier,
    invoiceLateCancelFees: body.invoiceLateCancelFees,
    noShow: body.noShow,
  };
  const checked = validateClassRules(next);
  if (!checked.ok) throw invalid(checked.message);
  const policy = tenantPolicy(ctx.tenantId);
  const before = classRulesOf(policy.classRules);
  db.update(schema.tenants)
    .set({ policy: { ...policy, classRules: next } as never, updatedAt: now() })
    .where(eq(schema.tenants.id, ctx.tenantId))
    .run();
  audit(ctx, {
    action: 'tenant.class_rules_updated',
    entityType: 'tenant',
    entityId: ctx.tenantId,
    entityLabel: 'Class booking rules',
    before: { ...before },
    after: { ...next },
  });
  return rulesView(ctx);
}

/* ——— What the eligibility check needs ———————————————————————————————— */

/** Classes this member holds a live seat in that have not started yet. */
export function upcomingBookingCount(memberId: string, atMs: number): number {
  return (
    db
      .select({ n: sql<number>`count(*)` })
      .from(schema.bookings)
      .innerJoin(schema.classSessions, eq(schema.classSessions.id, schema.bookings.sessionId))
      .where(
        and(
          eq(schema.bookings.memberId, memberId),
          inArray(schema.bookings.state, ['held', 'confirmed']),
          gt(schema.classSessions.startsAt, atMs),
          sql`${schema.classSessions.state} != 'cancelled'`,
        ),
      )
      .get()?.n ?? 0
  );
}

/** When this member's current booking pause ends, or null when they are free to book. */
export function activeBlockUntil(memberId: string, atMs: number): number | null {
  const block = db
    .select({ endsAt: schema.bookingBlocks.endsAt })
    .from(schema.bookingBlocks)
    .where(
      and(
        eq(schema.bookingBlocks.memberId, memberId),
        isNull(schema.bookingBlocks.clearedAt),
        lte(schema.bookingBlocks.startsAt, atMs),
        gt(schema.bookingBlocks.endsAt, atMs),
      ),
    )
    .orderBy(desc(schema.bookingBlocks.endsAt))
    .get();
  return block?.endsAt ?? null;
}

export interface BookingRuleScope {
  rules: ClassRules;
  blockedUntil: number | null;
  upcomingBookings: number;
}

export function bookingRuleScope(tenantId: string, memberId: string, atMs: number): BookingRuleScope {
  return { rules: classRules(tenantId), blockedUntil: activeBlockUntil(memberId, atMs), upcomingBookings: upcomingBookingCount(memberId, atMs) };
}

/* ——— Late cancellation fee (K-07) ———————————————————————————————————— */

/**
 * Invoices a session's late cancellation fee when the gym invoices them. Call
 * inside the transaction that cancelled the booking late. Idempotent: one fee
 * per booking (`class_fees_booking_uq`). The fee the member was shown is the
 * amount they are invoiced, GST included at their plan's rate.
 */
export function raiseLateCancelFee(
  ctx: RequestContext,
  booking: { id: string; memberId: string },
  session: { id: string; branchId: string; startsAt: number; lateCancelFeeMinor: number },
  className: string,
): { feeId: string; invoiceId: string | null; replayed: boolean } | null {
  if (session.lateCancelFeeMinor <= 0) return null;
  if (!classRules(ctx.tenantId).invoiceLateCancelFees) return null;

  const existing = db
    .select()
    .from(schema.classFees)
    .where(and(eq(schema.classFees.tenantId, ctx.tenantId), eq(schema.classFees.bookingId, booking.id), eq(schema.classFees.kind, 'late_cancel')))
    .get();
  if (existing) return { feeId: existing.id, invoiceId: existing.invoiceId, replayed: true };

  const membership = db
    .select({ snapshot: schema.memberships.productSnapshot })
    .from(schema.memberships)
    .where(and(eq(schema.memberships.memberId, booking.memberId), sql`${schema.memberships.state} != 'cancelled'`))
    .orderBy(desc(schema.memberships.createdAt))
    .get();
  const taxRateBp = membership?.snapshot.taxRateBp ?? 0;
  const atMs = now();
  const feeId = id('cfe');
  const day = formatDate(session.startsAt, branchTimeZone(ctx.tenantId, session.branchId), 'dayLong');
  const invoice = createInvoiceForCharges({
    ctx,
    memberId: booking.memberId,
    branchId: session.branchId,
    currency: 'INR',
    refType: 'class_fee',
    refId: feeId,
    charges: [
      {
        description: `Late cancellation fee: ${className}, ${day}`,
        unitMinor: taxInclusiveBase(session.lateCancelFeeMinor, taxRateBp),
        taxRateBp,
        productId: null,
      },
    ],
  });
  db.insert(schema.classFees)
    .values({
      id: feeId,
      tenantId: ctx.tenantId,
      branchId: session.branchId,
      memberId: booking.memberId,
      bookingId: booking.id,
      sessionId: session.id,
      kind: 'late_cancel',
      amountMinor: invoice.totalMinor,
      invoiceId: invoice.invoiceId,
      state: 'invoiced',
      waivedById: null,
      waivedReason: null,
      waivedAt: null,
      createdAt: atMs,
    })
    .run();
  audit(ctx, {
    action: 'class_fee.invoiced',
    entityType: 'class_fee',
    entityId: feeId,
    entityLabel: className,
    branchId: session.branchId,
    after: { bookingId: booking.id, invoiceId: invoice.invoiceId, amountMinor: invoice.totalMinor, kind: 'late_cancel' },
  });
  return { feeId, invoiceId: invoice.invoiceId, replayed: false };
}

function memberName(row: { firstName: string; lastName: string }): string {
  return `${row.firstName} ${row.lastName}`.trim();
}

export function listClassFees(ctx: RequestContext, query: { state?: 'invoiced' | 'waived'; branchId?: string | null }): { items: ClassFeeRow[]; canWaive: boolean } {
  requirePermission(ctx, 'schedule.view');
  requirePermission(ctx, 'billing.view');
  const scope = branchScope(ctx, query.branchId);
  if (scope.length === 0) return { items: [], canWaive: can(ctx.role, 'booking.rules_override') };
  const rows = db
    .select({
      fee: schema.classFees,
      firstName: schema.members.firstName,
      lastName: schema.members.lastName,
      className: schema.classTypes.name,
      startsAt: schema.classSessions.startsAt,
      invoiceNumber: schema.invoices.number,
    })
    .from(schema.classFees)
    .innerJoin(schema.members, eq(schema.members.id, schema.classFees.memberId))
    .innerJoin(schema.classSessions, eq(schema.classSessions.id, schema.classFees.sessionId))
    .innerJoin(schema.classTypes, eq(schema.classTypes.id, schema.classSessions.classTypeId))
    .leftJoin(schema.invoices, eq(schema.invoices.id, schema.classFees.invoiceId))
    .where(
      and(
        eq(schema.classFees.tenantId, ctx.tenantId),
        inArray(schema.classFees.branchId, scope),
        query.state ? eq(schema.classFees.state, query.state) : undefined,
      ),
    )
    .orderBy(desc(schema.classFees.createdAt))
    .limit(200)
    .all();
  return {
    canWaive: can(ctx.role, 'booking.rules_override'),
    items: rows.map((row) => ({
      id: row.fee.id,
      kind: 'late_cancel' as const,
      state: row.fee.state as 'invoiced' | 'waived',
      amountMinor: row.fee.amountMinor,
      memberId: row.fee.memberId,
      memberName: memberName(row),
      branchId: row.fee.branchId,
      sessionId: row.fee.sessionId,
      className: row.className,
      startsAt: new Date(row.startsAt).toISOString(),
      invoiceId: row.fee.invoiceId,
      invoiceNumber: row.invoiceNumber ?? null,
      createdAt: new Date(row.fee.createdAt).toISOString(),
      waivedAt: row.fee.waivedAt === null ? null : new Date(row.fee.waivedAt).toISOString(),
      waivedReason: row.fee.waivedReason,
    })),
  };
}

/** Waive a fee: its invoice is voided (refused once anything is paid on it) and the row keeps who and why. */
export function waiveClassFee(ctx: RequestContext, feeId: string, reason: string): { id: string; state: 'waived'; alreadyWaived: boolean } {
  requirePermission(ctx, 'booking.rules_override');
  const fee = db.select().from(schema.classFees).where(and(eq(schema.classFees.id, feeId), eq(schema.classFees.tenantId, ctx.tenantId))).get();
  if (!fee || !ctx.branchIds.includes(fee.branchId)) throw notFound('That class fee');
  if (fee.state === 'waived') return { id: fee.id, state: 'waived', alreadyWaived: true };
  if (fee.invoiceId) {
    const invoice = db.select().from(schema.invoices).where(eq(schema.invoices.id, fee.invoiceId)).get();
    if (invoice && invoice.paidMinor > 0) {
      throw new AppError('CONFLICT', 'Part of this fee is already paid. Refund the payment from Billing instead.', { details: { code: 'CLASS_FEE_PAID' } });
    }
    if (invoice && !invoice.voided) voidInvoiceSafely(ctx, invoice.id, `Late cancellation fee waived: ${reason}`);
  }
  const atMs = now();
  db.update(schema.classFees)
    .set({ state: 'waived', waivedById: ctx.userId, waivedReason: reason, waivedAt: atMs })
    .where(and(eq(schema.classFees.id, fee.id), eq(schema.classFees.state, 'invoiced')))
    .run();
  audit(ctx, {
    action: 'class_fee.waived',
    entityType: 'class_fee',
    entityId: fee.id,
    reason,
    branchId: fee.branchId,
    before: { state: 'invoiced' },
    after: { state: 'waived', invoiceId: fee.invoiceId },
  });
  return { id: fee.id, state: 'waived', alreadyWaived: false };
}

/* ——— No-show strikes ————————————————————————————————————————————————— */

/**
 * After a no-show is recorded: when the gym's rule says this one is the last
 * strike, booking pauses for the member. Call inside the transaction that
 * marked the no-show. One pause per triggering booking, so marking the same
 * booking again changes nothing. The no-shows that caused an earlier pause
 * are not counted again.
 */
export function applyNoShowRule(ctx: RequestContext, booking: { id: string; memberId: string }, atMs: number): { blockId: string; endsAt: number } | null {
  const rule = classRules(ctx.tenantId).noShow;
  if (!rule) return null;
  const already = db
    .select({ id: schema.bookingBlocks.id, endsAt: schema.bookingBlocks.endsAt })
    .from(schema.bookingBlocks)
    .where(and(eq(schema.bookingBlocks.tenantId, ctx.tenantId), eq(schema.bookingBlocks.triggerBookingId, booking.id)))
    .get();
  if (already) return { blockId: already.id, endsAt: already.endsAt };

  const lastBlock = db
    .select({ startsAt: schema.bookingBlocks.startsAt })
    .from(schema.bookingBlocks)
    .where(eq(schema.bookingBlocks.memberId, booking.memberId))
    .orderBy(desc(schema.bookingBlocks.startsAt))
    .get();
  const noShows = db
    .select({ startsAt: schema.classSessions.startsAt })
    .from(schema.bookings)
    .innerJoin(schema.classSessions, eq(schema.classSessions.id, schema.bookings.sessionId))
    .where(
      and(
        eq(schema.bookings.memberId, booking.memberId),
        eq(schema.bookings.state, 'no_show'),
        gt(schema.classSessions.startsAt, atMs - rule.withinDays * DAY),
      ),
    )
    .all()
    .map((row) => row.startsAt);
  // A pause counts the no-shows of classes that started after the previous pause began.
  const endsAt = noShowBlockUntil(rule, noShows, lastBlock ? lastBlock.startsAt + 1 : null, atMs);
  if (endsAt === null) return null;

  const member = db.select({ homeBranchId: schema.members.homeBranchId }).from(schema.members).where(eq(schema.members.id, booking.memberId)).get();
  if (!member) return null;
  const blockId = id('bbk');
  db.insert(schema.bookingBlocks)
    .values({
      id: blockId,
      tenantId: ctx.tenantId,
      branchId: member.homeBranchId,
      memberId: booking.memberId,
      triggerBookingId: booking.id,
      strikes: rule.strikes,
      startsAt: atMs,
      endsAt,
      clearedAt: null,
      clearedById: null,
      clearedReason: null,
      createdAt: atMs,
    })
    .run();
  audit(ctx, {
    action: 'booking_block.started',
    entityType: 'booking_block',
    entityId: blockId,
    branchId: member.homeBranchId,
    after: { memberId: booking.memberId, endsAt: new Date(endsAt).toISOString(), strikes: rule.strikes, triggerBookingId: booking.id },
  });
  return { blockId, endsAt };
}

export function listBookingBlocks(ctx: RequestContext, query: { branchId?: string | null; memberId?: string | null }): { items: BookingBlockRow[]; canClear: boolean } {
  requirePermission(ctx, 'schedule.view');
  requirePermission(ctx, 'member.view');
  const scope = branchScope(ctx, query.branchId);
  const canClear = can(ctx.role, 'booking.rules_override');
  if (scope.length === 0) return { items: [], canClear };
  const atMs = now();
  const rows = db
    .select({ block: schema.bookingBlocks, firstName: schema.members.firstName, lastName: schema.members.lastName })
    .from(schema.bookingBlocks)
    .innerJoin(schema.members, eq(schema.members.id, schema.bookingBlocks.memberId))
    .where(
      and(
        eq(schema.bookingBlocks.tenantId, ctx.tenantId),
        inArray(schema.bookingBlocks.branchId, scope),
        query.memberId ? eq(schema.bookingBlocks.memberId, query.memberId) : undefined,
        // Live pauses, and the last 30 days of ended or lifted ones.
        gt(schema.bookingBlocks.endsAt, atMs - 30 * DAY),
      ),
    )
    .orderBy(desc(schema.bookingBlocks.startsAt))
    .limit(200)
    .all();
  return {
    canClear,
    items: rows.map(({ block, ...name }) => ({
      id: block.id,
      memberId: block.memberId,
      memberName: memberName(name),
      branchId: block.branchId,
      startsAt: new Date(block.startsAt).toISOString(),
      endsAt: new Date(block.endsAt).toISOString(),
      strikes: block.strikes,
      active: block.clearedAt === null && block.endsAt > atMs,
      clearedAt: block.clearedAt === null ? null : new Date(block.clearedAt).toISOString(),
      clearedReason: block.clearedReason,
    })),
  };
}

export function clearBookingBlock(ctx: RequestContext, blockId: string, reason: string): { id: string; cleared: boolean } {
  requirePermission(ctx, 'booking.rules_override');
  const block = db
    .select()
    .from(schema.bookingBlocks)
    .where(and(eq(schema.bookingBlocks.id, blockId), eq(schema.bookingBlocks.tenantId, ctx.tenantId)))
    .get();
  if (!block || !ctx.branchIds.includes(block.branchId)) throw notFound('That booking pause');
  if (block.clearedAt !== null) throw conflict('That pause was already lifted.', { code: 'BLOCK_ALREADY_CLEARED' });
  const atMs = now();
  if (block.endsAt <= atMs) throw conflict('That pause has already ended.', { code: 'BLOCK_ENDED' });
  db.update(schema.bookingBlocks)
    .set({ clearedAt: atMs, clearedById: ctx.userId, clearedReason: reason })
    .where(and(eq(schema.bookingBlocks.id, block.id), isNull(schema.bookingBlocks.clearedAt)))
    .run();
  audit(ctx, {
    action: 'booking_block.cleared',
    entityType: 'booking_block',
    entityId: block.id,
    reason,
    branchId: block.branchId,
    before: { endsAt: new Date(block.endsAt).toISOString() },
    after: { clearedAt: new Date(atMs).toISOString() },
  });
  return { id: block.id, cleared: true };
}
