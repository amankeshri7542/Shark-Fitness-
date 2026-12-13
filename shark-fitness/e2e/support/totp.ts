import { closeSync, mkdirSync, openSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import { STATE_DIR } from './paths';

/**
 * Codes for the demo owner, from the secret global setup enrolled for this run.
 *
 * The server accepts each 30-second code once, and specs run in parallel
 * workers. Each code's step is therefore reserved atomically on disk (a file
 * per step, created with O_EXCL): a worker that finds the current step taken
 * waits for the next one rather than replaying a code another worker used.
 */
const STEP_MS = 30_000;

export function totpFor(secret: string, timestamp = Date.now()): string {
  return new TOTP({ secret: Secret.fromBase32(secret), algorithm: 'SHA1', digits: 6, period: 30 }).generate({ timestamp });
}

function reserve(step: number): boolean {
  mkdirSync(STATE_DIR, { recursive: true });
  try {
    closeSync(openSync(resolve(STATE_DIR, `totp-step-${step}`), 'wx'));
    return true;
  } catch {
    return false;
  }
}

export async function nextOwnerCode(secret = process.env.SHARK_E2E_OWNER_TOTP_SECRET!): Promise<string> {
  let step = Math.floor(Date.now() / STEP_MS);
  // Late in a step, the code could expire while it is typed: start at the next.
  if (Date.now() > step * STEP_MS + 25_000) step += 1;
  while (!reserve(step)) step += 1;
  // A little into the step, so the code is current when it is typed.
  const startsAt = step * STEP_MS + 500;
  if (startsAt > Date.now()) await new Promise((done) => setTimeout(done, startsAt - Date.now()));
  return totpFor(secret, step * STEP_MS + 1_000);
}

/**
 * Completes the two-step sign-in an API sign-in may owe (P06: owners must use
 * it). Only the seeded owner has a known secret in a run. Returns the CSRF
 * token of the full session. The wait for a fresh code is added to the
 * running test's timeout, as the browser helpers do for the rate limit.
 */
export async function completeApiTwoStep(
  context: APIRequestContext,
  signIn: { csrfToken: string; mfa?: { state?: string } },
): Promise<string> {
  if (signIn.mfa?.state !== 'challenge') return signIn.csrfToken;
  const started = Date.now();
  const code = await nextOwnerCode();
  try {
    test.info().setTimeout(test.info().timeout + (Date.now() - started));
  } catch {
    /* outside a test (global setup): nothing to extend */
  }
  const verified = await context.post('/v1/auth/mfa/verify', { data: { code }, headers: { 'x-csrf-token': signIn.csrfToken } });
  expect(verified.status(), await verified.text()).toBe(200);
  return ((await verified.json()) as { csrfToken: string }).csrfToken;
}
