import { expect, request, type APIRequestContext, type Page } from '@playwright/test';
import { DEMO } from './demo';
import { completeApiTwoStep } from './totp';
import { renameSync } from 'node:fs';
import { OWNER_STATE } from './paths';

/** The CSRF token the API set as a cookie for this context's session. */
export async function csrfOf(api: APIRequestContext): Promise<string> {
  const cookie = (await api.storageState()).cookies.find((entry) => entry.name === 'shark_csrf');
  if (!cookie) throw new Error('No CSRF cookie in this session.');
  return cookie.value;
}

/**
 * An API client holding the owner's session from global setup (no TOTP step
 * spent per call). A staff session ends after 30 idle minutes, and "idle" is
 * wall-clock time: a run on a machine that was suspended, or one that simply
 * took that long, finds the saved session ended. Then the owner signs in
 * again here and the new session is saved for the specs that follow, so what
 * a spec proves never depends on how long the run before it took.
 */
export async function ownerContext(baseURL: string, extraHTTPHeaders: Record<string, string>): Promise<APIRequestContext> {
  const saved = await request.newContext({ baseURL, storageState: OWNER_STATE, extraHTTPHeaders });
  if ((await saved.get('/v1/me')).status() === 200) return saved;
  await saved.dispose();

  const fresh = await request.newContext({ baseURL, extraHTTPHeaders });
  const signIn = await fresh.post('/v1/auth/password', { data: { tenantSlug: DEMO.gym, email: DEMO.owner.email, password: DEMO.owner.password } });
  expect(signIn.status(), 'owner sign-in to replace the ended saved session').toBe(200);
  await completeApiTwoStep(fresh, (await signIn.json()) as { csrfToken: string; mfa?: { state?: string } });
  // Written beside the file and renamed, so a parallel worker never reads half of it.
  const draft = `${OWNER_STATE}.${process.pid}.tmp`;
  await fresh.storageState({ path: draft });
  renameSync(draft, OWNER_STATE);
  return fresh;
}

/** A signed-in API client in its own cookie jar (a second device, or staff). */
export async function apiAs(email: string, password = 'shark1234'): Promise<{ api: APIRequestContext; csrf: string }> {
  const baseURL = process.env.SHARK_E2E_BASE_URL!;
  // Its own client address: another device, as far as rate limits go.
  const address = `10.250.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
  if (email === DEMO.owner.email) {
    // The owner's session global setup saved: no TOTP step spent per call.
    const api = await ownerContext(baseURL, { origin: baseURL, 'x-forwarded-for': address });
    return { api, csrf: await csrfOf(api) };
  }
  const api = await request.newContext({ baseURL, extraHTTPHeaders: { origin: baseURL, 'x-forwarded-for': address } });
  const response = await api.post('/v1/auth/password', { data: { tenantSlug: DEMO.gym, email, password } });
  expect(response.status()).toBe(200);
  // The owner owes a TOTP code since P06; members and desk staff do not.
  const csrfToken = await completeApiTwoStep(api, (await response.json()) as { csrfToken: string; mfa?: { state?: string } });
  return { api, csrf: csrfToken };
}

/** Waits until the member app's own worker controls the page. The very first
 *  load registers it; activation claims the page, which can race a reload of
 *  our own and leave a page that is not controlled. So: reload and look again,
 *  a few times, before giving up. A page the worker never controls still fails. */
export async function waitForMemberWorker(page: Page): Promise<string> {
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration('/app/'))?.active?.state === 'activated');
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const controlled = await page
      .waitForFunction(() => Boolean(navigator.serviceWorker.controller), undefined, { timeout: attempt === 0 ? 2_000 : 10_000 })
      .then(() => true)
      .catch(() => false);
    if (controlled) return page.evaluate(() => navigator.serviceWorker.controller!.scriptURL);
    await page.reload();
  }
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), undefined, { timeout: 5_000 });
  return page.evaluate(() => navigator.serviceWorker.controller!.scriptURL);
}

/** Reads a whole IndexedDB object store in the page. */
export async function idbAll<T = unknown>(page: Page, database: string, store: string): Promise<T[]> {
  return page.evaluate(
    ({ database, store }) =>
      new Promise<unknown[]>((resolve, reject) => {
        const open = indexedDB.open(database);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains(store)) {
            db.close();
            resolve([]);
            return;
          }
          const all = db.transaction(store, 'readonly').objectStore(store).getAll();
          all.onsuccess = () => {
            db.close();
            resolve(all.result);
          };
          all.onerror = () => reject(all.error);
        };
      }),
    { database, store },
  ) as Promise<T[]>;
}

/** The signed-in viewer's `tenantId:userId`, the key everything on the device is partitioned by. */
export async function ownerKey(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const response = await fetch('/v1/me', { credentials: 'include' });
    const { viewer } = (await response.json()) as { viewer: { tenantId: string; userId: string } };
    return `${viewer.tenantId}:${viewer.userId}`;
  });
}

/** Puts unsynced writes in this person's outbox, parked so they do not flush. */
export async function parkOutboxEntries(page: Page, owner: string, count: number, kind = 'workout-set'): Promise<void> {
  await page.evaluate(
    ({ owner, count, kind }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('shark-outbox-v2');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('entries', 'readwrite');
          for (let i = 0; i < count; i += 1) {
            const clientId = `e2e-${kind}-${i}-${Math.random().toString(36).slice(2)}`;
            tx.objectStore('entries').put({
              key: `${owner}:${clientId}`,
              ownerKey: owner,
              clientId,
              kind,
              method: 'POST',
              path: '/member/training/workouts',
              body: {},
              createdAt: Date.now(),
              attempts: 1,
              status: 'failed',
              lastError: 'parked by the test',
              // Far in the future: counted as unsynced, never retried during the test.
              nextAttemptAt: Date.now() + 24 * 60 * 60 * 1000,
            });
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      }),
    { owner, count, kind },
  );
}
