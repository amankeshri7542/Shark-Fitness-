import { expect, test } from '../support/fixtures';
import { signInToConsole } from '../support/demo';

/**
 * Regions (S03): the owner groups branches into regions. This proves the
 * screen against the real API: add, a duplicate refused, rename, delete.
 * Branch moves are left to the API and component tests, because the seeded
 * branches are shared by every spec in the run.
 */
test.describe.configure({ timeout: 120_000 });

test('an owner adds, renames and deletes a region @admin', async ({ page }, testInfo) => {
  // Its own name per project and attempt: the regions list is shared by every spec in the run.
  const name = `E2E North ${testInfo.project.name} ${testInfo.retry}`;
  const renamed = `${name} renamed`;

  await signInToConsole(page);
  await page.goto('/admin/settings?tab=regions');
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();

  await page.getByRole('textbox', { name: 'New region' }).fill(name);
  await page.getByRole('button', { name: 'Add region' }).click();
  const table = page.getByRole('table', { name: 'Regions' });
  await expect(table).toContainText(name);

  // The same name in other letters is refused, and nothing is added.
  await page.getByRole('textbox', { name: 'New region' }).fill(name.toUpperCase());
  await page.getByRole('button', { name: 'Add region' }).click();
  // The refusal shows under the field, in the server's own words.
  await expect(page.getByText('Another region already has that name.')).toBeVisible();
  await expect(table.getByRole('row').filter({ hasText: new RegExp(name, 'i') })).toHaveCount(1);

  await page.getByRole('button', { name: `Rename ${name}` }).click();
  const field = page.getByRole('textbox', { name: `Name for ${name}` });
  await field.fill(renamed);
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(table).toContainText(renamed);

  await page.getByRole('button', { name: `Delete ${renamed}` }).click();
  const dialog = page.getByRole('alertdialog', { name: `Delete ${renamed}?` });
  await dialog.getByRole('button', { name: 'Delete region' }).click();
  await expect(table).not.toContainText(renamed);
});
