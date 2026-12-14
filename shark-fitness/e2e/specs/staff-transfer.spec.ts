import { expect, test } from '../support/fixtures';
import { apiSession } from '../support/api';
import { DEMO, signInToConsole } from '../support/demo';
import { memberOnPlan, runLabel, samplePlan } from '../support/membership-plan';

/**
 * Moving a membership to another branch (S04), at the desk: staff open a
 * member, choose the new home branch, read the quote, give a reason and
 * confirm; the member's home branch and change history follow.
 *
 * Transfer rules are the owner's choice and frozen at purchase, so the scene
 * is a SAMPLE plan sold at every branch that allows two moves a term with no
 * fee, and a new member at Koramangala who bought it. The owner does the
 * move: a branch manager works at one branch and is offered no other. Each
 * project and retry makes its own plan and member.
 */
test('staff move a member to another branch from the member page @admin', async ({ page, baseURL }, testInfo) => {
  const label = runLabel(testInfo);
  const owner = await apiSession(baseURL!, DEMO.owner.email);
  try {
    const plan = await samplePlan(owner, label, { branchTransfer: { maxPerTerm: 2, minGapDays: 0, feeMinor: 0 } });
    const member = await memberOnPlan(owner, baseURL!, plan.id, label, 'br_kor');

    await signInToConsole(page);
    await page.goto(`/admin/members/${member.memberId}`);
    await expect(page.getByRole('heading', { level: 1, name: member.name })).toBeVisible();
    const actions = page.getByRole('region', { name: 'Membership actions' });
    await expect(actions).toBeVisible();
    await actions.getByRole('button', { name: 'Move branch' }).click();

    const sheet = page.getByRole('dialog', { name: 'Move to another branch' });
    await expect(sheet.getByText(/2 moves left of 2 this term\./)).toBeVisible();
    await sheet.getByLabel('New home branch').selectOption({ label: 'Indiranagar Reef' });
    await sheet.getByRole('button', { name: 'Get the quote' }).click();
    await expect(sheet.getByRole('region', { name: 'Moving to Indiranagar Reef' })).toBeVisible();
    const confirm = sheet.getByRole('button', { name: 'Move to Indiranagar Reef' });
    await expect(confirm).toBeDisabled();
    await sheet.getByLabel('Reason (recorded in the audit log)').fill('SAMPLE: moved closer to work');
    await confirm.click();

    await expect(sheet).toBeHidden();
    await expect(actions.getByRole('status')).toBeVisible();
    await expect(actions.getByText('Koramangala Depot to Indiranagar Reef')).toBeVisible();
    await expect(actions.getByText(/SAMPLE: moved closer to work/)).toBeVisible();

    // The server agrees: the member's home branch moved.
    const detail = await owner.get<{ member: { branchName: string } }>(`/v1/admin/members/${member.memberId}`);
    expect(detail.member.branchName).toBe('Indiranagar Reef');
  } finally {
    await owner.dispose();
  }
});
