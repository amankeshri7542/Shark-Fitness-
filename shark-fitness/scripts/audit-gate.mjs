import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * CI gate (S11): no high or critical advisory in a production dependency
 * unless docs/security/audit-allowlist.json accepts it with a reason. Needs
 * the registry, so it runs in CI only, not in scripts/verify-ci.sh, which must
 * work offline.
 */

const GATED = new Set(['high', 'critical']);

/** Advisories from `pnpm audit --json` that fail the gate, and accepted ones past review. */
export function judge(report, allowlist, today = new Date().toISOString().slice(0, 10)) {
  const accepted = new Map((allowlist.accepted ?? []).map((entry) => [entry.id, entry]));
  const failing = [];
  const overdue = [];
  for (const advisory of Object.values(report.advisories ?? {})) {
    if (!GATED.has(advisory.severity)) continue;
    const id = advisory.github_advisory_id ?? String(advisory.id);
    const entry = accepted.get(id);
    if (!entry) {
      failing.push({ id, severity: advisory.severity, module: advisory.module_name, title: advisory.title, patched: advisory.patched_versions });
    } else if (entry.reviewBy && entry.reviewBy < today) {
      overdue.push({ id, module: advisory.module_name, reviewBy: entry.reviewBy });
    }
  }
  return { failing, overdue };
}

function main() {
  const root = resolve(import.meta.dirname, '..');
  const audit = spawnSync('pnpm', ['audit', '--prod', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  let report;
  try {
    report = JSON.parse(audit.stdout);
  } catch {
    console.error('pnpm audit returned no JSON (is the registry reachable?).');
    console.error(audit.stderr.slice(0, 2000));
    process.exit(2);
  }
  const allowlist = JSON.parse(readFileSync(resolve(root, 'docs/security/audit-allowlist.json'), 'utf8'));
  const { failing, overdue } = judge(report, allowlist);
  for (const item of overdue) console.warn(`Accepted advisory ${item.id} (${item.module}) was due for review on ${item.reviewBy}.`);
  if (failing.length > 0) {
    for (const item of failing) console.error(`${item.severity}: ${item.module} ${item.id} ${item.title} (fixed in ${item.patched})`);
    console.error('New high or critical advisories in production dependencies. Upgrade, or accept one in docs/security/audit-allowlist.json with a reason.');
    process.exit(1);
  }
  console.log(`Audit gate passed: ${report.metadata?.vulnerabilities ? JSON.stringify(report.metadata.vulnerabilities) : 'no summary'}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
