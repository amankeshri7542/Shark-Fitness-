import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge } from './audit-gate.mjs';

const report = {
  advisories: {
    1: { id: 1, github_advisory_id: 'GHSA-aaaa', severity: 'high', module_name: 'listed', title: 't', patched_versions: '>=2' },
    2: { id: 2, github_advisory_id: 'GHSA-bbbb', severity: 'critical', module_name: 'new', title: 't', patched_versions: '>=3' },
    3: { id: 3, github_advisory_id: 'GHSA-cccc', severity: 'moderate', module_name: 'ignored', title: 't', patched_versions: '>=4' },
  },
};

test('fails on a high or critical advisory nobody accepted, and ignores moderate ones', () => {
  const { failing } = judge(report, { accepted: [{ id: 'GHSA-aaaa', reviewBy: '2099-01-01' }] }, '2026-12-15');
  assert.deepEqual(failing.map((item) => item.id), ['GHSA-bbbb']);
});

test('passes when every gated advisory is accepted, and reports one past its review date', () => {
  const { failing, overdue } = judge(report, { accepted: [{ id: 'GHSA-aaaa', reviewBy: '2026-01-01' }, { id: 'GHSA-bbbb' }] }, '2026-12-15');
  assert.deepEqual(failing, []);
  assert.deepEqual(overdue.map((item) => item.id), ['GHSA-aaaa']);
});

test('an empty report passes', () => {
  assert.deepEqual(judge({}, { accepted: [] }), { failing: [], overdue: [] });
});
