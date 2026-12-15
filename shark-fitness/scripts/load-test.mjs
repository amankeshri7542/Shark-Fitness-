import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { staffSession } from './lib/console-session.mjs';

/**
 * Load test at pilot scale on SAMPLE data (S11). `pnpm perf:load`.
 *
 * A fresh migrated and seeded database grown to SHARK_LOAD_MEMBERS (2 000 by
 * default) SAMPLE members over the seed's three branches, the production API
 * with jobs off, and several people at once, each a real session:
 *
 *  - desk check-ins by reception and the manager, each for a member not yet
 *    inside (POST /v1/admin/attendance/check-in);
 *  - desk bookings into upcoming classes (POST /v1/admin/schedule/session/:id/book);
 *  - members opening the app's home and timetable (GET /v1/member/home, /schedule).
 *
 * The rate is an engineering choice, not a forecast: it stays under the
 * API's own per-person (600 a minute) and per-gym (5 000 a minute) limits so
 * the run measures the server, not the limiter. PRD §13 holds no figure for
 * pilot traffic, so none is assumed; the result says what one instance did at
 * this rate on this machine. Not part of verify-ci: it boots a server and runs
 * for a minute. The scratch database is removed afterwards unless
 * SHARK_LOAD_KEEP_DB=true.
 */

const DURATION_MS = Number(process.env.SHARK_LOAD_SECONDS ?? 60) * 1000;
const PER_ACTOR_RPS = Number(process.env.SHARK_LOAD_RPS_PER_ACTOR ?? 7);
const IN_FLIGHT_PER_ACTOR = 2;
const MEMBERS = Number(process.env.SHARK_LOAD_MEMBERS ?? 2_000);
const repository = resolve(import.meta.dirname, '..');
const root = mkdtempSync(join(tmpdir(), 'shark-load-'));
const databasePath = join(root, 'load.db');
const requireFromApi = createRequire(resolve(repository, 'apps/api/package.json'));
const Database = requireFromApi('better-sqlite3');
const environment = {
  ...process.env,
  SHARK_PASS_SECRET: randomBytes(48).toString('base64'),
  SHARK_MFA_ENCRYPTION_KEY: createHash('sha256').update('load-test-mfa-key').digest('base64'),
  SHARK_DEMO_READER_KEY: 'load-test-reader-secret',
  SHARK_RELEASE: 'load-test',
};

function pnpm(args, extra) {
  const result = spawnSync(process.env.npm_execpath ? process.execPath : 'pnpm', process.env.npm_execpath ? [process.env.npm_execpath, ...args] : args, {
    // Progress to stderr, so stdout carries only the JSON result.
    cwd: repository, env: { ...environment, ...extra }, stdio: ['ignore', 2, 2],
  });
  if (result.status !== 0) throw new Error(`pnpm ${args.join(' ')} failed (${result.status}).`);
}

const percentile = (sorted, p) => (sorted.length ? sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] : null);
const round = (value) => (value === null ? null : Math.round(value * 10) / 10);

async function main() {
  pnpm(['-F', '@shark/api', 'migrate'], { SHARK_DB: databasePath, NODE_ENV: 'test' });
  pnpm(['-F', '@shark/api', 'seed'], { SHARK_DB: databasePath, NODE_ENV: 'test' });
  // More SAMPLE members than the seed's 39, so every check-in is a different
  // person (S10's generator; names "Sample Member nnnnn", example.invalid).
  pnpm(['-F', '@shark/api', 'sample:scale', 'generate', '--members', String(MEMBERS)], { SHARK_DB: databasePath, NODE_ENV: 'test' });

  const db = new Database(databasePath, { readonly: true });
  // Reception and the branch manager work at Koramangala (br_kor) in the
  // seed, so the people they check in and the classes they book are there.
  const members = db.prepare(`select distinct m.id, m.home_branch_id as branchId from members m
    join memberships s on s.member_id = m.id and s.state = 'active'
    where m.tenant_id = 'ten_shark' and m.home_branch_id = 'br_kor' and m.deleted_at is null order by m.id`).all();
  const sessions = db.prepare("select id from class_sessions where tenant_id = 'ten_shark' and branch_id = 'br_kor' and state != 'cancelled' and starts_at > ? and booked < capacity order by starts_at limit 200").all(Date.now() + 3_600_000);
  const counts = db.prepare("select (select count(*) from members where tenant_id = 'ten_shark') as members, (select count(*) from branches where tenant_id = 'ten_shark') as branches, (select count(*) from check_ins where tenant_id = 'ten_shark') as checkIns").get();
  db.close();

  const port = Number(process.env.SHARK_LOAD_PORT ?? 8798);
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn('pnpm', ['-F', '@shark/api', 'start'], {
    cwd: repository,
    env: { ...environment, NODE_ENV: 'production', PORT: String(port), SHARK_DB: databasePath, SHARK_PUBLIC_ORIGIN: origin, SHARK_DISABLE_JOBS: 'true', SHARK_SERVE_STATIC: 'false' },
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: true,
  });
  let logs = '';
  child.stderr.on('data', (chunk) => { logs = `${logs}${String(chunk)}`.slice(-8_000); });
  const stop = (signal) => { try { process.kill(-child.pid, signal); } catch { /* gone */ } };
  try {
    for (let attempt = 0; ; attempt += 1) {
      try { if ((await fetch(`${origin}/ready`)).ok) break; } catch { /* starting */ }
      if (attempt > 80) throw new Error('The API did not become ready.');
      await new Promise((done) => setTimeout(done, 250));
    }

    const staff = async (email) => {
      const { session, csrfToken } = await staffSession(origin, { tenantSlug: 'shark', email, password: 'shark1234' }, requireFromApi);
      return { cookie: `shark_session=${session}; shark_csrf=${csrfToken}`, csrfToken };
    };
    const member = async (email) => {
      const response = await fetch(`${origin}/v1/auth/password`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ tenantSlug: 'shark', email, password: 'shark1234' }) });
      if (!response.ok) throw new Error(`Member sign-in failed (${response.status}).`);
      const { csrfToken } = await response.json();
      const session = response.headers.get('set-cookie')?.match(/shark_session=([^;,]+)/)?.[1];
      return { cookie: `shark_session=${session}; shark_csrf=${csrfToken}`, csrfToken };
    };

    const memberQueue = [...members];
    const sessionQueue = [...sessions];
    let bookingCursor = 0;
    const call = (who, method, path, body) => fetch(`${origin}${path}`, {
      method,
      headers: { origin, cookie: who.cookie, 'x-csrf-token': who.csrfToken, 'content-type': 'application/json', ...(method === 'POST' ? { 'idempotency-key': `load-${randomBytes(8).toString('hex')}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    const flows = {
      checkIn: (who) => {
        const next = memberQueue.shift();
        if (!next) return null;
        return call(who, 'POST', '/v1/admin/attendance/check-in', { memberId: next.id, branchId: next.branchId });
      },
      booking: (who) => {
        if (sessionQueue.length === 0 || members.length === 0) return null;
        const target = sessionQueue[bookingCursor % sessionQueue.length];
        const person = members[(bookingCursor * 7) % members.length];
        bookingCursor += 1;
        return call(who, 'POST', `/v1/admin/schedule/session/${target.id}/book`, { memberId: person.id, idempotencyKey: `load-book-${bookingCursor}-${randomBytes(4).toString('hex')}`, acceptDropInCharge: true });
      },
      memberHome: (who) => call(who, 'GET', '/v1/member/home'),
      memberSchedule: (who) => call(who, 'GET', '/v1/member/schedule'),
    };

    const actors = [
      { name: 'reception', who: await staff('reception@sharkfitness.in'), mix: ['checkIn', 'checkIn', 'booking'] },
      { name: 'manager', who: await staff('manager@sharkfitness.in'), mix: ['checkIn', 'booking', 'booking'] },
      { name: 'aman', who: await member('aman@sharkfitness.in'), mix: ['memberHome', 'memberHome', 'memberSchedule'] },
      { name: 'rohit', who: await member('rohit@sharkfitness.in'), mix: ['memberHome', 'memberSchedule', 'memberSchedule'] },
    ];

    const results = new Map();
    const record = (flow, status, ms) => {
      const entry = results.get(flow) ?? { latencies: [], statuses: {} };
      entry.latencies.push(ms);
      entry.statuses[status] = (entry.statuses[status] ?? 0) + 1;
      results.set(flow, entry);
    };
    const started = performance.now();
    const intervalMs = (1000 / PER_ACTOR_RPS) * IN_FLIGHT_PER_ACTOR;
    await Promise.all(actors.flatMap((actor) => Array.from({ length: IN_FLIGHT_PER_ACTOR }, async (_, lane) => {
      let tick = lane;
      while (performance.now() - started < DURATION_MS) {
        const flow = actor.mix[tick % actor.mix.length];
        tick += 1;
        const begin = performance.now();
        const request = flows[flow](actor.who);
        if (request) {
          let status = 'error';
          try {
            const response = await request;
            const text = await response.text();
            status = String(response.status);
            // A refusal is counted by its problem code too (409 can be a full class or a member already inside).
            if (response.status >= 400) {
              try { const { code } = JSON.parse(text); if (code) status = `${status} ${code}`; } catch { /* not a problem document */ }
            }
          } catch { /* counted as error */ }
          record(flow, status, performance.now() - begin);
        }
        const wait = intervalMs - (performance.now() - begin);
        if (wait > 0) await new Promise((done) => setTimeout(done, wait));
      }
    })));
    const elapsedS = (performance.now() - started) / 1000;

    const summary = {};
    let total = 0;
    let serverErrors = 0;
    for (const [flow, entry] of results) {
      const sorted = [...entry.latencies].sort((a, b) => a - b);
      total += sorted.length;
      serverErrors += Object.entries(entry.statuses).filter(([status]) => status === 'error' || Number.parseInt(status, 10) >= 500).reduce((sum, [, n]) => sum + n, 0);
      summary[flow] = { requests: sorted.length, statuses: entry.statuses, p50Ms: round(percentile(sorted, 0.5)), p95Ms: round(percentile(sorted, 0.95)), p99Ms: round(percentile(sorted, 0.99)), maxMs: round(sorted.at(-1) ?? null) };
    }
    console.log(JSON.stringify({
      measuredAt: new Date().toISOString(),
      runtime: { node: process.version, platform: `${process.platform}-${process.arch}` },
      dataset: { ...counts, upcomingClassesUsed: sessions.length },
      load: { actors: actors.map((actor) => actor.name), inFlightPerActor: IN_FLIGHT_PER_ACTOR, targetRpsPerActor: PER_ACTOR_RPS, seconds: Math.round(elapsedS), requests: total, achievedRps: Math.round((total / elapsedS) * 10) / 10, serverErrors },
      flows: summary,
    }, null, 2));
    if (serverErrors > 0) process.exitCode = 1;
  } catch (error) {
    console.error(String(error));
    console.error(logs);
    process.exitCode = 1;
  } finally {
    stop('SIGTERM');
    await new Promise((done) => setTimeout(done, 1_000));
    stop('SIGKILL');
    child.stderr.destroy();
    // The grown database is about 70 MB; keep it only when asked to look at it.
    if (process.env.SHARK_LOAD_KEEP_DB !== 'true') rmSync(root, { recursive: true, force: true });
  }
}

await main();
