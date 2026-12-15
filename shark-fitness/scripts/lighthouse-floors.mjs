import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Lighthouse floors (S11, K-73). Reads what e2e/audit/lighthouse.audit.ts
 * recorded (docs/ux-audit/data/lighthouse.json) and fails when a page scored
 * under its app's floor in scripts/lighthouse-floors.json, or was not measured
 * at all: the audit records a skipped page instead of failing, which is right
 * for an evidence run and wrong for a gate. CI only (the audit fetches
 * Lighthouse and drives Chromium, which this build machine cannot install).
 */

const root = resolve(import.meta.dirname, '..');

export function judge(results, floors) {
  const problems = [];
  if (results.length === 0) problems.push('No Lighthouse results were recorded.');
  for (const result of results) {
    const page = `${result.app}/${result.slug}`;
    if (result.skipped || !result.scores) {
      problems.push(`${page}: not measured (${result.skipped ?? 'no scores'})`);
      continue;
    }
    const floor = floors[result.app];
    if (!floor) {
      problems.push(`${page}: no floor for app "${result.app}"`);
      continue;
    }
    for (const [category, minimum] of Object.entries(floor)) {
      const score = result.scores[category];
      if (typeof score !== 'number') problems.push(`${page}: no ${category} score`);
      else if (score < minimum) problems.push(`${page}: ${category} ${score} < floor ${minimum}`);
    }
  }
  return problems;
}

function main() {
  const results = JSON.parse(readFileSync(resolve(root, 'docs/ux-audit/data/lighthouse.json'), 'utf8'));
  const { floors } = JSON.parse(readFileSync(resolve(root, 'scripts/lighthouse-floors.json'), 'utf8'));
  for (const result of results) {
    const scores = result.scores ? Object.entries(result.scores).map(([k, v]) => `${k} ${v}`).join(', ') : `skipped: ${result.skipped}`;
    console.log(`${`${result.app}/${result.slug}`.padEnd(32)} ${scores}`);
  }
  const problems = judge(results, floors);
  for (const problem of problems) console.error(`FLOOR ${problem}`);
  process.exit(problems.length ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
