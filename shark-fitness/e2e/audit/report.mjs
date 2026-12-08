// Builds the audit's summaries from the measurements on disk:
//   docs/ux-audit/axe-summary.md        axe-core violations by rule and route
//   docs/ux-audit/automated-checks.md   targets, reflow, zoom, spacing, motion, states, structure, keyboard, Lighthouse
//   docs/ux-audit/coverage.md           every route × every check
//   docs/ux-audit/findings-draft.json   findings drafted from the measured failures, for a person to curate
// and refreshes the generated sections of UX-AUDIT.md (between
// `<!-- coverage:start/end -->` and `<!-- severity-counts:start/end -->`).
// `node audit/report.mjs` (run last by `pnpm -F @shark/e2e run audit`). A data
// file that is missing is reported as "not run"; nothing here measures.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import console from 'node:console';
import { DATA_DIR, DOCS_DIR } from './lib/paths.mjs';
import { countFindings, formatCounts } from './lib/findings.mjs';
import { APPS, draftFindings, renderAutomatedChecks, renderAxe, renderCoverage, renderCoverageSummary, replaceBetweenMarkers } from './lib/report.mjs';

function read(name) {
  const file = resolve(DATA_DIR, `${name}.json`);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    console.warn(`report: ${name}.json is not valid JSON (${String(error).slice(0, 80)}); treated as not run`);
    return null;
  }
}

const perApp = (prefix) => Object.fromEntries(APPS.map((app) => [app, read(`${prefix}-${app}`)]));

const catalogue = read('routes');
const data = {
  coverage: perApp('coverage'),
  axe: perApp('axe'),
  targets: perApp('targets'),
  adapt: perApp('adapt'),
  states: perApp('states'),
  structure: read('structure'),
  keyboard: { scenario17: read('keyboard-scenario-17'), scenario18: read('keyboard-scenario-18') },
  lighthouse: read('lighthouse'),
};

mkdirSync(DOCS_DIR, { recursive: true });
const write = (name, text) => writeFileSync(resolve(DOCS_DIR, name), text);

write('axe-summary.md', renderAxe(data.axe));
write('automated-checks.md', renderAutomatedChecks(data));
write('coverage.md', renderCoverage(catalogue, data));
const drafts = draftFindings(catalogue, data);
write('findings-draft.json', `${JSON.stringify(drafts, null, 2)}\n`);

// The hand-written report keeps two generated sections in step with the data.
const reportPath = resolve(DOCS_DIR, 'UX-AUDIT.md');
if (existsSync(reportPath)) {
  let report = readFileSync(reportPath, 'utf8');
  const findingsPath = resolve(DOCS_DIR, 'findings.json');
  const sections = { coverage: renderCoverageSummary(catalogue, data) };
  if (existsSync(findingsPath)) sections['severity-counts'] = formatCounts(countFindings(JSON.parse(readFileSync(findingsPath, 'utf8'))));
  for (const [name, body] of Object.entries(sections)) report = replaceBetweenMarkers(report, name, body) ?? report;
  writeFileSync(reportPath, report);
}

console.log(`report: axe-summary.md, automated-checks.md, coverage.md, findings-draft.json (${drafts.length} drafted) → docs/ux-audit/`);
