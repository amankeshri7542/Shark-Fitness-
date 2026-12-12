import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * S01 attack on the route-coverage gate (scripts/route-coverage.ts). Its own
 * contract: "a route is covered when at least one request reached it past the
 * edge: not refused as unauthenticated (401), rate-limited (429) or by the
 * CSRF/Origin gate" (and the staff/member area gates). A request the edge
 * refused for any *other* reason still counts, so one throw-away request
 * excuses a new route from needing a test.
 *
 * Runs the real script on a hand-written request log, in exactly the shape
 * helpers/route-recorder.ts writes. The script always rewrites
 * data/route-coverage-detail.json; this test puts back whatever was there.
 */
const apiRoot = resolve(import.meta.dirname, '../..');
const detailFile = resolve(apiRoot, 'data/route-coverage-detail.json');
let savedDetail: string | null = null;
let scratch = '';

beforeAll(() => {
  savedDetail = existsSync(detailFile) ? readFileSync(detailFile, 'utf8') : null;
  scratch = mkdtempSync(join(tmpdir(), 's01-route-cov-'));
});
afterAll(() => {
  if (savedDetail === null) rmSync(detailFile, { force: true });
  else writeFileSync(detailFile, savedDetail);
  rmSync(scratch, { recursive: true, force: true });
});

type Logged = { method: string; path: string; status: number; code?: string; message?: string };

function exercisedBy(entries: Logged[]): Record<string, number> {
  const log = join(scratch, `log-${Math.random().toString(36).slice(2)}.ndjson`);
  writeFileSync(log, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const env: NodeJS.ProcessEnv = { ...process.env, SHARK_PASS_SECRET: process.env.SHARK_PASS_SECRET ?? 'phase1-test-pass-secret' };
  delete env.SHARK_ROUTE_COVERAGE_BASE;
  const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/route-coverage.ts', log], { cwd: apiRoot, env, encoding: 'utf8' });
  expect(run.stdout).toContain('Route coverage:');
  const detail = JSON.parse(readFileSync(detailFile, 'utf8')) as { routes: Record<string, { exercised: number }> };
  return Object.fromEntries(Object.entries(detail.routes).map(([route, hit]) => [route, hit.exercised]));
}

describe('an edge refusal must not count as covering a route', () => {
  it('BREAK: a 403 from authenticate refusing a foreign x-branch-id counts as covering the route', () => {
    const hits = exercisedBy([
      { method: 'GET', path: '/v1/admin/dashboard', status: 403, code: 'FORBIDDEN', message: 'You do not have access to this branch.' },
    ]);
    expect(hits['GET /v1/admin/dashboard']).toBe(0);
  });

  it('BREAK: a 413 from the global body cap (app.ts, before any handler) counts as covering the route', () => {
    const hits = exercisedBy([
      { method: 'POST', path: '/v1/admin/members/quick-add', status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'That request is too large.' },
    ]);
    expect(hits['POST /v1/admin/members/quick-add']).toBe(0);
  });

  it('held: 401, 429 and the CSRF/Origin and staff-area refusals do not count', () => {
    const hits = exercisedBy([
      { method: 'GET', path: '/v1/admin/tasks', status: 401, code: 'UNAUTHENTICATED', message: 'Sign in to continue.' },
      { method: 'GET', path: '/v1/admin/broadcasts', status: 429, code: 'RATE_LIMITED', message: 'Too many attempts. Try again shortly.' },
      { method: 'POST', path: '/v1/admin/tasks', status: 403, code: 'FORBIDDEN', message: 'This request did not come from an allowed Shark Fitness app.' },
      { method: 'GET', path: '/v1/admin/inbox', status: 403, code: 'FORBIDDEN', message: 'This area is for gym staff.' },
    ]);
    expect([hits['GET /v1/admin/tasks'], hits['GET /v1/admin/broadcasts'], hits['POST /v1/admin/tasks'], hits['GET /v1/admin/inbox']]).toEqual([0, 0, 0, 0]);
  });

  it('documented (design): a cross-tenant 404 probe alone marks a route covered; it is only listed under coveredWithoutSuccess, which never fails the gate', () => {
    const hits = exercisedBy([
      { method: 'GET', path: '/v1/admin/members/mbr_from_ten_reef', status: 404, code: 'NOT_FOUND', message: 'That member could not be found.' },
    ]);
    expect(hits['GET /v1/admin/members/:memberId']).toBe(1);
  });
});
