import { expect, test } from '../support/fixtures';
import { DEMO, signInToConsole } from '../support/demo';
import { apiSession } from '../support/api';
import { memberOnPlan, runLabel, samplePlan } from '../support/membership-plan';

/**
 * The front desk keeps checking members in with no connection (S05).
 *
 * The console's worker is allowed here, as on a reception PC: after one online
 * visit it is what lets the Floor reload with no connection. A pass scanned
 * offline is recorded as "not yet checked" (the gym's default: nobody is let
 * in on a saved pass), survives the reload, and is judged once, as of the
 * moment it was scanned, when the connection returns.
 */
test.use({ serviceWorkers: 'allow' });

interface PassPayload {
  branch: { id: string; name: string };
  openSession: unknown;
  code: { passes: Array<{ token: string; window: number }> } | null;
}

test('a pass scanned offline is queued, survives a reload, and syncs once when the connection returns @admin @single', async ({ page, context, baseURL }, testInfo) => {
  // A cold run installs the console's worker, reloads three times and waits for
  // a sync: in CI the first try ran past the default two minutes while every
  // step was still passing (the retry, warm, took one).
  test.slow();
  // A new SAMPLE member on an active plan, made for this run: a seeded member's
  // state moves with the date (one is frozen, another in grace) and then has no code.
  const owner = await apiSession(baseURL!, DEMO.owner.email);
  const label = runLabel(testInfo);
  const plan = await samplePlan(owner, label, {});
  const account = await memberOnPlan(owner, baseURL!, plan.id, label);
  const member = await apiSession(baseURL!, account.email, account.password);
  try {
    let pass = await member.get<PassPayload>('/v1/member/pass');
    const branch = pass.branch;
    if (pass.openSession) await member.send('POST', '/v1/member/pass/check-out');

    // Any hour of the run: open the branch all day, so the hours rule (tested on its own) does not decide this.
    const allDay = { opensAt: '00:00', closesAt: '23:59', hours: null, holidays: [] };
    let opened = await owner.send<{ consequences?: Array<{ code: string }> }>('PATCH', `/v1/admin/settings/branches/${branch.id}`, allDay);
    if (opened.status !== 200) {
      opened = await owner.send('PATCH', `/v1/admin/settings/branches/${branch.id}`, {
        ...allDay,
        acknowledge: (opened.body.consequences ?? []).map((c) => c.code),
      });
    }
    expect(opened.status).toBe(200);
    pass = await member.get<PassPayload>(`/v1/member/pass?branchId=${branch.id}`);
    expect(pass.code, 'an entry code for the member').not.toBeNull();
    // The member's phone shows the code for the current 30-second window; the
    // server judges an offline scan as of the moment it was captured.
    const passes = pass.code!.passes;
    const codeForNow = () => {
      const current = Math.floor(Date.now() / 30_000);
      const match = passes.find((p) => p.window === current);
      expect(match, 'a code for the current window').toBeDefined();
      return match!.token;
    };

    // One online visit with the worker in control: the shell and the Floor's code are kept.
    await signInToConsole(page);
    await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration('/admin/'))?.active?.state === 'activated');
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/admin/sw.js'));
    await page.getByLabel('Active branch').selectOption(branch.id);
    // The desk saves the branch roster while online; offline, it names the member a code belongs to.
    const rosterSaved = page.waitForResponse((r) => r.url().includes('/v1/admin/attendance/roster') && r.ok());
    await page.goto('/admin/floor');
    await expect(page.getByLabel('Pass code')).toBeVisible();
    await rosterSaved;

    // Offline, including the worker's own fetches: every request fails like a dead network.
    const dead = (route: import('@playwright/test').Route) => route.abort('internetdisconnected');
    await context.route('**/*', dead);
    await context.setOffline(true);
    try {
      await page.reload();
      await expect(page.getByText(/This machine is offline/)).toBeVisible();
      const codeBox = page.getByLabel('Pass code');
      await codeBox.fill(codeForNow());
      await codeBox.press('Enter');
      // Named from the saved roster, and still only recorded: nobody is told they are in.
      const verdict = page.getByRole('status').filter({ hasText: 'recorded, not yet checked' });
      await expect(verdict).toBeVisible();
      await expect(verdict).toContainText(account.name);
      await expect(page.getByText('1 waiting')).toBeVisible();

      // The attempt is on the device, not only in memory.
      await page.reload();
      await expect(page.getByText('1 waiting')).toBeVisible();
      await expect(page.getByText('Not yet checked').first()).toBeVisible();
    } finally {
      await context.unroute('**/*', dead);
      await context.setOffline(false);
    }

    // Back online: one sync, judged as of the scan. Any sync result first, so a
    // refusal fails with its reason in the message rather than "not found".
    const synced = page.getByText(/^Synced: /).first();
    try {
      await expect(synced).toBeVisible({ timeout: 30_000 });
    } catch (error) {
      // Say what the desk's queue holds, so a failure in CI explains itself.
      throw new Error(`No sync result shown. Desk state: ${await deskQueueState(page)}`, { cause: error });
    }
    await expect(synced).toHaveText('Synced: admitted');
    const after = await member.get<PassPayload>(`/v1/member/pass?branchId=${branch.id}`);
    expect(after.openSession, 'the member is inside after the sync').not.toBeNull();

    // A second sync of the same attempt (another tab, a retry) opens no second visit.
    await page.reload();
    await expect(page.getByText('Synced: admitted')).toBeVisible();
    await expect(page.getByText('1 synced')).toBeVisible();
  } finally {
    await member.send('POST', '/v1/member/pass/check-out').catch(() => undefined);
    await member.dispose();
    await owner.dispose();
  }
});

/** The desk's saved queue as the browser holds it: status, tries and last error of each entry. */
async function deskQueueState(page: import('@playwright/test').Page): Promise<string> {
  return page
    .evaluate(
      () =>
        new Promise<string>((resolve) => {
          const open = indexedDB.open('shark-desk-v1');
          open.onerror = () => resolve(`online=${navigator.onLine}; queue unreadable`);
          open.onsuccess = () => {
            const db = open.result;
            if (!db.objectStoreNames.contains('queue')) return resolve(`online=${navigator.onLine}; no queue store`);
            const all = db.transaction('queue').objectStore('queue').getAll();
            all.onsuccess = () =>
              resolve(
                `online=${navigator.onLine}; ` +
                  JSON.stringify(
                    (all.result as Array<{ status: string; attempts: number; lastError: string | null; reason: string | null }>).map((e) => ({
                      status: e.status,
                      attempts: e.attempts,
                      lastError: e.lastError,
                      reason: e.reason,
                    })),
                  ),
              );
            all.onerror = () => resolve(`online=${navigator.onLine}; queue unreadable`);
          };
        }),
    )
    .catch((error: unknown) => `page not readable (${String(error).slice(0, 200)})`);
}
