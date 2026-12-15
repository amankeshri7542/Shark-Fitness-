import { expect, test } from '../support/fixtures';
import { clientAddress } from '../support/fixtures';
import { apiSession } from '../support/api';
import { poolIndex } from '../support/accounts';
import { DEMO, signInToConsoleAs, signInToMemberApp } from '../support/demo';
import { memberOnPlan, runLabel, samplePlan } from '../support/membership-plan';

/**
 * Personal training end to end (S07, K-66, K-67, K-68): a member books a PT
 * session with a trainer in the member app and sees it; the trainer opens
 * Today on a 360 px phone, moves to that day and sees the session; the
 * member cancels it and gets the credit back.
 *
 * Nothing depends on the seed's mutable state or on the time of day. The
 * owner's API makes a SAMPLE plan and a new member on it, sells the member
 * the seeded PT pack (paid in cash), and gives the trainer a weekly window
 * of one 30-minute session two days ahead in India time, at 22:xx on a
 * minute that is not a multiple of five (no seeded class is then; two days
 * ahead stays in the future even across midnight in India). The two phone
 * projects run side by side with different trainers (poolIndex). The
 * window and any session left booked are removed at the end.
 */

const BRANCH = 'br_kor';
const BRANCH_ZONE = 'Asia/Kolkata';
const DAY = 24 * 60 * 60 * 1000;
/** The seeded PT pack: ten credits for any trainer. */
const PT_PACK = 'prd_pt_10';
const TRAINERS = ['rehan@sharkfitness.in', 'nikhil@sharkfitness.in'] as const;
const TRAINER_NAMES = ['Rehan', 'Nikhil'] as const;

/** YYYY-MM-DD in India, `days` from now. */
const indiaDate = (days: number): string => new Intl.DateTimeFormat('en-CA', { timeZone: BRANCH_ZONE }).format(Date.now() + days * DAY);

test('a member books PT, the trainer sees it on Today at 360 px, the member cancels @member', async ({ page, browser, baseURL }, testInfo) => {
  const label = runLabel(testInfo);
  const pool = poolIndex(testInfo);
  const owner = await apiSession(baseURL!, DEMO.owner.email);
  let windowId: string | null = null;
  let memberId: string | null = null;
  try {
    const trainers = await owner.get<{ items: Array<{ trainerId: string; name: string }> }>(`/v1/admin/pt/trainers?branchId=${BRANCH}`);
    const trainer = trainers.items.find((row) => row.name.startsWith(TRAINER_NAMES[pool]))!;
    expect(trainer, `${TRAINER_NAMES[pool]} trains at ${BRANCH}`).toBeTruthy();

    // A one-session weekly window on the day two days ahead (0 = Monday).
    const date = indiaDate(2);
    const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
    let minute = 1 + Math.floor(Math.random() * 24);
    if (minute % 5 === 0) minute += 1;
    const startMinute = 22 * 60 + minute;
    const added = await owner.send<{ window: { id: string } }>('POST', '/v1/admin/pt/availability/windows', {
      trainerId: trainer.trainerId,
      branchId: BRANCH,
      weekday,
      startMinute,
      endMinute: startMinute + 30,
      slotMinutes: 30,
    });
    expect(added.status, 'add a SAMPLE weekly window').toBe(201);
    windowId = added.body.window.id;

    // The exact slot the server offers, so the spec presses that one.
    const slots = await owner.get<{ days: Array<{ date: string; slots: Array<{ startsAt: string }> }> }>(
      `/v1/admin/pt/slots?trainerId=${trainer.trainerId}&branchId=${BRANCH}&from=${date}&days=1`,
    );
    const startsAt = slots.days.find((row) => row.date === date)?.slots[0]?.startsAt;
    expect(startsAt, 'the window offers one slot').toBeTruthy();

    // A new member on a SAMPLE plan, with the seeded PT pack paid in cash.
    const plan = await samplePlan(owner, label, {});
    const member = await memberOnPlan(owner, baseURL!, plan.id, label);
    memberId = member.memberId;
    const sale = await owner.send<{ invoiceId: string; totalMinor: number; creditsAllocated: boolean }>(
      'POST',
      `/v1/admin/billing/members/${member.memberId}/credit-packs`,
      { productId: PT_PACK },
      { 'idempotency-key': `e2e-pt-pack-${label}` },
    );
    expect(sale.status, 'sell the PT pack').toBe(200);
    if (!sale.body.creditsAllocated) {
      const paid = await owner.send('POST', `/v1/admin/billing/invoices/${sale.body.invoiceId}/payments`, {
        method: 'cash',
        amountMinor: sale.body.totalMinor,
        idempotencyKey: `e2e-pt-cash-${label}`,
        note: 'SAMPLE: PT pack paid at the desk by an end-to-end spec.',
      });
      expect(paid.status, 'pay the PT pack').toBe(200);
    }

    // The member books it in the app.
    await signInToMemberApp(page, member);
    await page.goto('/app/pt');
    await expect(page.getByRole('heading', { name: 'Personal training' })).toBeVisible();
    await expect(page.getByText('10 credits to use')).toBeVisible();
    await page.getByRole('button', { name: trainer.name, exact: true }).click();
    await page.locator(`[data-date="${date}"]`).click();
    await page.locator(`[data-starts-at="${startsAt}"]`).click();
    const confirm = page.getByRole('dialog', { name: 'Book a PT session' });
    await expect(confirm).toContainText(trainer.name);
    await confirm.getByRole('button', { name: 'Book session' }).click();
    await expect(page.getByRole('status').filter({ hasText: /^Booked: / })).toBeVisible();
    const mine = page.getByRole('region', { name: 'Your sessions' });
    await expect(mine.getByText(`with ${trainer.name}`)).toBeVisible();
    await expect(page.getByText('9 credits to use')).toBeVisible();

    // The trainer, on a phone, moves Today to that day and sees the session.
    const trainerContext = await browser.newContext({
      baseURL,
      viewport: { width: 360, height: 780 },
      hasTouch: true,
      extraHTTPHeaders: { 'x-forwarded-for': clientAddress(`${label}:trainer`) },
    });
    try {
      const phone = await trainerContext.newPage();
      await signInToConsoleAs(phone, TRAINERS[pool], '/admin/trainer?tab=today');
      await phone.goto('/admin/trainer?tab=today');
      await phone.getByLabel('Day', { exact: true }).fill(date);
      const pt = phone.getByRole('region', { name: 'PT sessions' });
      await expect(pt.getByText(member.name)).toBeVisible();
      const cancel = pt.getByRole('button', { name: `Cancel the session with ${member.name}` });
      await expect(cancel).toBeVisible();
      const box = await cancel.boundingBox();
      expect(box!.height, 'a 44 px target').toBeGreaterThanOrEqual(44);
      // Nothing scrolls sideways at 360 px.
      const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    } finally {
      await trainerContext.close();
    }

    // The member cancels in time: the credit comes back.
    await mine.getByRole('button', { name: /^Cancel the session on / }).click();
    const sheet = page.getByRole('dialog', { name: 'Cancel a PT session' });
    await sheet.getByRole('button', { name: 'Cancel session' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Cancelled. The credit is back.' })).toBeVisible();
    await expect(page.getByText('10 credits to use')).toBeVisible();
    await expect(mine.getByText('No PT sessions booked.')).toBeVisible();
  } finally {
    if (memberId) {
      const left = await owner.get<{ items: Array<{ id: string }> }>(`/v1/admin/pt/bookings?memberId=${memberId}&state=booked`).catch(() => ({ items: [] }));
      for (const row of left.items) {
        await owner.send('POST', `/v1/admin/pt/bookings/${row.id}/cancel`, { reason: 'SAMPLE session from an end-to-end spec, removed after the run.' });
      }
    }
    if (windowId) await owner.send('DELETE', `/v1/admin/pt/availability/windows/${windowId}`);
    await owner.dispose();
  }
});
