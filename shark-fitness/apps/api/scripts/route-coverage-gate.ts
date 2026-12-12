/**
 * The part of the route-coverage ratchet (scripts/route-coverage.ts) that
 * judges a change against its base branch. Pure, so the rule is unit-tested
 * (src/__tests__/route-coverage-gate.test.ts) without a test-suite run.
 */
export interface CoverageBaseline {
  uncovered?: string[];
  exceptions?: Array<{ route: string }>;
}

/**
 * Routes the change itself excuses from needing a test — listed as uncovered
 * in its route-coverage.json, or as a documented exception in
 * route-coverage-exceptions.json — that the base branch excused in neither.
 * Both files travel with the change they judge, so either one could otherwise
 * excuse the very route the change adds. Moving a route the base already
 * excused from one list to the other is allowed.
 */
export function excusedOnlyByChange(args: {
  routes: readonly string[];
  uncovered: Iterable<string>;
  exceptions: Iterable<string>;
  base: CoverageBaseline;
}): string[] {
  const excusedByBase = new Set([...(args.base.uncovered ?? []), ...(args.base.exceptions ?? []).map((exception) => exception.route)]);
  const registered = new Set(args.routes);
  const excused = new Set([...args.uncovered, ...args.exceptions]);
  return [...excused].filter((route) => registered.has(route) && !excusedByBase.has(route)).sort();
}
