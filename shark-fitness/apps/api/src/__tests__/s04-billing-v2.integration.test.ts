import { beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { startOfZonedDay } from '@shark/domain';
import type { ChangeQuote, PauseWallet } from '@shark/contracts';
import { db, schema, sqlite } from '../db/client.js';
import { hashPassword } from '../lib/crypto.js';
import { id } from '../lib/ids.js';
import { HOUR, MINUTE, addDays, isoDate, now } from '../lib/time.js';
import { branchTimeZone } from '../lib/branch-time.js';
import { startDuePauses } from '../services/membership-pauses.js';
import { call, signIn, type TestSession } from './helpers/session.js';

/**
 * Memberships and billing v2 (S04): the pause-days wallet, branch and person
 * transfers, plan changes with proration, and GST credit notes. Every plan
 * here is made by the test with its own rules, so nothing depends on, or
 * changes, the seeded catalogue.
 */

const TENANT = 'ten_shark';
const BASE = '/v1/admin/billing';
const MEMBER_BASE = '/v1/member/billing/membership';

type ErrorBody = { error: { code: string; message: string; details?: { code?: string } } };

const ALL_BRANCHES = {
  allBranches: true, branchIds: [] as string[], windowStartMin: null, windowEndMin: null, visitsPerWeek: null,
  guestPassesPerMonth: 0, classPriorityTier: 0, bookingWindowHours: 24,
};

function makePlan(input: {
  priceMinor: number;
  durationDays?: number;
  taxRateBp?: number;
  branchIds?: string[];
  freeze?: { allowed: boolean; maxDaysPerTerm: number; minDaysPerFreeze: number; extendsExpiry: boolean };
  transfer?: { branch: { allowed: boolean; maxPerTerm: number; minGapDays: number; feeMinor: number }; person: { allowed: boolean; feeMinor: number } };
  planChange?: { upgradeAllowed: boolean; downgradeAllowed: boolean };
}): string {
  const productId = id('prd');
  const branchIds = input.branchIds ?? [];
  db.insert(schema.products).values({
    id: productId, tenantId: TENANT, kind: 'membership', name: `S04 plan ${productId.slice(-5)}`, description: 'S04 test plan',
    version: 1, priceMinor: input.priceMinor, currency: 'INR', taxRateBp: input.taxRateBp ?? 1800, cadence: 'monthly',
    durationDays: input.durationDays ?? 30, credits: null, creditsExpireDays: null,
    access: { ...ALL_BRANCHES, allBranches: branchIds.length === 0, branchIds },
    freeze: { feeMinor: 0, ...(input.freeze ?? { allowed: false, maxDaysPerTerm: 0, minDaysPerFreeze: 0, extendsExpiry: false }) },
    cancellation: { noticeDays: 0, commitmentMonths: 0, earlyExitFeeMinor: 0, refundable: true, description: 'S04' },
    ...(input.transfer ? { transfer: input.transfer } : {}),
    ...(input.planChange ? { planChange: input.planChange } : {}),
    eligibility: { minAge: null, maxAge: null, corporateOnly: false, requiresApproval: false },
    branchIds, status: 'active', createdAt: now(), updatedAt: now(),
  }).run();
  return productId;
}

function makeMember(branchId = 'br_kor'): { memberId: string; email: string } {
  const userId = id('usr');
  const memberId = id('mbr');
  const email = `s04-${randomUUID().slice(0, 8)}@example.test`;
  db.insert(schema.users).values({
    id: userId, tenantId: TENANT, email, phone: null, name: 'Esfour Member', initials: 'EM', role: 'member',
    accountState: 'active', passwordHash: hashPassword('shark1234'),
    preferences: { register: 'predator', theme: 'dark', unitSystem: 'metric', haptics: true, reducedMotion: false },
    lastSeenAt: null, createdAt: now(), updatedAt: now(), deletedAt: null,
  }).run();
  db.insert(schema.members).values({
    id: memberId, tenantId: TENANT, userId, homeBranchId: branchId, memberNo: `SF-S${randomUUID().slice(0, 8)}`,
    firstName: 'Esfour', lastName: 'Member', initials: 'EM', email, phone: null, phoneNormalized: null,
    emailNormalized: email, dob: null, gender: null, addressLine: null, emergencyContact: null, lifecycle: 'trial',
    tags: [], trainerId: null, guardianId: null, corporateSponsorId: null, memberNotes: null, staffNotes: null,
    riskScore: null, riskReasons: null, joinedOn: '2026-08-08', lastVisitAt: null, mergedIntoId: null, version: 1,
    createdAt: now(), updatedAt: now(), deletedAt: null,
  }).run();
  return { memberId, email };
}

let keySeq = 0;
const key = (label: string) => ({ 'idempotency-key': `s04-${label}-${Date.now()}-${++keySeq}` });

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

/** A paid, active membership on `productId`. */
async function activeMember(owner: TestSession, productId: string, branchId = 'br_kor') {
  const member = makeMember(branchId);
  const assigned = await call(owner, 'POST', `${BASE}/members/${member.memberId}/assign-plan`, { productId });
  expect(assigned.status).toBe(201);
  const { invoiceId, totalMinor, membershipId } = await json<{ invoiceId: string; totalMinor: number; membershipId: string }>(assigned);
  const paid = await call(owner, 'POST', `${BASE}/invoices/${invoiceId}/payments`, {
    method: 'cash', amountMinor: totalMinor, idempotencyKey: `s04-pay-${randomUUID()}`, note: 'S04',
  });
  expect(paid.status).toBe(200);
  return { ...member, membershipId, invoiceId };
}

function membership(membershipId: string) {
  return db.select().from(schema.memberships).where(eq(schema.memberships.id, membershipId)).get()!;
}

function korToday(): string {
  return isoDate(now(), branchTimeZone(TENANT, 'br_kor'));
}

let owner: TestSession;
let reception: TestSession;
let trainer: TestSession;
let reefOwner: TestSession;

beforeAll(async () => {
  owner = await signIn('owner@sharkfitness.in');
  reception = await signIn('reception@sharkfitness.in');
  trainer = await signIn('rehan@sharkfitness.in');
  reefOwner = await signIn('owner@reefathletic.in', 'reef');
});

describe('S04 pause-days wallet', () => {
  const PAUSABLE = { allowed: true, maxDaysPerTerm: 10, minDaysPerFreeze: 2, extendsExpiry: true };

  it('schedules from the end of a chosen day, holds the days, and refuses an overlap', async () => {
    const plan = makePlan({ priceMinor: 30000, freeze: PAUSABLE });
    const subject = await activeMember(owner, plan);
    const self = await signIn(subject.email);

    const before = await json<PauseWallet>(await call(self, 'GET', `${MEMBER_BASE}/pause`));
    expect(before).toMatchObject({ allowed: true, grantedDays: 10, usedDays: 0, reservedDays: 0, remainingDays: 10, current: null });

    const today = korToday();
    const headers = key('pause');
    const first = await call(self, 'POST', `${MEMBER_BASE}/pause`, { startOn: today, days: 3 }, headers);
    expect(first.status).toBe(201);
    const scheduled = await json<{ pause: { id: string; pausedFrom: string; resumesOn: string; effectiveAt: string }; wallet: PauseWallet }>(first);
    expect(scheduled.pause.pausedFrom).toBe(addDays(today, 1));
    expect(scheduled.pause.resumesOn).toBe(addDays(today, 4));
    // Local midnight at the end of the chosen day, in the branch's zone.
    expect(Date.parse(scheduled.pause.effectiveAt)).toBe(startOfZonedDay(addDays(today, 1), 'Asia/Kolkata'));
    expect(scheduled.wallet).toMatchObject({ reservedDays: 3, remainingDays: 7 });
    // The front desk reads the same wallet.
    const staffView = await call(reception, 'GET', `${BASE}/members/${subject.memberId}/pause`);
    expect(staffView.status).toBe(200);
    expect((await json<PauseWallet>(staffView)).current?.id).toBe(scheduled.pause.id);
    // Still active until the day ends.
    expect(membership(subject.membershipId).state).toBe('active');

    // The same submission twice is one pause.
    const again = await call(self, 'POST', `${MEMBER_BASE}/pause`, { startOn: today, days: 3 }, headers);
    expect(again.status).toBe(201);
    expect((await json<typeof scheduled>(again)).pause.id).toBe(scheduled.pause.id);
    expect(db.select().from(schema.membershipPauses).where(eq(schema.membershipPauses.membershipId, subject.membershipId)).all()).toHaveLength(1);

    const overlap = await call(self, 'POST', `${MEMBER_BASE}/pause`, { startOn: addDays(today, 10), days: 2 }, key('overlap'));
    expect(overlap.status).toBe(412);
    expect((await json<ErrorBody>(overlap)).error.details?.code).toBe('PAUSE_OVERLAP');

    const event = db.select().from(schema.membershipEvents).where(eq(schema.membershipEvents.membershipId, subject.membershipId)).all()
      .find((row) => row.reason.startsWith('Pause of 3 days scheduled'));
    expect(event?.source).toBe('member');
  });

  it('refuses in plain words: too short, past days, a plan without pauses', async () => {
    const plan = makePlan({ priceMinor: 30000, freeze: PAUSABLE });
    const subject = await activeMember(owner, plan);
    const self = await signIn(subject.email);
    const short = await call(self, 'POST', `${MEMBER_BASE}/pause`, { startOn: korToday(), days: 1 }, key('short'));
    expect(short.status).toBe(412);
    const body = await json<ErrorBody>(short);
    expect(body.error.details?.code).toBe('PAUSE_TOO_SHORT');
    expect(body.error.message).toBe('A pause on this plan runs for at least 2 days.');

    const past = await call(self, 'POST', `${MEMBER_BASE}/pause`, { startOn: addDays(korToday(), -1), days: 3 }, key('past'));
    expect((await json<ErrorBody>(past)).error.details?.code).toBe('PAUSE_IN_PAST');

    const none = await activeMember(owner, makePlan({ priceMinor: 30000 }));
    const refused = await call(owner, 'POST', `${BASE}/members/${none.memberId}/pause`, { startOn: korToday(), days: 3, reason: 'Travel for work' }, key('none'));
    expect(refused.status).toBe(412);
    expect((await json<ErrorBody>(refused)).error.details?.code).toBe('PAUSE_NOT_ALLOWED');
  });

  it('starts at midnight, extends the term, releases bookings inside the pause and offers the seat', async () => {
    const plan = makePlan({ priceMinor: 30000, freeze: PAUSABLE });
    const subject = await activeMember(owner, plan);
    const waiting = await activeMember(owner, plan);
    const today = korToday();
    const scheduled = await call(owner, 'POST', `${BASE}/members/${subject.memberId}/pause`, { startOn: today, days: 3, reason: 'Travelling home' }, key('start'));
    expect(scheduled.status).toBe(201);
    const pauseRow = db.select().from(schema.membershipPauses).where(eq(schema.membershipPauses.membershipId, subject.membershipId)).get()!;
    const endsOnBefore = membership(subject.membershipId).endsOn!;

    // A full class inside the pause, one before it, and a waiting member.
    const template = db.select().from(schema.classSessions).where(eq(schema.classSessions.branchId, 'br_kor')).get()!;
    const session = (startsAt: number) => {
      const sessionId = id('ses');
      db.insert(schema.classSessions).values({
        ...template, id: sessionId, seriesId: null, occurrenceDate: null, startsAt, endsAt: startsAt + HOUR,
        capacity: 1, booked: 1, state: 'scheduled', bookingOpensAt: null, cancelDeadlineAt: null, creditsRequired: 0,
        waitlistEnabled: true, cancelledReason: null, version: 1, createdAt: now(), updatedAt: now(),
      }).run();
      const bookingId = id('bkg');
      db.insert(schema.bookings).values({
        id: bookingId, tenantId: TENANT, sessionId, memberId: subject.memberId, state: 'confirmed', seatNo: null,
        bookedAt: now(), cancelledAt: null, heldUntil: null, creditsUsed: 0, chargeMinor: 0, cameFromWaitlist: false,
        idempotencyKey: `s04-${bookingId}`, attendedAt: null,
      }).run();
      return { sessionId, bookingId };
    };
    const inside = session(pauseRow.effectiveAt + 10 * HOUR);
    const beforePause = session(pauseRow.effectiveAt - 2 * HOUR);
    db.insert(schema.waitlistEntries).values({
      id: id('wl'), tenantId: TENANT, sessionId: inside.sessionId, memberId: waiting.memberId, position: 1, state: 'waiting',
      joinedAt: now(), offeredAt: null, offerExpiresAt: null, resolvedAt: null,
    }).run();

    // A minute before midnight nothing happens; a minute after, it starts.
    expect(startDuePauses({ memberId: subject.memberId, atMs: pauseRow.effectiveAt - MINUTE })).toBe(0);
    expect(startDuePauses({ memberId: subject.memberId, atMs: pauseRow.effectiveAt + MINUTE })).toBe(1);

    const frozen = membership(subject.membershipId);
    expect(frozen).toMatchObject({ state: 'frozen', endsOn: addDays(endsOnBefore, 3), freezeDaysUsed: 3, freezeStartedOn: addDays(today, 1), freezeEndsOn: addDays(today, 4) });
    const booking = (bookingId: string) => db.select().from(schema.bookings).where(eq(schema.bookings.id, bookingId)).get()!;
    expect(booking(inside.bookingId).state).toBe('cancelled');
    expect(booking(beforePause.bookingId).state).toBe('confirmed');
    const entry = db.select().from(schema.waitlistEntries).where(and(eq(schema.waitlistEntries.sessionId, inside.sessionId), eq(schema.waitlistEntries.memberId, waiting.memberId))).get()!;
    expect(entry.state).toBe('offered');
    expect(db.select().from(schema.auditLog).where(and(eq(schema.auditLog.entityId, subject.memberId), eq(schema.auditLog.action, 'membership.pause_started'))).get()).toBeTruthy();

    // Resumed early on the first paused day's eve: every day comes back, with the extension.
    const resumed = await call(owner, 'POST', `${BASE}/members/${subject.memberId}/pause/resume`, { reason: 'Back early' }, key('resume'));
    expect(resumed.status).toBe(200);
    const result = await json<{ state: string; daysReturned: number; endsOn: string; wallet: PauseWallet }>(resumed);
    expect(result).toMatchObject({ state: 'active', daysReturned: 3, endsOn: endsOnBefore });
    expect(result.wallet).toMatchObject({ usedDays: 0, remainingDays: 10 });
    expect(db.select().from(schema.membershipPauses).where(eq(schema.membershipPauses.id, pauseRow.id)).get()).toMatchObject({ state: 'resumed_early', daysUsed: 0, extendedDays: 0 });

    const twice = await call(owner, 'POST', `${BASE}/members/${subject.memberId}/pause/resume`, {}, key('resume-again'));
    expect(twice.status).toBe(412);
    expect((await json<ErrorBody>(twice)).error.details?.code).toBe('PAUSE_ALREADY_ENDED');
  });

  it('lets a member cancel a scheduled pause and resume a running one themselves', async () => {
    const plan = makePlan({ priceMinor: 30000, freeze: PAUSABLE });
    const subject = await activeMember(owner, plan);
    const self = await signIn(subject.email);
    const start = korToday();

    expect((await call(self, 'DELETE', `${MEMBER_BASE}/pause`)).status).toBe(404);
    expect((await call(self, 'POST', `${MEMBER_BASE}/pause`, { startOn: start, days: 4 }, key('m-cancel'))).status).toBe(201);
    const notStarted = await call(self, 'POST', `${MEMBER_BASE}/pause/resume`, {}, key('m-early'));
    expect((await json<ErrorBody>(notStarted)).error.details?.code).toBe('PAUSE_NOT_STARTED');
    const cancelled = await call(self, 'DELETE', `${MEMBER_BASE}/pause`);
    expect(cancelled.status).toBe(200);
    expect((await json<{ wallet: PauseWallet }>(cancelled)).wallet).toMatchObject({ reservedDays: 0, remainingDays: 10 });

    expect((await call(self, 'POST', `${MEMBER_BASE}/pause`, { startOn: start, days: 4 }, key('m-run'))).status).toBe(201);
    const pauseRow = db.select().from(schema.membershipPauses)
      .where(and(eq(schema.membershipPauses.membershipId, subject.membershipId), eq(schema.membershipPauses.state, 'scheduled'))).get()!;
    startDuePauses({ memberId: subject.memberId, atMs: pauseRow.effectiveAt + MINUTE });
    expect(membership(subject.membershipId).state).toBe('frozen');
    const startedTooLate = await call(self, 'DELETE', `${MEMBER_BASE}/pause`);
    expect((await json<ErrorBody>(startedTooLate)).error.details?.code).toBe('PAUSE_STARTED');

    const resumed = await call(self, 'POST', `${MEMBER_BASE}/pause/resume`, { reason: 'Back in town' }, key('m-resume'));
    expect(resumed.status).toBe(200);
    expect(await json<{ state: string; daysReturned: number }>(resumed)).toMatchObject({ state: 'active', daysReturned: 4 });
    const event = db.select().from(schema.membershipEvents).where(eq(schema.membershipEvents.membershipId, subject.membershipId)).all()
      .find((row) => row.fromState === 'frozen' && row.toState === 'active');
    expect(event?.source).toBe('member');
  });

  it('lets the owner override the balance with a reason, audited as an override; reception cannot', async () => {
    const plan = makePlan({ priceMinor: 30000, freeze: PAUSABLE });
    const subject = await activeMember(owner, plan);
    const body = { startOn: addDays(korToday(), 1), days: 20, reason: 'Surgery recovery', override: { reason: 'Doctor letter seen' } };
    const byReception = await call(reception, 'POST', `${BASE}/members/${subject.memberId}/pause`, body, key('ovr-rec'));
    expect(byReception.status).toBe(403);
    const withoutOverride = await call(owner, 'POST', `${BASE}/members/${subject.memberId}/pause`, { ...body, override: undefined }, key('ovr-none'));
    expect((await json<ErrorBody>(withoutOverride)).error.details?.code).toBe('PAUSE_BALANCE');

    const byOwner = await call(owner, 'POST', `${BASE}/members/${subject.memberId}/pause`, body, key('ovr-owner'));
    expect(byOwner.status).toBe(201);
    expect((await json<{ pause: { override: boolean } }>(byOwner)).pause.override).toBe(true);
    const audit = db.select().from(schema.auditLog).where(and(eq(schema.auditLog.entityId, subject.memberId), eq(schema.auditLog.action, 'membership.pause_override'))).get();
    expect(audit?.reason).toBe('Doctor letter seen');

    const cancelled = await call(owner, 'DELETE', `${BASE}/members/${subject.memberId}/pause`);
    expect(cancelled.status).toBe(200);
    const wallet = await json<{ wallet: PauseWallet }>(cancelled);
    expect(wallet.wallet).toMatchObject({ reservedDays: 0, remainingDays: 10, current: null });
  });
});

describe('S04 branch transfer', () => {
  const ONE_TRANSFER = { branch: { allowed: true, maxPerTerm: 1, minGapDays: 0, feeMinor: 5000 }, person: { allowed: false, feeMinor: 0 } };

  it('moves a member who asks, charges the plan’s fee with GST and allows only the plan’s count', async () => {
    const plan = makePlan({ priceMinor: 30000, transfer: ONE_TRANSFER });
    const subject = await activeMember(owner, plan);
    const self = await signIn(subject.email);

    const options = await json<{ rules: { allowed: boolean; used: number }; branches: Array<{ id: string; samePlan: boolean }> }>(
      await call(self, 'GET', `${MEMBER_BASE}/transfer-options`));
    expect(options.rules).toMatchObject({ allowed: true, used: 0 });
    expect(options.branches.find((branch) => branch.id === 'br_ind')?.samePlan).toBe(true);

    const quote = await json<ChangeQuote>(await call(self, 'GET', `${MEMBER_BASE}/transfer-quote?targetBranchId=br_ind`));
    expect(quote).toMatchObject({ direction: 'none', feeMinor: 5000, chargeMinor: 0, invoiceTotalMinor: 5900, creditNoteTotalMinor: 0 });

    const stale = await call(self, 'POST', `${MEMBER_BASE}/transfer`, { targetBranchId: 'br_ind', quoteToken: 'a'.repeat(64) }, key('stale'));
    expect(stale.status).toBe(409);

    const headers = key('move');
    const moved = await call(self, 'POST', `${MEMBER_BASE}/transfer`, { targetBranchId: 'br_ind', quoteToken: quote.quoteToken }, headers);
    expect(moved.status).toBe(200);
    const result = await json<{ changeId: string; invoiceId: string }>(moved);
    const replay = await call(self, 'POST', `${MEMBER_BASE}/transfer`, { targetBranchId: 'br_ind', quoteToken: quote.quoteToken }, headers);
    expect((await json<{ changeId: string }>(replay)).changeId).toBe(result.changeId);

    expect(db.select().from(schema.members).where(eq(schema.members.id, subject.memberId)).get()!.homeBranchId).toBe('br_ind');
    const invoice = db.select().from(schema.invoices).where(eq(schema.invoices.id, result.invoiceId)).get()!;
    expect(invoice).toMatchObject({ totalMinor: 5900, taxMinor: 900, branchId: 'br_ind', refType: 'membership_change' });
    expect(db.select().from(schema.invoiceTaxDocuments).where(eq(schema.invoiceTaxDocuments.invoiceId, invoice.id)).get()).toBeTruthy();
    expect(db.select().from(schema.membershipChanges).where(eq(schema.membershipChanges.membershipId, subject.membershipId)).all()).toHaveLength(1);

    const second = await call(self, 'GET', `${MEMBER_BASE}/transfer-quote?targetBranchId=br_kor`);
    expect(second.status).toBe(412);
    expect((await json<ErrorBody>(second)).error.details?.code).toBe('TRANSFER_LIMIT');
  });

  it('refuses a closed branch, a plan the target does not sell, and a plan that allows nothing', async () => {
    const korOnly = makePlan({ priceMinor: 30000, branchIds: ['br_kor'], transfer: ONE_TRANSFER });
    const subject = await activeMember(owner, korOnly);

    // Reception sees only the branches it works at.
    const options = await json<{ branches: Array<{ id: string; samePlan: boolean }> }>(
      await call(reception, 'GET', `${BASE}/members/${subject.memberId}/transfer-options`));
    expect(options.branches.map((branch) => branch.id)).toEqual([]);
    const ownerOptions = await json<{ branches: Array<{ id: string; samePlan: boolean }> }>(
      await call(owner, 'GET', `${BASE}/members/${subject.memberId}/transfer-options`));
    expect(ownerOptions.branches.find((branch) => branch.id === 'br_ind')?.samePlan).toBe(false);

    const notSold = await call(owner, 'GET', `${BASE}/members/${subject.memberId}/transfer-quote?targetBranchId=br_ind`);
    expect(notSold.status).toBe(412);
    expect((await json<ErrorBody>(notSold)).error.details?.code).toBe('TRANSFER_PLAN_NOT_SOLD');

    sqlite.prepare(`update branches set state = 'archived' where id = 'br_hsr'`).run();
    try {
      const closed = await call(owner, 'GET', `${BASE}/members/${subject.memberId}/transfer-quote?targetBranchId=br_hsr`);
      expect(closed.status).toBe(412);
      expect((await json<ErrorBody>(closed)).error.details?.code).toBe('TRANSFER_BRANCH_CLOSED');
    } finally {
      sqlite.prepare(`update branches set state = 'active' where id = 'br_hsr'`).run();
    }

    const fixed = await activeMember(owner, makePlan({ priceMinor: 30000 }));
    const none = await call(owner, 'GET', `${BASE}/members/${fixed.memberId}/transfer-quote?targetBranchId=br_ind`);
    expect((await json<ErrorBody>(none)).error.details?.code).toBe('TRANSFER_NOT_ALLOWED');

    const reef = await call(reefOwner, 'GET', `${BASE}/members/${subject.memberId}/transfer-quote?targetBranchId=br_ind`);
    expect(reef.status).toBe(404);
  });

  it('moves to a cheaper plan sold at the target with a frozen GST credit note, never cash', async () => {
    const korOnly = makePlan({ priceMinor: 30000, branchIds: ['br_kor'], transfer: { ...ONE_TRANSFER, branch: { ...ONE_TRANSFER.branch, feeMinor: 0 } } });
    const indPlan = makePlan({ priceMinor: 20000, branchIds: ['br_ind'] });
    const subject = await activeMember(owner, korOnly);
    const path = `${BASE}/members/${subject.memberId}/transfer-quote?targetBranchId=br_ind&targetProductId=${indPlan}`;
    const quote = await json<ChangeQuote>(await call(owner, 'GET', path));
    expect(quote).toMatchObject({ direction: 'downgrade', daysRemaining: 30, creditMinor: 10000, creditNoteTotalMinor: 11800, invoiceTotalMinor: 0 });

    const body = { targetBranchId: 'br_ind', targetProductId: indPlan, quoteToken: quote.quoteToken, reason: 'Moved house to Indiranagar' };
    // Reception works at Koramangala only: Indiranagar is not a branch it can send anyone to.
    expect((await call(reception, 'POST', `${BASE}/members/${subject.memberId}/transfer`, body, key('cn-rec'))).status).toBe(404);
    const moved = await call(owner, 'POST', `${BASE}/members/${subject.memberId}/transfer`, body, key('cn-owner'));
    expect(moved.status).toBe(200);
    const { creditNoteId } = await json<{ creditNoteId: string }>(moved);

    const notes = await json<{ items: Array<{ id: string; number: string; kind: string; cgstMinor: number; sgstMinor: number; totalMinor: number; invoiceId: string }> }>(
      await call(owner, 'GET', `${BASE}/members/${subject.memberId}/credit-notes`));
    const own = await json<{ items: Array<{ id: string }> }>(await call(await signIn(subject.email), 'GET', `${MEMBER_BASE}/credit-notes`));
    expect(own.items.map((note) => note.id)).toEqual([creditNoteId]);
    expect(notes.items).toHaveLength(1);
    expect(notes.items[0]).toMatchObject({ id: creditNoteId, totalMinor: 11800, cgstMinor: 900, sgstMinor: 900, invoiceId: subject.invoiceId });
    expect(notes.items[0]!.number).toMatch(/^CN\/\d{4}-\d{2}\/\d{5}$/);
    expect(membership(subject.membershipId)).toMatchObject({ productId: indPlan, priceMinor: 20000 });
    // No refund was paid.
    expect(db.select().from(schema.invoices).where(eq(schema.invoices.id, subject.invoiceId)).get()!.refundedMinor).toBe(0);

    expect(() => sqlite.prepare(`update credit_notes set total_minor = 1 where id = ?`).run(creditNoteId)).toThrow(/immutable/);
    expect(() => sqlite.prepare(`delete from credit_notes where id = ?`).run(creditNoteId)).toThrow(/immutable/);
  });
});

describe('S04 plan change with proration', () => {
  const CHANGES = { upgradeAllowed: true, downgradeAllowed: true };

  it('upgrades mid-term on an invoice for the prorated difference, rounded half up per side', async () => {
    const from = makePlan({ priceMinor: 29999, planChange: CHANGES });
    const to = makePlan({ priceMinor: 45001 });
    const subject = await activeMember(owner, from);
    // Seven days left of the thirty.
    db.update(schema.memberships).set({ endsOn: addDays(korToday(), 7) }).where(eq(schema.memberships.id, subject.membershipId)).run();

    const quote = await json<ChangeQuote>(await call(owner, 'GET', `${BASE}/members/${subject.memberId}/plan-change-quote?productId=${to}`));
    // 29999 x 7/30 = 6999.77 -> 7000; 45001 x 7/30 = 10500.23 -> 10500.
    expect(quote).toMatchObject({ direction: 'upgrade', daysRemaining: 7, chargeMinor: 3500, invoiceTotalMinor: 4130 });

    const trainerCall = await call(trainer, 'POST', `${BASE}/members/${subject.memberId}/plan-change`, { productId: to, quoteToken: quote.quoteToken, reason: 'Wants classes' }, key('pc-tr'));
    expect(trainerCall.status).toBe(403);

    const changed = await call(owner, 'POST', `${BASE}/members/${subject.memberId}/plan-change`, { productId: to, quoteToken: quote.quoteToken, reason: 'Wants classes' }, key('pc'));
    expect(changed.status).toBe(200);
    const result = await json<{ invoiceId: string; direction: string }>(changed);
    expect(result.direction).toBe('upgrade');
    expect(db.select().from(schema.invoices).where(eq(schema.invoices.id, result.invoiceId)).get()).toMatchObject({ subtotalMinor: 3500, taxMinor: 630, totalMinor: 4130 });
    expect(membership(subject.membershipId)).toMatchObject({ productId: to, priceMinor: 45001, endsOn: addDays(korToday(), 7) });
    const changes = await json<{ items: Array<{ kind: string; chargeMinor: number }> }>(await call(owner, 'GET', `${BASE}/members/${subject.memberId}/membership-changes`));
    expect(changes.items[0]).toMatchObject({ kind: 'plan_change', chargeMinor: 3500 });
  });

  it('refuses a change the plan does not allow, and downgrades only for staff who issue credit', async () => {
    const locked = makePlan({ priceMinor: 30000 });
    const other = makePlan({ priceMinor: 60000 });
    const lockedMember = await activeMember(owner, locked);
    const refused = await call(owner, 'GET', `${BASE}/members/${lockedMember.memberId}/plan-change-quote?productId=${other}`);
    expect(refused.status).toBe(412);
    expect((await json<ErrorBody>(refused)).error.details?.code).toBe('PLAN_CHANGE_NOT_ALLOWED');

    const dear = makePlan({ priceMinor: 60000, planChange: CHANGES });
    const cheap = makePlan({ priceMinor: 30000 });
    const subject = await activeMember(owner, dear);
    const quote = await json<ChangeQuote>(await call(owner, 'GET', `${BASE}/members/${subject.memberId}/plan-change-quote?productId=${cheap}`));
    expect(quote).toMatchObject({ direction: 'downgrade', creditMinor: 30000, creditNoteTotalMinor: 35400 });
    const body = { productId: cheap, quoteToken: quote.quoteToken, reason: 'Fewer visits now' };
    expect((await call(reception, 'POST', `${BASE}/members/${subject.memberId}/plan-change`, body, key('dg-rec'))).status).toBe(403);
    const done = await call(owner, 'POST', `${BASE}/members/${subject.memberId}/plan-change`, body, key('dg'));
    expect(done.status).toBe(200);
    expect((await json<{ creditNoteId: string | null }>(done)).creditNoteId).toBeTruthy();
  });
});

describe('S04 person transfer', () => {
  it('is off unless the plan allows it; when on, staff move the rest of the term to someone else', async () => {
    const fixed = await activeMember(owner, makePlan({ priceMinor: 30000 }));
    const recipient = makeMember();
    const off = await call(owner, 'POST', `${BASE}/members/${fixed.memberId}/transfer-person`, { toMemberId: recipient.memberId, reason: 'Moving abroad' }, key('pt-off'));
    expect(off.status).toBe(412);

    const plan = makePlan({ priceMinor: 30000, transfer: { branch: { allowed: false, maxPerTerm: 0, minGapDays: 0, feeMinor: 0 }, person: { allowed: true, feeMinor: 10000 } } });
    const giver = await activeMember(owner, plan);
    expect((await call(trainer, 'POST', `${BASE}/members/${giver.memberId}/transfer-person`, { toMemberId: recipient.memberId, reason: 'Moving abroad' }, key('pt-tr'))).status).toBe(403);
    const moved = await call(owner, 'POST', `${BASE}/members/${giver.memberId}/transfer-person`, { toMemberId: recipient.memberId, reason: 'Moving abroad' }, key('pt'));
    expect(moved.status).toBe(200);
    const result = await json<{ newMembershipId: string; invoiceId: string }>(moved);
    expect(membership(giver.membershipId).state).toBe('cancelled');
    expect(membership(result.newMembershipId)).toMatchObject({ memberId: recipient.memberId, state: 'active', endsOn: membership(giver.membershipId).endsOn, previousMembershipId: giver.membershipId });
    expect(db.select().from(schema.invoices).where(eq(schema.invoices.id, result.invoiceId)).get()).toMatchObject({ memberId: giver.memberId, totalMinor: 11800 });

    const reef = await call(reefOwner, 'POST', `${BASE}/members/${recipient.memberId}/transfer-person`, { toMemberId: giver.memberId, reason: 'Probe other gym' }, key('pt-reef'));
    expect(reef.status).toBe(404);
  });
});

describe('S04 licence and scope', () => {
  it('refuses another gym, and a gym without billing', async () => {
    const subject = await activeMember(owner, makePlan({ priceMinor: 30000 }));
    expect((await call(reefOwner, 'GET', `${BASE}/members/${subject.memberId}/pause`)).status).toBe(404);
    expect((await call(reefOwner, 'GET', `${BASE}/members/${subject.memberId}/credit-notes`)).status).toBe(404);

    const self = await signIn(subject.email);
    const row = db.select().from(schema.tenantModuleLicences).where(and(eq(schema.tenantModuleLicences.tenantId, TENANT), eq(schema.tenantModuleLicences.module, 'billing'))).get()!;
    db.update(schema.tenantModuleLicences).set({ status: 'cancelled' }).where(and(eq(schema.tenantModuleLicences.tenantId, TENANT), eq(schema.tenantModuleLicences.module, 'billing'))).run();
    try {
      for (const [session, path] of [[owner, `${BASE}/members/${subject.memberId}/pause`], [self, `${MEMBER_BASE}/pause`]] as const) {
        const response = await call(session, 'GET', path);
        expect(response.status, path).toBe(403);
        expect((await json<ErrorBody>(response)).error.code).toBe('MODULE_NOT_LICENSED');
      }
    } finally {
      db.update(schema.tenantModuleLicences).set({ status: row.status }).where(and(eq(schema.tenantModuleLicences.tenantId, TENANT), eq(schema.tenantModuleLicences.module, 'billing'))).run();
    }
  });
});
