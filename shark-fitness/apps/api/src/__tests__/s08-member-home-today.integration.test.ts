import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { app } from '../app.js';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { now } from '../lib/time.js';
import { createSession } from '../services/auth.js';
import { TENANT, createClassSession, createMember, type FixtureMember } from './support/fixtures.js';

/* ============================================================================
   S08 (builder A): Home leads with "today". The card order puts `today` first
   (only a membership that blocks entry goes above it), a class booked for
   today rides on that card instead of the separate booking card, and the
   payload carries what the card needs (the pass state via `membership`, the
   class, the day's training with its block and week as parts, the balance).
   Adversarial: another member's booking, another gym's booking, a cancelled
   booking, staff calling the member route, the member app licence off.

   The clock is held at 11:30 in Bengaluru so "today" never straddles midnight.
   ========================================================================= */

const HOUR = 3_600_000;
const created: { members: string[]; sessions: string[]; bookings: string[]; invoices: string[] } = { members: [], sessions: [], bookings: [], invoices: [] };
const licence = db
  .select()
  .from(schema.tenantModuleLicences)
  .where(and(eq(schema.tenantModuleLicences.tenantId, TENANT), eq(schema.tenantModuleLicences.module, 'member_app')))
  .get()!;

beforeEach(() => {
  const real = new Date();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(real.getUTCFullYear(), real.getUTCMonth(), real.getUTCDate(), 6, 0));
});

afterEach(() => vi.useRealTimers());

afterAll(() => {
  db.update(schema.tenantModuleLicences).set({ status: licence.status }).where(eq(schema.tenantModuleLicences.id, licence.id)).run();
  if (created.bookings.length) db.update(schema.bookings).set({ state: 'cancelled', cancelledAt: now() }).where(inArray(schema.bookings.id, created.bookings)).run();
  if (created.invoices.length) db.update(schema.invoices).set({ voided: true }).where(inArray(schema.invoices.id, created.invoices)).run();
  if (created.sessions.length) db.update(schema.classSessions).set({ state: 'cancelled', cancelledReason: 'S08 test fixture' }).where(inArray(schema.classSessions.id, created.sessions)).run();
  if (created.members.length) db.update(schema.members).set({ deletedAt: now() }).where(inArray(schema.members.id, created.members)).run();
});

function member(input: Parameters<typeof createMember>[0] = {}): FixtureMember {
  const fixture = createMember({ withLogin: true, ...input });
  created.members.push(fixture.memberId);
  return fixture;
}

function headersFor(fixture: FixtureMember, tenantId = TENANT): Record<string, string> {
  const { token } = createSession(fixture.userId!, tenantId, '127.0.0.1', 'vitest');
  return { cookie: `shark_session=${token}`, origin: 'http://localhost:5173' };
}

function book(fixture: FixtureMember, startsInMs: number, tenantId = TENANT): { sessionId: string; bookingId: string } {
  const sessionId = createClassSession({ capacity: 10, startsInMs, tenantId });
  created.sessions.push(sessionId);
  const bookingId = id('bkg');
  db.insert(schema.bookings)
    .values({ id: bookingId, tenantId, sessionId, memberId: fixture.memberId, state: 'confirmed', seatNo: 1, bookedAt: now(), idempotencyKey: id('idem') })
    .run();
  created.bookings.push(bookingId);
  return { sessionId, bookingId };
}

interface Home {
  order: string[];
  membership: { entitled: boolean; state: string } | null;
  membershipIssue: { severity: string } | null;
  outstanding: { totalMinor: number; invoiceCount: number };
  training: { state: string; block: string | null; week: number | null };
  nextBooking: { sessionId: string; isToday: boolean; cancelled: boolean } | null;
}

async function home(headers: Record<string, string>): Promise<{ status: number; body: Home }> {
  const response = await app.request('/v1/member/home', { headers });
  return { status: response.status, body: (await response.json()) as Home };
}

describe('S08 Home "today"', () => {
  it('leads with today, and a member with nothing booked has no booking card', async () => {
    const fixture = member();
    const { status, body } = await home(headersFor(fixture));
    expect(status).toBe(200);
    expect(body.order[0]).toBe('today');
    expect(body.order).not.toContain('next_booking');
    expect(body.membership?.entitled).toBe(true);
    expect(body.outstanding).toEqual({ totalMinor: 0, invoiceCount: 0 });
    expect(body.training.state).toBe('no_program');
    expect(body.training.block).toBeNull();
    expect(body.training.week).toBeNull();
  });

  it('a class today is on the today card, not repeated as a booking card', async () => {
    const fixture = member();
    const { sessionId } = book(fixture, 2 * HOUR);
    const { body } = await home(headersFor(fixture));
    expect(body.nextBooking).toMatchObject({ sessionId, isToday: true, cancelled: false });
    expect(body.order[0]).toBe('today');
    expect(body.order).not.toContain('next_booking');
  });

  it('a class on a later day keeps its own card after today', async () => {
    const fixture = member();
    const { sessionId } = book(fixture, 2 * 24 * HOUR);
    const { body } = await home(headersFor(fixture));
    expect(body.nextBooking).toMatchObject({ sessionId, isToday: false });
    expect(body.order[0]).toBe('today');
    expect(body.order).toContain('next_booking');
  });

  it('a membership that blocks entry goes above today; a balance goes below it', async () => {
    const lapsed = member({ state: 'expired' });
    const blocked = await home(headersFor(lapsed));
    expect(blocked.body.membershipIssue?.severity).toBe('blocking');
    expect(blocked.body.membership?.entitled).toBe(false);
    expect(blocked.body.order.slice(0, 2)).toEqual(['membership_issue', 'today']);

    const owing = member();
    const invoiceId = id('inv');
    const template = db.select().from(schema.invoices).where(eq(schema.invoices.tenantId, TENANT)).get()!;
    db.insert(schema.invoices).values({ ...template, id: invoiceId, memberId: owing.memberId, number: `S08-${invoiceId.slice(-6)}`, totalMinor: 150_000, paidMinor: 0, voided: false }).run();
    created.invoices.push(invoiceId);
    const due = await home(headersFor(owing));
    expect(due.body.outstanding).toEqual({ totalMinor: 150_000, invoiceCount: 1 });
    expect(due.body.order.slice(0, 2)).toEqual(['today', 'membership_issue']);
  });

  it('never shows another member’s booking, in this gym or another', async () => {
    const owner = member();
    book(owner, 2 * HOUR);
    const neighbour = member();
    expect((await home(headersFor(neighbour))).body.nextBooking).toBeNull();

    const reefBranch = db.select({ id: schema.branches.id }).from(schema.branches).where(eq(schema.branches.tenantId, 'ten_reef')).get()!.id;
    const reef = member({ tenantId: 'ten_reef', branchId: reefBranch });
    const reefHome = await home(headersFor(reef, 'ten_reef'));
    expect(reefHome.status).toBe(200);
    expect(reefHome.body.nextBooking).toBeNull();
    expect((await home(headersFor(owner))).body.nextBooking).not.toBeNull();
  });

  it('a cancelled booking is not today’s class', async () => {
    const fixture = member();
    const { bookingId } = book(fixture, 2 * HOUR);
    db.update(schema.bookings).set({ state: 'cancelled', cancelledAt: now() }).where(eq(schema.bookings.id, bookingId)).run();
    expect((await home(headersFor(fixture))).body.nextBooking).toBeNull();
  });

  it('is refused to staff and when the gym does not hold the member app', async () => {
    const reception = db.select().from(schema.users).where(and(eq(schema.users.tenantId, TENANT), eq(schema.users.email, 'reception@sharkfitness.in'))).get()!;
    const { token } = createSession(reception.id, TENANT, '127.0.0.1', 'vitest');
    const staff = await app.request('/v1/member/home', { headers: { cookie: `shark_session=${token}`, origin: 'http://localhost:5173' } });
    expect(staff.status).toBe(403);

    const fixture = member();
    db.update(schema.tenantModuleLicences).set({ status: 'suspended' }).where(eq(schema.tenantModuleLicences.id, licence.id)).run();
    try {
      const refused = await app.request('/v1/member/home', { headers: headersFor(fixture) });
      expect(refused.status).toBe(403);
      expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('MODULE_NOT_LICENSED');
    } finally {
      db.update(schema.tenantModuleLicences).set({ status: licence.status }).where(eq(schema.tenantModuleLicences.id, licence.id)).run();
    }
  });
});
