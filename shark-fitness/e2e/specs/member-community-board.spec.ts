import { expect, test } from '../support/fixtures';
import { apiSession } from '../support/api';
import { DEMO, signInToMemberApp } from '../support/demo';
import { memberOnPlan, runLabel, samplePlan } from '../support/membership-plan';

/**
 * S08 community, end to end: the owner starts a SAMPLE poll for one branch;
 * a new member of that branch opens the gym board, votes, sees the results
 * and changes their vote; then asks for a correction in the privacy centre
 * and sees the request listed. The poll is withdrawn at the end.
 *
 * The poll's question carries the run label, so the two phone projects that
 * run side by side each find their own. Nothing depends on the seed's
 * mutable state or on the time of day.
 */

const BRANCH = 'br_kor';
const DAY = 24 * 60 * 60 * 1000;

test('a member votes on a gym poll, changes the vote and asks for a correction @member', async ({ page, baseURL }, testInfo) => {
  const label = runLabel(testInfo);
  const owner = await apiSession(baseURL!, DEMO.owner.email);
  let pollId: string | null = null;
  try {
    const question = `SAMPLE poll ${label}: which extra class time?`;
    const created = await owner.send<{ id: string }>(
      'POST',
      '/v1/admin/community/polls',
      { question, options: ['Early morning', 'Late evening'], closesAt: new Date(Date.now() + 2 * DAY).toISOString(), branchId: BRANCH },
      { 'idempotency-key': `e2e-poll-${label}` },
    );
    expect(created.status, 'start a SAMPLE poll').toBe(201);
    pollId = created.body.id;

    const plan = await samplePlan(owner, label, {});
    const member = await memberOnPlan(owner, baseURL!, plan.id, label, BRANCH);

    await signInToMemberApp(page, member);
    await page.goto('/app/pack/board');
    await expect(page.getByRole('heading', { name: 'Gym board' })).toBeVisible();
    const poll = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: question }) });
    await expect(poll.getByText('Results show after you vote or when the poll closes.')).toBeVisible();

    await poll.getByRole('radio', { name: 'Early morning' }).check();
    await poll.getByRole('button', { name: 'Vote', exact: true }).click();
    await expect(poll.getByText('Your vote is in.')).toBeVisible();
    // The badge carries a decorative glyph, so match its words inside the results list, not exactly.
    const results = poll.getByRole('list');
    await expect(results.getByRole('listitem').filter({ hasText: 'Early morning' }).getByText('Your vote')).toBeVisible();
    await expect(poll.getByText('1 vote', { exact: true })).toBeVisible();

    // Changeable until the poll closes; still one vote.
    await poll.getByRole('button', { name: 'Change my vote' }).click();
    await poll.getByRole('radio', { name: 'Late evening' }).check();
    await poll.getByRole('button', { name: 'Vote', exact: true }).click();
    await expect(poll.getByText('1 vote', { exact: true })).toBeVisible();
    const lateEvening = poll.getByRole('listitem').filter({ hasText: 'Late evening' });
    await expect(lateEvening.getByText('Your vote')).toBeVisible();
    await expect(results.getByRole('listitem').filter({ hasText: 'Early morning' }).getByText('Your vote')).toHaveCount(0);

    // Nothing scrolls sideways on the phone.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);

    // The privacy centre takes a correction request and lists it.
    await page.goto('/app/privacy');
    await expect(page.getByRole('heading', { name: 'Privacy centre' })).toBeVisible();
    const correction = page.getByRole('region', { name: 'Correct a detail' });
    await correction.getByLabel('Which detail').selectOption('emergency_contact');
    await correction.getByLabel('What it should say').fill('SAMPLE contact, +91 90000 00000');
    await correction.getByRole('button', { name: 'Ask for a correction' }).click();
    await expect(page.getByText('Your correction request is recorded.')).toBeVisible();
    const requests = page.getByRole('region', { name: 'Your requests' });
    await expect(requests.getByText('Correct a detail')).toBeVisible();
    await expect(requests.getByText('Received')).toBeVisible();
  } finally {
    if (pollId) {
      await owner.send('POST', `/v1/admin/community/polls/${pollId}/withdraw`, { reason: 'SAMPLE poll from an end-to-end spec, removed after the run.' });
    }
    await owner.dispose();
  }
});
