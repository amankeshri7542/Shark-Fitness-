import { expect, test } from '../../support/fixtures';
import { signInToMemberApp } from '../../support/demo';
import { idbAll, ownerKey, waitForMemberWorker } from '../../support/member';
import { memberFor } from '../../support/accounts';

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

test('a new build never takes over during a workout, and does once it is over @member', async ({ page, context }, testInfo) => {
  // A second build, simulated for this browser only: once `deployed` is set,
  // /app/sw.js comes back byte-different and the browser installs it as
  // waiting. (Changing the file on disk would hand every parallel spec a new
  // build too.)
  const marker = `e2e-build-${Date.now()}`;
  let deployed = false;
  await context.route('**/app/sw.js', async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    const extra = `\nself.addEventListener('message', (e) => { if (e.data === 'build?') e.source.postMessage(${JSON.stringify(marker)}); });\n`;
    await route.fulfill({ response, body: deployed ? body + extra : body });
  });
  {
    await signInToMemberApp(page, memberFor('offline', testInfo));
    await waitForMemberWorker(page);

    // A workout in progress, exactly as the logger persists it.
    await page.evaluate(() =>
      localStorage.setItem(
        'shark.workout',
        JSON.stringify({ clientId: 'e2e-workout', title: 'Push day', startedAt: Date.now(), exerciseIndex: 0, sets: [], restEndsAt: null }),
      ),
    );
    await page.reload();
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();

    deployed = true;
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/app/'))!.update());
    await page.waitForFunction(async () => Boolean((await navigator.serviceWorker.getRegistration('/app/'))?.waiting));

    // Waiting, not applied: no bar, and the page is still on the old worker.
    await page.waitForTimeout(500);
    await expect(page.getByTestId('update-bar')).toHaveCount(0);
    const askBuild = () =>
      page.evaluate(
        () =>
          new Promise<string | null>((resolve) => {
            const timer = setTimeout(() => resolve(null), 1_000);
            navigator.serviceWorker.addEventListener('message', (event) => {
              clearTimeout(timer);
              resolve(String(event.data));
            }, { once: true });
            navigator.serviceWorker.controller?.postMessage('build?');
          }),
      );
    expect(await askBuild()).toBeNull();
    // Even a reload mid-workout keeps the old build.
    await page.reload();
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await expect(page.getByTestId('update-bar')).toHaveCount(0);
    expect(await askBuild()).toBeNull();

    // Workout over: the bar appears, and Reload switches builds.
    await page.evaluate(() => localStorage.removeItem('shark.workout'));
    await page.reload();
    const bar = page.getByTestId('update-bar');
    await expect(bar).toContainText('Update ready');
    await Promise.all([page.waitForEvent('load'), bar.getByRole('button', { name: 'Reload' }).click()]);
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await expect.poll(askBuild).toBe(marker);
  }
});
