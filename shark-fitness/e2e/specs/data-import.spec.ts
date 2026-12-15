import { expect, test } from '../support/fixtures';
import { signInToConsole } from '../support/demo';
import { runLabel } from '../support/membership-plan';

/**
 * CSV import end to end (S09): the owner opens Data, chooses a members file,
 * checks the dry run, confirms it, and checking the same file again finds
 * nothing to change.
 *
 * Each project and retry imports under its own source name (runLabel), so
 * the two console projects never meet each other's records, and both rows
 * are new the first time. The owner signed in moments ago, so the commit's
 * fresh-sign-in check passes without the step-up dialog (that dialog has its
 * own spec, console-step-up.spec.ts). The members it makes are SAMPLE rows
 * in the run's temporary database.
 */
// The owner's sign-in may wait for a fresh 30-second code.
test.describe.configure({ timeout: 120_000 });

test('an owner imports members from CSV after a dry run, and the same file again changes nothing @admin', async ({ page }, testInfo) => {
  const source = `e2e-${runLabel(testInfo)}`.slice(0, 40);
  // A new member needs an email or a phone, or the dry run rejects the row; these addresses are unique to the run.
  const csv = ['externalId,firstName,lastName,email', `${source}-1,SAMPLE,Import One,${source}-1@example.test`, `${source}-2,SAMPLE,Import Two,${source}-2@example.test`].join('\n');

  await signInToConsole(page);
  await page.goto('/admin/data?tab=import');
  await expect(page.getByRole('heading', { level: 1, name: 'Import' })).toBeVisible();

  await page.getByRole('group', { name: 'What' }).getByRole('button', { name: 'Members', exact: true }).click();
  await page.getByLabel('Source name').fill(source);
  await page.getByLabel('CSV file').setInputFiles({ name: 'members.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
  await expect(page.getByText('members.csv, 2 lines')).toBeVisible();
  // Columns named like a field map themselves.
  await expect(page.getByLabel('External ID', { exact: true })).toHaveValue('externalId');
  await expect(page.getByLabel('First name', { exact: true })).toHaveValue('firstName');
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('email');

  const previews: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/v1/admin/data/imports/preview')) previews.push(request.postData() ?? '');
  });

  // The dry run: both rows are new, and nothing is written yet.
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('2 to add, 0 to update, 0 unchanged, 0 with errors and 0 skipped.')).toBeVisible();
  const rows = page.getByRole('table', { name: 'Rows in the dry run' });
  await expect(rows.getByRole('row')).toHaveCount(3);
  await expect(rows.getByText(`${source}-1`, { exact: true })).toBeVisible();

  // Confirm: the checked body, once.
  const commit = page.waitForResponse((response) => response.url().endsWith('/v1/admin/data/imports/commit'));
  await page.getByRole('button', { name: 'Import 2 rows' }).click();
  expect((await commit).status()).toBe(200);
  await expect(page.getByText('Imported: 2 added and 0 updated.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Import \d+ rows?$/ })).toHaveCount(0);
  await expect(page.getByText(`Members from ${source}`)).toBeVisible();

  // The same file again: every row is already here as it is.
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('0 to add, 0 to update, 2 unchanged, 0 with errors and 0 skipped.')).toBeVisible();
  await expect(page.getByText('Nothing in this file would change a record.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Import \d+ rows?$/ })).toHaveCount(0);
  expect(previews).toHaveLength(2);
  expect(previews[1]).toBe(previews[0]);
});
