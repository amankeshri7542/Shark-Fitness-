import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, desc, eq, gte } from 'drizzle-orm';
import type { AccessRules } from '@shark/contracts';
import { localPeriod } from '@shark/domain';
import { app } from '../app.js';
import { db, schema } from '../db/client.js';
import { runtimeConfig } from '../lib/config.js';
import { id } from '../lib/ids.js';
import { issuePassBatch } from '../lib/pass-token.js';
import { now } from '../lib/time.js';
import { TENANT, createMember, get, post, send, signIn, type Session } from './support/fixtures.js';

/* ============================================================================
   S04 network access at the door and the desk.

   A plan's `access.network` decides where a member may enter: home only (the
   pre-S04 rule, and what a plan without the field means), listed branches,
   every branch, and N visits per week or month at any other branch. The
   weekly cap (`visitsPerWeek`) counts entries everywhere. Every grant states
   its basis; every refusal its reason; a refusal never records a visit; and
   staff can still override a refusal with a reason.

   Periods are read in the member's home branch zone (Asia/Kolkata here). The
   prior visits these tests plant sit ten minutes before "now", so the suite
   pins the clock at least fifteen minutes into the current week and month
   when it happens to run in the first minutes of either.
   ========================================================================= */

const IST = 'Asia/Kolkata';
const HOME = 'br_kor';
const LISTED = 'br_ind';
const OTHER = 'br_hsr';
const BRANCHES = [HOME, LISTED, OTHER];

let owner: Session;
let reception: Session;
const startedAt = now();
const readerHeaders = (): Record<string, string> => ({
  'content-type': 'application/json',
  'x-reader-id': 'demo-reader',
  'x-reader-key': runtimeConfig.demoReaderKey,
});

beforeAll(async () => {
  const at = Date.now();
  const earliest = Math.max(localPeriod(at, IST, 'week').fromMs, localPeriod(at, IST, 'month').fromMs);
  if (at - earliest < 15 * 60_000) {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(earliest + 15 * 60_000);
  }
  // Opening hours and branch state must not decide these tests.
  for (const branchId of BRANCHES) {
    db.update(schema.branches)
      .set({ state: 'active', opensMinutes: 0, closesMinutes: 24 * 60, hours: null, holidays: [] })
      .where(eq(schema.branches.id, branchId))
      .run();
  }
  owner = await signIn('owner@sharkfitness.in');
  reception = await signIn('reception@sharkfitness.in');
});

afterAll(() => {
  db.update(schema.checkIns).set({ exitedAt: now() }).where(gte(schema.checkIns.enteredAt, startedAt - 60 * 60_000)).run();
  vi.useRealTimers();
});

/** A member at HOME whose plan carries these access terms. */
function memberWith(access: Partial<AccessRules>, firstName: string) {
  const member = createMember({ branchId: HOME, firstName });
  const row = db.select().from(schema.memberships).where(eq(schema.memberships.id, member.membershipId!)).get()!;
  db.update(schema.memberships)
    .set({ productSnapshot: { ...row.productSnapshot, access: { ...row.productSnapshot.access, visitsPerWeek: null, ...access } } })
    .where(eq(schema.memberships.id, member.membershipId!))
    .run();
  return member;
}

/** A visit (or refusal) already on the record, closed a minute after it began. */
function plantVisit(memberId: string, branchId: string, atMs: number, decision = 'granted'): void {
  db.insert(schema.checkIns)
    .values({
      id: id('chk'),
      tenantId: TENANT,
      branchId,
      memberId,
      method: 'staff',
      decision,
      enteredAt: atMs,
      exitedAt: atMs + 60_000,
      autoClosed: false,
      overrideById: null,
      overrideByName: null,
      overrideReason: null,
      visitNumber: null,
    })
    .run();
}

const visits = (memberId: string) =>
  db
    .select()
    .from(schema.checkIns)
    .where(and(eq(schema.checkIns.memberId, memberId), eq(schema.checkIns.decision, 'granted')))
    .all();

const lastVisitAt = (memberId: string) =>
  db.select({ at: schema.members.lastVisitAt }).from(schema.members).where(eq(schema.members.id, memberId)).get()?.at ?? null;

async function deskCheckIn(memberId: string, branchId: string, session = owner) {
  const response = await post(session, '/v1/admin/attendance/check-in', { memberId, branchId }, { 'idempotency-key': id('k') });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function checkOut(checkInId: unknown) {
  const response = await post(owner, '/v1/admin/attendance/check-out', { checkInId });
  expect(response.status).toBe(200);
}

/** A pass the door has not seen yet: each member's scans use the previous,
 *  current and next 30-second window in turn (the reader accepts all three). */
const scansByMember = new Map<string, number>();
function freshToken(memberId: string): string {
  const used = scansByMember.get(memberId) ?? 0;
  if (used > 2) throw new Error('A member in this suite scans at most three times.');
  scansByMember.set(memberId, used + 1);
  return issuePassBatch(TENANT, memberId, Math.floor(now() / 1000) + (used - 1) * 30, 1)[0]!.token;
}

async function doorScan(memberId: string, branchId: string) {
  const response = await app.request('/v1/door/scan', {
    method: 'POST',
    headers: readerHeaders(),
    body: JSON.stringify({ token: freshToken(memberId), branchId }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function deskScan(memberId: string, branchId: string) {
  const response = await post(owner, '/v1/admin/attendance/scan', { token: freshToken(memberId), branchId });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe('a plan without network rules (every plan sold before S04)', () => {
  it('stays home branch only, and says why a home entry was allowed', async () => {
    const member = memberWith({ allBranches: true }, 'Legacy');
    // Reception at the member's own branch.
    const home = await deskCheckIn(member.memberId, HOME, reception);
    expect(home.body).toMatchObject({ granted: true, decision: 'granted', basis: 'home_branch', networkVisits: null });
    await checkOut(home.body.checkInId);

    // "Available at every branch" is where the plan is sold, not where it opens the door.
    const away = await doorScan(member.memberId, OTHER);
    expect(away.body).toMatchObject({ granted: false, decision: 'denied_branch_not_permitted', overridable: true });
    expect(visits(member.memberId)).toHaveLength(1);
  });

  it('still honours a branch staff granted the member', async () => {
    const member = createMember({ branchId: HOME, extraBranchIds: [OTHER], firstName: 'Granted' });
    const result = await deskScan(member.memberId, OTHER);
    expect(result.body).toMatchObject({ granted: true, outcome: 'admitted', basis: 'granted_branch' });
  });
});

describe('listed branches and all branches', () => {
  it('opens a listed branch without limit and refuses one not listed, recording no visit', async () => {
    const member = memberWith({ network: { mode: 'listed', branchIds: [LISTED], visitsElsewhere: null } }, 'Listed');
    // Two earlier visits there this week and month; a listed branch has no allowance to use up.
    plantVisit(member.memberId, LISTED, now() - 20 * 60_000);
    plantVisit(member.memberId, LISTED, now() - 10 * 60_000);
    const entry = await deskCheckIn(member.memberId, LISTED);
    expect(entry.body).toMatchObject({ granted: true, basis: 'listed_branch', networkVisits: null });
    await checkOut(entry.body.checkInId);
    const before = lastVisitAt(member.memberId);
    const refused = await doorScan(member.memberId, OTHER);
    expect(refused.body).toMatchObject({ granted: false, decision: 'denied_branch_not_permitted', checkInId: null });
    expect(visits(member.memberId)).toHaveLength(3);
    expect(lastVisitAt(member.memberId)).toBe(before);
  });

  it('opens every branch of the gym at the door', async () => {
    const member = memberWith({ network: { mode: 'all', branchIds: [], visitsElsewhere: null } }, 'Everywhere');
    const result = await doorScan(member.memberId, OTHER);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ granted: true, outcome: 'admitted', basis: 'all_branches' });
  });
});

describe('N visits elsewhere per month', () => {
  it('lets in visits up to N at other branches, refuses the next with its reason, and lets staff override with a reason', async () => {
    const member = memberWith(
      { network: { mode: 'home', branchIds: [], visitsElsewhere: { visits: 2, period: 'month' } } },
      'Traveller',
    );
    const at = now();
    const month = localPeriod(at, IST, 'month');
    // Last month's visit and a refusal this month do not count; one visit this month does.
    plantVisit(member.memberId, OTHER, month.fromMs - 60_000);
    plantVisit(member.memberId, LISTED, at - 10 * 60_000, 'denied_branch_not_permitted');
    plantVisit(member.memberId, OTHER, at - 9 * 60_000);
    // Home visits never count against the allowance.
    plantVisit(member.memberId, HOME, at - 8 * 60_000);

    const second = await deskCheckIn(member.memberId, LISTED);
    expect(second.body).toMatchObject({
      granted: true,
      basis: 'network_visit',
      networkVisits: { used: 2, allowed: 2, period: 'month' },
    });
    await checkOut(second.body.checkInId);

    const grantedBefore = visits(member.memberId).length;
    const before = lastVisitAt(member.memberId);
    const third = await doorScan(member.memberId, OTHER);
    expect(third.body).toMatchObject({
      granted: false,
      outcome: 'denied',
      decision: 'denied_network_visits_used',
      overridable: true,
      networkVisits: { used: 2, allowed: 2, period: 'month' },
    });
    expect(String(third.body.message)).toContain('other branches');
    // A refusal is on the record as a refusal, never as a visit.
    expect(visits(member.memberId)).toHaveLength(grantedBefore);
    expect(lastVisitAt(member.memberId)).toBe(before);
    const denial = db.select().from(schema.checkIns).where(eq(schema.checkIns.id, String(third.body.denialCheckInId))).get();
    expect(denial).toMatchObject({ decision: 'denied_network_visits_used', branchId: OTHER, visitNumber: null });
    const audit = db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.entityId, member.memberId), eq(schema.auditLog.action, 'attendance.denied')))
      .orderBy(desc(schema.auditLog.at))
      .get();
    expect(audit?.reason).toBe('denied_network_visits_used');

    // The desk reads the same reason as the door.
    const atDesk = await deskCheckIn(member.memberId, OTHER);
    expect(atDesk.body).toMatchObject({ granted: false, decision: 'denied_network_visits_used', canOverride: true });

    // The desk's override path still works for the new reason, with a reason of its own.
    const override = await post(owner, '/v1/admin/attendance/override', {
      checkInId: atDesk.body.checkInId,
      reason: 'Member travelling for work, owner agreed',
    });
    expect(override.status).toBe(200);
    expect(await override.json()).toMatchObject({ granted: true, decision: 'granted' });
    expect(visits(member.memberId)).toHaveLength(grantedBefore + 1);
  });

  it('keeps the home branch open after the allowance is used', async () => {
    const member = memberWith(
      { network: { mode: 'home', branchIds: [], visitsElsewhere: { visits: 1, period: 'week' } } },
      'Homebody',
    );
    plantVisit(member.memberId, OTHER, now() - 10 * 60_000);
    expect((await deskScan(member.memberId, LISTED)).body).toMatchObject({ decision: 'denied_network_visits_used' });
    expect((await deskScan(member.memberId, HOME)).body).toMatchObject({ granted: true, basis: 'home_branch' });
  });
});

describe('weekly visit cap', () => {
  it('refuses the entry after visitsPerWeek, counting every branch, and records no visit', async () => {
    const member = memberWith({ visitsPerWeek: 2, network: { mode: 'all', branchIds: [], visitsElsewhere: null } }, 'Capped');
    const at = now();
    // Last week's visit does not count; one this week, at another branch, does.
    plantVisit(member.memberId, HOME, localPeriod(at, IST, 'week').fromMs - 60_000);
    plantVisit(member.memberId, OTHER, at - 10 * 60_000);

    const second = await deskCheckIn(member.memberId, HOME);
    expect(second.body).toMatchObject({ granted: true, basis: 'home_branch' });
    await checkOut(second.body.checkInId);

    const grantedBefore = visits(member.memberId).length;
    const third = await doorScan(member.memberId, LISTED);
    expect(third.body).toMatchObject({ granted: false, decision: 'denied_weekly_visit_limit', overridable: true });
    expect(visits(member.memberId)).toHaveLength(grantedBefore);
  });
});

describe('plan network rules in the catalogue', () => {
  const plan = (network: unknown) => ({
    kind: 'membership',
    name: `S04 network ${id('p').slice(-5)}`,
    priceMinor: 100_000,
    cadence: 'monthly',
    durationDays: 30,
    access: {
      allBranches: true,
      branchIds: [],
      windowStartMin: null,
      windowEndMin: null,
      visitsPerWeek: null,
      guestPassesPerMonth: 0,
      classPriorityTier: 0,
      bookingWindowHours: 24,
      ...(network === undefined ? {} : { network }),
    },
    freeze: { allowed: false, maxDaysPerTerm: 0, minDaysPerFreeze: 0, extendsExpiry: false, feeMinor: 0 },
    cancellation: { noticeDays: 0, commitmentMonths: 0, earlyExitFeeMinor: 0, refundable: false, description: 'SAMPLE' },
  });

  it('stores valid network rules and audits a change', async () => {
    const created = await post(owner, '/v1/admin/billing/products', plan({ mode: 'listed', branchIds: [LISTED], visitsElsewhere: { visits: 4, period: 'month' } }), { 'idempotency-key': id('k') });
    expect(created.status).toBe(201);
    const { id: productId } = (await created.json()) as { id: string };
    const stored = db.select().from(schema.products).where(eq(schema.products.id, productId)).get()!;
    expect(stored.access.network).toEqual({ mode: 'listed', branchIds: [LISTED], visitsElsewhere: { visits: 4, period: 'month' } });

    const patched = await send(owner, 'PATCH', `/v1/admin/billing/products/${productId}`, {
      access: { ...plan(undefined).access, network: { mode: 'all', branchIds: [], visitsElsewhere: null } },
    });
    expect(patched.status).toBe(200);
    const audit = db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.entityId, productId), eq(schema.auditLog.action, 'product.updated')))
      .get();
    expect(JSON.stringify(audit?.changes)).toContain('all');

    const listed = await get(owner, '/v1/admin/billing/products');
    expect(listed.status).toBe(200);
  });

  it.each([
    [{ mode: 'listed', branchIds: [], visitsElsewhere: null }, 'at least one branch'],
    [{ mode: 'home', branchIds: [LISTED], visitsElsewhere: null }, 'Only listed-branch'],
    [{ mode: 'all', branchIds: [], visitsElsewhere: { visits: 2, period: 'month' } }, 'every branch'],
    [{ mode: 'listed', branchIds: ['br_nowhere'], visitsElsewhere: null }, 'open in this gym'],
  ])('refuses %j', async (network, message) => {
    const response = await post(owner, '/v1/admin/billing/products', plan(network), { 'idempotency-key': id('k') });
    expect(response.status).toBe(422);
    expect(JSON.stringify(await response.json())).toContain(message);
  });

  it('refuses a zero or unknown period allowance at the boundary', async () => {
    const zero = await post(owner, '/v1/admin/billing/products', plan({ mode: 'home', branchIds: [], visitsElsewhere: { visits: 0, period: 'month' } }), { 'idempotency-key': id('k') });
    expect(zero.status).toBe(422);
    const year = await post(owner, '/v1/admin/billing/products', plan({ mode: 'home', branchIds: [], visitsElsewhere: { visits: 2, period: 'year' } }), { 'idempotency-key': id('k') });
    expect(year.status).toBe(422);
  });
});
