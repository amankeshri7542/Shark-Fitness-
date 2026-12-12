import { describe, expect, it } from 'vitest';
import { excusedOnlyByChange } from '../../scripts/route-coverage-gate.js';

/**
 * [S01-ADV] The route-coverage ratchet judges a pull request against the base
 * branch's baseline. route-coverage-exceptions.json travels with the change
 * too, so a new, untested route listed there as an "exception" passed the gate
 * while the same route recorded in route-coverage.json was refused.
 */
describe('route coverage ratchet against the base branch', () => {
  const routes = ['GET /v1/a', 'GET /v1/b', 'POST /v1/new', 'DELETE /v1/c'];
  const base = { uncovered: ['GET /v1/a'], exceptions: [{ route: 'GET /v1/b' }] };

  it('refuses a new route the change records as uncovered', () => {
    expect(excusedOnlyByChange({ routes, uncovered: ['GET /v1/a', 'POST /v1/new'], exceptions: ['GET /v1/b'], base })).toEqual(['POST /v1/new']);
  });

  it('refuses a new route the change lists as a documented exception', () => {
    expect(excusedOnlyByChange({ routes, uncovered: ['GET /v1/a'], exceptions: ['GET /v1/b', 'POST /v1/new'], base })).toEqual(['POST /v1/new']);
  });

  it('allows moving a route the base already excused between the two lists', () => {
    expect(excusedOnlyByChange({ routes, uncovered: ['GET /v1/b'], exceptions: ['GET /v1/a'], base })).toEqual([]);
  });

  it('ignores routes that no longer exist (the stale-baseline check reports those)', () => {
    expect(excusedOnlyByChange({ routes, uncovered: ['GET /v1/gone'], exceptions: [], base })).toEqual([]);
  });

  it('treats a base without an exceptions list as excusing nothing extra', () => {
    expect(excusedOnlyByChange({ routes, uncovered: [], exceptions: ['GET /v1/b'], base: { uncovered: ['GET /v1/a'] } })).toEqual(['GET /v1/b']);
  });
});
