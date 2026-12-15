import { expect, test } from '../support/fixtures';
import { apiSession } from '../support/api';
import { DEMO, signInToMemberApp } from '../support/demo';
import { memberOnPlan, runLabel, samplePlan } from '../support/membership-plan';

/**
 * S11 personal data (DPDP Act 2023), end to end on the phone: a new SAMPLE
 * member raises a complaint about their data in the privacy centre and sees
 * it listed; the owner answers it from the console's API; the member reads
 * the answer. The member also keeps a health note (encrypted on the server),
 * sees it, and deletes it again.
 *
 * Everything is the member's own: the gym's privacy notice is not published
 * (the seed's SAMPLE draft stays a draft, so no other spec is asked to accept
 * it), and no timer or retention period is set. The member's email and the
 * complaint carry the run label, so the two phone projects that run side by
 * side each find their own.
 */

test('a member raises a complaint about their data, reads the gym’s answer and keeps a health note @member', async ({ page, baseURL }, testInfo) => {
  const label = runLabel(testInfo);
  const owner = await apiSession(baseURL!, DEMO.owner.email);
  try {
    const plan = await samplePlan(owner, label, {});
    const member = await memberOnPlan(owner, baseURL!, plan.id, label);

    await signInToMemberApp(page, member);
    await page.goto('/app/privacy');
    await expect(page.getByRole('heading', { name: 'Privacy centre' })).toBeVisible();

    // A complaint, too short first: refused on the phone, nothing sent.
    const ask = page.getByRole('region', { name: 'Ask the gym' });
    const complaint = ask.getByLabel('What happened', { exact: true });
    await complaint.fill('Too short');
    await ask.getByRole('button', { name: 'Send the complaint', exact: true }).click();
    await expect(ask.getByText('Write at least 10 characters.', { exact: true })).toBeVisible();

    const text = `SAMPLE ${label}: my photo was shown on the gym board without asking.`;
    await complaint.fill(text);
    await ask.getByRole('button', { name: 'Send the complaint', exact: true }).click();
    await expect(page.getByText('Your complaint is recorded.', { exact: true })).toBeVisible();
    const requests = page.getByRole('region', { name: 'Your requests' });
    await expect(requests.getByText('A complaint about my data', { exact: true })).toBeVisible();
    // The state chip carries a decorative glyph, so its words are matched inside the list, not exactly.
    await expect(requests.getByText('Received')).toBeVisible();

    // The owner finds it in the queue and answers in writing.
    const queue = await owner.get<{ requests: Array<{ id: string; kind: string; subjectName: string; state: string }> }>(
      '/v1/admin/privacy/requests?kind=grievance',
    );
    const mine = queue.requests.find((row) => row.subjectName === member.name && row.state === 'submitted');
    expect(mine, 'the complaint is in the owner’s queue').toBeTruthy();
    const answer = `SAMPLE ${label}: removed, and the board now asks first.`;
    const answered = await owner.send('POST', `/v1/admin/privacy/requests/${mine!.id}/respond`, { decision: 'completed', note: answer });
    expect(answered.status, 'the owner answers the complaint').toBe(200);

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Privacy centre' })).toBeVisible();
    await expect(requests.getByText('Done')).toBeVisible();
    await expect(requests.getByText(`Note from the gym: ${answer}`, { exact: true })).toBeVisible();

    // A health note: kept, shown, and deleted again by the member.
    const health = page.getByRole('region', { name: 'Health notes' });
    await expect(health.getByText('You have not added any health notes.', { exact: true })).toBeVisible();
    await health.getByLabel('Kind', { exact: true }).selectOption('injury');
    const note = `SAMPLE ${label}: left knee, no deep squats.`;
    await health.getByLabel('Note', { exact: true }).fill(note);
    await health.getByRole('button', { name: 'Add note', exact: true }).click();
    await expect(page.getByText('Your note is saved.', { exact: true })).toBeVisible();
    await expect(health.getByText(note, { exact: true })).toBeVisible();
    await health.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByText('The note is deleted.', { exact: true })).toBeVisible();
    await expect(health.getByText('You have not added any health notes.', { exact: true })).toBeVisible();

    // Nothing scrolls sideways on the phone.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  } finally {
    await owner.dispose();
  }
});
