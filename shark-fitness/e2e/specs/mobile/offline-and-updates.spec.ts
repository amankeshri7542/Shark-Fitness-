import { expect, test } from '../../support/fixtures';
import { signInToMemberApp } from '../../support/demo';
import { idbAll, ownerKey, waitForMemberWorker } from '../../support/member';

// The installed app: its service worker runs for real (P04).
test.use({ serviceWorkers: 'allow' });

/** PHASE-PLAN P04 criterion 3, on a phone. */

test('the member app is controlled by its own worker, scoped to /app/ @member', async ({ page }) => {
  await signInToMemberApp(page);
  const script = await waitForMemberWorker(page);
  expect(new URL(script).pathname).toBe('/app/sw.js');
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.scope);
  expect(new URL(scope!).pathname).toBe('/app/');
});

test('offline, a reload opens Home from the saved snapshot with the offline banner @member', async ({ page, context }) => {
  await signInToMemberApp(page);
  await waitForMemberWorker(page);
  const owner = await ownerKey(page);
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
  // The snapshot is written shortly after Home's data lands. (Since the P04/P05
  // integration a first snapshot, the session alone, is saved at sign-in, so
  // wait for the one that carries Home.)
  await expect
    .poll(async () =>
      (await idbAll<{ owner: string; queries: { queries: Array<{ queryKey: unknown[] }> } }>(page, 'shark-query-cache', 'snapshots'))
        .filter((s) => s.owner === owner)
        .some((s) => s.queries.queries.some((q) => q.queryKey[0] === 'home')),
    )
    .toBe(true);
  const heading = (await page.getByRole('main').getByRole('heading', { level: 1 }).textContent()) ?? '';

  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(heading);
    // The leading "!" is a decorative glyph, hidden from assistive tech.
    await expect(page.getByTestId('offline-banner')).toHaveText(/^!?Offline — showing what was saved at \d{2}:\d{2}$/);
    await page.screenshot({ path: test.info().outputPath('offline-home.png') });
  } finally {
    await context.setOffline(false);
  }
  await expect(page.getByTestId('offline-banner')).toHaveCount(0);
});
