#!/usr/bin/env node
// Lists admin and member screens that no component test imports (P08
// acceptance 4). A screen is every .tsx file under apps/{admin-web,member-pwa}/src/screens,
// except test folders and the shared helper modules (`shared.tsx`, test
// `harness.tsx`), which render no screen of their own. A screen is tested when
// at least one *.test.tsx/ts file in the same app imports it directly.
// Mocking a screen (`vi.mock('../Home')`) replaces it, so it does not count,
// and neither does an import inside a comment. Tests: untested-screens.test.mjs.
//
//   node scripts/untested-screens.mjs        prints untested screens, exit 1 if any
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const APPS = ['apps/admin-web', 'apps/member-pwa'];
const HELPERS = new Set(['shared.tsx', 'harness.tsx']);

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

function resolveImport(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), specifier);
  for (const candidate of [base, `${base}.tsx`, `${base}.ts`, join(base, 'index.tsx'), join(base, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** Static and dynamic imports only: `vi.mock('…')` swaps a module out, it does not render it. */
const IMPORT = /(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;

/** Block comments, and line comments that start a line or follow whitespace (not the `//` in `http://`). */
function withoutComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
}

/**
 * Screens no test in their app imports, as paths relative to `root`.
 * Throws when no screen is found at all: a renamed folder must fail the gate,
 * not pass it as "all 0 screens are tested".
 */
export function untestedScreens(root = ROOT, apps = APPS) {
  const untested = [];
  let screens = 0;
  for (const app of apps) {
    const src = join(root, app, 'src');
    const files = walk(src);
    const screenFiles = files.filter(
      (file) => file.startsWith(join(src, 'screens')) && file.endsWith('.tsx') && !file.includes('/__tests__/') && !file.endsWith('.test.tsx') && !HELPERS.has(file.split('/').pop()),
    );
    const imported = new Set();
    for (const test of files.filter((file) => /\.test\.tsx?$/.test(file))) {
      const source = withoutComments(readFileSync(test, 'utf8'));
      for (const match of source.matchAll(IMPORT)) {
        const target = resolveImport(test, match[1]);
        if (target) imported.add(target);
      }
    }
    for (const screen of screenFiles.sort()) {
      screens += 1;
      if (!imported.has(screen)) untested.push(relative(root, screen));
    }
  }
  if (screens === 0) throw new Error(`Found no screens under ${apps.map((app) => `${app}/src/screens`).join(', ')}.`);
  return { screens, untested };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let result;
  try {
    result = untestedScreens();
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    process.exit(1);
  }
  for (const screen of result.untested) console.log(screen);
  if (result.untested.length > 0) {
    console.error(`\n${result.untested.length} of ${result.screens} screens have no component test importing them.`);
    process.exit(1);
  }
  console.error(`All ${result.screens} screens have a component test.`);
}
