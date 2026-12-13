import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { formatCalendarDate } from '@shark/domain';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { addDays, isoDate, localClockOnDay, now } from '../lib/time.js';
import { createMember, get, signIn, signInMember, TENANT } from './support/fixtures.js';

/**
 * [S01-ADV] `relativeTime` writes a date once an event is a week old. P09 gave
 * it a `timeZone` parameter defaulting to UTC, and every caller but one kept
 * the default, so a visit at 05:15 in Bengaluru (23:45 UTC the day before) was
 * labelled with the previous day: on the member's own pass history next to
 * the correct `date`, and on the console's member profile.
 */
describe('a week-old event is dated in the branch zone, not UTC', () => {
  const branchId = 'br_kor';
  const zone = () => db.select({ timezone: schema.branches.timezone }).from(schema.branches).where(eq(schema.branches.id, branchId)).get()!.timezone;

  /** 05:15 local, ten days ago: before 05:30 IST, so still the previous day in UTC. */
  function earlyVisit(memberId: string) {
    const tz = zone();
    const day = addDays(isoDate(now(), tz), -10);
    const enteredAt = localClockOnDay(day, '05:15', tz);
    expect(isoDate(enteredAt, 'UTC')).not.toBe(day); // the case that matters
    db.insert(schema.checkIns)
      .values({ id: id('chk'), tenantId: TENANT, branchId, memberId, method: 'manual', decision: 'granted', enteredAt, exitedAt: enteredAt + 3_600_000, visitNumber: 1 })
      .run();
    db.update(schema.members).set({ lastVisitAt: enteredAt }).where(eq(schema.members.id, memberId)).run();
    return { day, label: formatCalendarDate(day, 'short') };
  }

  it('on the member pass history, the label agrees with the date beside it', async () => {
    const member = createMember({ branchId, withLogin: true, firstName: 'Early' });
    const { day, label } = earlyVisit(member.memberId);
    const response = await get(await signInMember(member), '/v1/member/pass/history');
    expect(response.status).toBe(200);
    const item = ((await response.json()) as { items: Array<{ date: string; relativeTime: string }> }).items[0]!;
    expect(item.date).toBe(day);
    expect(item.relativeTime).toBe(label);
  });

  it('on the console member profile: last visit and the visit list', async () => {
    const member = createMember({ branchId, firstName: 'Early' });
    const { label } = earlyVisit(member.memberId);
    const response = await get(await signIn('owner@sharkfitness.in'), `/v1/admin/members/${member.memberId}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { member: { lastVisitLabel: string }; visits: Array<{ relativeTime: string }> };
    expect(body.member.lastVisitLabel).toBe(label);
    expect(body.visits[0]!.relativeTime).toBe(label);
  });
});
