import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { request, type APIRequestContext } from '@playwright/test';
import { A11Y_DIR, API_ROOT, OWNER_STATE, STATE_DIR, STATE_FILE, WORKSPACE_ROOT, type RunState } from './support/paths';
import { startFakeRazorpay, type FakeRazorpay } from '../apps/api/src/testing/razorpay-fake';
import { startFakePushService, vapidKeys } from './support/fake-push';
import { DEMO, E2E_ANDROID } from './support/demo';
import { completeApiTwoStep } from './support/totp';

/**
 * Starts the real product the way production runs it: one Node process
 * serving the API, the website at /, the member app at /app/ and the console
 * at /admin/, against a
 * freshly migrated and seeded SQLite file in a temporary directory. Never
 * apps/api/data/shark.db.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const missing = ['apps/website/dist/index.html', 'apps/member-pwa/dist/index.html', 'apps/admin-web/dist/index.html'].filter(
    (file) => !existsSync(resolve(WORKSPACE_ROOT, file)),
  );
  if (missing.length > 0) {
    throw new Error(`E2E runs against the production build, and ${missing.join(' and ')} is missing. Run \`pnpm build\` first.`);
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'shark-e2e-'));
  // Razorpay in test mode, played by a local fake in this (the runner's)
  // process for the whole run: the API talks to it, never to razorpay.com.
  // Port 0 picks a free one; SHARK_E2E_RAZORPAY_PORT pins it.
  let razorpay: FakeRazorpay | null = null;
  try {
    razorpay = await startFakeRazorpay({ port: Number(process.env.SHARK_E2E_RAZORPAY_PORT ?? 0) });
    const database = join(tempDir, 'shark.db');
    const port = await chosenPort();
    const baseURL = `http://127.0.0.1:${port}`;
    const serverLog = join(tempDir, 'server.log');
    // Push goes to a local fake push service only (support/fake-push.ts).
    const push = await startFakePushService();
    const vapid = vapidKeys();
    // Only what the server needs: nothing inherited from the developer's shell
    // can point it at another database or loosen production checks.
    const env = {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? tempDir,
      NODE_ENV: 'production',
      PORT: String(port),
      SHARK_DB: database,
      SHARK_SERVE_STATIC: 'true',
      SHARK_PUBLIC_ORIGIN: baseURL,
      SHARK_ALLOWED_ORIGINS: baseURL,
      // Test-only secret, new every run.
      SHARK_PASS_SECRET: randomBytes(48).toString('base64'),
      SHARK_MFA_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      SHARK_DISABLE_JOBS: 'true',
      // Each test presents its own client address (support/fixtures.ts), so
      // the per-IP sign-in limit protects production without throttling a
      // suite that signs in a hundred times a minute from one machine.
      SHARK_TRUST_PROXY_HOPS: '1',
      SHARK_RELEASE: 'e2e',
      // Error reports go to the server log, where the client-error spec reads them.
      SHARK_ERROR_REPORTER: 'console',
      // Online payment through the fake Razorpay; keys are new every run.
      SHARK_PAYMENT_PROVIDER: 'razorpay',
      SHARK_RAZORPAY_KEY_ID: razorpay.keyId,
      SHARK_RAZORPAY_KEY_SECRET: razorpay.keySecret,
      SHARK_RAZORPAY_WEBHOOK_SECRET: razorpay.webhookSecret,
      SHARK_RAZORPAY_API_BASE: razorpay.baseUrl,
      SHARK_VAPID_PUBLIC_KEY: vapid.publicKey,
      SHARK_VAPID_PRIVATE_KEY: vapid.privateKey,
      SHARK_VAPID_SUBJECT: 'mailto:e2e@sharkfitness.example',
      SHARK_PUSH_EXTRA_ENDPOINT_ORIGINS: push.origin,
      SHARK_ANDROID_PACKAGE: E2E_ANDROID.packageName,
      SHARK_ANDROID_CERT_SHA256: E2E_ANDROID.fingerprint,
      // Private uploads (progress photos) live in this run's directory.
      SHARK_MEDIA_DIR: join(tempDir, 'media'),
    };

    // The demo owner must use two-step sign-in. Enrol it with a secret made
    // for this run, so specs can generate its codes (support/totp.ts). Other
    // owners stay unenrolled, which is how the enrolment-gate spec meets the
    // gate. The secret never leaves this machine's temp state.
    const ownerTotpSecret = base32(randomBytes(20));
    const scripts: string[][] = [
      ['src/db/migrate.ts'],
      ['src/db/seed.ts'],
      ['src/db/mfa-fixture.ts', '--secret', ownerTotpSecret, '--email', 'owner@sharkfitness.in'],
      // Every seeded member can sign in, so each mutating spec has its own (support/accounts.ts).
      ['src/db/e2e-accounts.ts', DEMO.member.password],
    ];
    // Only the member-password fixture is told this is an end-to-end run
    // (src/db/e2e-accounts.ts refuses without it); the server never sees it.
    // Since S11 a production configuration refuses SHARK_E2E_FIXTURES, so that
    // one script runs as a test process; it only hashes a password into the
    // run's temporary database, which NODE_ENV does not change.
    const fixtureEnv = { ...env, NODE_ENV: 'test', SHARK_E2E_FIXTURES: 'true' };
    for (const [script, ...args] of scripts) {
      const scriptEnv = script === 'src/db/e2e-accounts.ts' ? fixtureEnv : env;
      const result = spawnSync(process.execPath, ['--import', 'tsx', script!, ...args], { cwd: API_ROOT, env: scriptEnv, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(`${script} failed:\n${result.stdout}\n${result.stderr}`);
    }

    const logFd = openSync(serverLog, 'a');
    const server = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      cwd: API_ROOT,
      env,
      stdio: ['ignore', logFd, logFd],
      detached: true,
    });
    closeSync(logFd);
    server.unref();
    const state: RunState = { pid: server.pid!, tempDir, baseURL, serverLog, database, ownerTotpSecret };
    // A fresh run: no TOTP steps used, no accessibility results from a previous run.
    if (existsSync(STATE_DIR)) {
      for (const name of readdirSync(STATE_DIR)) if (name.startsWith('totp-step-') || name === 'owner.json') rmSync(resolve(STATE_DIR, name), { force: true });
    }
    rmSync(A11Y_DIR, { recursive: true, force: true });
    mkdirSync(dirname(STATE_FILE), { recursive: true });
    writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));

    let exited: number | null = null;
    server.on('exit', (code) => (exited = code ?? -1));
    await waitForReady(baseURL, () => exited, serverLog);

    process.env.SHARK_E2E_BASE_URL = baseURL;
    process.env.SHARK_E2E_OWNER_TOTP_SECRET = ownerTotpSecret;
    await saveOwnerSession(baseURL);
    process.env.SHARK_E2E_SERVER_LOG = serverLog;
    process.env.SHARK_E2E_DATABASE = database;
    process.env.SHARK_E2E_PUSH_ORIGIN = push.origin;
    process.env.SHARK_E2E_VAPID_PUBLIC_KEY = vapid.publicKey;
    // For the payment specs (support/razorpay.ts), which run in worker processes.
    process.env.SHARK_E2E_RAZORPAY_API_BASE = razorpay.baseUrl;
    process.env.SHARK_E2E_RAZORPAY_KEY_SECRET = razorpay.keySecret;
    process.env.SHARK_E2E_RAZORPAY_WEBHOOK_SECRET = razorpay.webhookSecret;
    const fake = razorpay;
    // Runs before global-teardown.ts, which stops the API.
    return async () => {
      if (fake.unexpected.length > 0) {
        console.warn(`Fake Razorpay saw requests it does not serve: ${fake.unexpected.map((r) => `${r.method} ${r.path}`).join(', ')}`);
      }
      await fake.close();
      push.server.close();
    };
  } catch (error) {
    await razorpay?.close();
    stopRecordedServer();
    rmSync(tempDir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Signs the demo owner in once (password + TOTP) and saves the browser state.
 * Console specs start signed in from it (`test.use({ storageState: OWNER_STATE })`),
 * so a run spends one 30-second TOTP step on the owner instead of one per
 * spec. Specs about signing in, step-up or sessions still sign in themselves.
 */
async function saveOwnerSession(baseURL: string): Promise<void> {
  const context = await request.newContext({ baseURL, extraHTTPHeaders: { origin: baseURL, 'x-forwarded-for': '10.254.0.1' } });
  try {
    const signIn = await context.post('/v1/auth/password', { data: { tenantSlug: DEMO.gym, email: DEMO.owner.email, password: DEMO.owner.password } });
    if (signIn.status() !== 200) throw new Error(`Owner sign-in for the saved session failed: ${signIn.status()} ${await signIn.text()}`);
    const csrf = await completeApiTwoStep(context, (await signIn.json()) as { csrfToken: string; mfa?: { state?: string } });
    await openAroundTheClock(context, csrf);
    await context.storageState({ path: OWNER_STATE });
  } finally {
    await context.dispose();
  }
}

/**
 * A gym whose answers do not depend on the time of day the suite runs: every
 * Shark Fitness branch open 00:00–24:00 with no holidays (the desk refuses
 * check-ins and bookings outside opening hours) and no quiet hours (which
 * would hold pushes until morning). Opening hours and quiet hours themselves
 * are proved by the API's integration tests.
 */
async function openAroundTheClock(context: APIRequestContext, csrf: string): Promise<void> {
  for (const branchId of ['br_kor', 'br_ind', 'br_hsr']) {
    for (const data of [
      { opensAt: '00:00', closesAt: '24:00', hours: null, holidays: [] },
      { policy: { quietHoursFrom: null, quietHoursTo: null } },
    ]) {
      const response = await context.patch(`/v1/admin/settings/branches/${branchId}`, { headers: { 'x-csrf-token': csrf }, data });
      if (!response.ok()) throw new Error(`Preparing ${branchId} failed: ${response.status()} ${await response.text()}`);
    }
  }
}

/** SHARK_E2E_PORT pins the port (machines that share a port range); otherwise any free one. */
async function chosenPort(): Promise<number> {
  const pinned = process.env.SHARK_E2E_PORT;
  if (pinned === undefined || pinned === '') return freePort();
  const port = Number(pinned);
  if (!/^\d+$/.test(pinned) || port < 1 || port > 65_535) {
    throw new Error(`SHARK_E2E_PORT must be a port number between 1 and 65535, not "${pinned}".`);
  }
  return port;
}

function base32(bytes: Buffer): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => done(port));
    });
  });
}

async function waitForReady(baseURL: string, exited: () => number | null, serverLog: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (exited() !== null) throw new Error(`The API exited with code ${exited()} before it was ready:\n${tail(serverLog)}`);
    try {
      const response = await fetch(`${baseURL}/ready`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`The API did not report ready within 60 s:\n${tail(serverLog)}`);
}

function tail(file: string): string {
  try {
    return readFileSync(file, 'utf8').split('\n').slice(-40).join('\n');
  } catch {
    return '(no log)';
  }
}

/** Also used by teardown: stop the server recorded in the state file, if any. */
export function stopRecordedServer(): RunState | null {
  if (!existsSync(STATE_FILE)) return null;
  const state = JSON.parse(readFileSync(STATE_FILE, 'utf8')) as RunState;
  try {
    // The server leads its own process group (detached), so this reaches
    // anything it started too.
    process.kill(-state.pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
  rmSync(STATE_FILE, { force: true });
  return state;
}
