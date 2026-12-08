import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import type { Page, TestInfo } from '@playwright/test';
import { A11Y_DIR, A11Y_REPORT } from './paths';

/**
 * Accessibility scans (PRD 02 §14.1 "Accessibility tests"; P08). Every page a
 * spec leaves open is scanned with axe when the spec ends (support/fixtures.ts),
 * and a spec may scan a screen mid-flow with `scanA11y`. Results are reported
 * in e2e/reports/a11y.json, not gating: P11 fixes the findings and makes it a gate.
 */
export interface A11yViolation {
  id: string;
  impact: string | null;
  help: string;
  helpUrl: string;
  nodes: number;
  targets: string[];
}

export interface A11yScan {
  project: string;
  spec: string;
  url: string;
  label: string | null;
  violations: A11yViolation[];
}

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

export async function scanA11y(page: Page, testInfo: TestInfo, label: string | null = null): Promise<void> {
  if (page.isClosed()) return;
  const url = page.url();
  if (!/^https?:/.test(url)) return;
  let violations: A11yViolation[];
  try {
    const result = await new AxeBuilder({ page }).withTags(TAGS).analyze();
    violations = result.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact ?? null,
      help: violation.help,
      helpUrl: violation.helpUrl,
      nodes: violation.nodes.length,
      targets: violation.nodes.slice(0, 5).map((node) => node.target.join(' ')),
    }));
  } catch {
    // The page navigated or closed mid-scan; the next scan covers it.
    return;
  }
  const scan: A11yScan = {
    project: testInfo.project.name,
    spec: testInfo.titlePath.slice(1).join(' › '),
    url: new URL(url).pathname,
    label,
    violations,
  };
  mkdirSync(A11Y_DIR, { recursive: true });
  appendFileSync(resolve(A11Y_DIR, `worker-${testInfo.workerIndex}.jsonl`), `${JSON.stringify(scan)}\n`);
}

/** Merges the workers' scans into e2e/reports/a11y.json (global teardown). */
export function writeA11yReport(): void {
  if (!existsSync(A11Y_DIR)) return;
  const scans: A11yScan[] = [];
  for (const file of readdirSync(A11Y_DIR)) {
    for (const line of readFileSync(resolve(A11Y_DIR, file), 'utf8').split('\n')) if (line) scans.push(JSON.parse(line) as A11yScan);
  }
  const byRule = new Map<string, { impact: string | null; help: string; helpUrl: string; pages: Set<string>; nodes: number }>();
  for (const scan of scans) {
    for (const violation of scan.violations) {
      const rule = byRule.get(violation.id) ?? { impact: violation.impact, help: violation.help, helpUrl: violation.helpUrl, pages: new Set<string>(), nodes: 0 };
      rule.pages.add(scan.url);
      rule.nodes += violation.nodes;
      byRule.set(violation.id, rule);
    }
  }
  const pages = new Set(scans.map((scan) => scan.url));
  const report = {
    generatedAt: new Date().toISOString(),
    gating: false,
    note: 'Reported, not gating (P08). P11 fixes these and makes the scan a gate.',
    standard: TAGS,
    pagesScanned: pages.size,
    scans: scans.length,
    scansWithViolations: scans.filter((scan) => scan.violations.length > 0).length,
    rules: [...byRule.entries()]
      .map(([id, rule]) => ({ id, impact: rule.impact, help: rule.help, helpUrl: rule.helpUrl, pages: [...rule.pages].sort(), nodes: rule.nodes }))
      .sort((a, b) => b.pages.length - a.pages.length),
    results: scans,
  };
  mkdirSync(dirname(A11Y_REPORT), { recursive: true });
  writeFileSync(A11Y_REPORT, `${JSON.stringify(report, null, 2)}\n`);
}
