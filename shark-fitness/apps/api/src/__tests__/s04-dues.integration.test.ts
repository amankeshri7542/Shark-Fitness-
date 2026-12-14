import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { AgeingBucketKey, DuesAgeingReport, DunningSchedule } from '@shark/contracts';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { addDays, isoDate, localClockOnDay, now } from '../lib/time.js';
import { openDunning, runDueDunning } from '../services/dunning.js';
import { TENANT, createMember, get, send, signIn, type Session } from './support/fixtures.js';

/* ============================================================================
   S04 dues: the ageing report and the owner's dunning schedule.

   Ageing puts every unpaid invoice in one of five buckets by days past due,
   counted from each branch's own local date: current (not yet due), 1-30,
   31-60, 61-90 and 90+. Paid and voided invoices are not dues. The report is
   scoped like every billing read.

   The dunning schedule is the owner's: [0, 3, 7, 14] until they save another,
   validated (ascending, unique, 0..60 days, at most six steps) and audited.
   A change applies to cases opened after it; a case already running keeps the
   timetable it started on.
   ========================================================================= */

const HOME = 'br_kor';
const OTHER = 'br_hsr';
const IST = 'Asia/Kolkata';
const DAY = 24 * 60 * 60_000;

let owner: Session;
let manager: Session;
let trainer: Session;
let policyBefore: Record<string, unknown> | null = null;
const createdInvoiceIds: string[] = [];

beforeAll(async () => {
  owner = await signIn('owner@sharkfitness.in');
  manager = await signIn('manager@sharkfitness.in');
  trainer = await signIn('rehan@sharkfitness.in');
  policyBefore = (db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, TENANT)).get()
    ?.policy ?? null) as Record<string, unknown> | null;
});

afterAll(() => {
  if (createdInvoiceIds.length > 0) {
    db.delete(schema.dunningAttempts).where(inArray(schema.dunningAttempts.invoiceId, createdInvoiceIds)).run();
    db.delete(schema.invoices).where(inArray(schema.invoices.id, createdInvoiceIds)).run();
  }
  // The schedule is gym-wide: put the policy back as this suite found it.
  db.update(schema.tenants).set({ policy: policyBefore as never }).where(eq(schema.tenants.id, TENANT)).run();
});

const todayIST = () => isoDate(now(), IST);

/** An invoice this suite owns, due `daysOverdue` days before today (IST). */
function invoice(input: { branchId?: string; daysOverdue: number; totalMinor: number; paidMinor?: number; voided?: boolean }): string {
  const member = createMember({ branchId: input.branchId ?? HOME, firstName: 'Dues' });
  const invoiceId = id('inv');
  const atMs = now();
  db.insert(schema.invoices)
    .values({
      id: invoiceId,
      tenantId: TENANT,
      branchId: input.branchId ?? HOME,
      memberId: member.memberId,
      number: `S04D-${invoiceId.slice(-8)}`,
      state: input.voided ? 'void' : 'open',
      issuedOn: addDays(todayIST(), -input.daysOverdue - 5),
      dueOn: addDays(todayIST(), -input.daysOverdue),
      currency: 'INR',
      subtotalMinor: input.totalMinor,
      discountMinor: 0,
      taxMinor: 0,
      totalMinor: input.totalMinor,
      paidMinor: input.paidMinor ?? 0,
      refundedMinor: 0,
      voided: input.voided ?? false,
      voidReason: input.voided ? 'S04 test' : null,
      refType: null,
      refId: null,
      createdAt: atMs,
      updatedAt: atMs,
    })
    .run();
  createdInvoiceIds.push(invoiceId);
  return invoiceId;
}

async function ageing(session: Session, query = ''): Promise<{ status: number; body: DuesAgeingReport }> {
  const response = await get(session, `/v1/admin/billing/ageing${query}`);
  return { status: response.status, body: (await response.json()) as DuesAgeingReport };
}

const rowOf = (report: DuesAgeingReport, branchId: string) => report.branches.find((row) => row.branchId === branchId)!;

describe('dues ageing', () => {
  it('buckets unpaid balances by days past due at each edge, and leaves out paid and voided invoices', async () => {
    const before = await ageing(owner);
    expect(before.status).toBe(200);

    invoice({ daysOverdue: -3, totalMinor: 10_000 }); // not yet due
    invoice({ daysOverdue: 0, totalMinor: 20_000 }); // due today: still current
    invoice({ daysOverdue: 1, totalMinor: 30_000 });
    invoice({ daysOverdue: 30, totalMinor: 40_000, paidMinor: 15_000 }); // part-paid: the balance counts
    invoice({ daysOverdue: 31, totalMinor: 50_000 });
    invoice({ daysOverdue: 60, totalMinor: 60_000 });
    invoice({ daysOverdue: 61, totalMinor: 70_000 });
    invoice({ daysOverdue: 90, totalMinor: 80_000 });
    invoice({ daysOverdue: 91, totalMinor: 90_000 });
    invoice({ daysOverdue: 400, totalMinor: 100_000 });
    invoice({ daysOverdue: 45, totalMinor: 999_000, paidMinor: 999_000 }); // paid
    invoice({ daysOverdue: 45, totalMinor: 999_000, voided: true }); // voided
    invoice({ branchId: OTHER, daysOverdue: 10, totalMinor: 5_000 });

    const after = await ageing(owner);
    const delta = (report: DuesAgeingReport, key: AgeingBucketKey) => report.total.buckets[key] ?? { count: 0, amountMinor: 0 };
    const diff = (key: AgeingBucketKey) => ({
      count: delta(after.body, key).count - delta(before.body, key).count,
      amountMinor: delta(after.body, key).amountMinor - delta(before.body, key).amountMinor,
    });
    expect(diff('current')).toEqual({ count: 2, amountMinor: 30_000 });
    expect(diff('d1_30')).toEqual({ count: 3, amountMinor: 30_000 + 25_000 + 5_000 });
    expect(diff('d31_60')).toEqual({ count: 2, amountMinor: 110_000 });
    expect(diff('d61_90')).toEqual({ count: 2, amountMinor: 150_000 });
    expect(diff('d90_plus')).toEqual({ count: 2, amountMinor: 190_000 });
    expect(after.body.total.total.count - before.body.total.total.count).toBe(11);

    // Per branch, and the branch rows add up to the total.
    const homeDiff = rowOf(after.body, HOME).total.amountMinor - rowOf(before.body, HOME).total.amountMinor;
    const otherDiff = rowOf(after.body, OTHER).total.amountMinor - rowOf(before.body, OTHER).total.amountMinor;
    expect(homeDiff).toBe(535_000);
    expect(otherDiff).toBe(5_000);
    expect(after.body.branches.reduce((sum, row) => sum + row.total.amountMinor, 0)).toBe(after.body.total.total.amountMinor);

    // The edges are stated on the report, and "today" is the branch's own date.
    expect(after.body.buckets.map((bucket) => bucket.key)).toEqual(['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus']);
    expect(rowOf(after.body, HOME).asOf).toBe(todayIST());
    expect(after.body.currency).toBe('INR');
  });

  it('shows a branch manager their branch only, and refuses a branch outside their scope', async () => {
    const mine = await ageing(manager);
    expect(mine.status).toBe(200);
    expect(mine.body.branches.map((row) => row.branchId)).toEqual([HOME]);
    expect(mine.body.total.total.amountMinor).toBe(rowOf(mine.body, HOME).total.amountMinor);

    const outside = await ageing(manager, `?branchId=${OTHER}`);
    expect(outside.status).toBeGreaterThanOrEqual(403);
    expect(outside.status).toBeLessThan(500);

    const one = await ageing(owner, `?branchId=${OTHER}`);
    expect(one.status).toBe(200);
    expect(one.body.branches.map((row) => row.branchId)).toEqual([OTHER]);
  });

  it('is closed to staff without billing.view', async () => {
    expect((await ageing(trainer)).status).toBe(403);
  });
});

/** 14:00 IST `days` from today: outside quiet hours on any date. */
const middayIST = (days: number) => localClockOnDay(addDays(todayIST(), days), '14:00', IST);

const attemptsFor = (invoiceId: string) =>
  db.select().from(schema.dunningAttempts).where(eq(schema.dunningAttempts.invoiceId, invoiceId)).orderBy(asc(schema.dunningAttempts.attempt)).all();

describe('the dunning schedule', () => {
  it('reads the shipped default until the owner saves one', async () => {
    const response = await get(owner, '/v1/admin/billing/dunning-schedule');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      offsetsDays: [0, 3, 7, 14],
      source: 'default',
      defaultOffsetsDays: [0, 3, 7, 14],
      maxSteps: 6,
      maxOffsetDays: 60,
    });
    expect((await get(manager, '/v1/admin/billing/dunning-schedule')).status).toBe(200);
  });

  it.each([
    [[3, 1]],
    [[0, 3, 3]],
    [[0, 61]],
    [[-1, 2]],
    [[0, 1, 2, 3, 4, 5, 6]],
    [[]],
    [[1.5]],
  ])('refuses %j', async (offsetsDays) => {
    const response = await send(owner, 'PUT', '/v1/admin/billing/dunning-schedule', { offsetsDays });
    expect(response.status).toBe(422);
  });

  it('is the owner\'s to change', async () => {
    const response = await send(manager, 'PUT', '/v1/admin/billing/dunning-schedule', { offsetsDays: [1, 5] });
    expect(response.status).toBe(403);
  });

  it('applies a change to new cases only, and audits it', async () => {
    // A case opened under the shipped schedule.
    const before = invoice({ daysOverdue: 5, totalMinor: 40_000 });
    openDunning({ tenantId: TENANT }, { invoiceId: before, reason: 'Card declined' });
    const openedAt = attemptsFor(before)[0]!;
    // Make it unambiguously older than the change, whatever the clock resolution.
    db.update(schema.dunningAttempts).set({ createdAt: (openedAt.createdAt ?? now()) - 60_000 }).where(eq(schema.dunningAttempts.id, openedAt.id)).run();

    const saved = await send(owner, 'PUT', '/v1/admin/billing/dunning-schedule', { offsetsDays: [1, 5] });
    expect(saved.status).toBe(200);
    const schedule = (await saved.json()) as DunningSchedule;
    expect(schedule).toMatchObject({ offsetsDays: [1, 5], source: 'tenant' });
    expect(schedule.openCases).toBeGreaterThanOrEqual(1);

    const audit = db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.entityId, TENANT), eq(schema.auditLog.action, 'tenant.dunning_schedule_updated')))
      .orderBy(desc(schema.auditLog.at))
      .get();
    expect(JSON.stringify(audit?.changes)).toContain('[1,5]');
    expect(JSON.stringify(audit?.changes)).toContain('[0,3,7,14]');

    // A case opened after the change starts a day later and escalates at step 2.
    const after = invoice({ daysOverdue: 5, totalMinor: 40_000 });
    const startedAt = now();
    openDunning({ tenantId: TENANT }, { invoiceId: after, reason: 'Card declined' });
    const first = attemptsFor(after)[0]!;
    expect(first.scheduledFor).toBeGreaterThanOrEqual(startedAt + DAY);
    expect(first.scheduledFor).toBeLessThan(startedAt + DAY + 60_000);

    const run = middayIST(2);
    runDueDunning(run);
    const afterSteps = attemptsFor(after);
    expect(afterSteps.map((step) => step.state)).toEqual(['sent', 'scheduled']);
    expect(afterSteps[1]!.scheduledFor).toBe(run + 4 * DAY); // 5 - 1

    // The older case keeps [0, 3, 7, 14]: its second step is three days on, not four.
    const beforeSteps = attemptsFor(before);
    expect(beforeSteps.map((step) => step.state)).toEqual(['sent', 'scheduled']);
    expect(beforeSteps[1]!.scheduledFor).toBe(run + 3 * DAY);

    runDueDunning(middayIST(8));
    expect(attemptsFor(after).map((step) => step.state)).toEqual(['sent', 'escalated']);
    expect(attemptsFor(before).map((step) => step.state)).toEqual(['sent', 'sent', 'scheduled']);
  });
});
