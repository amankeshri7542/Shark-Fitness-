/**
 * API p95 budget (S11). `pnpm perf:budget` from the repository root.
 *
 * Builds a scratch database (migrate and seed, SAMPLE data only) in a temporary
 * directory, then calls the hot read paths in process through `app.request`
 * (the full middleware chain: session, tenant scope, RBAC, licence, rate
 * limits, problem+json), WARMUP times to warm caches and SAMPLES times timed,
 * and fails when any p95 exceeds its budget in apps/api/perf-budgets.json.
 *
 * The budgets are engineering numbers derived from the S11 measurement with
 * headroom for slower CI runners (see that file); they are not a service-level
 * objective, and PRD §13 sets none. In process, so no port and no network: it
 * runs in scripts/verify-ci.sh as well as in CI.
 *
 *   --write   record this run's p95 values as the new `measured` block
 *             (budgets are changed by hand, with a reason)
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

const API_ROOT = resolve(import.meta.dirname, '..');
const BUDGET_FILE = resolve(API_ROOT, 'perf-budgets.json');
const WARMUP = 5;
const SAMPLES = 40;
const ORIGIN = 'http://localhost:5173';

interface BudgetFile {
  $comment: string;
  measured: { at: string; runtime: string; p95Ms: Record<string, number> };
  budgetsMs: Record<string, number>;
}

const scratch = mkdtempSync(join(tmpdir(), 'shark-p95-'));
const database = join(scratch, 'shark.db');
// Removed however the run ends, a failed sign-in or an over-budget exit included.
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
for (const step of ['src/db/migrate.ts', 'src/db/seed.ts']) {
  const run = spawnSync(process.execPath, ['--import', 'tsx', step], {
    cwd: API_ROOT,
    env: { ...process.env, SHARK_DB: database, NODE_ENV: 'test' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  if (run.status !== 0) throw new Error(`${step} failed (${run.status}).`);
}
// Every request writes a JSON log line; printed here they would bury the
// table. They are swallowed during the run (the write is a few microseconds
// against budgets in milliseconds), and the table goes through `print`.
const print = console.log.bind(console);
console.log = () => undefined;
process.env.SHARK_DB = database;
process.env.NODE_ENV = 'test';
process.env.SHARK_DISABLE_JOBS = 'true';
const { app } = await import('../src/app.js');

async function signIn(email: string): Promise<{ cookie: string; csrf: string }> {
  const response = await app.request('/v1/auth/password', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ tenantSlug: 'shark', email, password: 'shark1234' }),
  });
  if (response.status !== 200) throw new Error(`Sign-in as ${email} failed (${response.status}).`);
  const { csrfToken } = (await response.json()) as { csrfToken: string };
  const session = (response.headers.get('set-cookie') ?? '').match(/shark_session=([^;,]+)/)?.[1];
  return { cookie: `shark_session=${session}; shark_csrf=${csrfToken}`, csrf: csrfToken };
}

const manager = await signIn('manager@sharkfitness.in');
const member = await signIn('aman@sharkfitness.in');

const ROUTES: Record<string, { who: typeof manager; path: string }> = {
  adminDashboard: { who: manager, path: '/v1/admin/dashboard' },
  memberDirectory: { who: manager, path: '/v1/admin/members?limit=50' },
  adminSchedule: { who: manager, path: '/v1/admin/schedule' },
  memberHome: { who: member, path: '/v1/member/home' },
  memberSchedule: { who: member, path: '/v1/member/schedule' },
  me: { who: member, path: '/v1/me' },
};

const p95: Record<string, number> = {};
for (const [name, { who, path }] of Object.entries(ROUTES)) {
  const samples: number[] = [];
  for (let attempt = 0; attempt < WARMUP + SAMPLES; attempt += 1) {
    const started = performance.now();
    const response = await app.request(path, { headers: { cookie: who.cookie, origin: ORIGIN } });
    await response.arrayBuffer();
    const elapsed = performance.now() - started;
    if (response.status !== 200) throw new Error(`${name} (${path}) answered ${response.status}.`);
    if (attempt >= WARMUP) samples.push(elapsed);
  }
  samples.sort((a, b) => a - b);
  p95[name] = Math.round(samples[Math.ceil(0.95 * samples.length) - 1]! * 10) / 10;
}

const file = JSON.parse(readFileSync(BUDGET_FILE, 'utf8')) as BudgetFile;
let failed = false;
for (const [name, value] of Object.entries(p95)) {
  const budget = file.budgetsMs[name];
  const verdict = budget === undefined ? 'NO BUDGET' : value > budget ? 'OVER' : 'ok';
  if (verdict !== 'ok') failed = true;
  print(`${name.padEnd(16)} p95 ${String(value).padStart(7)} ms   budget ${String(budget ?? '-').padStart(5)} ms   ${verdict}`);
}
if (process.argv.includes('--write')) {
  file.measured = { at: new Date().toISOString(), runtime: `node ${process.version} ${process.platform}-${process.arch}`, p95Ms: p95 };
  writeFileSync(BUDGET_FILE, `${JSON.stringify(file, null, 2)}\n`);
  print(`Recorded this run in ${BUDGET_FILE}.`);
}
process.exit(failed ? 1 : 0);
