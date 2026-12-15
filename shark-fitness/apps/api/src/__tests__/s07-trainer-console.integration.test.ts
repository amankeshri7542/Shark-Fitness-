import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { addDays, isoDate, now } from '../lib/time.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { createMember } from './support/fixtures.js';
import { listRoutes, paramsOf } from './helpers/routes.js';
import { call, signIn, staffIdFor, type TestSession } from './helpers/session.js';

/* ============================================================================
   S07 trainer console: Today, My clients, a client's page (diet plan,
   private notes, trainer measurements, PT log).

   Adversarial: a trainer reading another trainer's clients or notes, a member
   reading private notes through any member route, another gym, and the
   training licence switched off. Clients here are fixture members; every row
   this file makes is removed in afterAll.
   ========================================================================= */

const SHARK = 'ten_shark';
const TZ = 'Asia/Kolkata';
const SECRET = `SAMPLE-private-${Date.now().toString(36)}`;

type ErrorBody = { error: { code: string; details?: Record<string, unknown> } };
interface Detail {
  member: { id: string; trainerId: string | null };
  via: string[];
  canAssignProgram: boolean;
  canReadNotes: boolean;
  dietPlan: { version: number; kcal: number | null } | null;
  measurements: Array<{ id: string; source: string; enteredBy: string; recordedByName: string | null; weightKg: number | null }>;
  ptSessions: unknown[] | null;
}

let manager: TestSession;
let reception: TestSession;
let rehan: TestSession;
let nikhil: TestSession;
let reefOwner: TestSession;
let rehanId = '';
let nikhilId = '';
const members: string[] = [];
let client: { memberId: string; session: TestSession };
let ptOnly: { memberId: string };
let stranger: { memberId: string };
let trainingLicence: typeof schema.tenantModuleLicences.$inferSelect | undefined;

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function fixture(name: string, trainerId: string | null, withLogin = false) {
  const member = createMember({ firstName: name, withLogin });
  members.push(member.memberId);
  if (trainerId) db.update(schema.members).set({ trainerId }).where(eq(schema.members.id, member.memberId)).run();
  return member;
}

/** A PT session held with a trainer, written directly (booking has its own suite). */
function ptSession(memberId: string, trainerId: string, startsAt: number, state = 'booked') {
  db.insert(schema.appointments)
    .values({
      id: id('apt'), tenantId: SHARK, branchId: 'br_kor', memberId, trainerId, kind: 'pt', startsAt, endsAt: startsAt + 3_600_000, state,
      creditsUsed: 0, notes: null, createdAt: now(), source: 'log', updatedAt: now(),
    })
    .run();
}

beforeAll(async () => {
  resetRateLimitsForTest();
  manager = await signIn('manager@sharkfitness.in', 'shark', true);
  reception = await signIn('reception@sharkfitness.in', 'shark', true);
  rehan = await signIn('rehan@sharkfitness.in', 'shark', true);
  nikhil = await signIn('nikhil@sharkfitness.in', 'shark', true);
  reefOwner = await signIn('owner@reefathletic.in', 'reef', true);
  rehanId = staffIdFor('rehan@sharkfitness.in');
  nikhilId = staffIdFor('nikhil@sharkfitness.in');
  trainingLicence = db.select().from(schema.tenantModuleLicences).where(and(eq(schema.tenantModuleLicences.tenantId, SHARK), eq(schema.tenantModuleLicences.module, 'training'))).get();

  const assigned = fixture('SAMPLE TrClient', rehanId, true);
  resetRateLimitsForTest();
  client = { memberId: assigned.memberId, session: await signIn(assigned.email!, 'shark', true) };
  // Assigned to Rehan and training PT with Nikhil: a client of both.
  ptSession(client.memberId, nikhilId, Date.parse(`${addDays(isoDate(now(), TZ), 2)}T08:00:00+05:30`));
  // PT with Rehan only, assigned to nobody.
  ptOnly = fixture('SAMPLE TrPtOnly', null);
  ptSession(ptOnly.memberId, rehanId, Date.parse(`${addDays(isoDate(now(), TZ), 1)}T07:00:00+05:30`));
  stranger = fixture('SAMPLE TrStranger', nikhilId);
});

afterAll(() => {
  if (members.length === 0) return;
  db.delete(schema.trainerNotes).where(inArray(schema.trainerNotes.memberId, members)).run();
  db.delete(schema.dietPlans).where(inArray(schema.dietPlans.memberId, members)).run();
  db.delete(schema.measurements).where(inArray(schema.measurements.memberId, members)).run();
  db.delete(schema.appointments).where(inArray(schema.appointments.memberId, members)).run();
  const licence = db.select().from(schema.tenantModuleLicences).where(and(eq(schema.tenantModuleLicences.tenantId, SHARK), eq(schema.tenantModuleLicences.module, 'training'))).get();
  if (!licence && trainingLicence) db.insert(schema.tenantModuleLicences).values(trainingLicence).run();
});

describe('Today and My clients', () => {
  it('shows the trainer their own day, branch-local; reception has no console', async () => {
    const day = addDays(isoDate(now(), TZ), 1);
    const response = await call(rehan, 'GET', `/v1/admin/trainer/today?date=${day}`);
    expect(response.status).toBe(200);
    const body = await json<{ date: string; timeZone: string; ptSessions: Array<{ trainerId: string; memberId: string }>; classes: unknown[]; ptLicensed: boolean }>(response);
    expect(body).toMatchObject({ date: day, timeZone: TZ, ptLicensed: true });
    expect(body.ptSessions.map((row) => row.memberId)).toContain(ptOnly.memberId);
    expect(body.ptSessions.every((row) => row.trainerId === rehanId)).toBe(true);
    const theirs = await json<{ ptSessions: Array<{ memberId: string }> }>(await call(nikhil, 'GET', `/v1/admin/trainer/today?date=${day}`));
    expect(theirs.ptSessions.map((row) => row.memberId)).not.toContain(ptOnly.memberId);
    expect((await call(reception, 'GET', '/v1/admin/trainer/today')).status).toBe(403);
    expect((await call(rehan, 'GET', '/v1/admin/trainer/today?date=tomorrow')).status).toBe(422);
  });

  it('lists assigned and PT clients, and nobody else\'s', async () => {
    const mine = await json<{ items: Array<{ memberId: string; via: string[]; nextPtAt: string | null }> }>(await call(rehan, 'GET', '/v1/admin/trainer/clients'));
    const byId = new Map(mine.items.map((row) => [row.memberId, row]));
    expect(byId.get(client.memberId)?.via).toEqual(['assigned']);
    expect(byId.get(ptOnly.memberId)?.via).toEqual(['pt']);
    expect(byId.get(ptOnly.memberId)?.nextPtAt).not.toBeNull();
    expect(byId.has(stranger.memberId)).toBe(false);
    const theirs = await json<{ items: Array<{ memberId: string; via: string[] }> }>(await call(nikhil, 'GET', '/v1/admin/trainer/clients'));
    expect(theirs.items.find((row) => row.memberId === client.memberId)?.via).toEqual(['pt']);
    expect(theirs.items.some((row) => row.memberId === ptOnly.memberId)).toBe(false);
  });

  it('opens a client page for the trainer\'s own clients only', async () => {
    const detail = await json<Detail>(await call(rehan, 'GET', `/v1/admin/trainer/clients/${client.memberId}`));
    expect(detail).toMatchObject({ via: ['assigned'], canAssignProgram: true, canReadNotes: true });
    // PT-only: the page opens, but programs stay with the assigned trainer.
    const pt = await json<Detail>(await call(rehan, 'GET', `/v1/admin/trainer/clients/${ptOnly.memberId}`));
    expect(pt.canAssignProgram).toBe(false);
    expect((await call(rehan, 'GET', `/v1/admin/trainer/clients/${stranger.memberId}`)).status).toBe(404);
    expect((await call(reefOwner, 'GET', `/v1/admin/trainer/clients/${client.memberId}`)).status).toBe(404);
    // A manager sees any member in scope.
    expect((await call(manager, 'GET', `/v1/admin/trainer/clients/${stranger.memberId}`)).status).toBe(200);
  });
});

describe('diet plan: versioned, read by the member', () => {
  it('saves new versions, supersedes the old one, and the member reads the active one', async () => {
    const first = await call(rehan, 'POST', `/v1/admin/trainer/clients/${client.memberId}/diet-plans`, { kcal: 2200, proteinG: 140, meals: [{ name: 'SAMPLE breakfast', note: 'Oats' }], notes: 'SAMPLE' });
    expect(first.status, await first.clone().text()).toBe(201);
    expect((await json<{ dietPlan: { version: number } }>(first)).dietPlan.version).toBe(1);
    const second = await call(rehan, 'POST', `/v1/admin/trainer/clients/${client.memberId}/diet-plans`, { kcal: 2000 });
    expect((await json<{ dietPlan: { version: number } }>(second)).dietPlan.version).toBe(2);
    const history = await json<{ items: Array<{ version: number; state: string }> }>(await call(rehan, 'GET', `/v1/admin/trainer/clients/${client.memberId}/diet-plans`));
    expect(history.items.map((row) => [row.version, row.state])).toEqual([[2, 'active'], [1, 'superseded']]);

    const read = await call(client.session, 'GET', '/v1/member/training/diet-plan');
    expect(read.status).toBe(200);
    expect((await json<{ dietPlan: { version: number; kcal: number } }>(read)).dietPlan).toMatchObject({ version: 2, kcal: 2000 });

    expect((await call(rehan, 'POST', `/v1/admin/trainer/clients/${client.memberId}/diet-plans`, {})).status).toBe(422);
    expect((await call(rehan, 'POST', `/v1/admin/trainer/clients/${client.memberId}/diet-plans`, { kcal: 100 })).status).toBe(422);
    expect((await call(rehan, 'POST', `/v1/admin/trainer/clients/${stranger.memberId}/diet-plans`, { kcal: 2000 })).status).toBe(404);
    expect((await call(reception, 'POST', `/v1/admin/trainer/clients/${client.memberId}/diet-plans`, { kcal: 2000 })).status).toBe(403);
    expect(db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, 'diet_plan.saved'), eq(schema.auditLog.entityLabel, db.select().from(schema.members).where(eq(schema.members.id, client.memberId)).get()!.memberNo))).all()).toHaveLength(2);
  });
});

describe('private notes', () => {
  it('a trainer reads only their own notes; a manager reads all; reception none', async () => {
    const written = await call(rehan, 'POST', `/v1/admin/trainer/clients/${client.memberId}/notes`, { body: SECRET });
    expect(written.status, await written.clone().text()).toBe(201);
    const noteId = (await json<{ note: { id: string } }>(written)).note.id;
    expect((await call(nikhil, 'POST', `/v1/admin/trainer/clients/${client.memberId}/notes`, { body: 'SAMPLE nikhil note' })).status).toBe(201);

    const own = await json<{ items: Array<{ body: string; authorStaffId: string }>; scope: string }>(await call(rehan, 'GET', `/v1/admin/trainer/clients/${client.memberId}/notes`));
    expect(own.scope).toBe('own');
    expect(own.items.map((row) => row.body)).toEqual([SECRET]);
    const theirs = await json<{ items: Array<{ body: string }> }>(await call(nikhil, 'GET', `/v1/admin/trainer/clients/${client.memberId}/notes`));
    expect(theirs.items.map((row) => row.body)).toEqual(['SAMPLE nikhil note']);
    // Not a client of Nikhil's at all: not found.
    expect((await call(nikhil, 'GET', `/v1/admin/trainer/clients/${ptOnly.memberId}/notes`)).status).toBe(404);
    const all = await json<{ items: unknown[]; scope: string }>(await call(manager, 'GET', `/v1/admin/trainer/clients/${client.memberId}/notes`));
    expect(all).toMatchObject({ scope: 'all' });
    expect(all.items).toHaveLength(2);
    expect((await call(reception, 'GET', `/v1/admin/trainer/clients/${client.memberId}/notes`)).status).toBe(403);
    expect((await call(reefOwner, 'GET', `/v1/admin/trainer/clients/${client.memberId}/notes`)).status).toBe(404);

    // Audited, and the audit log never carries the text.
    const created = db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, 'trainer_note.created'), eq(schema.auditLog.entityId, noteId))).all();
    expect(created).toHaveLength(1);
    expect(JSON.stringify(created)).not.toContain(SECRET);
    expect(db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, 'trainer_notes.viewed'), eq(schema.auditLog.entityId, client.memberId))).all().length).toBeGreaterThanOrEqual(3);
  });

  it('no member route ever carries a private note', async () => {
    const lists = listRoutes().filter((route) => route.method === 'GET' && paramsOf(route.path).length === 0 && /^\/v1\/(member|me)(\/|$)/.test(route.path));
    expect(lists.some((route) => route.path === '/v1/member/pt/bookings')).toBe(true);
    for (const route of lists) {
      resetRateLimitsForTest();
      const response = await call(client.session, 'GET', route.path);
      expect(await response.text(), route.path).not.toContain(SECRET);
    }
    for (const path of ['/v1/member/training/diet-plan', '/v1/member/pt/bookings', '/v1/member/progress']) {
      expect(await (await call(client.session, 'GET', path)).text(), path).not.toContain(SECRET);
    }
  });
});

describe('trainer measurements', () => {
  it('sit beside the member\'s own, one per day from trainers, and the member cannot write as a trainer', async () => {
    const today = isoDate(now(), TZ);
    const first = await call(rehan, 'POST', `/v1/admin/trainer/clients/${client.memberId}/measurements`, { takenOn: today, weightKg: 80.5 });
    expect(first.status, await first.clone().text()).toBe(201);
    expect((await json<{ measurement: { enteredBy: string; recordedByName: string | null } }>(first)).measurement).toMatchObject({ enteredBy: 'trainer' });
    const again = await call(rehan, 'POST', `/v1/admin/trainer/clients/${client.memberId}/measurements`, { takenOn: today, weightKg: 80.2 });
    expect(again.status).toBe(200);
    expect((await json<{ replaced: boolean }>(again)).replaced).toBe(true);

    // The member logs their own reading for the same day: both stay.
    const own = await call(client.session, 'POST', '/v1/member/progress/measurements', { takenOn: today, weightKg: 81 });
    expect([200, 201]).toContain(own.status);
    expect((await call(client.session, 'POST', '/v1/member/progress/measurements', { takenOn: today, weightKg: 81, source: 'trainer' })).status).toBe(422);
    const detail = await json<Detail>(await call(rehan, 'GET', `/v1/admin/trainer/clients/${client.memberId}`));
    const day = detail.measurements.filter((row) => row.source === 'trainer' || row.enteredBy === 'member');
    expect(day.find((row) => row.enteredBy === 'trainer')).toMatchObject({ weightKg: 80.2 });
    expect(day.find((row) => row.enteredBy === 'member')).toMatchObject({ weightKg: 81 });

    expect((await call(rehan, 'POST', `/v1/admin/trainer/clients/${client.memberId}/measurements`, { takenOn: addDays(today, 2), weightKg: 80 })).status).toBe(422);
    expect((await call(rehan, 'POST', `/v1/admin/trainer/clients/${client.memberId}/measurements`, { takenOn: today })).status).toBe(422);
    expect((await call(nikhil, 'POST', `/v1/admin/trainer/clients/${stranger.memberId}/measurements`, { takenOn: today, weightKg: 70 })).status).toBe(201);
    expect((await call(rehan, 'POST', `/v1/admin/trainer/clients/${stranger.memberId}/measurements`, { takenOn: today, weightKg: 70 })).status).toBe(404);
  });
});

describe('the training licence', () => {
  it('switching training off closes the console', async () => {
    db.delete(schema.tenantModuleLicences).where(eq(schema.tenantModuleLicences.id, trainingLicence!.id)).run();
    try {
      for (const path of ['/v1/admin/trainer/today', '/v1/admin/trainer/clients', `/v1/admin/trainer/clients/${client.memberId}`]) {
        const response = await call(rehan, 'GET', path);
        expect(response.status, path).toBe(403);
        expect((await json<ErrorBody>(response)).error.code).toBe('MODULE_NOT_LICENSED');
      }
      expect((await call(client.session, 'GET', '/v1/member/training/diet-plan')).status).toBe(403);
    } finally {
      db.insert(schema.tenantModuleLicences).values(trainingLicence!).run();
    }
    expect((await call(rehan, 'GET', '/v1/admin/trainer/today')).status).toBe(200);
  });
});
