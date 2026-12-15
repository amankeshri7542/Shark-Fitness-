import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { checkReportTable, COHORT_MAX_MONTHS, monthOfDay, monthSpan } from '@shark/domain';
import { insertGym } from '../db/bootstrap.js';
import { db, schema } from '../db/client.js';
import { withTenant } from '../db/tenant-scope.js';
import type { RequestContext } from '../lib/context.js';
import { AppError } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { isoDate, now } from '../lib/time.js';
import {
  analyticsScopes,
  cohortAnalytics,
  duesAnalytics,
  leadsAnalytics,
  localSlot,
  memberListAnalytics,
  membersAnalytics,
  overviewAnalytics,
  peakHoursAnalytics,
  revenueAnalytics,
  staffAnalytics,
  storeAnalytics,
  utilisationAnalytics,
  type AnalyticsInput,
} from '../services/analytics.js';
import { analyticsTable } from '../services/analytics-export.js';

/* ============================================================================
   S10 owner analytics: every figure against a gym built for the purpose.

   The gym has three branches in two time zones: Alpha (Kolkata) and Bravo
   (Dubai) in the region "Fixture North", Charlie (Kolkata) in no region. Every
   row below is placed to prove one rule, and the comment beside it says which.
   The period is March 2026. Rows sit on purpose a few minutes either side of
   a local midnight, so a report that used UTC days, or the gym's zone for the
   Dubai branch, would be off by a row and the totals would not match.
   ========================================================================= */

const at = (iso: string): number => {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(iso);
  return ms;
};

const MARCH: AnalyticsInput = { from: '2026-03-01', to: '2026-03-31' };

let T = '';
let A = '';
let B = '';
let C = '';
let NORTH = '';
let EMPTY = '';
const users = { owner: '', manager: '', trainer: '' };
const staffIds = { owner: '', manager: '', trainer: '' };
const m: Record<string, string> = {};

function ctxFor(role: RequestContext['role'], branchIds: string[], userId = users.owner, staffId: string | null = null): RequestContext {
  return {
    requestId: 'req_s10', sessionId: 'ses_s10', authMethod: 'cookie', tenantId: T, userId, memberId: null, staffId, role, name: 'Fixture',
    branchIds, activeBranchId: null, permissions: [], impersonatorId: null, ip: '127.0.0.1', userAgent: 'vitest',
  } as unknown as RequestContext;
}

const owner = () => ctxFor('owner', [A, B, C], users.owner, staffIds.owner);
const manager = () => ctxFor('branch_manager', [A], users.manager, staffIds.manager);
const accountant = () => ctxFor('accountant', [A, B, C]);
const regional = () => ctxFor('regional_manager', [A, B]);

/** Run a report as a request would: inside the gym's tenant scope. */
const run = <R>(fn: () => R): R => withTenant(T, fn);

function codeOf(fn: () => unknown): string | null {
  try {
    run(fn);
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return null;
}

function build(): void {
  const gym = insertGym({
    slug: `s10-fixture-${Date.now().toString(36)}`,
    legalName: 'Fixture Analytics Pvt Ltd (SAMPLE)',
    displayName: 'Fixture Analytics (SAMPLE)',
    timezone: 'Asia/Kolkata',
    owner: { name: 'Fixture Owner', email: `s10-owner-${Date.now().toString(36)}@example.test`, passwordHash: null },
    branch: { name: 'Fixture Alpha', slug: 'alpha', addressLine: 'SAMPLE', city: 'Bengaluru', capacity: 100, opensMinutes: 300, closesMinutes: 1380 },
    licences: [{ module: 'reports', status: 'active', trialEndsAt: null, expiresAt: null }],
    limits: {},
    audit: { actorId: null, actorName: 'S10 test', actorRole: 'platform_admin', reason: 'S10 analytics fixture' },
  });
  T = gym.tenantId;
  A = gym.branchId;
  users.owner = gym.ownerId;
  const created = at('2026-01-01T00:00:00Z');
  const base = { tenantId: T, createdAt: created, updatedAt: created };

  NORTH = id('reg');
  EMPTY = id('reg');
  db.insert(schema.regions).values([{ id: NORTH, name: 'Fixture North', ...base }, { id: EMPTY, name: 'Fixture Empty', ...base }]).run();
  db.update(schema.branches).set({ regionId: NORTH }).where(eq(schema.branches.id, A)).run();
  B = id('br');
  C = id('br');
  const branch = { addressLine: 'SAMPLE', city: 'SAMPLE', capacity: 50, opensMinutes: 300, closesMinutes: 1380, amenities: [], holidays: [], ...base };
  db.insert(schema.branches).values([
    { id: B, name: 'Fixture Bravo', slug: 'bravo', timezone: 'Asia/Dubai', regionId: NORTH, ...branch },
    { id: C, name: 'Fixture Charlie', slug: 'charlie', timezone: 'Asia/Kolkata', regionId: null, ...branch },
  ]).run();

  staffIds.owner = db.select({ id: schema.staff.id }).from(schema.staff).where(eq(schema.staff.userId, users.owner)).get()!.id;
  const person = (key: 'manager' | 'trainer', name: string, role: 'branch_manager' | 'trainer', branchIds: string[]) => {
    users[key] = id('usr');
    staffIds[key] = id('stf');
    db.insert(schema.users).values({ id: users[key], name, initials: 'FX', role, preferences: {}, ...base }).run();
    db.insert(schema.staff).values({ id: staffIds[key], userId: users[key], branchIds, specialties: [], certifications: [], commissionRules: [], joinedOn: '2026-01-01', ...base }).run();
  };
  person('manager', 'Fixture Manager', 'branch_manager', [A]);
  person('trainer', 'Fixture Trainer', 'trainer', [A, B]);

  /* — Members and terms ——————————————————————————————————————————— */
  const member = (key: string, home: string, joinedOn: string) => {
    m[key] = id('mem');
    db.insert(schema.members).values({ id: m[key], homeBranchId: home, memberNo: `S10-${key}`, firstName: 'Fixture', lastName: key, initials: 'FX', tags: [], joinedOn, ...base }).run();
  };
  member('M1', A, '2026-03-01');
  member('M2', A, '2026-02-10');
  member('M3', B, '2025-12-01');
  member('M4', B, '2026-03-05');
  member('M5', C, '2026-02-01');
  member('M6', A, '2026-03-20');

  const term = (key: string, memberKey: string, values: { state: string; startedOn: string; endsOn: string | null; createdAt: number; previous?: string; cancelEffectiveOn?: string }) => {
    m[key] = id('msh');
    db.insert(schema.memberships).values({
      id: m[key], tenantId: T, memberId: m[memberKey]!, productId: 'prd_s10', productName: 'Fixture Monthly', productSnapshot: {} as never,
      state: values.state as never, startedOn: values.startedOn, endsOn: values.endsOn, priceMinor: 100000, currency: 'INR',
      previousMembershipId: values.previous ? m[values.previous]! : null, cancelEffectiveOn: values.cancelEffectiveOn ?? null,
      createdAt: values.createdAt, updatedAt: values.createdAt,
    }).run();
  };
  const event = (termKey: string, fromState: string, toState: string, effectiveAt: number, actorId: string | null = null) =>
    db.insert(schema.membershipEvents).values({ id: id('mev'), tenantId: T, membershipId: m[termKey]!, fromState, toState, reason: 'fixture', actorId, actorName: 'Fixture', source: 'staff', effectiveAt }).run();

  // M1: first term sold five minutes into 1 March in Kolkata (still 28 Feb in UTC): new.
  term('T1a', 'M1', { state: 'expired', startedOn: '2026-03-01', endsOn: '2026-03-31', createdAt: at('2026-03-01T00:05:00+05:30') });
  event('T1a', 'pending_payment', 'active', at('2026-03-01T00:06:00+05:30'), users.manager);
  event('T1a', 'active', 'expired', at('2026-04-01T00:01:00+05:30')); // April: not a March churn
  // M1 renews on the last evening of March: renewed.
  term('T1b', 'M1', { state: 'active', startedOn: '2026-04-01', endsOn: '2026-04-30', createdAt: at('2026-03-31T20:00:00+05:30'), previous: 'T1a' });
  event('T1b', 'draft', 'active', at('2026-03-31T20:01:00+05:30'), users.manager);
  // M2: a February term that ran out on 9 March and was never followed: churned.
  term('T2', 'M2', { state: 'expired', startedOn: '2026-02-10', endsOn: '2026-03-09', createdAt: at('2026-02-10T10:00:00+05:30') });
  event('T2', 'active', 'expired', at('2026-03-10T00:30:00+05:30'));
  // M3 (Dubai): lapsed in January, came back at 23:30 on 31 March in Dubai,
  // which is already 1 April in Kolkata: won back, and in March.
  term('T3a', 'M3', { state: 'expired', startedOn: '2025-12-01', endsOn: '2026-01-31', createdAt: at('2025-12-01T10:00:00+04:00') });
  event('T3a', 'active', 'expired', at('2026-02-01T00:10:00+04:00'));
  term('T3b', 'M3', { state: 'active', startedOn: '2026-04-01', endsOn: '2026-04-30', createdAt: at('2026-03-31T23:30:00+04:00') });
  event('T3b', 'pending_payment', 'active', at('2026-03-31T23:31:00+04:00'), users.trainer);
  // M4: a sale still waiting for payment is not a sale.
  term('T4', 'M4', { state: 'pending_payment', startedOn: '2026-03-05', endsOn: '2026-04-04', createdAt: at('2026-03-05T10:00:00+04:00') });
  // M5: cancelled from 16 March, but bought again on 20 March: won back, not churned.
  term('T5', 'M5', { state: 'cancelled', startedOn: '2026-02-01', endsOn: '2026-04-30', cancelEffectiveOn: '2026-03-16', createdAt: at('2026-02-01T09:00:00+05:30') });
  event('T5', 'active', 'cancelled', at('2026-03-15T12:00:00+05:30'));
  term('T5b', 'M5', { state: 'active', startedOn: '2026-03-20', endsOn: '2026-06-19', createdAt: at('2026-03-20T09:00:00+05:30') });
  // M6: a draft is not a sale.
  term('T6', 'M6', { state: 'draft', startedOn: '2026-03-20', endsOn: '2026-04-19', createdAt: at('2026-03-20T09:00:00+05:30') });

  /* — Invoices, tax, payments ———————————————————————————————————— */
  const invoice = (key: string, branchId: string, memberKey: string, values: { createdAt: number; total: number; tax: number; paid: number; dueOn: string; currency?: string; voided?: boolean; lines?: Array<{ total: number; tax: number }> }) => {
    m[key] = id('inv');
    db.insert(schema.invoices).values({
      id: m[key], tenantId: T, branchId, memberId: m[memberKey]!, number: `S10-${key}`, issuedOn: isoDate(values.createdAt, 'Asia/Kolkata'), dueOn: values.dueOn,
      currency: values.currency ?? 'INR', subtotalMinor: values.total - values.tax, taxMinor: values.tax, totalMinor: values.total, paidMinor: values.paid,
      voided: values.voided ?? false, createdAt: values.createdAt, updatedAt: values.createdAt,
    }).run();
    for (const line of values.lines ?? [{ total: values.total, tax: values.tax }]) {
      db.insert(schema.invoiceLines).values({ id: id('inl'), tenantId: T, invoiceId: m[key]!, description: 'Fixture', unitMinor: line.total - line.tax, taxRateBp: 1800, taxMinor: line.tax, totalMinor: line.total }).run();
    }
  };
  // Ten minutes into 1 March in Kolkata. Odd tax: CGST 450, SGST 451.
  invoice('A1', A, 'M1', { createdAt: at('2026-03-01T00:10:00+05:30'), total: 5907, tax: 901, paid: 5907, dueOn: '2026-03-01' });
  // Ten minutes before 1 March in Kolkata: February.
  invoice('A2', A, 'M1', { createdAt: at('2026-02-28T23:50:00+05:30'), total: 10000, tax: 1525, paid: 10000, dueOn: '2026-02-28' });
  // Dubai, 23:30 on 31 March: March there, April in Kolkata. Two odd lines
  // split one by one (90 + 91 each), not as one sum of 362 (181 + 181).
  invoice('B1', B, 'M3', { createdAt: at('2026-03-31T23:30:00+04:00'), total: 2362, tax: 362, paid: 0, dueOn: '2026-03-31', lines: [{ total: 1181, tax: 181 }, { total: 1181, tax: 181 }] });
  // Inter-state supply: all IGST.
  invoice('C1', C, 'M5', { createdAt: at('2026-03-15T12:00:00+05:30'), total: 11800, tax: 1800, paid: 5000, dueOn: '2099-01-01' });
  db.insert(schema.invoiceTaxDocuments).values({ invoiceId: m.C1!, tenantId: T, kind: 'tax_invoice', document: { interState: true }, createdAt: at('2026-03-15T12:00:00+05:30') }).run();
  // Voided, and another currency: neither is billed.
  invoice('A3', A, 'M1', { createdAt: at('2026-03-12T12:00:00+05:30'), total: 999, tax: 0, paid: 0, dueOn: '2026-03-12', voided: true });
  invoice('A4', A, 'M1', { createdAt: at('2026-03-12T12:00:00+05:30'), total: 4000, tax: 0, paid: 4000, dueOn: '2026-03-12', currency: 'USD' });

  const payment = (key: string, branchId: string | null, invoiceKey: string, values: { amount: number; method: string; state?: string; createdAt: number; by: string }) => {
    m[key] = id('pay');
    db.insert(schema.payments).values({
      id: m[key], tenantId: T, branchId, invoiceId: m[invoiceKey]!, memberId: m.M1!, method: values.method as never, state: (values.state ?? 'succeeded') as never,
      amountMinor: values.amount, currency: 'INR', idempotencyKey: id('idem'), recordedById: values.by, createdAt: values.createdAt,
    }).run();
  };
  payment('P1', A, 'A1', { amount: 5907, method: 'upi', createdAt: at('2026-03-01T10:00:00+05:30'), by: users.manager });
  // No branch of its own: it counts at its invoice's branch, Charlie.
  payment('P2', null, 'C1', { amount: 5000, method: 'cash', createdAt: at('2026-03-20T10:00:00+05:30'), by: users.owner });
  payment('P3', A, 'A1', { amount: 777, method: 'card', state: 'failed', createdAt: at('2026-03-02T10:00:00+05:30'), by: users.manager });
  db.insert(schema.refunds).values({ id: id('rfd'), tenantId: T, paymentId: m.P1!, amountMinor: 1000, reason: 'fixture', state: 'succeeded', actorName: 'Fixture', createdAt: at('2026-03-10T10:00:00+05:30') }).run();
  db.insert(schema.creditNotes).values({
    id: id('crn'), tenantId: T, branchId: A, memberId: m.M1!, invoiceId: m.A1!, number: 'S10-CN1', kind: 'refund', issuedOn: '2026-03-10', currency: 'INR',
    taxableMinor: 847, taxRateBp: 1800, taxMinor: 153, totalMinor: 1000, reason: 'fixture', document: {} as never, createdAt: at('2026-03-10T10:00:00+05:30'),
  }).run();

  /* — Visits ————————————————————————————————————————————————————— */
  const visit = (branchId: string, memberKey: string | null, enteredAt: number, decision = 'granted', overrideById: string | null = null) =>
    db.insert(schema.checkIns).values({ id: id('chk'), tenantId: T, branchId, memberId: memberKey ? m[memberKey]! : null, method: 'desk', decision: decision as never, enteredAt, overrideById }).run();
  visit(A, 'M1', at('2026-03-02T06:59:59+05:30')); // Monday 06h
  visit(A, 'M1', at('2026-03-02T07:00:00+05:30')); // Monday 07h
  visit(A, null, at('2026-03-02T07:10:00+05:30')); // a guest: a visit, not a member
  visit(A, 'M2', at('2026-03-03T08:00:00+05:30'), 'denied');
  visit(A, 'M2', at('2026-03-01T00:01:00+05:30'), 'granted', staffIds.manager); // Sunday 00h, an override
  visit(B, 'M3', at('2026-03-31T23:45:00+04:00')); // Tuesday 23h in Dubai
  visit(B, 'M3', at('2026-02-28T23:50:00+04:00')); // February in Dubai (March in Kolkata)
  visit(C, 'M5', at('2026-03-16T18:30:00+05:30')); // Monday 18h

  /* — Classes ——————————————————————————————————————————————————— */
  const classType = id('cty');
  db.insert(schema.classTypes).values({ id: classType, tenantId: T, name: 'Fixture Spin', category: 'cardio', durationMin: 60, createdAt: created }).run();
  const session = (branchId: string, startsAt: number, capacity: number, state = 'scheduled') => {
    const sid = id('ses');
    db.insert(schema.classSessions).values({ id: sid, branchId, classTypeId: classType, trainerId: staffIds.trainer, startsAt, endsAt: startsAt + 3_600_000, capacity, state: state as never, ...base }).run();
    return sid;
  };
  const booking = (sessionId: string, memberKey: string, state: string) =>
    db.insert(schema.bookings).values({ id: id('bkg'), tenantId: T, sessionId, memberId: m[memberKey]!, state: state as never, bookedAt: created, idempotencyKey: id('idem') }).run();
  const s1 = session(A, at('2026-03-02T07:00:00+05:30'), 10);
  booking(s1, 'M1', 'confirmed');
  booking(s1, 'M2', 'attended');
  booking(s1, 'M6', 'no_show');
  booking(s1, 'M5', 'cancelled');
  booking(s1, 'M4', 'late_cancelled');
  const s2 = session(B, at('2026-03-10T18:00:00+04:00'), 5);
  booking(s2, 'M3', 'attended');
  const s3 = session(A, at('2026-03-04T07:00:00+05:30'), 20, 'cancelled');
  booking(s3, 'M1', 'cancelled');

  /* — Personal training ————————————————————————————————————————————— */
  const window = (weekday: number, startMinute: number, endMinute: number, slotMinutes: number, createdAt: number, state = 'active', updatedAt = createdAt) =>
    db.insert(schema.trainerAvailability).values({ id: id('tav'), tenantId: T, branchId: A, trainerId: staffIds.trainer, weekday, startMinute, endMinute, slotMinutes, state: state as never, createdById: users.owner, createdAt, updatedAt }).run();
  window(0, 360, 480, 60, created); // Mondays 06-08: 2 slots x 5 Mondays
  window(2, 1080, 1140, 60, at('2026-03-20T10:00:00+05:30')); // Wednesdays from 20 March: only the 25th
  window(4, 360, 420, 60, created, 'removed', at('2026-03-10T00:00:00+05:30')); // Fridays until 10 March: only the 6th
  const exception = (onDate: string, kind: 'off' | 'extra', startMinute: number | null, endMinute: number | null, slotMinutes: number | null) =>
    db.insert(schema.trainerAvailabilityExceptions).values({ id: id('tax'), tenantId: T, branchId: A, trainerId: staffIds.trainer, onDate, kind, startMinute, endMinute, slotMinutes, state: 'active', createdById: users.owner, createdAt: created, updatedAt: created }).run();
  exception('2026-03-09', 'off', null, null, null); // a Monday off: -2
  exception('2026-03-11', 'extra', 600, 660, 30); // +2
  const appointment = (memberKey: string, startsAt: number, state: string, source = 'booking') =>
    db.insert(schema.appointments).values({ id: id('apt'), tenantId: T, branchId: A, memberId: m[memberKey]!, trainerId: staffIds.trainer, kind: 'pt', startsAt, endsAt: startsAt + 3_600_000, state: state as never, source: source as never, createdAt: created }).run();
  appointment('M1', at('2026-03-02T06:00:00+05:30'), 'attended');
  appointment('M2', at('2026-03-16T06:00:00+05:30'), 'no_show');
  appointment('M1', at('2026-03-23T06:00:00+05:30'), 'cancelled');
  appointment('M1', at('2026-03-23T07:00:00+05:30'), 'attended', 'log'); // logged, not booked: a session, not a booked slot

  /* — Leads ——————————————————————————————————————————————————————— */
  const lead = (branchId: string, source: string, stage: string, createdAt: number, moves: Array<[string, number, string | null]>) => {
    const leadId = id('led');
    db.insert(schema.leads).values({ id: leadId, tenantId: T, branchId, name: 'Fixture Lead', source, stage: stage as never, tags: [], createdAt, updatedAt: createdAt }).run();
    for (const [toStage, when, actorId] of moves) {
      db.insert(schema.leadActivities).values({ id: id('lac'), tenantId: T, leadId, kind: 'stage', body: 'fixture', actorId, actorName: 'Fixture', toStage, at: when }).run();
    }
  };
  lead(A, 'walk_in', 'won', at('2026-03-01T00:30:00+05:30'), [['contacted', at('2026-03-02T10:00:00+05:30'), users.manager], ['won', at('2026-03-10T10:00:00+05:30'), users.manager]]);
  lead(A, 'website', 'trial_booked', at('2026-03-05T10:00:00+05:30'), [['trial_booked', at('2026-03-06T10:00:00+05:30'), users.manager]]);
  lead(B, 'website', 'lost', at('2026-03-31T23:00:00+04:00'), [['contacted', at('2026-03-31T23:10:00+04:00'), null], ['lost', at('2026-03-31T23:20:00+04:00'), null]]);
  lead(B, 'website', 'new', at('2026-02-28T23:30:00+04:00'), []); // February in Dubai
  lead(C, 'walk_in', 'new', at('2026-03-10T10:00:00+05:30'), []);

  /* — Store ——————————————————————————————————————————————————————— */
  const order = (branchId: string, kind: 'sale' | 'return', total: number, tax: number, createdAt: number, staffId: string, line: { productId: string; name: string; quantity: number; unitCost: number }, state = 'paid') => {
    const orderId = id('pos');
    db.insert(schema.posOrders).values({ id: orderId, tenantId: T, branchId, reference: orderId, subtotalMinor: total - tax, taxMinor: tax, totalMinor: total, state: state as never, kind, staffId, staffName: 'Fixture', createdAt }).run();
    db.insert(schema.posOrderLines).values({ id: id('pol'), tenantId: T, orderId, productId: line.productId, name: line.name, quantity: line.quantity, unitMinor: Math.abs(total / line.quantity), taxMinor: tax, unitCostMinor: line.unitCost, totalMinor: total }).run();
  };
  const shaker = { productId: 'prd_s10_shaker', name: 'Fixture Shaker', unitCost: 300 };
  const bar = { productId: 'prd_s10_bar', name: 'Fixture Bar', unitCost: 250 };
  order(A, 'sale', 1180, 180, at('2026-03-05T10:00:00+05:30'), staffIds.manager, { ...shaker, quantity: 2 });
  order(A, 'return', -590, -90, at('2026-03-06T10:00:00+05:30'), staffIds.manager, { ...shaker, quantity: -1 });
  order(A, 'sale', 5000, 0, at('2026-03-07T10:00:00+05:30'), staffIds.manager, { ...shaker, quantity: 1 }, 'voided');
  order(C, 'sale', 2360, 360, at('2026-03-20T10:00:00+05:30'), staffIds.owner, { ...bar, quantity: 4 });
}

beforeAll(() => {
  build();
});

describe('S10 analytics: scope and partial-reach totals', () => {
  it('lists the regions and branches the caller can see, and marks a region the caller only partly sees', () => {
    const all = run(() => analyticsScopes(owner()));
    expect(all.regions).toEqual([{ id: NORTH, name: 'Fixture North', branchIds: [A, B], partial: false }]);
    expect(all.branches.map((b) => [b.name, b.regionId, b.timeZone])).toEqual([
      ['Fixture Alpha', NORTH, 'Asia/Kolkata'],
      ['Fixture Bravo', NORTH, 'Asia/Dubai'],
      ['Fixture Charlie', null, 'Asia/Kolkata'],
    ]);
    const mine = run(() => analyticsScopes(manager()));
    expect(mine.regions).toEqual([{ id: NORTH, name: 'Fixture North', branchIds: [A], partial: true }]);
    expect(mine.branches.map((b) => b.id)).toEqual([A]);
  });

  it('rolls the gym up by region, with branches in no region as their own group', () => {
    const r = run(() => overviewAnalytics(owner(), MARCH));
    expect(r.meta.scope).toMatchObject({ level: 'tenant', partial: false, branchIds: [A, B, C] });
    expect(r.meta.timeZones.sort()).toEqual(['Asia/Dubai', 'Asia/Kolkata']);
    expect(r.children.map((c) => [c.level, c.regionId, c.name, c.partial])).toEqual([
      ['region', NORTH, 'Fixture North', false],
      ['region', 'none', 'No region', false],
    ]);
  });

  it('drills gym to region to branch, with a breadcrumb back up', () => {
    const region = run(() => overviewAnalytics(owner(), { ...MARCH, regionId: NORTH }));
    expect(region.meta.scope).toMatchObject({ level: 'region', regionId: NORTH, name: 'Fixture North', branchIds: [A, B] });
    expect(region.children.map((c) => [c.level, c.branchId])).toEqual([['branch', A], ['branch', B]]);
    const branch = run(() => overviewAnalytics(owner(), { ...MARCH, branchId: B }));
    expect(branch.meta.scope.breadcrumb.map((c) => [c.level, c.name])).toEqual([
      ['tenant', 'Fixture Analytics (SAMPLE)'],
      ['region', 'Fixture North'],
      ['branch', 'Fixture Bravo'],
    ]);
    expect(branch.children).toEqual([]);
  });

  it('gives a branch manager their own branch under a region total marked partial, never the other branch', () => {
    const gym = run(() => overviewAnalytics(manager(), MARCH));
    expect(gym.meta.scope).toMatchObject({ partial: true, branchIds: [A] });
    // The region holds Bravo too; its total is Alpha's alone and says so. No-region (Charlie) is not listed.
    expect(gym.children.map((c) => [c.name, c.partial])).toEqual([['Fixture North', true]]);
    const region = run(() => overviewAnalytics(manager(), { ...MARCH, regionId: NORTH }));
    expect(region.meta.scope.branchIds).toEqual([A]);
    expect(region.children.map((c) => c.branchId)).toEqual([A]);
    // Alpha's own figures, no more: Bravo's March visit and won-back member are absent.
    expect(region.figures.visits).toBe(4);
    expect(region.figures.wonBack).toBe(0);
    expect(JSON.stringify(region)).not.toContain('Fixture Bravo');
    expect(JSON.stringify(region)).not.toContain(B);
  });

  it('refuses a branch or a region outside the caller\'s reach, and does not find another gym\'s', () => {
    expect(codeOf(() => overviewAnalytics(manager(), { ...MARCH, branchId: B }))).toBe('FORBIDDEN');
    expect(codeOf(() => overviewAnalytics(manager(), { ...MARCH, regionId: 'none' }))).toBe('FORBIDDEN');
    expect(codeOf(() => overviewAnalytics(owner(), { ...MARCH, regionId: 'reg_blr' }))).toBe('NOT_FOUND');
    expect(codeOf(() => overviewAnalytics(owner(), { ...MARCH, branchId: 'br_kor' }))).toBe('NOT_FOUND');
    expect(codeOf(() => overviewAnalytics(owner(), { ...MARCH, regionId: NORTH, branchId: C }))).toBe('VALIDATION_FAILED');
    // An empty region is empty, not forbidden.
    const empty = run(() => overviewAnalytics(owner(), { ...MARCH, regionId: EMPTY }));
    expect(empty.meta.scope.branchIds).toEqual([]);
    expect(empty.figures.visits).toBe(0);
  });

  it('refuses a period over 400 days, a date that is not a date, and an end before a start', () => {
    expect(codeOf(() => overviewAnalytics(owner(), { from: '2025-01-01', to: '2026-03-31' }))).toBe('VALIDATION_FAILED');
    expect(codeOf(() => overviewAnalytics(owner(), { from: '2026-02-30', to: '2026-03-31' }))).toBe('VALIDATION_FAILED');
    expect(codeOf(() => overviewAnalytics(owner(), { from: '2026-03-31', to: '2026-03-01' }))).toBe('VALIDATION_FAILED');
  });
});

describe('S10 analytics: revenue with the GST split', () => {
  it('bills, taxes and collects to the paisa, each branch on its own days', () => {
    const r = run(() => revenueAnalytics(owner(), MARCH));
    expect(r.billed).toEqual({ invoices: 3, taxableMinor: 17006, cgstMinor: 630, sgstMinor: 633, igstMinor: 1800, taxMinor: 3063, totalMinor: 20069, discountMinor: 0 });
    expect(r.billed.cgstMinor + r.billed.sgstMinor + r.billed.igstMinor).toBe(r.billed.taxMinor);
    expect(r.collected).toEqual({ payments: 2, grossMinor: 10907, refundedMinor: 1000, netMinor: 9907 });
    expect(r.creditNotes).toEqual({ count: 1, taxableMinor: 847, taxMinor: 153, totalMinor: 1000 });
    expect(r.unpaidOfBilledMinor).toBe(2362 + 6800);
    expect(r.meta.otherCurrencyInvoices).toBe(1);
    expect(r.byMonth).toEqual([{ month: '2026-03', billedMinor: 20069, taxMinor: 3063, collectedMinor: 9907 }]);
    expect(r.byMethod).toEqual([{ method: 'upi', payments: 1, amountMinor: 5907 }, { method: 'cash', payments: 1, amountMinor: 5000 }]);
    const [north, none] = r.byChild;
    expect(north!.billed).toMatchObject({ invoices: 2, totalMinor: 8269, cgstMinor: 630, sgstMinor: 633, igstMinor: 0 });
    expect(north!.collected).toEqual({ payments: 1, grossMinor: 5907, refundedMinor: 1000, netMinor: 4907 });
    expect(none!.billed).toMatchObject({ invoices: 1, totalMinor: 11800, igstMinor: 1800 });
    expect(none!.collected.netMinor).toBe(5000);
  });

  it('puts the Dubai invoice raised at 23:30 on 31 March in March, at that branch', () => {
    const r = run(() => revenueAnalytics(owner(), { ...MARCH, branchId: B }));
    expect(r.billed).toMatchObject({ invoices: 1, totalMinor: 2362, cgstMinor: 180, sgstMinor: 182 });
    const april = run(() => revenueAnalytics(owner(), { from: '2026-04-01', to: '2026-04-30', branchId: B }));
    expect(april.billed.invoices).toBe(0);
  });

  it('is refused without report.financial, and the overview withholds money as null, never 0', () => {
    expect(codeOf(() => revenueAnalytics(manager(), MARCH))).toBe('FORBIDDEN');
    expect(codeOf(() => duesAnalytics(manager(), MARCH))).toBe('FORBIDDEN');
    const r = run(() => overviewAnalytics(manager(), MARCH));
    expect(r.figures.billedMinor).toBeNull();
    expect(r.figures.collectedMinor).toBeNull();
    expect(r.meta.restricted).toContain('figures.billedMinor');
    expect(r.meta.canSeeFinancial).toBe(false);
  });
});

describe('S10 analytics: members, churn and cohorts', () => {
  it('counts new, renewed, won back and churned with no invented threshold', () => {
    const r = run(() => membersAnalytics(owner(), MARCH));
    expect(r.totals).toEqual({ newMembers: 1, renewals: 1, wonBack: 2, churned: 1, activeAtStart: 2, activeAtEnd: 2, churnRateBp: 5000 });
    expect(r.byMonth).toEqual([{ month: '2026-03', newMembers: 1, renewals: 1, wonBack: 2, churned: 1 }]);
    expect(r.byChild.map((c) => [c.name, c.newMembers, c.renewals, c.wonBack, c.churned, c.activeAtStart, c.churnRateBp])).toEqual([
      ['Fixture North', 1, 1, 1, 1, 1, 10000],
      ['No region', 0, 0, 1, 0, 1, 0],
    ]);
  });

  it('lists the members behind a figure, and needs member.view to', () => {
    const churned = run(() => memberListAnalytics(owner(), { ...MARCH, kind: 'churned' }));
    expect(churned.total).toBe(1);
    expect(churned.items.map((i) => [i.memberNo, i.branchName, i.on])).toEqual([['S10-M2', 'Fixture Alpha', '2026-03-10']]);
    const wonBack = run(() => memberListAnalytics(owner(), { ...MARCH, kind: 'won_back' }));
    expect(wonBack.items.map((i) => [i.memberNo, i.on])).toEqual([['S10-M3', '2026-03-31'], ['S10-M5', '2026-03-20']]);
    const mine = run(() => memberListAnalytics(manager(), { ...MARCH, kind: 'won_back' }));
    expect(mine.total).toBe(0);
  });

  it('draws a cohort curve to today, read on each month\'s last day', () => {
    const r = run(() => cohortAnalytics(owner(), MARCH));
    expect(r.cohorts).toHaveLength(1);
    const march = r.cohorts[0]!;
    expect(march.cohort).toBe('2026-03');
    expect(march.joined).toBe(3);
    expect(march.points.slice(0, 3).map((p) => [p.month, p.measuredOn, p.retained, p.retainedBp])).toEqual([
      ['2026-03', '2026-03-31', 1, 3333],
      ['2026-04', '2026-04-30', 1, 3333],
      ['2026-05', '2026-05-31', 0, 0],
    ]);
    const today = isoDate(now(), 'Asia/Kolkata');
    expect(march.points).toHaveLength(Math.min(monthSpan('2026-03', monthOfDay(today)), COHORT_MAX_MONTHS - 1) + 1);
  });
});

describe('S10 analytics: attendance and peak hours', () => {
  it('places every visit on its branch\'s own weekday and hour', () => {
    const r = run(() => peakHoursAnalytics(owner(), MARCH));
    expect(r.visits).toBe(6);
    expect(r.uniqueMembers).toBe(4);
    const cells: Array<[number, number, number]> = [];
    r.heatmap.forEach((row, d) => row.forEach((n, h) => n && cells.push([d, h, n])));
    expect(cells).toEqual([[0, 6, 1], [0, 7, 2], [0, 18, 1], [1, 23, 1], [6, 0, 1]]);
    expect(r.busiest).toEqual({ weekday: 0, hour: 7, visits: 2 });
    expect(r.byChild.map((c) => [c.name, c.visits, c.uniqueMembers])).toEqual([['Fixture North', 5, 3], ['No region', 1, 1]]);
  });

  // The offset is cached per UTC day when the day holds no change (the 50k-member
  // timing found the per-quarter-hour formats costly); a day with a change is
  // still resolved quarter hour by quarter hour.
  it.each([
    ['Europe/London', '2026-03-29T00:45:00Z', '2026-03-29', 0],
    ['Europe/London', '2026-03-29T01:00:00Z', '2026-03-29', 2],
    ['Europe/London', '2026-10-25T00:45:00Z', '2026-10-25', 1],
    ['Europe/London', '2026-10-25T01:00:00Z', '2026-10-25', 1],
    ['America/New_York', '2026-03-08T06:45:00Z', '2026-03-08', 1],
    ['America/New_York', '2026-03-08T07:00:00Z', '2026-03-08', 3],
    ['Asia/Kathmandu', '2026-03-01T18:15:00Z', '2026-03-02', 0],
    ['Australia/Lord_Howe', '2026-04-04T14:45:00Z', '2026-04-05', 1],
    ['Australia/Lord_Howe', '2026-04-04T15:00:00Z', '2026-04-05', 1],
  ] as const)('places a quarter hour in %s at %s on its local day and hour across a clock change', (zone, instant, day, hour) => {
    const bucket = Date.parse(instant) / (15 * 60_000);
    expect(localSlot(bucket, zone)).toMatchObject({ date: day, hour });
    expect(localSlot(bucket, zone).date).toBe(isoDate(Date.parse(instant), zone));
  });
});

describe('S10 analytics: class and PT utilisation', () => {
  it('measures seats booked against capacity and PT bookings against slots offered', () => {
    const r = run(() => utilisationAnalytics(owner(), MARCH));
    expect(r.classes).toEqual({ sessions: 2, capacity: 15, booked: 4, attended: 2, noShows: 1, utilisationBp: 2667, attendanceBp: 5000 });
    expect(r.byClassType.map((c) => [c.name, c.sessions])).toEqual([['Fixture Spin', 2]]);
    // Mondays 5 x 2 = 10, less the Monday off (2), plus the extra (2), the Wednesday
    // window from the 25th (1) and the Friday window until it was removed (1).
    expect(r.pt).toEqual({ offeredSlots: 12, booked: 2, attended: 1, noShows: 1, utilisationBp: 1667 });
    expect(r.byTrainer).toEqual([{ trainerId: staffIds.trainer, name: 'Fixture Trainer', offeredSlots: 12, booked: 2, attended: 1, noShows: 1, utilisationBp: 1667 }]);
    expect(r.byChild.map((c) => [c.name, c.classes.capacity, c.pt.offeredSlots])).toEqual([['Fixture North', 15, 12], ['No region', 0, 0]]);
  });
});

describe('S10 analytics: lead funnel', () => {
  it('follows March\'s leads through the funnel, by source and by region', () => {
    const r = run(() => leadsAnalytics(owner(), MARCH));
    expect(r.stages).toEqual(['new', 'contacted', 'qualified', 'trial_booked', 'trial_completed', 'won']);
    expect(r.totals).toEqual({ leads: 4, reached: [4, 3, 2, 2, 1, 1], won: 1, lost: 1, conversionBp: 2500, stepConversionBp: [null, 7500, 6667, 10000, 5000, 10000] });
    expect(r.bySource.map((s) => [s.source, s.leads, s.won, s.lost])).toEqual([['walk_in', 2, 1, 0], ['website', 2, 0, 1]]);
    expect(r.byChild.map((c) => [c.name, c.leads, c.won])).toEqual([['Fixture North', 3, 1], ['No region', 1, 0]]);
  });
});

describe('S10 analytics: staff, dues and store', () => {
  it('credits each person only with what the data records, and names what it does not', () => {
    const r = run(() => staffAnalytics(owner(), MARCH));
    expect(r.rows.map((s) => [s.name, s.sales, s.renewals, s.paymentsRecorded, s.collectedMinor, s.storeSales, s.storeSalesMinor, s.leadsWon, s.classesLed, s.ptSessionsAttended, s.checkInOverrides])).toEqual([
      ['Fixture Manager', 1, 1, 1, 5907, 1, 1180, 1, 0, 0, 1],
      ['Fixture Trainer', 1, 0, 0, 0, 0, 0, 0, 2, 2, 0],
      ['Fixture Owner', 0, 0, 1, 5000, 1, 2360, 0, 0, 0, 0],
    ]);
    expect(r.notRecorded.length).toBeGreaterThan(0);
    const byLeads = run(() => staffAnalytics(owner(), { ...MARCH, sort: 'classes' }));
    expect(byLeads.rows[0]!.name).toBe('Fixture Trainer');
    const asManager = run(() => staffAnalytics(manager(), MARCH));
    expect(asManager.rows.every((s) => s.collectedMinor === null && s.storeSalesMinor === null)).toBe(true);
    expect(codeOf(() => staffAnalytics(accountant(), MARCH))).toBe('FORBIDDEN');
  });

  it('ages unpaid balances as of today, by region', () => {
    const r = run(() => duesAnalytics(owner(), MARCH));
    expect(r.total.buckets.d90_plus).toEqual({ count: 1, amountMinor: 2362 });
    expect(r.total.buckets.current).toEqual({ count: 1, amountMinor: 6800 });
    expect(r.total.total).toEqual({ count: 2, amountMinor: 9162 });
    expect(r.byChild.map((c) => [c.name, c.total.amountMinor])).toEqual([['Fixture North', 2362], ['No region', 6800]]);
    expect(run(() => duesAnalytics(accountant(), MARCH)).total.total.amountMinor).toBe(9162);
  });

  it('nets store returns, and works out margin on sales before GST', () => {
    const r = run(() => storeAnalytics(owner(), MARCH));
    expect(r.totals).toEqual({ orders: 2, units: 5, returns: 1, grossMinor: 3540, returnedMinor: 590, netMinor: 2950, taxMinor: 450, costMinor: 1300, marginBp: 4800 });
    expect(r.byProduct.map((p) => [p.name, p.units, p.grossMinor, p.returnedMinor, p.costMinor])).toEqual([
      ['Fixture Bar', 4, 2360, 0, 1000],
      ['Fixture Shaker', 1, 1180, 590, 300],
    ]);
    const asManager = run(() => storeAnalytics(manager(), MARCH));
    expect(asManager.totals).toMatchObject({ orders: 1, returns: 1, units: 1, grossMinor: null, marginBp: null });
  });

  it('adds the overview up from the same figures', () => {
    const r = run(() => overviewAnalytics(owner(), MARCH));
    expect(r.figures).toEqual({
      billedMinor: 20069, collectedMinor: 9907, taxMinor: 3063, newMembers: 1, renewals: 1, wonBack: 2, churned: 1,
      visits: 6, leads: 4, leadsWon: 1, overdue90Minor: 2362, storeNetMinor: 2950,
    });
    const regionalView = run(() => overviewAnalytics(regional(), MARCH));
    expect(regionalView.meta.scope.partial).toBe(true);
    expect(regionalView.figures.billedMinor).toBe(8269);
  });
});

describe('S10 analytics: the table model behind every export', () => {
  it('turns each report into typed rows whose child rows add up to the total', () => {
    const { table } = run(() => analyticsTable(owner(), 'revenue', MARCH));
    expect(table.columns.find((c) => c.key === 'cgst_minor')!.type).toBe('money');
    expect(table.currency).toBe('INR');
    expect(table.rows).toHaveLength(3);
    expect(table.rows[0]!.billed_minor).toBe(20069);
    expect((table.rows[1]!.billed_minor as number) + (table.rows[2]!.billed_minor as number)).toBe(20069);
    for (const kind of ['overview', 'members', 'cohorts', 'peak_hours', 'class_utilisation', 'pt_utilisation', 'leads', 'staff', 'dues', 'store'] as const) {
      const built = run(() => analyticsTable(owner(), kind, MARCH)).table;
      // Every row has a cell for every column and for nothing else, and the table passes the writers' checks.
      expect(built.rows.every((row) => Object.keys(row).join() === built.columns.map((c) => c.key).join())).toBe(true);
      expect(() => checkReportTable(built)).not.toThrow();
    }
  });

  it('leaves withheld money empty in an export, not 0', () => {
    const { table } = run(() => analyticsTable(manager(), 'store', MARCH));
    expect(table.rows[0]!.gross_minor).toBeNull();
    expect(table.notes!.some((n) => n.includes('withheld'))).toBe(true);
  });
});
