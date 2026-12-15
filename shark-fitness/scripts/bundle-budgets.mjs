import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

/**
 * Bundle budgets for the console and the member app (S11), beside the
 * website's own (apps/website/src/built-site.test.ts). Reads the built `dist`
 * and measures, gzipped: what the first page load fetches (the entry script,
 * its modulepreloads and stylesheets named in index.html), every script, and
 * the largest lazily loaded chunk. The budgets in scripts/bundle-budgets.json
 * are engineering numbers: the S11 measurement plus headroom, written down so
 * a regression is a decision rather than a drift. Offline; runs after build.
 */

const root = resolve(import.meta.dirname, '..');
const kib = (bytes) => Math.round((bytes / 1024) * 10) / 10;

export function measure(dist, base) {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const initialFiles = new Set();
  for (const match of html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)) {
    const url = match[1];
    const relative = url.startsWith(base) ? url.slice(base.length) : url.replace(/^\//, '');
    initialFiles.add(relative);
  }
  const gz = (file) => gzipSync(readFileSync(join(dist, file))).length;
  const assets = readdirSync(join(dist, 'assets')).filter((name) => statSync(join(dist, 'assets', name)).isFile());
  const scripts = assets.filter((name) => name.endsWith('.js')).map((name) => `assets/${name}`);
  const initial = [...initialFiles].filter((file) => scripts.includes(file) || file.endsWith('.css'));
  const initialBytes = initial.reduce((sum, file) => sum + gz(file), 0);
  const allScriptBytes = scripts.reduce((sum, file) => sum + gz(file), 0);
  const lazy = scripts.filter((file) => !initialFiles.has(file)).map((file) => ({ file, bytes: gz(file) })).sort((a, b) => b.bytes - a.bytes);
  return {
    initialKiB: kib(initialBytes),
    allScriptsKiB: kib(allScriptBytes),
    largestLazyKiB: kib(lazy[0]?.bytes ?? 0),
    largestLazyFile: lazy[0]?.file ?? null,
    initialFiles: initial.length,
  };
}

export function overBudget(measured, budget) {
  return Object.entries(budget)
    .filter(([key]) => key.endsWith('KiB'))
    .filter(([key, limit]) => measured[key] > limit)
    .map(([key, limit]) => `${key} ${measured[key]} KiB > ${limit} KiB`);
}

function main() {
  const budgets = JSON.parse(readFileSync(resolve(root, 'scripts/bundle-budgets.json'), 'utf8'));
  let failed = false;
  for (const [app, config] of Object.entries(budgets.apps)) {
    const dist = resolve(root, config.dist);
    try {
      statSync(join(dist, 'index.html'));
    } catch {
      console.error(`${app}: ${config.dist}/index.html is missing; build first (pnpm build).`);
      failed = true;
      continue;
    }
    const measured = measure(dist, config.base);
    const problems = overBudget(measured, config.budget);
    console.log(`${app}: first load ${measured.initialKiB} KiB, all scripts ${measured.allScriptsKiB} KiB, largest lazy chunk ${measured.largestLazyKiB} KiB (${measured.largestLazyFile}), gzipped`);
    for (const problem of problems) console.error(`  over budget: ${problem}`);
    if (problems.length) failed = true;
  }
  if (failed) process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
