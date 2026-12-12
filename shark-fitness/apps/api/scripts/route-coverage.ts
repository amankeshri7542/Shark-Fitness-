// Route coverage (P08, PRD 02 §14.1): which registered API routes did the
// integration suite exercise?
//
//   tsx scripts/route-coverage.ts <request-log.ndjson>
//
// The log is written by src/__tests__/helpers/route-recorder.ts during a test
// run with SHARK_ROUTE_COVERAGE_LOG set (`pnpm test:route-coverage` does both).
// Every logged request is resolved through the app's own router, so a request
// counts for exactly the route that served it (the first matching non-ALL
// handler, as Hono dispatches), never for a look-alike pattern.
//
// A route is "covered" when at least one request reached it past the edge:
// not refused as unauthenticated (401), rate-limited (429), by the CSRF/Origin
// gate, by the staff/member area gates, by `authenticate` for a foreign
// x-branch-id, or by the API-wide body cap (413). A 403 from the route's own
// permission check counts, which is how the authorization matrix exercises
// routes.
//
// The gate is a ratchet against the committed baseline (route-coverage.json):
// it exits 1 when a route is uncovered that the baseline does not already list
// (a new route needs a test), or when the baseline is stale. The target is
// every route covered, with at most five documented exceptions
// (route-coverage-exceptions.json). `--write` records the current state.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { app } from '../src/app.js';
import { excusedOnlyByChange, type CoverageBaseline } from './route-coverage-gate.js';

interface Logged {
  method: string;
  path: string;
  status: number;
  code?: string;
  message?: string;
}

interface Exception {
  route: string;
  reason: string;
}

const MAX_EXCEPTIONS = 5;
/**
 * Refused before the route's own code ran, so a request stopped there says
 * nothing about the route. Matched on status and the exact sentence, because
 * the same status from the route's own code (its permission check, its own
 * upload limit) does count.
 */
const EDGE_REFUSALS: Array<{ status: number; message: RegExp }> = [
  // The CSRF/Origin gate (lib/security.ts csrfProtection).
  { status: 403, message: /did not come from an allowed Shark Fitness app/ },
  { status: 403, message: /Refresh the page and try that action again/ },
  // The staff-only / member-only area gates (middleware/index.ts).
  { status: 403, message: /^This area is for gym staff\.$/ },
  { status: 403, message: /^This area is for members\.$/ },
  // `authenticate` refusing an x-branch-id the caller does not hold. A
  // handler's own `requireBranch` (lib/context.ts) says the same sentence and
  // is not told apart: a route reached only by refusing a foreign branch has
  // not been shown to work either.
  { status: 403, message: /^You do not have access to this branch\.$/ },
  // The API-wide request-body cap (app.ts), which runs before any route
  // middleware. The routes' own limits word their 413s differently.
  { status: 413, message: /^That request is too large\.$/ },
];

const logFile = process.argv[2];
if (!logFile) {
  console.error('Usage: tsx scripts/route-coverage.ts <request-log.ndjson>');
  process.exit(2);
}
const root = resolve(import.meta.dirname, '..');

/** Every registered endpoint, as scripts/postman/list-routes.ts lists them. */
function registeredRoutes(): string[] {
  const seen = new Set<string>();
  for (const route of app.routes) {
    if (route.method === 'ALL') continue;
    seen.add(`${route.method} ${route.path}`);
  }
  return [...seen].sort();
}

type RouterRoute = { method: string; path: string };
type MatchEntry = [[unknown, RouterRoute], unknown];

/** The route Hono would dispatch this request to (HEAD is served by GET). */
function routeFor(method: string, path: string): string | null {
  const effective = method === 'HEAD' ? 'GET' : method;
  const [entries] = app.router.match(effective, path) as unknown as [MatchEntry[]];
  for (const [[, route]] of entries) {
    if (route.method !== 'ALL') return `${route.method} ${route.path}`;
  }
  return null;
}

function pastTheEdge(entry: Logged): boolean {
  if (entry.status === 401 || entry.status === 429) return false;
  const { status, message } = entry;
  if (message && EDGE_REFUSALS.some((refusal) => refusal.status === status && refusal.message.test(message))) return false;
  return true;
}

const routes = registeredRoutes();
const lines = readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
const hits = new Map<string, { requests: number; exercised: number; succeeded: number; statuses: Set<number> }>();
let unmatched = 0;
for (const line of lines) {
  const entry = JSON.parse(line) as Logged;
  const route = routeFor(entry.method, entry.path);
  if (!route) {
    unmatched += 1;
    continue;
  }
  const hit = hits.get(route) ?? { requests: 0, exercised: 0, succeeded: 0, statuses: new Set<number>() };
  hit.requests += 1;
  hit.statuses.add(entry.status);
  if (pastTheEdge(entry)) hit.exercised += 1;
  if (entry.status >= 200 && entry.status < 400) hit.succeeded += 1;
  hits.set(route, hit);
}

const exceptions = JSON.parse(readFileSync(resolve(root, 'route-coverage-exceptions.json'), 'utf8')) as Exception[];
const problems: string[] = [];
if (exceptions.length > MAX_EXCEPTIONS) problems.push(`${exceptions.length} exceptions; at most ${MAX_EXCEPTIONS} are allowed.`);
for (const exception of exceptions) {
  if (!exception.reason?.trim()) problems.push(`Exception ${exception.route} has no reason.`);
  if (!routes.includes(exception.route)) problems.push(`Exception ${exception.route} is not a registered route (remove it).`);
}
const excepted = new Set(exceptions.map((exception) => exception.route));

const covered = routes.filter((route) => (hits.get(route)?.exercised ?? 0) > 0);
const uncovered = routes.filter((route) => !covered.includes(route) && !excepted.has(route));
const coveredExceptions = routes.filter((route) => excepted.has(route) && covered.includes(route));
for (const route of coveredExceptions) problems.push(`Exception ${route} is covered now (remove it from the exceptions).`);
const withoutSuccess = covered.filter((route) => (hits.get(route)?.succeeded ?? 0) === 0);

/** Everything measured, for a person debugging a gap. Not committed: request counts change with every test. */
const detail = {
  generatedAt: new Date().toISOString(),
  requestsLogged: lines.length,
  requestsWithoutRoute: unmatched,
  routes: Object.fromEntries(
    routes.map((route) => {
      const hit = hits.get(route);
      return [
        route,
        hit
          ? { requests: hit.requests, exercised: hit.exercised, succeeded: hit.succeeded, statuses: [...hit.statuses].sort((a, b) => a - b) }
          : { requests: 0, exercised: 0, succeeded: 0, statuses: [] },
      ];
    }),
  ),
};
mkdirSync(resolve(root, 'data'), { recursive: true });
writeFileSync(resolve(root, 'data/route-coverage-detail.json'), `${JSON.stringify(detail, null, 2)}\n`);

/**
 * The committed baseline (route-coverage.json): which routes no test reaches.
 * It holds only facts that change when routes or tests change, so it diffs
 * cleanly. The gate is a ratchet: a route may leave the uncovered list, never
 * join it. `--write` records the current state (after adding tests, or when
 * a route is removed).
 */
const report = {
  totalRoutes: routes.length,
  coveredRoutes: covered.length,
  exceptionRoutes: excepted.size,
  coveragePercent: Number(((covered.length / routes.length) * 100).toFixed(2)),
  uncovered,
  exceptions,
  /** Covered, but no request in the suite got a 2xx/3xx (only refusals). */
  coveredWithoutSuccess: withoutSuccess,
};
const baselineFile = resolve(root, 'route-coverage.json');
const write = process.argv.includes('--write');
const baseline = existsSync(baselineFile) ? (JSON.parse(readFileSync(baselineFile, 'utf8')) as { uncovered?: string[] }) : {};
const allowed = new Set(baseline.uncovered ?? []);
const newlyUncovered = uncovered.filter((route) => !allowed.has(route));
const nowCovered = [...allowed].filter((route) => routes.includes(route) && !uncovered.includes(route));
const gone = [...allowed].filter((route) => !routes.includes(route));
/**
 * The baseline and the exceptions travel with the change they judge, so
 * `--write`, or a new entry in route-coverage-exceptions.json, would excuse the
 * very route a pull request adds. CI names the base branch's baseline (which
 * records its exceptions too) in SHARK_ROUTE_COVERAGE_BASE; a route excused
 * here and not there is refused.
 */
const baseBaselineFile = process.env.SHARK_ROUTE_COVERAGE_BASE;
const baseBaseline = baseBaselineFile ? (JSON.parse(readFileSync(baseBaselineFile, 'utf8')) as CoverageBaseline) : null;
const newlyExcused = baseBaseline ? excusedOnlyByChange({ routes, uncovered: allowed, exceptions: excepted, base: baseBaseline }) : [];

console.log(
  `Route coverage: ${covered.length}/${routes.length} routes exercised (${report.coveragePercent} %), ${excepted.size} documented exceptions, ${uncovered.length} uncovered, ${lines.length} requests logged.`,
);
if (withoutSuccess.length > 0) console.log(`${withoutSuccess.length} covered routes were only ever refused (see coveredWithoutSuccess).`);

if (write) {
  writeFileSync(baselineFile, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Baseline written: ${uncovered.length} uncovered route(s) recorded in route-coverage.json.`);
} else {
  if (newlyUncovered.length > 0) {
    problems.push(`${newlyUncovered.length} route(s) have no integration test and are not in the baseline. Add a test for each:`);
    for (const route of newlyUncovered) problems.push(`  ${route}`);
  }
  if (newlyExcused.length > 0) {
    problems.push(`route-coverage.json or route-coverage-exceptions.json excuses ${newlyExcused.length} uncovered route(s) the base branch's baseline does not. Add a test for each instead of recording it:`);
    for (const route of newlyExcused) problems.push(`  ${route}`);
  }
  if (nowCovered.length > 0 || gone.length > 0) {
    problems.push(
      `route-coverage.json is out of date: ${nowCovered.length} route(s) are covered now and ${gone.length} no longer exist. Run \`pnpm -F @shark/api route-coverage:update\` and commit it, so they cannot regress.`,
    );
  }
}
if (problems.length > 0) {
  console.error(`\n${problems.join('\n')}`);
  process.exit(1);
}
