import { expect, test } from '../support/fixtures';
import { signInToConsole } from '../support/demo';

/**
 * Owner analytics (S10): the owner drills from the whole gym to the seeded
 * region to one of its branches, against the real API and the SAMPLE seed
 * (Bengaluru (SAMPLE) holds Koramangala Depot, Indiranagar Reef and HSR
 * Trench). The figures themselves are proven in the API's fixture tests;
 * this proves the drill-down, the URL and the breadcrumb in a browser.
 *
 * Names are matched exactly: the regions spec adds and removes regions with
 * its own names while this runs, and a branch name may begin another.
 */
test.describe.configure({ timeout: 120_000 });

test('an owner drills from the gym to a region to a branch @admin', async ({ page }) => {
  await signInToConsole(page);
  await page.goto('/admin/analytics?view=overview');
  await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible();
  await expect(page.getByRole('tablist', { name: 'Analytics' })).toBeVisible();

  const crumbs = page.getByRole('navigation', { name: 'Where you are' });
  await expect(crumbs.getByText('Whole gym', { exact: true })).toHaveAttribute('aria-current', 'page');

  // The gym's level below is its regions (and any branches in none).
  await page.getByRole('button', { name: 'Open Bengaluru (SAMPLE)', exact: true }).click();
  await expect(page).toHaveURL(/regionId=reg_blr/);
  await expect(crumbs.getByText('Bengaluru (SAMPLE)', { exact: true })).toHaveAttribute('aria-current', 'page');
  for (const branch of ['Koramangala Depot', 'Indiranagar Reef', 'HSR Trench']) {
    await expect(page.getByRole('button', { name: `Open ${branch}`, exact: true })).toBeVisible();
  }

  await page.getByRole('button', { name: 'Open Koramangala Depot', exact: true }).click();
  await expect(page).toHaveURL(/branchId=br_kor/);
  await expect(page).not.toHaveURL(/regionId=/);
  await expect(crumbs.getByText('Koramangala Depot', { exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('This is a single branch, so there is no level below it.', { exact: true })).toBeVisible();

  // Back climbs out of the drill, one level at a time.
  await page.goBack();
  await expect(page).toHaveURL(/regionId=reg_blr/);
  await crumbs.getByRole('button', { name: 'Whole gym', exact: true }).click();
  await expect(page).not.toHaveURL(/regionId=|branchId=/);
  await expect(page.getByRole('button', { name: 'Open Bengaluru (SAMPLE)', exact: true })).toBeVisible();
});
