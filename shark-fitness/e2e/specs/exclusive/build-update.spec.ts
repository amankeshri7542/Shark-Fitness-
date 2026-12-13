import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '../../support/fixtures';
import { signInToMemberApp } from '../../support/demo';
import { waitForMemberWorker } from '../../support/member';
import { memberFor } from '../../support/accounts';
import { WORKSPACE_ROOT } from '../../support/paths';

// The installed app: its service worker runs for real (P04).
test.use({ serviceWorkers: 'allow' });

/**
 * PHASE-PLAN P04 criterion 3: an update never interrupts a workout.
 *
 * A second build is simulated the only way a browser can see one: the
 * deployed worker script changes on disk, so the browser's own update check
 * finds a byte-different /app/sw.js and installs it as waiting. (That check
 * is made by the browser process and cannot be intercepted with
 * `context.route`.) For those seconds every browser in the run would be
 * handed the new build, which is why this spec lives in the `exclusive`
 * project: it runs alone, after every other project has finished
 * (playwright.config.ts), and puts the file back whatever happens.
 */
test('a new build never takes over during a workout, and does once it is over', async ({ page }, testInfo) => {
  const swFile = resolve(WORKSPACE_ROOT, 'apps/member-pwa/dist/sw.js');
  const original = readFileSync(swFile, 'utf8');
  const marker = `e2e-build-${Date.now()}`;
  const waitingWorker = () => page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration('/app/'))?.waiting));
  try {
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

    appendFileSync(
      swFile,
      `\nself.addEventListener('message', (e) => { if (e.data === 'build?') e.source.postMessage(${JSON.stringify(marker)}); });\n`,
    );
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/app/'))!.update());
    await expect.poll(waitingWorker).toBe(true);

    // Waiting, not applied: no bar, and the page is still on the old worker
    // (which is there to be asked, and does not know the question).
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
    const controlled = () => page.evaluate(() => navigator.serviceWorker.controller?.state ?? null);
    expect(await controlled()).toBe('activated');
    expect(await askBuild()).toBeNull();
    // Even a reload mid-workout keeps the old build.
    await page.reload();
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await expect(page.getByTestId('update-bar')).toHaveCount(0);
    expect(await controlled()).toBe('activated');
    expect(await askBuild()).toBeNull();
    expect(await waitingWorker()).toBe(true);

    // Workout over: the bar appears, and Reload switches builds.
    await page.evaluate(() => localStorage.removeItem('shark.workout'));
    await page.reload();
    const bar = page.getByTestId('update-bar');
    await expect(bar).toContainText('Update ready');
    await Promise.all([page.waitForEvent('load'), bar.getByRole('button', { name: 'Reload' }).click()]);
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await expect.poll(askBuild).toBe(marker);
  } finally {
    writeFileSync(swFile, original);
  }
});
