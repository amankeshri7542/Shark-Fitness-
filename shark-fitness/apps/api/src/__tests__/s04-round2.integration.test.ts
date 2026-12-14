import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { AutopayView, FamilyView, SettlementReport } from '@shark/contracts';
import { db, schema, sqlite } from '../db/client.js';
import { hashPassword } from '../lib/crypto.js';
import { id } from '../lib/ids.js';
import { HOUR, MINUTE, addDays, isoDate, now } from '../lib/time.js';
import { startDuePauses } from '../services/membership-pauses.js';
import { branchTimeZone } from '../lib/branch-time.js';
import { issuePassBatch } from '../lib/pass-token.js';
import { runAutopay } from '../services/autopay.js';
import { mockMandateChargesForTests, setMockMandateOutcomeForTests } from '../services/payments/mock-mandates.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { call, signIn, type TestSession } from './helpers/session.js';

/**
 * Memberships and billing v2, round 2 (S04): family plans, the cross-branch
 * settlement ledger and test-mode UPI autopay. Plans are made by the test;
 * the gym's settlement and autopay settings are put back to their defaults
 * afterwards so no other file sees them.
 */

const TENANT = 'ten_shark';
const BASE = '/v1/admin/billing';
const MEMBER_BASE = '/v1/member/billing';

type ErrorBody = { error: { code: string; message: string; details?: { code?: string } } };

const ALL_BRANCHES = {
  allBranches: true, branchIds: [] as string[], windowStartMin: null, windowEndMin: null, visitsPerWeek: null,
  guestPassesPerMonth: 0, classPriorityTier: 0, bookingWindowHours: 24,
  // Entry at every branch of the gym (S04 network access): the visits elsewhere settle.
  network: { mode: 'all' as const, branchIds: [] as string[], visitsElsewhere: null },
};

function makePlan(input: { priceMinor: number; family?: { allowed: boolean; maxMembers: number }; freeze?: boolean }): string {
  const productId = id('prd');
  db.insert(schema.products).values({
    id: productId, tenantId: TENANT, kind: 'membership', name: `S04b plan ${productId.slice(-5)}`, description: 'S04 round 2 test plan',
    version: 1, priceMinor: input.priceMinor, currency: 'INR', taxRateBp: 1800, cadence: 'monthly',
    durationDays: 30, credits: null, creditsExpireDays: null, access: ALL_BRANCHES,
    freeze: input.freeze
      ? { feeMinor: 0, allowed: true, maxDaysPerTerm: 10, minDaysPerFreeze: 2, extendsExpiry: true }
      : { feeMinor: 0, allowed: false, maxDaysPerTerm: 0, minDaysPerFreeze: 0, extendsExpiry: false },
    cancellation: { noticeDays: 0, commitmentMonths: 0, earlyExitFeeMinor: 0, refundable: true, description: 'S04' },
    ...(input.family ? { family: input.family } : {}),
    eligibility: { minAge: null, maxAge: null, corporateOnly: false, requiresApproval: false },
    branchIds: [], status: 'active', createdAt: now(), updatedAt: now(),
  }).run();
  return productId;
}

function makeMember(branchId = 'br_kor'): { memberId: string; email: string } {
  const userId = id('usr');
  const memberId = id('mbr');
  const email = `s04b-${randomUUID().slice(0, 8)}@example.test`;
  db.insert(schema.users).values({
    id: userId, tenantId: TENANT, email, phone: null, name: 'Round Two', initials: 'RT', role: 'member',
    accountState: 'active', passwordHash: hashPassword('shark1234'),
    preferences: { register: 'predator', theme: 'dark', unitSystem: 'metric', haptics: true, reducedMotion: false },
    lastSeenAt: null, createdAt: now(), updatedAt: now(), deletedAt: null,
  }).run();
  db.insert(schema.members).values({
    id: memberId, tenantId: TENANT, userId, homeBranchId: branchId, memberNo: `SF-R${randomUUID().slice(0, 8)}`,
    firstName: 'Round', lastName: 'Two', initials: 'RT', email, phone: null, phoneNormalized: null,
    emailNormalized: email, dob: null, gender: null, addressLine: null, emergencyContact: null, lifecycle: 'trial',
    tags: [], trainerId: null, guardianId: null, corporateSponsorId: null, memberNotes: null, staffNotes: null,
    riskScore: null, riskReasons: null, joinedOn: '2026-08-08', lastVisitAt: null, mergedIntoId: null, version: 1,
    createdAt: now(), updatedAt: now(), deletedAt: null,
  }).run();
  return { memberId, email };
}

let keySeq = 0;
const key = (label: string) => ({ 'idempotency-key': `s04b-${label}-${Date.now()}-${++keySeq}` });

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function refusalCode(response: Response): Promise<string | undefined> {
  return (await json<ErrorBody>(response)).error.details?.code;
}

async function activeMember(productId: string, branchId = 'br_kor') {
  const member = makeMember(branchId);
  const assigned = await call(owner, 'POST', `${BASE}/members/${member.memberId}/assign-plan`, { productId });
  expect(assigned.status).toBe(201);
  const { invoiceId, totalMinor, membershipId } = await json<{ invoiceId: string; totalMinor: number; membershipId: string }>(assigned);
  const paid = await call(owner, 'POST', `${BASE}/invoices/${invoiceId}/payments`, {
    method: 'cash', amountMinor: totalMinor, idempotencyKey: `s04b-pay-${randomUUID()}`, note: 'S04b',
  });
  expect(paid.status).toBe(200);
  return { ...member, membershipId, invoiceId, totalMinor };
}

function membershipsOf(memberId: string) {
  return db.select().from(schema.memberships).where(eq(schema.memberships.memberId, memberId)).all();
}

function membership(membershipId: string) {
  return db.select().from(schema.memberships).where(eq(schema.memberships.id, membershipId)).get()!;
}

function today(branchId = 'br_kor'): string {
  return isoDate(now(), branchTimeZone(TENANT, branchId));
}

async function withBillingUnlicensed(fn: () => Promise<void>): Promise<void> {
  const where = and(eq(schema.tenantModuleLicences.tenantId, TENANT), eq(schema.tenantModuleLicences.module, 'billing'));
  const row = db.select().from(schema.tenantModuleLicences).where(where).get()!;
  db.update(schema.tenantModuleLicences).set({ status: 'cancelled' }).where(where).run();
  try {
    await fn();
  } finally {
    db.update(schema.tenantModuleLicences).set({ status: row.status }).where(where).run();
  }
}

let owner: TestSession;
let reception: TestSession;
let trainer: TestSession;
let manager: TestSession;
let accountant: TestSession;
let reefOwner: TestSession;
let originalPolicy: Record<string, unknown>;
let originalBranches: Array<typeof schema.branches.$inferSelect> = [];

beforeAll(async () => {
  // Opening hours must not decide these tests: a run late in the evening found
  // the seeded branches closed and every check-in refused. Put back after.
  originalBranches = db.select().from(schema.branches).all();
  db.update(schema.branches)
    .set({ state: 'active', opensMinutes: 0, closesMinutes: 24 * 60, hours: null, holidays: [] })
    .run();
  owner = await signIn('owner@sharkfitness.in');
  reception = await signIn('reception@sharkfitness.in');
  trainer = await signIn('rehan@sharkfitness.in');
  manager = await signIn('manager@sharkfitness.in');
  accountant = await signIn('accounts@sharkfitness.in');
  reefOwner = await signIn('owner@reefathletic.in', 'reef');
  originalPolicy = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, TENANT)).get()!.policy as Record<string, unknown>;
});

// Each test signs in a few new members; the sign-in limit is per address.
beforeEach(() => resetRateLimitsForTest());

afterAll(() => {
  for (const branch of originalBranches) {
    db.update(schema.branches)
      .set({ state: branch.state, opensMinutes: branch.opensMinutes, closesMinutes: branch.closesMinutes, hours: branch.hours, holidays: branch.holidays })
      .where(eq(schema.branches.id, branch.id))
      .run();
  }
  db.update(schema.tenants).set({ policy: originalPolicy as never }).where(eq(schema.tenants.id, TENANT)).run();
  setMockMandateOutcomeForTests('succeed');
});

/* ——— Family plans ——————————————————————————————————————————————— */

describe('S04 family plans', () => {
  it('a plan covers one person until the owner says otherwise', async () => {
    const payer = await activeMember(makePlan({ priceMinor: 30000 }));
    const candidate = makeMember();
    const view = await json<FamilyView>(await call(owner, 'GET', `${BASE}/members/${payer.memberId}/family`));
    expect(view).toMatchObject({ role: 'none', rules: { allowed: false, maxMembers: 1 }, seatsLeft: 0 });
    const refused = await call(owner, 'POST', `${BASE}/members/${payer.memberId}/family/dependents`, { memberId: candidate.memberId, reason: 'Spouse joins' }, key('fam-off'));
    expect(refused.status).toBe(412);
    expect(await refusalCode(refused)).toBe('FAMILY_NOT_ALLOWED');
  });

  it('adds a dependent who shares the payer’s dates, follows a pause, and cannot pause alone', async () => {
    const plan = makePlan({ priceMinor: 50000, family: { allowed: true, maxMembers: 2 }, freeze: true });
    const payer = await activeMember(plan);
    const partner = makeMember('br_ind');
    const headers = key('fam-add');
    const body = { memberId: partner.memberId, reason: 'Couple plan: partner joins' };

    const added = await call(owner, 'POST', `${BASE}/members/${payer.memberId}/family/dependents`, body, headers);
    expect(added.status).toBe(201);
    const result = await json<{ family: FamilyView; linkedMembershipId: string }>(added);
    expect(result.family).toMatchObject({ role: 'primary', seatsUsed: 2, seatsLeft: 0 });
    expect(result.family.dependents.map((d) => d.memberId)).toEqual([partner.memberId]);

    // The same request again is the same answer, not a second seat.
    const replay = await call(owner, 'POST', `${BASE}/members/${payer.memberId}/family/dependents`, body, headers);
    expect(replay.status).toBe(201);
    expect((await json<{ linkedMembershipId: string }>(replay)).linkedMembershipId).toBe(result.linkedMembershipId);
    expect(membershipsOf(partner.memberId)).toHaveLength(1);

    const primary = membership(payer.membershipId);
    const linked = membership(result.linkedMembershipId);
    expect(linked).toMatchObject({ primaryMembershipId: primary.id, state: 'active', endsOn: primary.endsOn, priceMinor: 0, autoRenew: false });
    expect(linked.startedOn).toBe(today());

    // Full: no third person.
    const third = makeMember();
    const full = await call(owner, 'POST', `${BASE}/members/${payer.memberId}/family/dependents`, { memberId: third.memberId, reason: 'One more' }, key('fam-full'));
    expect(full.status).toBe(412);
    expect(await refusalCode(full)).toBe('FAMILY_FULL');

    // Both sides read the same family.
    const partnerSession = await signIn(partner.email);
    const fromDependent = await json<FamilyView>(await call(partnerSession, 'GET', `${MEMBER_BASE}/membership/family`));
    expect(fromDependent).toMatchObject({ role: 'dependent', membershipId: primary.id, primary: { memberId: payer.memberId } });

    // The dependent cannot pause, move or give their membership away alone.
    const pause = await call(partnerSession, 'POST', `${MEMBER_BASE}/membership/pause`, { startOn: today(), days: 3 }, key('dep-pause'));
    expect(pause.status).toBe(412);
    expect(await refusalCode(pause)).toBe('FAMILY_DEPENDENT');
    const staffPause = await call(owner, 'POST', `${BASE}/members/${partner.memberId}/pause`, { startOn: today(), days: 3, reason: 'Travel' }, key('dep-staff-pause'));
    expect(staffPause.status).toBe(412);
    expect(await refusalCode(staffPause)).toBe('FAMILY_DEPENDENT');

    // The payer pauses: the dependent's dates follow on the next read.
    const payerPause = await call(owner, 'POST', `${BASE}/members/${payer.memberId}/pause`, { startOn: today(), days: 3, reason: 'Family trip' }, key('payer-pause'));
    expect(payerPause.status).toBe(201);
    const pauseRow = db.select().from(schema.membershipPauses).where(eq(schema.membershipPauses.membershipId, primary.id)).get()!;
    expect(startDuePauses({ memberId: payer.memberId, atMs: pauseRow.effectiveAt + MINUTE })).toBe(1);
    const afterPause = await json<FamilyView>(await call(owner, 'GET', `${BASE}/members/${partner.memberId}/family`));
    const payerNow = membership(primary.id);
    expect(payerNow.state).toBe('frozen');
    expect(afterPause.state).toBe('frozen');
    expect(membership(result.linkedMembershipId)).toMatchObject({ state: 'frozen', endsOn: payerNow.endsOn, freezeEndsOn: payerNow.freezeEndsOn });

    // Door access follows the linked membership: frozen means no entry.
    const desk = await call(owner, 'POST', '/v1/admin/attendance/check-in', { memberId: partner.memberId, branchId: 'br_ind' });
    expect(desk.status).toBe(200);
    expect((await json<{ granted: boolean }>(desk)).granted).toBe(false);
  });

  it('refuses a dependent who already has a membership, and removal ends access today with no refund', async () => {
    const plan = makePlan({ priceMinor: 40000, family: { allowed: true, maxMembers: 3 } });
    const payer = await activeMember(plan);
    const alreadyMember = await activeMember(makePlan({ priceMinor: 20000 }));
    const has = await call(owner, 'POST', `${BASE}/members/${payer.memberId}/family/dependents`, { memberId: alreadyMember.memberId, reason: 'Sibling' }, key('fam-has'));
    expect(has.status).toBe(412);
    expect(await refusalCode(has)).toBe('FAMILY_HAS_MEMBERSHIP');

    const child = makeMember();
    const added = await json<{ linkedMembershipId: string }>(
      await call(owner, 'POST', `${BASE}/members/${payer.memberId}/family/dependents`, { memberId: child.memberId, reason: 'Child joins' }, key('fam-child')),
    );
    const granted = await call(owner, 'POST', '/v1/admin/attendance/check-in', { memberId: child.memberId, branchId: 'br_kor' });
    expect((await json<{ granted: boolean }>(granted)).granted).toBe(true);

    // The payer cannot give the plan away while it covers a child.
    const transfer = await call(owner, 'POST', `${BASE}/members/${payer.memberId}/transfer-person`, { toMemberId: makeMember().memberId, reason: 'Gift to a friend' }, key('give'));
    expect(transfer.status).toBe(412);
    expect(await refusalCode(transfer)).toBe('FAMILY_HAS_DEPENDENTS');

    const wrongRole = await call(trainer, 'POST', `${BASE}/members/${payer.memberId}/family/dependents/${child.memberId}/remove`, { reason: 'Moving away' });
    expect(wrongRole.status).toBe(403);

    const removed = await call(reception, 'POST', `${BASE}/members/${payer.memberId}/family/dependents/${child.memberId}/remove`, { reason: 'Moving away' });
    expect(removed.status).toBe(200);
    const ended = membership(added.linkedMembershipId);
    expect(ended).toMatchObject({ state: 'cancelled', endsOn: today(), cancelEffectiveOn: today() });
    const audit = db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, 'membership.family_member_removed'), eq(schema.auditLog.entityId, payer.memberId))).get();
    expect(audit?.reason).toBe('Moving away');
    expect(JSON.stringify(audit?.changes)).toContain('refundMinor');
    const events = db.select().from(schema.membershipEvents).where(eq(schema.membershipEvents.membershipId, added.linkedMembershipId)).all();
    expect(events.map((e) => e.toState)).toContain('cancelled');

    // Removing twice is "not on this plan", not a second cancellation.
    const again = await call(reception, 'POST', `${BASE}/members/${payer.memberId}/family/dependents/${child.memberId}/remove`, { reason: 'Moving away' });
    expect(again.status).toBe(404);
  });

  it('keeps families inside one gym and behind the billing licence', async () => {
    const plan = makePlan({ priceMinor: 40000, family: { allowed: true, maxMembers: 2 } });
    const payer = await activeMember(plan);
    const otherGym = await call(reefOwner, 'GET', `${BASE}/members/${payer.memberId}/family`);
    expect(otherGym.status).toBe(404);
    const reefMember = db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.tenantId, 'ten_reef')).get();
    if (reefMember) {
      const crossAdd = await call(owner, 'POST', `${BASE}/members/${payer.memberId}/family/dependents`, { memberId: reefMember.id, reason: 'Other gym' }, key('fam-cross'));
      expect(crossAdd.status).toBe(404);
    }
    await withBillingUnlicensed(async () => {
      const response = await call(owner, 'GET', `${BASE}/members/${payer.memberId}/family`);
      expect(response.status).toBe(403);
      expect((await json<ErrorBody>(response)).error.code).toBe('MODULE_NOT_LICENSED');
    });
  });
});

/* ——— Cross-branch settlement ————————————————————————————————————— */

describe('S04 cross-branch settlement ledger', () => {
  const month = () => today().slice(0, 7);

  it('writes nothing while the owner has not turned it on', async () => {
    const settings = await json<{ mode: string; perVisitMinor: number; source: string }>(await call(owner, 'GET', `${BASE}/settlement-settings`));
    expect(settings).toMatchObject({ mode: 'off', perVisitMinor: 0, source: 'default' });
    const visitor = await activeMember(makePlan({ priceMinor: 30000 }));
    const visit = await json<{ granted: boolean; checkInId: string }>(await call(owner, 'POST', '/v1/admin/attendance/check-in', { memberId: visitor.memberId, branchId: 'br_ind' }));
    expect(visit.granted).toBe(true);
    expect(db.select().from(schema.settlementEntries).where(eq(schema.settlementEntries.checkInId, visit.checkInId)).all()).toHaveLength(0);
  });

  it('records an admitted visit elsewhere at the rate in force, scoped and totalled by branch pair', async () => {
    expect((await call(reception, 'PUT', `${BASE}/settlement-settings`, { mode: 'per_visit', perVisitMinor: 5000 })).status).toBe(403);
    const saved = await call(owner, 'PUT', `${BASE}/settlement-settings`, { mode: 'per_visit', perVisitMinor: 5000 });
    expect(saved.status).toBe(200);
    expect(await json(saved)).toMatchObject({ mode: 'per_visit', perVisitMinor: 5000, source: 'tenant', currency: 'INR' });

    const plan = makePlan({ priceMinor: 30000 });
    const korMember = await activeMember(plan, 'br_kor');
    const indMember = await activeMember(plan, 'br_ind');

    // A visit at home settles nothing.
    const homeVisitor = await activeMember(plan, 'br_kor');
    const home = await json<{ granted: boolean; checkInId: string }>(await call(owner, 'POST', '/v1/admin/attendance/check-in', { memberId: homeVisitor.memberId, branchId: 'br_kor' }));
    expect(home.granted).toBe(true);
    expect(db.select().from(schema.settlementEntries).where(eq(schema.settlementEntries.checkInId, home.checkInId)).all()).toHaveLength(0);

    const away = await json<{ granted: boolean; checkInId: string; basis: string }>(
      await call(owner, 'POST', '/v1/admin/attendance/check-in', { memberId: korMember.memberId, branchId: 'br_ind' }),
    );
    expect(away.granted).toBe(true);
    const entry = db.select().from(schema.settlementEntries).where(eq(schema.settlementEntries.checkInId, away.checkInId)).get()!;
    expect(entry).toMatchObject({ owingBranchId: 'br_kor', owedBranchId: 'br_ind', amountMinor: 5000, basis: away.basis, month: month(), visitOn: today('br_ind') });

    // The rate changes; the entry already written does not.
    await call(owner, 'PUT', `${BASE}/settlement-settings`, { mode: 'per_visit', perVisitMinor: 7000 });
    const elsewhere = await json<{ checkInId: string }>(await call(owner, 'POST', '/v1/admin/attendance/check-in', { memberId: indMember.memberId, branchId: 'br_hsr' }));
    expect(db.select().from(schema.settlementEntries).where(eq(schema.settlementEntries.checkInId, elsewhere.checkInId)).get()).toMatchObject({ owingBranchId: 'br_ind', owedBranchId: 'br_hsr', amountMinor: 7000 });
    expect(db.select().from(schema.settlementEntries).where(eq(schema.settlementEntries.checkInId, away.checkInId)).get()!.amountMinor).toBe(5000);

    const query = `fromMonth=${month()}&toMonth=${month()}`;
    const full = await json<SettlementReport>(await call(owner, 'GET', `${BASE}/settlements?${query}`));
    const pair = (report: SettlementReport, from: string, to: string) => report.pairs.find((p) => p.owingBranchId === from && p.owedBranchId === to);
    expect(pair(full, 'br_kor', 'br_ind')).toMatchObject({ visits: expect.any(Number), owingBranchName: expect.any(String) });
    expect(pair(full, 'br_ind', 'br_hsr')?.amountMinor).toBeGreaterThanOrEqual(7000);
    expect(full.total.amountMinor).toBe(full.pairs.reduce((sum, p) => sum + p.amountMinor, 0));
    expect(full.rows.every((row) => row.month === month())).toBe(true);

    // The accountant sees every branch; a branch manager only pairs involving theirs.
    const finance = await json<SettlementReport>(await call(accountant, 'GET', `${BASE}/settlements?${query}`));
    expect(finance.total).toEqual(full.total);
    const managed = await json<SettlementReport>(await call(manager, 'GET', `${BASE}/settlements?${query}`));
    expect(pair(managed, 'br_kor', 'br_ind')).toBeDefined();
    expect(pair(managed, 'br_ind', 'br_hsr')).toBeUndefined();
    expect((await call(manager, 'GET', `${BASE}/settlements?${query}&branchId=br_hsr`)).status).toBe(403);

    expect((await call(reception, 'GET', `${BASE}/settlements?${query}`)).status).toBe(403);
    expect((await call(trainer, 'GET', `${BASE}/settlements?${query}`)).status).toBe(403);
    expect((await call(owner, 'GET', `${BASE}/settlements?fromMonth=2024-01&toMonth=2026-12`)).status).toBe(422);
    expect((await call(owner, 'GET', `${BASE}/settlements?fromMonth=2026-13&toMonth=2026-12`)).status).toBe(422);

    // Another gym's report has none of this.
    const reef = await json<SettlementReport>(await call(reefOwner, 'GET', `${BASE}/settlements?${query}`));
    expect(reef.pairs).toEqual([]);
  });

  it('settles a pass scanned at another branch too (the door and desk-scan path)', async () => {
    const visitor = await activeMember(makePlan({ priceMinor: 30000 }), 'br_hsr');
    const token = issuePassBatch(TENANT, visitor.memberId, Math.floor(now() / 1000), 1)[0]!.token;
    const scanned = await call(owner, 'POST', '/v1/admin/attendance/scan', { token, branchId: 'br_kor' });
    const body = await json<{ granted: boolean; checkInId: string; basis: string }>(scanned);
    expect(body.granted).toBe(true);
    expect(db.select().from(schema.settlementEntries).where(eq(schema.settlementEntries.checkInId, body.checkInId)).get())
      .toMatchObject({ owingBranchId: 'br_hsr', owedBranchId: 'br_kor', basis: body.basis, amountMinor: 7000 });
  });

  it('is append-only: an entry cannot be changed or deleted', () => {
    const entry = db.select().from(schema.settlementEntries).where(eq(schema.settlementEntries.tenantId, TENANT)).get()!;
    expect(() => sqlite.prepare('update settlement_entries set amount_minor = 0 where id = ?').run(entry.id)).toThrow(/immutable/);
    expect(() => sqlite.prepare('delete from settlement_entries where id = ?').run(entry.id)).toThrow(/immutable/);
  });

  it('is behind the billing licence', async () => {
    await withBillingUnlicensed(async () => {
      const response = await call(owner, 'GET', `${BASE}/settlement-settings`);
      expect(response.status).toBe(403);
      expect((await json<ErrorBody>(response)).error.code).toBe('MODULE_NOT_LICENSED');
    });
  });
});

/* ——— UPI autopay (test mode) ———————————————————————————————————— */

describe('S04 UPI autopay mock', () => {
  async function mandateFor(member: { memberId: string; email: string }) {
    const self = await signIn(member.email);
    const created = await call(self, 'POST', `${MEMBER_BASE}/autopay`, { consent: true }, key('mandate'));
    expect(created.status).toBe(201);
    const confirmed = await json<AutopayView>(await call(self, 'POST', `${MEMBER_BASE}/autopay/confirm`));
    expect(confirmed.mandate?.state).toBe('active');
    return { self, mandateId: confirmed.mandate!.id };
  }

  /** The term ended yesterday and the mandate is older than that: the renewal is due today. */
  function dueToday(membershipId: string, mandateId: string): void {
    db.update(schema.memberships).set({ endsOn: addDays(today(), -1) }).where(eq(schema.memberships.id, membershipId)).run();
    db.update(schema.autopayMandates).set({ activeOn: addDays(today(), -10) }).where(eq(schema.autopayMandates.id, mandateId)).run();
  }

  /** As if the notice went out more than 24 hours ago. */
  function noticeAged(mandateId: string): void {
    db.update(schema.autopayDebits).set({ notifiedAt: now() - 25 * HOUR }).where(eq(schema.autopayDebits.mandateId, mandateId)).run();
  }

  const debitsOf = (mandateId: string) => db.select().from(schema.autopayDebits).where(eq(schema.autopayDebits.mandateId, mandateId)).all();

  it('is off until the owner turns it on, and refuses with a clear code', async () => {
    const settings = await json<{ enabled: boolean; maxDebitMinor: number; source: string; testMode: boolean }>(await call(owner, 'GET', `${BASE}/autopay-settings`));
    expect(settings).toMatchObject({ enabled: false, maxDebitMinor: 0, source: 'default', testMode: true, provider: 'mock' });
    const member = await activeMember(makePlan({ priceMinor: 30000 }));
    const self = await signIn(member.email);
    const off = await call(self, 'POST', `${MEMBER_BASE}/autopay`, { consent: true }, key('off'));
    expect(off.status).toBe(412);
    expect(await refusalCode(off)).toBe('AUTOPAY_DISABLED');
    expect((await call(self, 'POST', `${MEMBER_BASE}/autopay/confirm`)).status).toBe(412);
    const view = await json<AutopayView>(await call(self, 'GET', `${MEMBER_BASE}/autopay`));
    expect(view).toMatchObject({ enabled: false, mandate: null, debits: [] });

    expect((await call(reception, 'PUT', `${BASE}/autopay-settings`, { enabled: true, maxDebitMinor: 1000 })).status).toBe(403);
    expect((await call(owner, 'PUT', `${BASE}/autopay-settings`, { enabled: true, maxDebitMinor: 0 })).status).toBe(200);
    const noLimit = await call(self, 'POST', `${MEMBER_BASE}/autopay`, { consent: true }, key('nolimit'));
    expect(noLimit.status).toBe(412);
    expect(await refusalCode(noLimit)).toBe('AUTOPAY_LIMIT_NOT_SET');
    expect((await call(self, 'POST', `${MEMBER_BASE}/autopay`, { consent: false }, key('noconsent'))).status).toBe(422);
  });

  it('creates a mandate once per request, debits a due renewal once, and never twice for one due date', async () => {
    await call(owner, 'PUT', `${BASE}/autopay-settings`, { enabled: true, maxDebitMinor: 1_000_000 });
    const member = await activeMember(makePlan({ priceMinor: 30000 }));
    const self = await signIn(member.email);
    const headers = key('mandate-once');
    const first = await call(self, 'POST', `${MEMBER_BASE}/autopay`, { consent: true }, headers);
    expect(first.status).toBe(201);
    const pending = await json<AutopayView>(first);
    expect(pending.mandate).toMatchObject({ state: 'pending', provider: 'mock', maxAmountMinor: 1_000_000 });
    const again = await call(self, 'POST', `${MEMBER_BASE}/autopay`, { consent: true }, headers);
    expect(again.status).toBe(200);
    expect((await json<AutopayView>(again)).mandate?.id).toBe(pending.mandate!.id);
    expect(db.select().from(schema.autopayMandates).where(eq(schema.autopayMandates.memberId, member.memberId)).all()).toHaveLength(1);
    const active = await json<AutopayView>(await call(self, 'POST', `${MEMBER_BASE}/autopay/confirm`));
    const mandateId = active.mandate!.id;
    expect(active.mandate?.state).toBe('active');

    dueToday(member.membershipId, mandateId);
    const chargesBefore = mockMandateChargesForTests();

    // Day before (or on) the due date: the notice, and no money.
    await runAutopay();
    const [notice] = debitsOf(mandateId);
    expect(notice).toMatchObject({ state: 'notified', dueOn: today(), amountMinor: member.totalMinor });
    const inbox = db.select().from(schema.notificationDeliveries).where(eq(schema.notificationDeliveries.id, notice!.notificationDeliveryId!)).get();
    expect(inbox).toMatchObject({ source: 'autopay', channel: 'in_app' });
    // Inside the 24 hours: still nothing taken.
    await runAutopay();
    expect(mockMandateChargesForTests()).toBe(chargesBefore);
    expect(debitsOf(mandateId)[0]!.state).toBe('notified');

    noticeAged(mandateId);
    // Two workers at once: one debit, one charge.
    await Promise.all([runAutopay(), runAutopay()]);
    await runAutopay();
    expect(mockMandateChargesForTests()).toBe(chargesBefore + 1);
    const debits = debitsOf(mandateId);
    expect(debits).toHaveLength(1);
    expect(debits[0]).toMatchObject({ state: 'succeeded', failureCode: null });
    const payment = db.select().from(schema.payments).where(eq(schema.payments.id, debits[0]!.paymentId!)).get()!;
    expect(payment).toMatchObject({ provider: 'mock', amountMinor: member.totalMinor, method: 'upi' });
    expect(db.select().from(schema.payments).where(eq(schema.payments.invoiceId, debits[0]!.invoiceId!)).all()).toHaveLength(1);
    const renewal = membership(debits[0]!.newMembershipId!);
    expect(renewal).toMatchObject({ state: 'active', startedOn: today(), previousMembershipId: member.membershipId });
    expect(membership(member.membershipId).state).toBe('expired');

    const view = await json<AutopayView>(await call(self, 'GET', `${MEMBER_BASE}/autopay`));
    expect(view.debits[0]).toMatchObject({ state: 'succeeded', dueOn: today() });
    expect(view.nextDueOn).toBe(addDays(renewal.endsOn!, 1));
  });

  it('leaves a refused debit to dunning, unpaid', async () => {
    await call(owner, 'PUT', `${BASE}/autopay-settings`, { enabled: true, maxDebitMinor: 1_000_000 });
    const member = await activeMember(makePlan({ priceMinor: 30000 }));
    const { mandateId } = await mandateFor(member);
    dueToday(member.membershipId, mandateId);
    await runAutopay();
    noticeAged(mandateId);
    setMockMandateOutcomeForTests('decline');
    try {
      await runAutopay();
    } finally {
      setMockMandateOutcomeForTests('succeed');
    }
    const [debit] = debitsOf(mandateId);
    expect(debit).toMatchObject({ state: 'failed', failureCode: 'declined', paymentId: null });
    const invoice = db.select().from(schema.invoices).where(eq(schema.invoices.id, debit!.invoiceId!)).get()!;
    expect(invoice.paidMinor).toBe(0);
    expect(db.select().from(schema.dunningAttempts).where(eq(schema.dunningAttempts.invoiceId, invoice.id)).all().length).toBeGreaterThan(0);
    expect(membership(debit!.newMembershipId!).state).toBe('pending_payment');
    // A later pass does not try again: the debt is dunning's now.
    await runAutopay();
    expect(debitsOf(mandateId)).toHaveLength(1);
  });

  it('skips a renewal over the gym’s limit, and a cancelled mandate takes nothing', async () => {
    await call(owner, 'PUT', `${BASE}/autopay-settings`, { enabled: true, maxDebitMinor: 1_000_000 });
    const member = await activeMember(makePlan({ priceMinor: 30000 }));
    const { mandateId } = await mandateFor(member);
    await call(owner, 'PUT', `${BASE}/autopay-settings`, { enabled: true, maxDebitMinor: 10_000 });
    dueToday(member.membershipId, mandateId);
    await runAutopay();
    expect(debitsOf(mandateId)[0]).toMatchObject({ state: 'skipped', failureCode: 'over_mandate_limit', invoiceId: null });

    await call(owner, 'PUT', `${BASE}/autopay-settings`, { enabled: true, maxDebitMinor: 1_000_000 });
    const other = await activeMember(makePlan({ priceMinor: 30000 }));
    const second = await mandateFor(other);
    dueToday(other.membershipId, second.mandateId);
    await runAutopay();
    expect(debitsOf(second.mandateId)[0]!.state).toBe('notified');
    // Turned off, a member can still withdraw consent.
    await call(owner, 'PUT', `${BASE}/autopay-settings`, { enabled: false, maxDebitMinor: 1_000_000 });
    const cancelled = await call(second.self, 'POST', `${MEMBER_BASE}/autopay/cancel`, { reason: 'Paying at the desk' });
    expect(cancelled.status).toBe(200);
    expect((await json<AutopayView>(cancelled)).mandate).toMatchObject({ state: 'cancelled', cancelReason: 'Paying at the desk' });
    expect(debitsOf(second.mandateId)[0]).toMatchObject({ state: 'skipped', failureCode: 'mandate_cancelled' });
    await call(owner, 'PUT', `${BASE}/autopay-settings`, { enabled: true, maxDebitMinor: 1_000_000 });
    noticeAged(second.mandateId);
    const before = mockMandateChargesForTests();
    await runAutopay();
    expect(mockMandateChargesForTests()).toBe(before);
    expect((await call(second.self, 'POST', `${MEMBER_BASE}/autopay/cancel`, {})).status).toBe(404);
  });

  it('staff read and cancel within their gym and role; a dependent has no mandate of their own', async () => {
    await call(owner, 'PUT', `${BASE}/autopay-settings`, { enabled: true, maxDebitMinor: 1_000_000 });
    const member = await activeMember(makePlan({ priceMinor: 30000 }));
    await mandateFor(member);
    expect((await call(reefOwner, 'GET', `${BASE}/members/${member.memberId}/autopay`)).status).toBe(404);
    expect((await call(reefOwner, 'POST', `${BASE}/members/${member.memberId}/autopay/cancel`, {})).status).toBe(404);
    expect((await call(trainer, 'POST', `${BASE}/members/${member.memberId}/autopay/cancel`, {})).status).toBe(403);
    const read = await json<AutopayView>(await call(reception, 'GET', `${BASE}/members/${member.memberId}/autopay`));
    expect(read.mandate?.state).toBe('active');
    const cancelled = await call(reception, 'POST', `${BASE}/members/${member.memberId}/autopay/cancel`, { reason: 'Member asked at the desk' });
    expect(cancelled.status).toBe(200);
    expect((await json<AutopayView>(cancelled)).mandate?.state).toBe('cancelled');

    const payer = await activeMember(makePlan({ priceMinor: 40000, family: { allowed: true, maxMembers: 2 } }));
    const dependent = makeMember();
    await call(owner, 'POST', `${BASE}/members/${payer.memberId}/family/dependents`, { memberId: dependent.memberId, reason: 'Partner' }, key('dep-autopay'));
    const dependentSelf = await signIn(dependent.email);
    const refused = await call(dependentSelf, 'POST', `${MEMBER_BASE}/autopay`, { consent: true }, key('dep-mandate'));
    expect(refused.status).toBe(412);
    expect(await refusalCode(refused)).toBe('FAMILY_DEPENDENT');

    await withBillingUnlicensed(async () => {
      const response = await call(dependentSelf, 'GET', `${MEMBER_BASE}/autopay`);
      expect(response.status).toBe(403);
      expect((await json<ErrorBody>(response)).error.code).toBe('MODULE_NOT_LICENSED');
    });
  });
});
