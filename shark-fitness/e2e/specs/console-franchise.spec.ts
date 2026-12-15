import { expect, test } from '../support/fixtures';
import { apiSession } from '../support/api';
import { DEMO, signInToConsole } from '../support/demo';

/**
 * Franchise (S10): the owner opens the seeded SAMPLE franchise branch (HSR
 * Trench, no royalty rule), adds a royalty rule for one month far in the
 * future, sees it scheduled with its terms in words, and withdraws it; then
 * downloads a report as Excel and opens the Royalty and Settlement tabs.
 *
 * Deterministic against shared state: the rule is a closed range in a month
 * of 2090 chosen by project and retry, so the two @admin projects never touch
 * the same dates and no rule ends another. The flat fee is a SAMPLE figure
 * for the test, not a business number, and the rule is withdrawn (kept on
 * record, never counted) before the spec ends. Assertions on the royalty
 * statement accept either "no rule set" or a table, because the other project
 * may hold its own scheduled rule on the same branch while this one reads.
 * Every role name is matched exactly: "Royalty rules" (the table) is a prefix
 * of "Royalty rules for HSR Trench" (the region), and "Royalty" of both.
 */
test.describe.configure({ timeout: 150_000 });

const BRANCH = 'HSR Trench';

test('an owner adds and withdraws a royalty rule, and downloads reports as Excel @admin', async ({ page, baseURL }, testInfo) => {
  const slot = (testInfo.project.name === 'tablet-768' ? 2 : 1) + testInfo.retry * 2;
  const month = `2090-${String(slot).padStart(2, '0')}`;
  const from = `${month}-01`;
  const to = `${month}-28`;
  let ruleId: string | null = null;

  try {
    await signInToConsole(page);
    await page.goto('/admin/settings?tab=franchise');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings', exact: true })).toBeVisible();

    const ownership = page.getByRole('table', { name: 'Branch ownership', exact: true });
    const row = ownership.getByRole('row').filter({ hasText: BRANCH });
    await expect(row).toContainText('SAMPLE Trench Fitness LLP');
    await expect(row).toContainText('Franchise');

    await page.getByRole('button', { name: `Royalty rules: ${BRANCH}`, exact: true }).click();
    const rules = page.getByRole('region', { name: `Royalty rules for ${BRANCH}`, exact: true });
    await expect(rules).toBeVisible();

    await rules.getByRole('button', { name: 'Add a rule', exact: true }).click();
    const form = page.getByRole('form', { name: 'New royalty rule', exact: true });
    // Nothing is pre-filled: the terms are the owner's.
    await expect(form.getByLabel('Flat fee a month (₹)', { exact: true })).toHaveValue('');
    await expect(form.getByLabel('Minimum a month (₹)', { exact: true })).toHaveValue('');
    await form.getByLabel('Starts on', { exact: true }).fill(from);
    await form.getByLabel('Ends on', { exact: true }).fill(to);
    await form.getByLabel('Flat fee a month (₹)', { exact: true }).fill('1');
    await form.getByLabel('Note', { exact: true }).fill(`SAMPLE: end-to-end rule ${testInfo.project.name}, withdrawn by the spec.`);
    const created = page.waitForResponse((response) => response.url().endsWith('/royalty-rules') && response.request().method() === 'POST');
    await form.getByRole('button', { name: 'Save rule', exact: true }).click();
    const response = await created;
    expect(response.status(), 'the rule is saved').toBe(201);
    ruleId = ((await response.json()) as { id: string }).id;
    await expect(rules.getByRole('status')).toHaveText(`Added a royalty rule from ${from}.`);

    const ruleRow = rules.getByRole('table', { name: 'Royalty rules', exact: true }).getByRole('row').filter({ hasText: from });
    await expect(ruleRow).toContainText('Scheduled');
    await expect(ruleRow).toContainText('flat fee ₹1.00 a month');
    await expect(ruleRow).toContainText('no GST on the royalty');

    await ruleRow.getByRole('button', { name: `Withdraw: ${from}`, exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Withdraw this rule?', exact: true });
    await dialog.getByRole('button', { name: 'Withdraw rule', exact: true }).click();
    await expect(rules.getByRole('status')).toHaveText('Withdrew the rule.');
    await expect(ruleRow).toContainText('Withdrawn');
    ruleId = null;

    // The existing revenue report, as a workbook from the same table model.
    await page.goto('/admin/reports?tab=revenue');
    await expect(page.getByRole('button', { name: 'Export CSV', exact: true })).toBeEnabled();
    const excel = page.getByRole('button', { name: 'Excel', exact: true });
    await expect(excel).toBeEnabled();
    const download = page.waitForEvent('download');
    await excel.click();
    expect((await download).suggestedFilename()).toMatch(/^shark-revenue-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.xlsx$/);

    await page.getByRole('tab', { name: 'Royalty', exact: true }).click();
    const statement = page.getByRole('region', { name: BRANCH, exact: true });
    await expect(statement).toBeVisible();
    await expect(statement).toContainText(/No royalty rule set|Royalty by month|Month/);

    await page.getByRole('tab', { name: 'Settlement', exact: true }).click();
    await expect(
      page.getByRole('table', { name: 'Settlement by branch pair', exact: true }).or(page.getByText('No settlement in this period', { exact: true })),
    ).toBeVisible();
  } finally {
    if (ruleId) {
      // Best effort: a rule the spec left scheduled in 2090 is withdrawn
      // through the API so it never counts. A stale step-up answers 401 and
      // the rule stays scheduled in a far month nobody reports on.
      const owner = await apiSession(baseURL!, DEMO.owner.email);
      await owner.send('POST', `/v1/admin/franchise/royalty-rules/${ruleId}/withdraw`, { reason: 'SAMPLE: end-to-end cleanup' });
      await owner.dispose();
    }
  }
});
