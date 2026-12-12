import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { formatCalendarDate } from '@shark/domain';
import { db, schema, sqlite } from '../db/client.js';
import { id } from '../lib/ids.js';
import { addDays, isoDate, localClockOnDay, now, relativeTime } from '../lib/time.js';
import { app } from '../app.js';
import { createMember, get, headers, signIn, signInMember, TENANT } from './support/fixtures.js';

/**
 * S01 attack on f7e2636: relativeTime() now needs a zone and callers ask
 * lib/branch-time.ts branchTimeZone(ctx.tenantId, branchId) for it.
 */

/** Every SQL statement prepared while `run` executes. */
async function statementsDuring(run: () => Promise<unknown>): Promise<string[]> {
  const seen: string[] = [];
  const original = sqlite.prepare.bind(sqlite);
  const spy = vi.spyOn(sqlite, 'prepare').mockImplementation(((source: string) => {
    seen.push(source);
    return original(source);
  }) as typeof sqlite.prepare);
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return seen;
}
const zoneLookups = (statements: string[]) => statements.filter((s) => /select "timezone" from "(branches|tenants)"/.test(s));

afterEach(() => vi.restoreAllMocks());

describe('held: a branch id from elsewhere cannot steer the zone or leak anything', () => {
  it('an owner of ten_shark naming a ten_reef branch in x-branch-id is refused before any handler (403)', async () => {
    const owner = await signIn('owner@sharkfitness.in');
    for (const path of ['/v1/admin/members', '/v1/admin/broadcasts', '/v1/admin/tasks', '/v1/admin/inbox', '/v1/me/notifications']) {
      const response = await app.request(path, { headers: headers(owner, { 'x-branch-id': 'brn_reef_main' }) });
      expect(response.status, path).toBe(403);
    }
  });

  it('a member naming another branch is refused (403); with no header they get their own branch zone', async () => {
    const member = createMember({ branchId: 'br_kor', withLogin: true, firstName: 'Zone' });
    const session = await signInMember(member);
    expect((await app.request('/v1/me/notifications', { headers: headers(session, { 'x-branch-id': 'brn_reef_main' }) })).status).toBe(403);
    expect((await get(session, '/v1/me/notifications')).status).toBe(200);
  });

  it('branchTimeZone-backed screens answer for an all-branches owner, a trainer and a reception desk (no 500)', async () => {
    const cases: Array<[string, string[]]> = [
      ['owner@sharkfitness.in', ['/v1/admin/members', '/v1/admin/broadcasts', '/v1/admin/tasks', '/v1/admin/inbox', '/v1/admin/community/reports', '/v1/admin/dashboard']],
      ['rehan@sharkfitness.in', ['/v1/admin/coaching/members', '/v1/admin/tasks', '/v1/admin/inbox', '/v1/me/notifications']],
      ['reception@sharkfitness.in', ['/v1/admin/members', '/v1/admin/tasks', '/v1/admin/inbox', '/v1/me/notifications']],
    ];
    for (const [email, paths] of cases) {
      const session = await signIn(email);
      for (const path of paths) {
        const response = await get(session, path);
        expect(response.status, `${email} ${path}`).toBeLessThan(500);
      }
    }
  });
});

describe('N+1: one zone lookup per row', () => {
  it('BREAK (perf, minor): GET /v1/admin/tasks looks the zone up once per task', async () => {
    const owner = await signIn('owner@sharkfitness.in');
    let items = 0;
    const statements = await statementsDuring(async () => {
      const response = await get(owner, '/v1/admin/tasks?view=open');
      items = ((await response.json()) as { items: unknown[] }).items.length;
    });
    // At most one lookup per distinct branch would be fine; today it is one per row with a due date.
    console.log(`tasks: ${items} rows, ${zoneLookups(statements).length} zone lookups`);
    expect(zoneLookups(statements).length).toBeLessThanOrEqual(3);
  });

  it('BREAK (perf, minor): GET /v1/admin/broadcasts looks the same console zone up once per broadcast', async () => {
    const owner = await signIn('owner@sharkfitness.in');
    const ownerUserId = db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, 'owner@sharkfitness.in')).get()!.id;
    const at = now();
    const ids = Array.from({ length: 12 }, () => id('bcs'));
    for (const [i, broadcastId] of ids.entries()) {
      db.insert(schema.broadcasts).values({
        id: broadcastId, tenantId: TENANT, name: `SAMPLE draft ${i}`, channel: 'in_app', purpose: 'operational', segment: {}, branchIds: ['br_kor'],
        title: 'SAMPLE', body: 'SAMPLE body', createdByUserId: ownerUserId, createdAt: at - i * 86_400_000, updatedAt: at,
      }).run();
    }
    let items = 0;
    const statements = await statementsDuring(async () => {
      const response = await get(owner, '/v1/admin/broadcasts');
      items = ((await response.json()) as { items: unknown[] }).items.length;
    });
    // Leave the shared test database as it was: other suites read this list.
    db.delete(schema.broadcasts).where(inArray(schema.broadcasts.id, ids)).run();
    console.log(`broadcasts: ${items} rows, ${zoneLookups(statements).length} zone lookups`);
    expect(zoneLookups(statements).length).toBeLessThanOrEqual(2);
  });
});

describe('one visit, one date', () => {
  it('BREAK (minor): the members list and the member profile date the same week-old visit differently when the branch zone is not the gym zone', async () => {
    const branchId = 'br_ind';
    const before = db.select({ timezone: schema.branches.timezone }).from(schema.branches).where(eq(schema.branches.id, branchId)).get()!.timezone;
    // A gym may run a branch in another zone; settings allow it. SAMPLE only.
    db.update(schema.branches).set({ timezone: 'America/Los_Angeles' }).where(eq(schema.branches.id, branchId)).run();
    try {
      const member = createMember({ branchId, firstName: `Zoned${id('z').slice(-4)}` });
      const tz = 'America/Los_Angeles';
      const day = addDays(isoDate(now(), tz), -10);
      const enteredAt = localClockOnDay(day, '16:00', tz); // 05:30 next day in Bengaluru
      db.insert(schema.checkIns).values({ id: id('chk'), tenantId: TENANT, branchId, memberId: member.memberId, method: 'manual', decision: 'granted', enteredAt, exitedAt: enteredAt + 3_600_000, visitNumber: 1 }).run();
      db.update(schema.members).set({ lastVisitAt: enteredAt }).where(eq(schema.members.id, member.memberId)).run();

      const owner = await signIn('owner@sharkfitness.in');
      const detail = (await (await get(owner, `/v1/admin/members/${member.memberId}`)).json()) as { member: { lastVisitLabel: string } };
      const list = (await (await get(owner, `/v1/admin/members?q=${encodeURIComponent(member.memberNo)}`)).json()) as { items: Array<{ id: string; lastVisitLabel: string }> };
      const row = list.items.find((m) => m.id === member.memberId);
      expect(detail.member.lastVisitLabel).toBe(formatCalendarDate(day, 'short'));
      expect(row?.lastVisitLabel).toBe(detail.member.lastVisitLabel);
    } finally {
      db.update(schema.branches).set({ timezone: before }).where(eq(schema.branches.id, branchId)).run();
    }
  });

  it('BREAK (minor, pre-existing rule): "yesterday" is 24–48 h elapsed, not the previous day in the branch zone the caller passed', () => {
    const tz = 'Asia/Kolkata';
    const at = localClockOnDay('2026-12-15', '00:30', tz);
    const twoDaysBack = localClockOnDay('2026-12-13', '23:30', tz); // Sunday night, seen early Tuesday
    expect(isoDate(twoDaysBack, tz)).toBe('2026-12-13');
    expect(relativeTime(twoDaysBack, at, tz)).not.toBe('yesterday');
  });

  it('held: the week-old label crosses IST midnight, month end and a leap day on the branch date', () => {
    const tz = 'Asia/Kolkata';
    for (const [day, nowDay] of [['2026-11-30', '2026-12-10'], ['2028-02-29', '2028-03-10'], ['2026-12-31', '2027-01-12']] as const) {
      const ms = localClockOnDay(day, '00:10', tz);
      expect(relativeTime(ms, localClockOnDay(nowDay, '23:50', tz), tz)).toBe(formatCalendarDate(day, 'short'));
    }
  });
});
