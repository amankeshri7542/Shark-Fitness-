import { expect, test } from '../support/fixtures';
import { poolIndex } from '../support/accounts';
import { STAFF, signInToConsoleAs } from '../support/demo';

/** A coach opens an assigned member and adds a habit from a template (P07 AC5/AC9). */
test('a coach sees their member and assigns a habit template @admin', async ({ page }, testInfo) => {
  // Two of the coach's seeded members, one per project: a template can be given to a member once.
  const member = ['Aman Mehra', 'Sameer Fernandes'][poolIndex(testInfo)]!;
  await signInToConsoleAs(page, STAFF.coach, '/admin/coaching');
  await expect(page.getByRole('heading', { level: 1, name: 'Nutrition & Habits' })).toBeVisible();
  await page.getByRole('region', { name: 'Your members' }).getByRole('button', { name: new RegExp(member) }).click();
  await expect(page.getByRole('region', { name: 'Habits' })).toBeVisible();
  // The first template still on offer (a retry after a half-finished attempt finds the next one).
  const offer = page.getByRole('button', { name: /^\+ \S/ }).first();
  const label = (await offer.textContent())!.trim();
  const habit = label.replace(/^\+\s*/, '');
  await offer.click();
  await expect(page.getByRole('button', { name: label, exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Habits' }).getByText(habit)).toBeVisible();
});
