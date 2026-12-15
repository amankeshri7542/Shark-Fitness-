import { expect, test } from '../support/fixtures';
import { apiSession, type ApiSession } from '../support/api';
import { DEMO, signInToMemberApp } from '../support/demo';
import { memberOnPlan, runLabel, samplePlan } from '../support/membership-plan';

/**
 * Class booking on a phone (K-42, S07): a member books a class, joins the
 * waitlist of a class that is full, then cancels the booking in time.
 *
 * Nothing here depends on the seed's timetable or on the time of day: the
 * owner's API makes two one-seat classes two days ahead at a minute no seeded
 * class uses, a SAMPLE plan, and two new members on it. The second member
 * takes the seat of the second class first, so it is full when the member
 * under test arrives. Every class is cancelled again at the end.
 */

const BRANCH = 'br_kor';
// The seed's branches run on India time; the member app's day strip and class times are the branch's.
const BRANCH_ZONE = 'Asia/Kolkata';
const DAY = 24 * 60 * 60 * 1000;

/**
 * Two starts two to two and a half days ahead, on minutes that are not a
 * multiple of five, on the same branch day. The second starts after the first
 * one's 30 minutes are over: a booking that overlaps it would be refused as a
 * clash before the app ever offers the waitlist.
 */
function startTimes(): [number, number] {
  let first = Date.now() + 2 * DAY + Math.floor(Math.random() * 12 * 60) * 60_000;
  first -= first % 60_000;
  for (;;) {
    while (new Date(first).getUTCMinutes() % 5 === 0) first += 60_000;
    let second = first + 45 * 60_000;
    while (new Date(second).getUTCMinutes() % 5 === 0) second += 60_000;
    if (dayOfMonth(second) === dayOfMonth(first)) return [first, second];
    first -= 2 * 60 * 60_000;
  }
}

const clock = (ms: number): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone: BRANCH_ZONE, hour: '2-digit', minute: '2-digit', hour12: false }).format(ms);
const dayOfMonth = (ms: number): string => new Intl.DateTimeFormat('en-GB', { timeZone: BRANCH_ZONE, day: 'numeric' }).format(ms);

async function makeClass(owner: ApiSession, classTypeId: string, startsAt: number): Promise<string> {
  const created = await owner.send<{ session: { id: string } }>('POST', '/v1/admin/schedule/session', {
    branchId: BRANCH,
    classTypeId,
    startsAt: new Date(startsAt).toISOString(),
    durationMin: 30,
    capacity: 1,
    creditsRequired: 0,
    waitlistEnabled: true,
    bookingOpensAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    cancelDeadlineAt: new Date(startsAt - 2 * 60 * 60_000).toISOString(),
    notes: 'SAMPLE class made by an end-to-end spec.',
  });
  expect(created.status, 'create a one-seat class').toBe(201);
  return created.body.session.id;
}

test('a member books a class, joins a full class’s waitlist and cancels @member', async ({ page, baseURL }, testInfo) => {
  const label = runLabel(testInfo);
  const [firstAt, secondAt] = startTimes();
  const owner = await apiSession(baseURL!, DEMO.owner.email);
  const sessionIds: string[] = [];
  try {
    const resources = await owner.get<{ classTypes: Array<{ id: string }> }>(`/v1/admin/schedule/resources`);
    const classTypeId = resources.classTypes[0]!.id;
    sessionIds.push(await makeClass(owner, classTypeId, firstAt), await makeClass(owner, classTypeId, secondAt));

    const plan = await samplePlan(owner, label, {});
    const member = await memberOnPlan(owner, baseURL!, plan.id, label);
    const other = await memberOnPlan(owner, baseURL!, plan.id, `${label}-b`);

    // The other member takes the second class's only seat.
    const otherSession = await apiSession(baseURL!, other.email, other.password);
    try {
      const taken = await otherSession.send('POST', '/v1/member/schedule/book', { sessionId: sessionIds[1], idempotencyKey: `e2e-k42-${label}` });
      expect(taken.status, 'the other member books the second class').toBe(200);
    } finally {
      await otherSession.dispose();
    }

    await signInToMemberApp(page, member);
    await page.goto('/app/book');
    await page.getByRole('button', { name: new RegExp(`^\\w+ ${dayOfMonth(firstAt)}, `) }).click();

    // A class row: the panel that holds its start time.
    const row = (ms: number) => page.locator('div.border').filter({ has: page.getByText(clock(ms), { exact: true }) }).last();

    // Book the open class.
    await row(firstAt).getByRole('button', { name: 'Book' }).click();
    await expect(row(firstAt).getByRole('button', { name: 'Cancel' })).toBeVisible();

    // The second class is full: join its waitlist.
    await row(secondAt).getByRole('button', { name: 'Waitlist' }).click();
    const sheet = page.getByRole('dialog', { name: 'Join the waitlist' });
    await expect(sheet).toContainText('You would be number 1 in line.');
    await sheet.getByRole('button', { name: 'Join waitlist' }).click();
    await expect(row(secondAt).getByText('#1 waiting')).toBeVisible();

    // Cancel the booking before the deadline: the seat goes back.
    await row(firstAt).getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('status').filter({ hasText: /^Cancelled in time\./ })).toBeVisible();
    await expect(row(firstAt).getByRole('button', { name: 'Book' })).toBeVisible();

    // The server agrees after a reload.
    await page.reload();
    await page.getByRole('button', { name: new RegExp(`^\\w+ ${dayOfMonth(firstAt)}, `) }).click();
    await expect(row(firstAt).getByRole('button', { name: 'Book' })).toBeVisible();
    await expect(row(secondAt).getByText('#1 waiting')).toBeVisible();
  } finally {
    for (const id of sessionIds) {
      await owner.send('POST', `/v1/admin/schedule/session/${id}/cancel`, { reason: 'SAMPLE class from an end-to-end spec, removed after the run.' });
    }
    await owner.dispose();
  }
});
