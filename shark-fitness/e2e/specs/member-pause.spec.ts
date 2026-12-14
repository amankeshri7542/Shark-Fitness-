import { expect, test } from '../support/fixtures';
import { apiSession } from '../support/api';
import { DEMO, signInToMemberApp } from '../support/demo';
import { memberOnPlan, runLabel, samplePlan, type SampleMember } from '../support/membership-plan';

/**
 * Pause days (S04), on a phone: a member schedules a pause from their pause
 * wallet, sees the days held, then cancels it and has them back.
 *
 * Pause rules are the owner's choice and frozen at purchase, so the scene is
 * a SAMPLE plan with 20 pause days a term (at least 3 a pause) and a new
 * member who bought it, made through the owner's API. Each project and each
 * retry makes its own, so the spec is safe to run twice.
 */
test('a member schedules a pause and then cancels it @member', async ({ page, baseURL }, testInfo) => {
  const label = runLabel(testInfo);
  const owner = await apiSession(baseURL!, DEMO.owner.email);
  let member: SampleMember;
  try {
    const plan = await samplePlan(owner, label, { freeze: { maxDaysPerTerm: 20, minDaysPerFreeze: 3 } });
    member = await memberOnPlan(owner, baseURL!, plan.id, label);
  } finally {
    await owner.dispose();
  }

  await signInToMemberApp(page, member);
  await page.goto('/app/billing');
  await page.getByRole('navigation', { name: 'Change your membership' }).getByRole('link', { name: /Pause days/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Pause days' })).toBeVisible();
  await expect(page.getByText('20 days', { exact: true })).toBeVisible();

  // Schedule five days from today.
  await page.getByLabel('Days to pause').fill('5');
  await expect(page.getByText(/^No access from .+\. Back on .+\.$/)).toBeVisible();
  await page.getByRole('button', { name: 'Schedule pause' }).click();
  await expect(page.getByRole('status').filter({ hasText: /^Pause scheduled\. No access from / })).toBeVisible();
  await expect(page.getByText('Pause scheduled', { exact: true })).toBeVisible();
  await expect(page.getByText('15 days', { exact: true })).toBeVisible();
  await expect(page.getByText(/5 held for a scheduled pause/)).toBeVisible();

  // Cancel it: the days go back.
  await page.getByRole('button', { name: 'Cancel this pause' }).click();
  await expect(page.getByText('Cancel this pause? Its 5 days go back in your wallet.')).toBeVisible();
  await page.getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Pause cancelled. 5 days are back in your wallet.' })).toBeVisible();
  await expect(page.getByText('20 days', { exact: true })).toBeVisible();

  // The server agrees after a reload: nothing held, the form is offered again.
  await page.reload();
  await expect(page.getByText('20 days', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Schedule pause' })).toBeVisible();
  // The history row's state chip leads with a glyph, so match the row, not exact text.
  await expect(page.getByRole('listitem').filter({ hasText: /Cancelled/ })).toHaveCount(1);
});
