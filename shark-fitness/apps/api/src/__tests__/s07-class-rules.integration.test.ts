import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import type { ClassRulesView } from '@shark/contracts';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { DAY, HOUR, isoDate, now } from '../lib/time.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { raiseLateCancelFee } from '../services/class-rules.js';
import type { RequestContext } from '../lib/context.js';
import { TENANT, createClassSession, createMember, get, post, send, signIn, signInMember, type FixtureMember, type Session } from './support/fixtures.js';

/* ============================================================================
   S07 (builder A): the gym's class booking rules over HTTP. The plan's
   booking window and cap on upcoming classes (K-05), the waitlist by plan
   tier, late cancellation fees through billing (K-07) and booking pauses
   after missed classes. Adversarial throughout: the rule off, the wrong role,
   another gym, the licence off, the same press twice.

   Every class here starts days away or is moved into the past on purpose, so
   nothing depends on the time of day. The gym policy, the classes licence and
   the members this file makes are put back in afterAll.
   ========================================================================= */

const KOR = 'br_kor';

let owner: Session;
let manager: Session; // branch manager, Koramangala
let reception: Session; // schedule.view, no booking.rules_override, no settings.manage
let reefOwner: Session;

const policyBefore = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, TENANT)).get()!.policy;
const licenceBefore = db
  .select()
  .from(schema.tenantModuleLicences)
  .where(and(eq(schema.tenantModuleLicences.tenantId, TENANT), eq(schema.tenantModuleLicences.module, 'classes')))
  .get()!;
const createdMembers: string[] = [];
const createdSessions: string[] = [];

beforeAll(async () => {
  owner = await signIn('owner@sharkfitness.in');
  manager = await signIn('manager@sharkfitness.in');
  reception = await signIn('reception@sharkfitness.in');
  reefOwner = await signIn('owner@reefathletic.in', 'shark1234', 'reef');
});

beforeEach(() => resetRateLimitsForTest());

afterAll(() => {
  db.update(schema.tenants).set({ policy: policyBefore }).where(eq(schema.tenants.id, TENANT)).run();
  db.update(schema.tenantModuleLicences).set({ status: licenceBefore.status }).where(eq(schema.tenantModuleLicences.id, licenceBefore.id)).run();
  if (createdMembers.length > 0) {
    db.delete(schema.bookingBlocks).where(inArray(schema.bookingBlocks.memberId, createdMembers)).run();
    db.update(schema.members).set({ deletedAt: now() }).where(inArray(schema.members.id, createdMembers)).run();
  }
  if (createdSessions.length > 0) {
    db.update(schema.classSessions).set({ state: 'cancelled', cancelledReason: 'S07 test fixture' }).where(inArray(schema.classSessions.id, createdSessions)).run();
  }
});

function setRules(rules: Partial<{ planBookingWindow: boolean; waitlistByPlanTier: boolean; invoiceLateCancelFees: boolean; noShow: { strikes: number; withinDays: number; blockDays: number } | null }>) {
  const current = (db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, TENANT)).get()!.policy ?? {}) as Record<string, unknown>;
  const base = { planBookingWindow: false, waitlistByPlanTier: false, invoiceLateCancelFees: false, noShow: null };
  db.update(schema.tenants)
    .set({ policy: { ...current, classRules: { ...base, ...rules } } as never })
    .where(eq(schema.tenants.id, TENANT))
    .run();
}

function setClassesLicence(status: 'active' | 'suspended') {
  db.update(schema.tenantModuleLicences).set({ status }).where(eq(schema.tenantModuleLicences.id, licenceBefore.id)).run();
}

async function newMember(access: Record<string, unknown> = {}): Promise<{ fixture: FixtureMember; session: Session }> {
  const fixture = createMember({ branchId: KOR, withLogin: true, firstName: 'Rules' });
  createdMembers.push(fixture.memberId);
  const row = db.select().from(schema.memberships).where(eq(schema.memberships.id, fixture.membershipId!)).get()!;
  const snapshot = row.productSnapshot;
  db.update(schema.memberships)
    .set({ productSnapshot: { ...snapshot, access: { ...snapshot.access, classPriorityTier: 1, bookingWindowHours: 24 * 14, maxUpcomingBookings: null, ...access } } })
    .where(eq(schema.memberships.id, row.id))
    .run();
  return { fixture, session: await signInMember(fixture) };
}

function newClass(input: Parameters<typeof createClassSession>[0]): string {
  const sessionId = createClassSession(input);
  createdSessions.push(sessionId);
  return sessionId;
}

const book = (session: Session, sessionId: string, extra: Record<string, unknown> = {}) =>
  post(session, '/v1/member/schedule/book', { sessionId, idempotencyKey: id('idem'), ...extra });

async function refusal(response: Response) {
  const body = (await response.json()) as { error?: { code?: string; details?: Record<string, unknown> } };
  return { status: response.status, error: body.error?.code, code: body.error?.details?.code };
}

async function eligibilityCode(session: Session, sessionId: string): Promise<string | undefined> {
  const row = db.select({ startsAt: schema.classSessions.startsAt }).from(schema.classSessions).where(eq(schema.classSessions.id, sessionId)).get()!;
  const response = await get(session, `/v1/member/schedule?branchId=${KOR}&date=${isoDate(row.startsAt, 'Asia/Kolkata')}`);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { items: Array<{ id: string; eligibility: { code?: string } }> };
  return body.items.find((item) => item.id === sessionId)?.eligibility.code;
}

const audits = (entityId: string, action: string) =>
  db.select().from(schema.auditLog).where(and(eq(schema.auditLog.entityId, entityId), eq(schema.auditLog.action, action))).all();

/** A class that already ran, with this member booked into it. */
async function pastBooking(member: Session): Promise<string> {
  const sessionId = newClass({ capacity: 5, startsInMs: 3 * DAY });
  const response = await book(member, sessionId);
  expect(response.status).toBe(200);
  const bookingId = ((await response.json()) as { booking: { id: string } }).booking.id;
  const startsAt = now() - 2 * HOUR;
  db.update(schema.classSessions).set({ startsAt, endsAt: startsAt + HOUR }).where(eq(schema.classSessions.id, sessionId)).run();
  return bookingId;
}

/* — The rules themselves ———————————————————————————————————————————— */

describe('class booking rules: the owner’s policy', () => {
  beforeAll(() => setRules({}));

  it('starts with every rule off and shows reception the rules without the right to change them', async () => {
    db.update(schema.tenants)
      .set({ policy: { ...(policyBefore as Record<string, unknown>), classRules: undefined } as never })
      .where(eq(schema.tenants.id, TENANT))
      .run();
    const view = (await (await get(reception, '/v1/admin/schedule/rules')).json()) as ClassRulesView;
    expect(view).toMatchObject({ planBookingWindow: false, waitlistByPlanTier: false, invoiceLateCancelFees: false, noShow: null, source: 'default', canEdit: false });
  });

  it('refuses a change from a role without settings.manage', async () => {
    const body = { planBookingWindow: true, waitlistByPlanTier: false, invoiceLateCancelFees: false, noShow: null };
    expect((await refusal(await send(reception, 'PUT', '/v1/admin/schedule/rules', body))).status).toBe(403);
    expect((await refusal(await send(manager, 'PUT', '/v1/admin/schedule/rules', body))).status).toBe(403);
  });

  it('saves the owner’s rules with an audit entry, and refuses numbers out of bounds', async () => {
    const bad = await send(owner, 'PUT', '/v1/admin/schedule/rules', { planBookingWindow: false, waitlistByPlanTier: false, invoiceLateCancelFees: false, noShow: { strikes: 0, withinDays: 30, blockDays: 7 } });
    expect(bad.status).toBe(422);
    const response = await send(owner, 'PUT', '/v1/admin/schedule/rules', { planBookingWindow: true, waitlistByPlanTier: true, invoiceLateCancelFees: true, noShow: { strikes: 3, withinDays: 30, blockDays: 7 } });
    expect(response.status).toBe(200);
    expect((await response.json()) as ClassRulesView).toMatchObject({ source: 'tenant', canEdit: true, noShow: { strikes: 3 } });
    expect(audits(TENANT, 'tenant.class_rules_updated').length).toBeGreaterThan(0);
    setRules({});
  });

  it('answers the not-licensed refusal when the gym has no classes module', async () => {
    setClassesLicence('suspended');
    try {
      expect((await refusal(await get(owner, '/v1/admin/schedule/rules'))).error).toBe('MODULE_NOT_LICENSED');
      expect((await refusal(await get(owner, '/v1/admin/schedule/class-fees'))).error).toBe('MODULE_NOT_LICENSED');
    } finally {
      setClassesLicence(licenceBefore.status as 'active');
    }
  });
});

/* — Plan booking window and cap (K-05) —————————————————————————————— */

describe('the plan’s booking window and cap on upcoming classes (K-05)', () => {
  beforeEach(() => setRules({}));

  it('ignores the plan’s window while the gym rule is off, and applies it with a clear reason when on', async () => {
    const { session } = await newMember({ bookingWindowHours: 24 });
    const classId = newClass({ capacity: 5, startsInMs: 3 * DAY });
    expect(await eligibilityCode(session, classId)).toBe('BOOK');

    setRules({ planBookingWindow: true });
    expect(await eligibilityCode(session, classId)).toBe('PLAN_BOOKING_WINDOW');
    const refused = await refusal(await book(session, classId));
    expect(refused).toMatchObject({ status: 409, error: 'BOOKING_WINDOW_CLOSED', code: 'PLAN_BOOKING_WINDOW' });

    // A plan with a longer window books the same class.
    const { session: longer } = await newMember({ bookingWindowHours: 24 * 7 });
    expect((await book(longer, classId)).status).toBe(200);
  });

  it('refuses joining the waitlist before the plan’s window opens', async () => {
    setRules({ planBookingWindow: true });
    const { session: filler } = await newMember({ bookingWindowHours: 24 * 7 });
    const { session } = await newMember({ bookingWindowHours: 24 });
    const classId = newClass({ capacity: 1, startsInMs: 3 * DAY });
    expect((await book(filler, classId)).status).toBe(200);
    expect(await refusal(await post(session, '/v1/member/schedule/waitlist', { sessionId: classId }))).toMatchObject({ status: 409, code: 'PLAN_BOOKING_WINDOW' });
  });

  it('caps upcoming bookings by plan, with no cap when the plan sets none', async () => {
    const { session } = await newMember({ maxUpcomingBookings: 1 });
    const first = newClass({ capacity: 5, startsInMs: 2 * DAY });
    const second = newClass({ capacity: 5, startsInMs: 4 * DAY });
    const full = newClass({ capacity: 1, startsInMs: 5 * DAY });
    expect((await book(session, first)).status).toBe(200);
    expect(await eligibilityCode(session, second)).toBe('BOOKING_CAP_REACHED');
    expect(await refusal(await book(session, second))).toMatchObject({ status: 409, error: 'LIMIT_REACHED', code: 'BOOKING_CAP_REACHED' });

    const { session: other } = await newMember();
    expect((await book(other, full)).status).toBe(200);
    expect(await refusal(await post(session, '/v1/member/schedule/waitlist', { sessionId: full }))).toMatchObject({ status: 409, code: 'BOOKING_CAP_REACHED' });

    const { session: uncapped } = await newMember({ maxUpcomingBookings: null });
    expect((await book(uncapped, first)).status).toBe(200);
    expect((await book(uncapped, second)).status).toBe(200);
  });

  it('frees a place under the cap once a booking is cancelled', async () => {
    const { session } = await newMember({ maxUpcomingBookings: 1 });
    const first = newClass({ capacity: 5, startsInMs: 2 * DAY });
    const second = newClass({ capacity: 5, startsInMs: 3 * DAY });
    const booked = (await (await book(session, first)).json()) as { booking: { id: string } };
    expect((await send(session, 'DELETE', `/v1/member/schedule/booking/${booked.booking.id}`)).status).toBe(200);
    expect((await book(session, second)).status).toBe(200);
  });

  it('accepts the cap on a plan from the console and refuses one out of bounds', async () => {
    const product = db.select().from(schema.products).where(and(eq(schema.products.tenantId, TENANT), eq(schema.products.kind, 'membership'))).get()!;
    const before = product.access;
    const versionBefore = product.version;
    try {
      const bad = await send(owner, 'PATCH', `/v1/admin/billing/products/${product.id}`, { access: { ...before, maxUpcomingBookings: 0 } });
      expect(bad.status).toBe(422);
      const ok = await send(owner, 'PATCH', `/v1/admin/billing/products/${product.id}`, { access: { ...before, branchIds: before.allBranches ? [] : before.branchIds, maxUpcomingBookings: 4 } });
      expect(ok.status, await ok.clone().text()).toBe(200);
      expect(db.select().from(schema.products).where(eq(schema.products.id, product.id)).get()!.access).toMatchObject({ maxUpcomingBookings: 4 });
    } finally {
      db.update(schema.products).set({ access: before, version: versionBefore, branchIds: product.branchIds, updatedAt: product.updatedAt }).where(eq(schema.products.id, product.id)).run();
    }
  });
});

/* — Waitlist by tier ——————————————————————————————————————————————— */

describe('the waitlist by plan tier', () => {
  async function queue() {
    const { session: filler } = await newMember();
    const { session: early, fixture: earlyMember } = await newMember({ classPriorityTier: 1 });
    const { session: late, fixture: lateMember } = await newMember({ classPriorityTier: 3 });
    const classId = newClass({ capacity: 1, startsInMs: 3 * DAY });
    const seat = (await (await book(filler, classId)).json()) as { booking: { id: string } };
    const first = (await (await post(early, '/v1/member/schedule/waitlist', { sessionId: classId })).json()) as { waitlist: { position: number } };
    const second = (await (await post(late, '/v1/member/schedule/waitlist', { sessionId: classId })).json()) as { waitlist: { position: number } };
    return { filler, seat: seat.booking.id, classId, early: earlyMember.memberId, late: lateMember.memberId, first, second };
  }

  const offeredTo = (classId: string) =>
    db.select({ memberId: schema.waitlistEntries.memberId }).from(schema.waitlistEntries).where(and(eq(schema.waitlistEntries.sessionId, classId), eq(schema.waitlistEntries.state, 'offered'))).all().map((row) => row.memberId);

  it('keeps first come, first served while the rule is off', async () => {
    setRules({});
    const q = await queue();
    expect([q.first.waitlist.position, q.second.waitlist.position]).toEqual([1, 2]);
    expect((await send(q.filler, 'DELETE', `/v1/member/schedule/booking/${q.seat}`)).status).toBe(200);
    expect(offeredTo(q.classId)).toEqual([q.early]);
  });

  it('offers the seat to the higher tier first when the gym turns the rule on, first come first served within a tier', async () => {
    setRules({ waitlistByPlanTier: true });
    const q = await queue();
    expect(q.second.waitlist.position).toBe(1);
    const tiers = db.select({ memberId: schema.waitlistEntries.memberId, tier: schema.waitlistEntries.priorityTier }).from(schema.waitlistEntries).where(eq(schema.waitlistEntries.sessionId, q.classId)).all();
    expect(Object.fromEntries(tiers.map((row) => [row.memberId, row.tier]))).toEqual({ [q.early]: 1, [q.late]: 3 });
    expect((await send(q.filler, 'DELETE', `/v1/member/schedule/booking/${q.seat}`)).status).toBe(200);
    expect(offeredTo(q.classId)).toEqual([q.late]);
  });
});

/* — Late cancellation fees (K-07) —————————————————————————————————— */

describe('late cancellation fees through billing (K-07)', () => {
  const FEE = 20_000;

  function lateClass(): string {
    // Starts in two days; the free cancellation deadline passed an hour ago.
    const classId = newClass({ capacity: 5, startsInMs: 2 * DAY, cancelDeadlineBeforeMs: 2 * DAY + HOUR });
    db.update(schema.classSessions).set({ lateCancelFeeMinor: FEE }).where(eq(schema.classSessions.id, classId)).run();
    return classId;
  }

  async function bookAndCancelLate(): Promise<{ bookingId: string; memberId: string; body: { cancellation: { feeMinor: number; feeInvoiced: boolean; late: boolean } } }> {
    const { session, fixture } = await newMember();
    const classId = lateClass();
    const booked = (await (await book(session, classId)).json()) as { booking: { id: string } };
    const response = await send(session, 'DELETE', `/v1/member/schedule/booking/${booked.booking.id}`);
    expect(response.status).toBe(200);
    return { bookingId: booked.booking.id, memberId: fixture.memberId, body: (await response.json()) as never };
  }

  const feeFor = (bookingId: string) => db.select().from(schema.classFees).where(eq(schema.classFees.bookingId, bookingId)).all();

  it('invoices nothing while the gym does not invoice fees', async () => {
    setRules({});
    const { bookingId, body } = await bookAndCancelLate();
    expect(body.cancellation).toMatchObject({ late: true, feeMinor: FEE, feeInvoiced: false });
    expect(feeFor(bookingId)).toEqual([]);
  });

  it('invoices the fee the member was shown, once, with tax inside it', async () => {
    setRules({ invoiceLateCancelFees: true });
    const { bookingId, memberId, body } = await bookAndCancelLate();
    expect(body.cancellation).toMatchObject({ late: true, feeInvoiced: true });
    const [fee] = feeFor(bookingId);
    expect(fee).toMatchObject({ state: 'invoiced', kind: 'late_cancel', memberId });
    const invoice = db.select().from(schema.invoices).where(eq(schema.invoices.id, fee!.invoiceId!)).get()!;
    expect(invoice).toMatchObject({ refType: 'class_fee', refId: fee!.id, memberId });
    expect(Math.abs(invoice.totalMinor - FEE)).toBeLessThanOrEqual(1);

    // The same cancellation recorded again raises nothing new.
    const booking = db.select().from(schema.bookings).where(eq(schema.bookings.id, bookingId)).get()!;
    const session = db.select().from(schema.classSessions).where(eq(schema.classSessions.id, booking.sessionId)).get()!;
    const ctx: RequestContext = { tenantId: TENANT, userId: 'system', role: 'owner', name: 'Test', ip: 'test', userAgent: 'test', requestId: 'r', sessionId: 's', authMethod: 'cookie', memberId: null, staffId: null, branchIds: [KOR], activeBranchId: null, permissions: [], impersonatorId: null };
    const again = raiseLateCancelFee(ctx, booking, session, 'Class');
    expect(again).toMatchObject({ feeId: fee!.id, replayed: true });
    expect(feeFor(bookingId)).toHaveLength(1);
  });

  it('raises the same fee when the desk releases a seat late', async () => {
    setRules({ invoiceLateCancelFees: true });
    const { session } = await newMember();
    const classId = lateClass();
    const booked = (await (await book(session, classId)).json()) as { booking: { id: string } };
    const response = await post(manager, `/v1/admin/schedule/booking/${booked.booking.id}/release`, { reason: 'Member called' });
    expect(response.status).toBe(200);
    expect((await response.json()) as { feeInvoiced: boolean }).toMatchObject({ state: 'late_cancelled', feeInvoiced: true });
    expect(feeFor(booked.booking.id)).toHaveLength(1);
  });

  it('lets a manager waive a fee with a reason, voiding its invoice, and refuses reception, another gym and a paid fee', async () => {
    setRules({ invoiceLateCancelFees: true });
    const { bookingId } = await bookAndCancelLate();
    const fee = feeFor(bookingId)[0]!;

    const list = (await (await get(manager, '/v1/admin/schedule/class-fees?state=invoiced')).json()) as { items: Array<{ id: string }>; canWaive: boolean };
    expect(list.canWaive).toBe(true);
    expect(list.items.map((row) => row.id)).toContain(fee.id);
    const reefList = (await (await get(reefOwner, '/v1/admin/schedule/class-fees')).json()) as { items: Array<{ id: string }> };
    expect(reefList.items.map((row) => row.id)).not.toContain(fee.id);

    expect((await post(reception, `/v1/admin/schedule/class-fees/${fee.id}/waive`, { reason: 'Traffic jam' })).status).toBe(403);
    expect((await post(reefOwner, `/v1/admin/schedule/class-fees/${fee.id}/waive`, { reason: 'Traffic jam' })).status).toBe(404);
    expect((await post(manager, `/v1/admin/schedule/class-fees/${fee.id}/waive`, { reason: 'no' })).status).toBe(422);

    const waived = await post(manager, `/v1/admin/schedule/class-fees/${fee.id}/waive`, { reason: 'Stuck in traffic, first time' });
    expect(waived.status).toBe(200);
    expect((await waived.json()) as { alreadyWaived: boolean }).toMatchObject({ state: 'waived', alreadyWaived: false });
    expect(db.select().from(schema.invoices).where(eq(schema.invoices.id, fee.invoiceId!)).get()!.voided).toBe(true);
    expect(feeFor(bookingId)[0]).toMatchObject({ state: 'waived', waivedReason: 'Stuck in traffic, first time' });
    expect(audits(fee.id, 'class_fee.waived')).toHaveLength(1);

    // Pressing it twice changes nothing more.
    const twice = await post(manager, `/v1/admin/schedule/class-fees/${fee.id}/waive`, { reason: 'Stuck in traffic, first time' });
    expect((await twice.json()) as { alreadyWaived: boolean }).toMatchObject({ alreadyWaived: true });
    expect(audits(fee.id, 'class_fee.waived')).toHaveLength(1);

    const { bookingId: paidBooking } = await bookAndCancelLate();
    const paid = feeFor(paidBooking)[0]!;
    db.update(schema.invoices).set({ paidMinor: 5_000, state: 'partially_paid' }).where(eq(schema.invoices.id, paid.invoiceId!)).run();
    expect(await refusal(await post(manager, `/v1/admin/schedule/class-fees/${paid.id}/waive`, { reason: 'Goodwill gesture' }))).toMatchObject({ status: 409, code: 'CLASS_FEE_PAID' });
    expect(feeFor(paidBooking)[0]!.state).toBe('invoiced');
  });
});

/* — No-show strikes ———————————————————————————————————————————————— */

describe('booking pauses after missed classes', () => {
  const markNoShow = (bookingId: string) => post(manager, `/v1/admin/schedule/booking/${bookingId}/attendance`, { state: 'no_show' });
  const blocksOf = (memberId: string) => db.select().from(schema.bookingBlocks).where(eq(schema.bookingBlocks.memberId, memberId)).all();

  it('starts no pause while the rule is off', async () => {
    setRules({});
    const { session, fixture } = await newMember();
    expect((await markNoShow(await pastBooking(session))).status).toBe(200);
    expect((await markNoShow(await pastBooking(session))).status).toBe(200);
    expect(blocksOf(fixture.memberId)).toEqual([]);
  });

  it('pauses booking at the last strike, says why, and lets a manager lift it with a reason', async () => {
    setRules({ noShow: { strikes: 2, withinDays: 30, blockDays: 7 } });
    const { session, fixture } = await newMember();
    const first = await pastBooking(session);
    const second = await pastBooking(session);
    expect((await markNoShow(first)).status).toBe(200);
    expect(blocksOf(fixture.memberId)).toEqual([]);
    expect((await markNoShow(second)).status).toBe(200);
    const [block] = blocksOf(fixture.memberId);
    expect(block).toMatchObject({ strikes: 2, clearedAt: null, triggerBookingId: second });
    expect(block!.endsAt - block!.startsAt).toBe(7 * DAY);

    // Marking the same booking again starts nothing new.
    expect((await post(manager, `/v1/admin/schedule/booking/${second}/attendance`, { state: 'attended' })).status).toBe(200);
    expect((await markNoShow(second)).status).toBe(200);
    expect(blocksOf(fixture.memberId)).toHaveLength(1);

    const next = newClass({ capacity: 5, startsInMs: 2 * DAY });
    expect(await eligibilityCode(session, next)).toBe('BOOKING_BLOCKED');
    expect(await refusal(await book(session, next))).toMatchObject({ status: 403, error: 'FORBIDDEN', code: 'BOOKING_BLOCKED' });
    const full = newClass({ capacity: 1, startsInMs: 2 * DAY });
    const { session: other } = await newMember();
    expect((await book(other, full)).status).toBe(200);
    expect(await refusal(await post(session, '/v1/member/schedule/waitlist', { sessionId: full }))).toMatchObject({ status: 403, code: 'BOOKING_BLOCKED' });

    const listed = (await (await get(manager, `/v1/admin/schedule/blocks?memberId=${fixture.memberId}`)).json()) as { items: Array<{ id: string; active: boolean }>; canClear: boolean };
    expect(listed).toMatchObject({ canClear: true, items: [{ id: block!.id, active: true }] });

    expect((await post(reception, `/v1/admin/schedule/blocks/${block!.id}/clear`, { reason: 'Doctor’s note' })).status).toBe(403);
    expect((await post(reefOwner, `/v1/admin/schedule/blocks/${block!.id}/clear`, { reason: 'Doctor’s note' })).status).toBe(404);
    expect((await post(manager, `/v1/admin/schedule/blocks/${block!.id}/clear`, { reason: '' })).status).toBe(422);
    expect((await post(manager, `/v1/admin/schedule/blocks/${block!.id}/clear`, { reason: 'Doctor’s note shown' })).status).toBe(200);
    expect(audits(block!.id, 'booking_block.cleared')).toHaveLength(1);
    expect(await refusal(await post(manager, `/v1/admin/schedule/blocks/${block!.id}/clear`, { reason: 'Doctor’s note shown' }))).toMatchObject({ status: 409, code: 'BLOCK_ALREADY_CLEARED' });

    expect((await book(session, next)).status).toBe(200);
  });

  it('lets a comped seat through a pause: the override waives eligibility', async () => {
    setRules({ noShow: { strikes: 1, withinDays: 30, blockDays: 7 } });
    const { session, fixture } = await newMember();
    expect((await markNoShow(await pastBooking(session))).status).toBe(200);
    expect(blocksOf(fixture.memberId)).toHaveLength(1);
    const next = newClass({ capacity: 5, startsInMs: 2 * DAY });
    const comp = await post(manager, `/v1/admin/schedule/session/${next}/book-override`, { memberId: fixture.memberId, idempotencyKey: id('idem'), reason: 'Owner comped this one' });
    expect(comp.status).toBe(200);
  });
});
