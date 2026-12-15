import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderOpenApiYaml } from '../src/openapi/document.js';

/**
 * Writes docs/api/openapi.yaml from the zod contracts (S09).
 * `--check` exits 1 when the committed file is out of date instead.
 */
const target = fileURLToPath(new URL('../../../docs/api/openapi.yaml', import.meta.url));
const yaml = renderOpenApiYaml();

if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(target, 'utf8');
  } catch {
    // missing counts as out of date
  }
  if (current !== yaml) {
    console.error('docs/api/openapi.yaml is out of date. Run `pnpm -F @shark/api openapi:generate`.');
    process.exit(1);
  }
  console.log('docs/api/openapi.yaml is up to date.');
} else {
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, yaml);
  console.log(`wrote ${target}`);
}
