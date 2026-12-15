// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * S12 (K-73): a value imported from the `@shark/contracts` index, or from a
 * schema subpath, brings Zod and every schema that file re-exports into the
 * bundle, because a Zod schema is a function call the bundler cannot drop.
 * That put about 34 KiB (gzipped) of Zod and schemas into the member app's
 * entry chunk, on the sign-in screen's critical path. The app never validates
 * with Zod itself: types come in with `import type`, and the few runtime
 * values it needs (channel names, the error reporter, privacy correction
 * fields) from the Zod-free `@shark/contracts/browser`.
 */
const srcRoot = resolve(import.meta.dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' || name === 'test' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Every import statement, folded onto one line. */
function imports(code: string): string[] {
  return [...code.matchAll(/^import\s[\s\S]*?from\s+['"][^'"]+['"];?/gm)].map((m) => m[0].replace(/\s+/g, ' '));
}

describe('member app imports no Zod at run time', () => {
  it('imports from @shark/contracts (other than /browser) are type-only, and nothing imports zod', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(srcRoot)) {
      for (const statement of imports(readFileSync(file, 'utf8'))) {
        const from = /from ['"]([^'"]+)['"]/.exec(statement)?.[1] ?? '';
        const contracts = from === '@shark/contracts' || (from.startsWith('@shark/contracts/') && from !== '@shark/contracts/browser');
        if ((contracts || from === 'zod') && !statement.startsWith('import type ')) {
          offenders.push(`${relative(srcRoot, file)}: ${statement}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
