import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db, schema, sqlite } from '../db/client.js';
import { id } from '../lib/ids.js';
import { addDays, isoDate, now } from '../lib/time.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { createMember } from './support/fixtures.js';
import { call, signIn, staffIdFor, type TestSession } from './helpers/session.js';

/* ============================================================================
   S07 personal training: trainer availability, booking ahead with a reserved
   credit, cancelling under the gym's policy, closing a session, and the
   commission a completed session earns.

   Adversarial: a double-booking race (and the database trigger behind it),
   booking without a credit, an expired pack, a bound pack used with another
   trainer, a trainer acting for another trainer, another branch, another gym,
   and the PT licence switched off.

   Dates are built from the IST day start (tomorrow and later), and every
   window covers 06:00 to 22:00, so nothing depends on the time of day.
   Everything made here is removed in afterAll; the gym's PT policy and
   licence are put back exactly as they were.
   ========================================================================= */

const SHARK = 'ten_shark';
const TZ = 'Asia/Kolkata';
const COMMISSION_START = '2019-06-01';
const COMMISSION_END = '2019-06-30';

type ErrorBody = { error: { code: string; message: string; details?: Record<string, unknown> } };
interface Booking { id: string; state: string; creditState: string | null; trainerId: string; startsAt: string; notes: string | null; source: string }
interface Slots { days: Array<{ date: string; slots: Array<{ startsAt: string; endsAt: string }> }> }

let owner: TestSession;
let manager: TestSession;
let reception: TestSession;
let rehan: TestSession;
let nikhil: TestSession;
let reefOwner: TestSession;
let rehanId = '';
let nikhilId = '';
let savedPolicy: unknown;
let ptLicence: typeof schema.tenantModuleLicences.$inferSelect | undefined;

const windows: string[] = [];
const exceptions: string[] = [];
const appointments: string[] = [];
const products: string[] = [];
const members: string[] = [];
let keySeq = 0;
const key = () => `s07pt-${Date.now()}-${++keySeq}`;

const today = () => isoDate(now(), TZ);
const tomorrow = () => addDays(today(), 1);
const weekdayOf = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}
async function refusal(response: Response): Promise<{ status: number; code: string; reason: unknown }> {
  const body = await json<ErrorBody>(response);
  return { status: response.status, code: body.error.code, reason: body.error.details?.code };
}

/** A PT pack product of this suite's own, optionally bound to a trainer. */
function ptProduct(input: { credits: number; expireDays: number; priceMinor: number; trainerId?: string | null }): string {
  const template = db.select().from(schema.products).where(eq(schema.products.id, 'prd_class_10')).get()!;
  const productId = id('prd');
  db.insert(schema.products)
    .values({
      ...template,
      id: productId,
      kind: 'pt_credits',
      name: `SAMPLE S07 PT ${input.credits}`,
      credits: input.credits,
      creditsExpireDays: input.expireDays,
      durationDays: input.expireDays,
      priceMinor: input.priceMinor,
      taxRateBp: 0,
      trainerId: input.trainerId ?? null,
    })
    .run();
  products.push(productId);
  return productId;
}

/** Sells a pack at the desk and pays it in full, so its credits exist. */
async function buyPack(memberId: string, productId: string) {
  const sale = await call(owner, 'POST', `/v1/admin/billing/members/${memberId}/credit-packs`, { productId }, { 'idempotency-key': key() });
  expect(sale.status, await sale.clone().text()).toBe(200);
  const body = await json<{ packId: string; invoiceId: string; totalMinor: number }>(sale);
  const paid = await call(owner, 'POST', `/v1/admin/billing/invoices/${body.invoiceId}/payments`, { amountMinor: body.totalMinor, method: 'cash', idempotencyKey: key() });
  expect(paid.status, await paid.clone().text()).toBe(200);
  return body;
}

async function memberWithLogin(name: string, branchId = 'br_kor') {
  const member = createMember({ withLogin: true, firstName: name, branchId });
  members.push(member.memberId);
  resetRateLimitsForTest();
  return { ...member, session: await signIn(member.email!, 'shark', true) };
}

async function addWindow(session: TestSession, body: Record<string, unknown>) {
  const response = await call(session, 'POST', '/v1/admin/pt/availability/windows', body);
  if (response.status === 201) windows.push((await json<{ window: { id: string } }>(response.clone())).window.id);
  return response;
}

async function slots(session: TestSession, path: string): Promise<string[]> {
  const response = await call(session, 'GET', path);
  expect(response.status, await response.clone().text()).toBe(200);
  return (await json<Slots>(response)).days.flatMap((day) => day.slots.map((slot) => slot.startsAt));
}
const staffSlots = (trainerId: string, day: string, session = owner) =>
  slots(session, `/v1/admin/pt/slots?trainerId=${trainerId}&branchId=br_kor&from=${day}&days=1`);

async function memberBook(session: TestSession, body: Record<string, unknown>, idem = key()) {
  const response = await call(session, 'POST', '/v1/member/pt/bookings', { branchId: 'br_kor', note: null, ...body }, { 'idempotency-key': idem });
  if (response.status === 201) appointments.push((await json<{ booking: Booking }>(response.clone())).booking.id);
  return response;
}
async function staffBook(session: TestSession, body: Record<string, unknown>, idem = key()) {
  const response = await call(session, 'POST', '/v1/admin/pt/bookings', { branchId: 'br_kor', note: null, ...body }, { 'idempotency-key': idem });
  if (response.status === 201) appointments.push((await json<{ booking: Booking }>(response.clone())).booking.id);
  return response;
}

async function ptCredits(session: TestSession): Promise<number> {
  const response = await call(session, 'GET', '/v1/member/pt/bookings');
  expect(response.status).toBe(200);
  return (await json<{ credits: { usable: number } }>(response)).credits.usable;
}

/** Moves a booking into the past (the only way a test can close one). */
function moveToPast(appointmentId: string, startsAt: number) {
  db.update(schema.appointments).set({ startsAt, endsAt: startsAt + 3_600_000 }).where(eq(schema.appointments.id, appointmentId)).run();
}

function setPtPolicy(pt: unknown) {
  const tenant = db.select().from(schema.tenants).where(eq(schema.tenants.id, SHARK)).get()!;
  const policy = { ...(tenant.policy as Record<string, unknown>) };
  if (pt === undefined) delete policy.pt;
  else policy.pt = pt;
  db.update(schema.tenants).set({ policy: policy as never }).where(eq(schema.tenants.id, SHARK)).run();
}

beforeAll(async () => {
  resetRateLimitsForTest();
  owner = await signIn('owner@sharkfitness.in', 'shark', true);
  manager = await signIn('manager@sharkfitness.in', 'shark', true);
  reception = await signIn('reception@sharkfitness.in', 'shark', true);
  rehan = await signIn('rehan@sharkfitness.in', 'shark', true);
  nikhil = await signIn('nikhil@sharkfitness.in', 'shark', true);
  reefOwner = await signIn('owner@reefathletic.in', 'reef', true);
  rehanId = staffIdFor('rehan@sharkfitness.in');
  nikhilId = staffIdFor('nikhil@sharkfitness.in');
  const tenant = db.select().from(schema.tenants).where(eq(schema.tenants.id, SHARK)).get()!;
  savedPolicy = (tenant.policy as Record<string, unknown>).pt;
  ptLicence = db.select().from(schema.tenantModuleLicences).where(and(eq(schema.tenantModuleLicences.tenantId, SHARK), eq(schema.tenantModuleLicences.module, 'pt'))).get();
  setPtPolicy(undefined);

  // Rehan (himself) and Nikhil (by the branch manager) open 06:00–22:00 in
  // one-hour slots at Koramangala on each of the next four days' weekdays.
  const weekdays = new Set([1, 2, 3, 4].map((offset) => weekdayOf(addDays(today(), offset))));
  for (const weekday of weekdays) {
    expect((await addWindow(rehan, { branchId: 'br_kor', weekday, startMinute: 360, endMinute: 1320, slotMinutes: 60 })).status).toBe(201);
    expect((await addWindow(manager, { trainerId: nikhilId, branchId: 'br_kor', weekday, startMinute: 360, endMinute: 1320, slotMinutes: 60 })).status).toBe(201);
  }
});

afterAll(() => {
  if (appointments.length) db.delete(schema.appointments).where(inArray(schema.appointments.id, appointments)).run();
  db.delete(schema.appointments).where(and(eq(schema.appointments.tenantId, SHARK), inArray(schema.appointments.memberId, members.length ? members : ['-']))).run();
  if (windows.length) db.delete(schema.trainerAvailability).where(inArray(schema.trainerAvailability.id, windows)).run();
  db.delete(schema.trainerAvailabilityExceptions).where(inArray(schema.trainerAvailabilityExceptions.trainerId, [rehanId, nikhilId])).run();
  db.delete(schema.trainerAvailability).where(inArray(schema.trainerAvailability.trainerId, [rehanId, nikhilId])).run();
  db.delete(schema.commissionLines)
    .where(and(eq(schema.commissionLines.tenantId, SHARK), eq(schema.commissionLines.periodStart, COMMISSION_START)))
    .run();
  setPtPolicy(savedPolicy);
  const licence = db.select().from(schema.tenantModuleLicences).where(and(eq(schema.tenantModuleLicences.tenantId, SHARK), eq(schema.tenantModuleLicences.module, 'pt'))).get();
  if (!licence && ptLicence) db.insert(schema.tenantModuleLicences).values(ptLicence).run();
});

describe('availability: set by the trainer or a manager', () => {
  it('shows the windows and turns them into one-hour slots', async () => {
    const view = await call(rehan, 'GET', '/v1/admin/pt/availability?branchId=br_kor');
    expect(view.status).toBe(200);
    const body = await json<{ trainerId: string; windows: unknown[]; canEdit: boolean; timeZone: string }>(view);
    expect(body.trainerId).toBe(rehanId);
    expect(body.windows.length).toBeGreaterThan(0);
    expect(body.canEdit).toBe(true);
    expect(body.timeZone).toBe(TZ);
    const open = await staffSlots(rehanId, tomorrow());
    expect(open.length).toBeGreaterThan(0);
    for (const startsAt of open) expect(isoDate(Date.parse(startsAt), TZ)).toBe(tomorrow());
  });

  it('refuses overlapping or back-to-front windows', async () => {
    const weekday = weekdayOf(tomorrow());
    const overlap = await refusal(await addWindow(rehan, { branchId: 'br_kor', weekday, startMinute: 600, endMinute: 660, slotMinutes: 60 }));
    expect(overlap).toMatchObject({ status: 409, reason: 'PT_WINDOW_OVERLAP' });
    // The same weekday at another branch overlaps too: a trainer is in one place at a time.
    const elsewhere = await refusal(await addWindow(rehan, { branchId: 'br_ind', weekday, startMinute: 600, endMinute: 660, slotMinutes: 60 }));
    expect(elsewhere).toMatchObject({ status: 409, reason: 'PT_WINDOW_OVERLAP' });
    const backwards = await refusal(await addWindow(rehan, { branchId: 'br_kor', weekday, startMinute: 600, endMinute: 540, slotMinutes: 30 }));
    expect(backwards).toMatchObject({ status: 422, reason: 'PT_WINDOW_INVALID' });
  });

  it('lets a trainer edit only their own; reception may not edit a trainer\'s', async () => {
    const weekday = weekdayOf(addDays(today(), 5));
    expect((await addWindow(rehan, { trainerId: nikhilId, branchId: 'br_kor', weekday, startMinute: 300, endMinute: 330, slotMinutes: 30 })).status).toBe(404);
    expect((await call(rehan, 'GET', `/v1/admin/pt/availability?trainerId=${nikhilId}&branchId=br_kor`)).status).toBe(404);
    expect((await addWindow(reception, { trainerId: rehanId, branchId: 'br_kor', weekday, startMinute: 300, endMinute: 330, slotMinutes: 30 })).status).toBe(403);
    const nikhilWindow = windows.find((windowId) => db.select().from(schema.trainerAvailability).where(eq(schema.trainerAvailability.id, windowId)).get()?.trainerId === nikhilId)!;
    expect((await call(rehan, 'DELETE', `/v1/admin/pt/availability/windows/${nikhilWindow}`)).status).toBe(404);
    expect((await call(reefOwner, 'DELETE', `/v1/admin/pt/availability/windows/${nikhilWindow}`)).status).toBe(404);
    // The trainer may remove a window of their own, and it is gone.
    const own = await addWindow(rehan, { branchId: 'br_kor', weekday, startMinute: 300, endMinute: 330, slotMinutes: 30 });
    expect(own.status, await own.clone().text()).toBe(201);
    const ownId = windows[windows.length - 1]!;
    expect((await call(rehan, 'DELETE', `/v1/admin/pt/availability/windows/${ownId}`)).status).toBe(200);
    expect(db.select().from(schema.trainerAvailability).where(eq(schema.trainerAvailability.id, ownId)).get()?.state).toBe('removed');
  });

  it('a whole day off empties that day; removing it brings the slots back', async () => {
    const day = addDays(today(), 3);
    expect((await staffSlots(rehanId, day)).length).toBeGreaterThan(0);
    const off = await call(rehan, 'POST', '/v1/admin/pt/availability/exceptions', { branchId: 'br_kor', onDate: day, kind: 'off', reason: 'SAMPLE leave' });
    expect(off.status, await off.clone().text()).toBe(201);
    const exceptionId = (await json<{ exception: { id: string } }>(off)).exception.id;
    exceptions.push(exceptionId);
    expect(await staffSlots(rehanId, day)).toEqual([]);
    expect((await call(nikhil, 'DELETE', `/v1/admin/pt/availability/exceptions/${exceptionId}`)).status).toBe(404);
    const past = await refusal(await call(rehan, 'POST', '/v1/admin/pt/availability/exceptions', { branchId: 'br_kor', onDate: addDays(today(), -1), kind: 'off' }));
    expect(past).toMatchObject({ status: 422, reason: 'PT_EXCEPTION_IN_PAST' });
    expect((await call(rehan, 'DELETE', `/v1/admin/pt/availability/exceptions/${exceptionId}`)).status).toBe(200);
    expect((await staffSlots(rehanId, day)).length).toBeGreaterThan(0);
  });

  it('an extra block adds slots on a day with no window', async () => {
    const day = addDays(today(), 6);
    const weekday = weekdayOf(day);
    const hasWindow = [1, 2, 3, 4].some((offset) => weekdayOf(addDays(today(), offset)) === weekday);
    if (hasWindow) return; // Only when the sixth day falls on a weekday with no window (always, in a 7-day week).
    expect(await staffSlots(nikhilId, day)).toEqual([]);
    const extra = await call(manager, 'POST', '/v1/admin/pt/availability/exceptions', { trainerId: nikhilId, branchId: 'br_kor', onDate: day, kind: 'extra', startMinute: 420, endMinute: 540, slotMinutes: 60 });
    expect(extra.status, await extra.clone().text()).toBe(201);
    exceptions.push((await json<{ exception: { id: string } }>(extra)).exception.id);
    expect((await staffSlots(nikhilId, day)).length).toBeGreaterThan(0);
  });
});

describe('booking ahead: the credit rules', () => {
  it('lists bookable trainers and their open slots to the member', async () => {
    const member = await memberWithLogin('SAMPLE PtSlots');
    const trainers = await call(member.session, 'GET', '/v1/member/pt/trainers');
    expect(trainers.status).toBe(200);
    const ids = (await json<{ items: Array<{ trainerId: string }> }>(trainers)).items.map((row) => row.trainerId);
    expect(ids).toEqual(expect.arrayContaining([rehanId, nikhilId]));
    const open = await slots(member.session, `/v1/member/pt/availability?trainerId=${rehanId}&from=${tomorrow()}&days=1`);
    expect(open).toEqual(await staffSlots(rehanId, tomorrow()));
    // Not at a branch that is not the member's.
    expect((await call(member.session, 'GET', `/v1/member/pt/availability?trainerId=${rehanId}&branchId=br_ind`)).status).toBe(404);
  });

  it('refuses a booking without a PT credit', async () => {
    const member = await memberWithLogin('SAMPLE PtNoCredit');
    const [slot] = await staffSlots(rehanId, tomorrow());
    const response = await refusal(await memberBook(member.session, { trainerId: rehanId, startsAt: slot }));
    expect(response).toMatchObject({ status: 402, code: 'ENTITLEMENT_MISSING', reason: 'PT_NO_CREDIT' });
  });

  it('a pack bound to one trainer pays only for that trainer, and the credit is reserved at booking', async () => {
    const member = await memberWithLogin('SAMPLE PtBound');
    await buyPack(member.memberId, ptProduct({ credits: 5, expireDays: 60, priceMinor: 5_000_00, trainerId: rehanId }));
    const pack = db.select().from(schema.creditPacks).where(eq(schema.creditPacks.memberId, member.memberId)).get()!;
    expect(pack.trainerId).toBe(rehanId);
    expect(await ptCredits(member.session)).toBe(5);

    const [slot] = await staffSlots(nikhilId, tomorrow());
    const other = await refusal(await memberBook(member.session, { trainerId: nikhilId, startsAt: slot }));
    expect(other).toMatchObject({ status: 402, reason: 'PT_CREDIT_BOUND_TO_OTHER_TRAINER' });
    // Through the old log route too: a session recorded with another trainer cannot draw on it.
    const logged = await refusal(await call(owner, 'POST', `/v1/admin/pt/members/${member.memberId}/sessions`, { note: null, trainerId: nikhilId }, { 'idempotency-key': key() }));
    expect(logged.status).toBe(402);

    const [rehanSlot] = await staffSlots(rehanId, tomorrow());
    const idem = key();
    const booked = await memberBook(member.session, { trainerId: rehanId, startsAt: rehanSlot }, idem);
    expect(booked.status, await booked.clone().text()).toBe(201);
    const booking = (await json<{ booking: Booking }>(booked)).booking;
    expect(booking).toMatchObject({ state: 'booked', creditState: 'reserved', trainerId: rehanId, source: 'booking' });
    expect(await ptCredits(member.session)).toBe(4);
    expect(await staffSlots(rehanId, tomorrow())).not.toContain(rehanSlot);

    // Replaying the request answers with the same booking and spends nothing more.
    const again = await call(member.session, 'POST', '/v1/member/pt/bookings', { branchId: 'br_kor', note: null, trainerId: rehanId, startsAt: rehanSlot }, { 'idempotency-key': idem });
    expect(again.status).toBe(200);
    expect((await json<{ booking: Booking; replayed: boolean }>(again)).booking.id).toBe(booking.id);
    expect(await ptCredits(member.session)).toBe(4);
    const [laterSlot] = (await staffSlots(rehanId, tomorrow())).slice(-1);
    const mismatch = await call(member.session, 'POST', '/v1/member/pt/bookings', { branchId: 'br_kor', note: null, trainerId: rehanId, startsAt: laterSlot }, { 'idempotency-key': idem });
    expect(mismatch.status).toBe(409);
    expect((await json<ErrorBody>(mismatch)).error.code).toBe('IDEMPOTENCY_MISMATCH');

    // The same member cannot hold two sessions at once.
    const nikhilOpen = await staffSlots(nikhilId, tomorrow());
    if (nikhilOpen.includes(rehanSlot!)) {
      const clash = await refusal(await staffBook(owner, { memberId: member.memberId, trainerId: nikhilId, startsAt: rehanSlot }));
      expect(clash).toMatchObject({ status: 409, reason: 'PT_MEMBER_DOUBLE_BOOKED' });
    }
    // A slot that is not open (off the grid) is refused.
    const offGrid = new Date(Date.parse(laterSlot!) + 15 * 60_000).toISOString();
    expect(await refusal(await memberBook(member.session, { trainerId: rehanId, startsAt: offGrid }))).toMatchObject({ status: 409, reason: 'PT_SLOT_UNAVAILABLE' });
    // Only at the member's own branches.
    const away = await refusal(await memberBook(member.session, { trainerId: rehanId, startsAt: laterSlot, branchId: 'br_ind' }));
    expect(away).toMatchObject({ status: 422, reason: 'PT_BRANCH_NOT_MEMBERS' });
  });

  it('refuses credits that expire before the session, and expired credits', async () => {
    const member = await memberWithLogin('SAMPLE PtExpiring');
    await buyPack(member.memberId, ptProduct({ credits: 2, expireDays: 1, priceMinor: 1_000_00 }));
    // The lot is valid through tomorrow; a session the day after is past it.
    const dayAfter = addDays(today(), 2);
    const [late] = await staffSlots(rehanId, dayAfter);
    expect(await refusal(await memberBook(member.session, { trainerId: rehanId, startsAt: late }))).toMatchObject({ status: 402, reason: 'PT_CREDIT_EXPIRES_BEFORE_SESSION' });
    // A lot that expired yesterday (the ledger is append-only, so a fresh
    // member holds it): nothing is usable.
    const lapsed = await memberWithLogin('SAMPLE PtExpired');
    db.insert(schema.credits)
      .values({ id: id('crd'), tenantId: SHARK, memberId: lapsed.memberId, kind: 'pt', delta: 3, reason: 'SAMPLE expired grant', refType: 'grant', refId: id('ref'), expiresOn: addDays(today(), -1), createdAt: now() - 90 * 86_400_000, lotId: null, packId: null })
      .run();
    const [soon] = await staffSlots(rehanId, tomorrow());
    expect(await refusal(await memberBook(lapsed.session, { trainerId: rehanId, startsAt: soon }))).toMatchObject({ status: 402, reason: 'PT_NO_CREDIT' });
  });

  it('a double-booking race books the slot once', async () => {
    const first = await memberWithLogin('SAMPLE PtRaceA');
    const second = await memberWithLogin('SAMPLE PtRaceB');
    const product = ptProduct({ credits: 3, expireDays: 60, priceMinor: 3_000_00 });
    await buyPack(first.memberId, product);
    await buyPack(second.memberId, product);
    const [slot] = await staffSlots(rehanId, addDays(today(), 2));
    const answers = await Promise.all([
      memberBook(first.session, { trainerId: rehanId, startsAt: slot }),
      memberBook(second.session, { trainerId: rehanId, startsAt: slot }),
      staffBook(reception, { memberId: second.memberId, trainerId: rehanId, startsAt: slot }),
    ]);
    const statuses = answers.map((response) => response.status).sort();
    expect(statuses).toEqual([201, 409, 409]);
    const held = db
      .select()
      .from(schema.appointments)
      .where(and(eq(schema.appointments.trainerId, rehanId), eq(schema.appointments.startsAt, Date.parse(slot!)), eq(schema.appointments.state, 'booked')))
      .all();
    expect(held).toHaveLength(1);
    // Only the winner's credit is reserved.
    expect((await ptCredits(first.session)) + (await ptCredits(second.session))).toBe(5);
  });

  it('the database itself refuses a second booking of a trainer\'s time', () => {
    const booked = db.select().from(schema.appointments).where(and(eq(schema.appointments.trainerId, rehanId), eq(schema.appointments.source, 'booking'), eq(schema.appointments.state, 'booked'))).get()!;
    const row = { ...booked, id: id('apt'), memberId: members[0]!, idempotencyKey: null, startsAt: booked.startsAt + 30 * 60_000, endsAt: booked.endsAt + 30 * 60_000 };
    expect(() => db.insert(schema.appointments).values(row).run()).toThrow(/PT_TRAINER_DOUBLE_BOOKED/);
    // A session recorded after the fact ('log') holds no time and is not refused.
    const logRow = { ...row, id: id('apt'), source: 'log', state: 'attended' };
    db.insert(schema.appointments).values(logRow).run();
    appointments.push(logRow.id);
    // Moving another booking onto it is refused too.
    const other = { ...booked, id: id('apt'), memberId: members[0]!, idempotencyKey: null, startsAt: booked.startsAt + 7 * 86_400_000, endsAt: booked.endsAt + 7 * 86_400_000 };
    db.insert(schema.appointments).values(other).run();
    appointments.push(other.id);
    expect(() => sqlite.prepare('update appointments set starts_at = ?, ends_at = ? where id = ?').run(booked.startsAt, booked.endsAt, other.id)).toThrow(/PT_TRAINER_DOUBLE_BOOKED/);
  });
});

describe('cancelling under the gym\'s policy', () => {
  it('with no late-cancel window set, a member\'s cancellation always returns the credit', async () => {
    const member = await memberWithLogin('SAMPLE PtCancel');
    await buyPack(member.memberId, ptProduct({ credits: 2, expireDays: 60, priceMinor: 2_000_00 }));
    const [slot] = await staffSlots(rehanId, tomorrow());
    const booking = (await json<{ booking: Booking }>(await memberBook(member.session, { trainerId: rehanId, startsAt: slot }))).booking;
    expect(await ptCredits(member.session)).toBe(1);
    const cancelled = await call(member.session, 'POST', `/v1/member/pt/bookings/${booking.id}/cancel`, { reason: 'SAMPLE travel' });
    expect(cancelled.status).toBe(200);
    expect((await json<{ booking: Booking }>(cancelled)).booking).toMatchObject({ state: 'cancelled', creditState: 'refunded' });
    expect(await ptCredits(member.session)).toBe(2);
    expect((await call(member.session, 'POST', `/v1/member/pt/bookings/${booking.id}/cancel`, { reason: null })).status).toBe(409);
    expect(await staffSlots(rehanId, tomorrow())).toContain(slot);
  });

  it('inside the owner\'s window a member forfeits the credit; the gym cancelling always returns it', async () => {
    const policy = await call(owner, 'PUT', '/v1/admin/pt/policy', { lateCancelWindowHours: 168, minNoticeHours: null });
    expect(policy.status, await policy.clone().text()).toBe(200);
    expect((await call(reception, 'PUT', '/v1/admin/pt/policy', { lateCancelWindowHours: 1, minNoticeHours: null })).status).toBe(403);
    expect((await call(owner, 'PUT', '/v1/admin/pt/policy', { lateCancelWindowHours: 500, minNoticeHours: null })).status).toBe(422);
    try {
      const member = await memberWithLogin('SAMPLE PtLate');
      await buyPack(member.memberId, ptProduct({ credits: 3, expireDays: 60, priceMinor: 3_000_00 }));
      const [a, b] = await staffSlots(rehanId, tomorrow());
      const first = (await json<{ booking: Booking }>(await memberBook(member.session, { trainerId: rehanId, startsAt: a }))).booking;
      const second = (await json<{ booking: Booking }>(await memberBook(member.session, { trainerId: rehanId, startsAt: b }))).booking;
      expect(await ptCredits(member.session)).toBe(1);
      const late = await call(member.session, 'POST', `/v1/member/pt/bookings/${first.id}/cancel`, { reason: null });
      expect((await json<{ booking: Booking }>(late)).booking).toMatchObject({ state: 'late_cancelled', creditState: 'forfeited' });
      expect(await ptCredits(member.session)).toBe(1);
      const byGym = await call(rehan, 'POST', `/v1/admin/pt/bookings/${second.id}/cancel`, { reason: 'SAMPLE trainer ill' });
      expect((await json<{ booking: Booking }>(byGym)).booking).toMatchObject({ state: 'cancelled', creditState: 'refunded' });
      expect(await ptCredits(member.session)).toBe(2);
    } finally {
      expect((await call(owner, 'PUT', '/v1/admin/pt/policy', { lateCancelWindowHours: null, minNoticeHours: null })).status).toBe(200);
    }
    const view = await json<{ lateCancelWindowHours: number | null }>(await call(manager, 'GET', '/v1/admin/pt/policy'));
    expect(view.lateCancelWindowHours).toBeNull();
  });

  it('a member cannot cancel another member\'s session', async () => {
    const someone = await memberWithLogin('SAMPLE PtNosy');
    const other = db.select().from(schema.appointments).where(and(eq(schema.appointments.trainerId, rehanId), eq(schema.appointments.state, 'booked'))).get()!;
    expect((await call(someone.session, 'POST', `/v1/member/pt/bookings/${other.id}/cancel`, { reason: null })).status).toBe(404);
  });
});

describe('the session log and commission', () => {
  it('the trainer closes a session once it has started; no one else\'s trainer can', async () => {
    const member = await memberWithLogin('SAMPLE PtLog');
    await buyPack(member.memberId, ptProduct({ credits: 5, expireDays: 60, priceMinor: 5_000_00, trainerId: rehanId }));
    const [a, b] = await staffSlots(rehanId, addDays(today(), 3));
    const booked = await staffBook(rehan, { memberId: member.memberId, trainerId: rehanId, startsAt: a });
    expect(booked.status, await booked.clone().text()).toBe(201);
    const attended = (await json<{ booking: Booking }>(booked)).booking;
    const missed = (await json<{ booking: Booking }>(await staffBook(owner, { memberId: member.memberId, trainerId: rehanId, startsAt: b }))).booking;

    expect(await refusal(await call(rehan, 'POST', `/v1/admin/pt/bookings/${attended.id}/complete`, { outcome: 'attended', notes: null }))).toMatchObject({ status: 412, reason: 'PT_NOT_STARTED' });
    // Into the commission test period (June 2019, empty in the seed).
    moveToPast(attended.id, Date.parse('2019-06-10T10:00:00+05:30'));
    moveToPast(missed.id, Date.parse('2019-06-11T10:00:00+05:30'));

    expect((await call(nikhil, 'POST', `/v1/admin/pt/bookings/${attended.id}/complete`, { outcome: 'attended', notes: 'hijack' })).status).toBe(404);
    expect((await call(reefOwner, 'POST', `/v1/admin/pt/bookings/${attended.id}/complete`, { outcome: 'attended', notes: 'hijack' })).status).toBe(404);
    const done = await call(rehan, 'POST', `/v1/admin/pt/bookings/${attended.id}/complete`, { outcome: 'attended', notes: 'SAMPLE squat depth better' });
    expect(done.status, await done.clone().text()).toBe(200);
    expect((await json<{ booking: Booking }>(done)).booking).toMatchObject({ state: 'attended', creditState: 'spent', notes: 'SAMPLE squat depth better' });
    expect(await refusal(await call(rehan, 'POST', `/v1/admin/pt/bookings/${attended.id}/complete`, { outcome: 'no_show', notes: null }))).toMatchObject({ status: 409, reason: 'PT_NOT_COMPLETABLE' });
    expect((await call(manager, 'POST', `/v1/admin/pt/bookings/${missed.id}/complete`, { outcome: 'no_show', notes: null })).status).toBe(200);

    const audits = db.select().from(schema.auditLog).where(and(eq(schema.auditLog.entityId, attended.id), eq(schema.auditLog.action, 'pt_session.completed'))).all();
    expect(audits).toHaveLength(1);

    // Per member and per trainer; a trainer reads only their own.
    const perMember = await json<{ items: Booking[] }>(await call(owner, 'GET', `/v1/admin/pt/bookings?memberId=${member.memberId}`));
    expect(perMember.items.map((row) => row.state).sort()).toEqual(['attended', 'no_show']);
    const own = await json<{ items: Booking[] }>(await call(rehan, 'GET', '/v1/admin/pt/bookings?limit=200'));
    expect(own.items.every((row) => row.trainerId === rehanId)).toBe(true);
    expect((await call(rehan, 'GET', `/v1/admin/pt/bookings?trainerId=${nikhilId}`)).status).toBe(404);
    const nikhilsView = await call(nikhil, 'GET', `/v1/admin/pt/bookings?memberId=${member.memberId}`);
    if (nikhilsView.status === 200) expect((await json<{ items: Booking[] }>(nikhilsView)).items.filter((row) => row.trainerId === rehanId)).toEqual([]);
    else expect([403, 404]).toContain(nikhilsView.status);
    // The member sees the session log on their own sessions.
    const mine = await json<{ items: Booking[] }>(await call(member.session, 'GET', '/v1/member/pt/bookings'));
    expect(mine.items.find((row) => row.id === attended.id)?.notes).toBe('SAMPLE squat depth better');

    // Commission: one line for the attended session (₹5,000 / 5 credits = ₹1,000 basis); none for the no-show.
    const calc = await call(owner, 'POST', '/v1/admin/staff/commission/calculate', { periodStart: COMMISSION_START, periodEnd: COMMISSION_END });
    expect(calc.status, await calc.clone().text()).toBe(201);
    const lines = db.select().from(schema.commissionLines).where(and(eq(schema.commissionLines.tenantId, SHARK), eq(schema.commissionLines.periodStart, COMMISSION_START))).all();
    const sessionLines = lines.filter((line) => line.kind === 'session');
    expect(sessionLines).toHaveLength(1);
    expect(sessionLines[0]).toMatchObject({ staffId: rehanId, refType: 'appointment', refId: attended.id, basisMinor: 1_000_00 });

    const mineCommission = await call(rehan, 'GET', `/v1/admin/staff/commission/mine?periodStart=${COMMISSION_START}&periodEnd=${COMMISSION_END}`);
    expect(mineCommission.status, await mineCommission.clone().text()).toBe(200);
    const view = await json<{ staffId: string; totalMinor: number; lines: Array<{ kind: string; amountMinor: number }> }>(mineCommission);
    expect(view.staffId).toBe(rehanId);
    expect(view.lines.some((line) => line.kind === 'session')).toBe(true);
    expect(view.totalMinor).toBe(view.lines.reduce((sum, line) => sum + line.amountMinor, 0));
    // Self only: no way to ask for someone else's, and the team list is not theirs.
    const theirs = await json<{ lines: unknown[] }>(await call(nikhil, 'GET', `/v1/admin/staff/commission/mine?periodStart=${COMMISSION_START}&periodEnd=${COMMISSION_END}`));
    expect(theirs.lines).toEqual([]);
    expect((await call(nikhil, 'GET', `/v1/admin/staff/commission/mine?periodStart=${COMMISSION_START}&periodEnd=${COMMISSION_END}&staffId=${rehanId}`)).status).toBe(422);
    expect((await call(rehan, 'GET', `/v1/admin/staff/commission?periodStart=${COMMISSION_START}&periodEnd=${COMMISSION_END}`)).status).toBe(403);
    expect((await call(reception, 'GET', `/v1/admin/staff/commission/mine?periodStart=${COMMISSION_START}&periodEnd=${COMMISSION_END}`)).status).toBe(403);
  });

  it('records a session after the fact through the PT route (trainer: own clients only)', async () => {
    const member = createMember({ firstName: 'SAMPLE PtAfter' });
    members.push(member.memberId);
    await buyPack(member.memberId, ptProduct({ credits: 2, expireDays: 60, priceMinor: 2_000_00 }));
    // Not yet Rehan's client: refused to him, allowed to the manager naming him.
    expect((await call(rehan, 'POST', `/v1/admin/pt/members/${member.memberId}/sessions`, { note: null }, { 'idempotency-key': key() })).status).toBe(404);
    expect((await call(rehan, 'POST', `/v1/admin/pt/members/${member.memberId}/sessions`, { note: null, trainerId: nikhilId }, { 'idempotency-key': key() })).status).toBe(422);
    const logged = await call(manager, 'POST', `/v1/admin/pt/members/${member.memberId}/sessions`, { note: 'SAMPLE', trainerId: rehanId }, { 'idempotency-key': key() });
    expect(logged.status, await logged.clone().text()).toBe(201);
    db.update(schema.members).set({ trainerId: rehanId }).where(eq(schema.members.id, member.memberId)).run();
    const idem = key();
    const own = await call(rehan, 'POST', `/v1/admin/pt/members/${member.memberId}/sessions`, { note: null }, { 'idempotency-key': idem });
    expect(own.status, await own.clone().text()).toBe(201);
    expect((await call(rehan, 'POST', `/v1/admin/pt/members/${member.memberId}/sessions`, { note: null }, { 'idempotency-key': idem })).status).toBe(200);
    expect((await call(rehan, 'POST', `/v1/admin/pt/members/${member.memberId}/sessions`, { note: null }, { 'idempotency-key': 'bad key!' })).status).toBe(422);
  });
});

describe('scope, other gyms and the licence', () => {
  it('a branch manager cannot book or read at a branch outside their scope; another gym sees nothing', async () => {
    const member = createMember({ firstName: 'SAMPLE PtIndira', branchId: 'br_ind' });
    members.push(member.memberId);
    const answer = await call(manager, 'POST', '/v1/admin/pt/bookings', { memberId: member.memberId, trainerId: rehanId, branchId: 'br_ind', startsAt: new Date(Date.parse(`${tomorrow()}T10:00:00+05:30`)).toISOString(), note: null }, { 'idempotency-key': key() });
    expect([403, 404]).toContain(answer.status);
    expect([403, 404]).toContain((await call(manager, 'GET', `/v1/admin/pt/slots?trainerId=${rehanId}&branchId=br_ind`)).status);
    const booked = db.select().from(schema.appointments).where(and(eq(schema.appointments.trainerId, rehanId), eq(schema.appointments.source, 'booking'))).get()!;
    db.update(schema.appointments).set({ branchId: 'br_ind' }).where(eq(schema.appointments.id, booked.id)).run();
    try {
      expect((await call(manager, 'POST', `/v1/admin/pt/bookings/${booked.id}/cancel`, { reason: null })).status).toBe(404);
    } finally {
      db.update(schema.appointments).set({ branchId: booked.branchId }).where(eq(schema.appointments.id, booked.id)).run();
    }
    expect((await call(reefOwner, 'POST', `/v1/admin/pt/bookings/${booked.id}/cancel`, { reason: null })).status).toBe(404);
    expect((await call(reefOwner, 'GET', `/v1/admin/pt/availability?trainerId=${rehanId}&branchId=brn_reef_main`)).status).toBe(404);
    const reefList = await json<{ items: Booking[] }>(await call(reefOwner, 'GET', '/v1/admin/pt/bookings'));
    expect(reefList.items.filter((row) => row.trainerId === rehanId)).toEqual([]);
    expect((await call(reefOwner, 'POST', '/v1/admin/pt/bookings', { memberId: member.memberId, trainerId: rehanId, branchId: 'brn_reef_main', startsAt: new Date().toISOString(), note: null }, { 'idempotency-key': key() })).status).toBe(404);
  });

  it('a pack product names a trainer only when it is a PT pack', async () => {
    const template = db.select().from(schema.products).where(eq(schema.products.id, 'prd_class_10')).get()!;
    const response = await call(owner, 'POST', '/v1/admin/billing/products', {
      kind: 'class_pack', name: 'SAMPLE S07 bound class pack', priceMinor: 1_000_00, taxRateBp: 0, credits: 5, creditsExpireDays: 30, durationDays: 30,
      branchIds: template.branchIds, trainerId: rehanId,
    });
    expect(response.status).toBe(422);
  });

  it('switching the PT licence off closes every PT route, staff and member', async () => {
    const member = await memberWithLogin('SAMPLE PtLicence');
    db.delete(schema.tenantModuleLicences).where(eq(schema.tenantModuleLicences.id, ptLicence!.id)).run();
    try {
      for (const [session, method, path] of [
        [owner, 'GET', '/v1/admin/pt/policy'],
        [rehan, 'GET', '/v1/admin/pt/bookings'],
        [rehan, 'POST', '/v1/admin/pt/availability/windows'],
        [member.session, 'GET', '/v1/member/pt/bookings'],
        [member.session, 'GET', '/v1/member/pt/trainers'],
        [rehan, 'GET', `/v1/admin/staff/commission/mine?periodStart=${COMMISSION_START}&periodEnd=${COMMISSION_END}`],
      ] as const) {
        const response = await call(session, method, path, method === 'POST' ? { branchId: 'br_kor', weekday: 0, startMinute: 0, endMinute: 60, slotMinutes: 60 } : undefined);
        expect(response.status, path).toBe(403);
        expect((await json<ErrorBody>(response)).error.code).toBe('MODULE_NOT_LICENSED');
      }
      // The trainer console still opens, without PT.
      const console = await call(rehan, 'GET', '/v1/admin/trainer/today');
      expect(console.status).toBe(200);
      expect(await json<{ ptLicensed: boolean; ptSessions: unknown }>(console)).toMatchObject({ ptLicensed: false, ptSessions: null });
    } finally {
      db.insert(schema.tenantModuleLicences).values(ptLicence!).run();
    }
    expect((await call(owner, 'GET', '/v1/admin/pt/policy')).status).toBe(200);
  });
});
