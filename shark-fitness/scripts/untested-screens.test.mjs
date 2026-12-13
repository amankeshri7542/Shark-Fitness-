// Tests for scripts/untested-screens.mjs, the CI gate "every screen has a
// component test" (ENGINEERING-STANDARDS §8). Run: node --test scripts/*.test.mjs
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { untestedScreens } from './untested-screens.mjs';

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A throwaway monorepo with one app: `files` maps paths under apps/web/src to source. */
function project(files) {
  const root = mkdtempSync(join(tmpdir(), 'untested-screens-'));
  roots.push(root);
  for (const [path, source] of Object.entries(files)) {
    const file = join(root, 'apps/web/src', path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
  }
  return root;
}

describe('untested screens gate', () => {
  it('a screen a test imports is tested', () => {
    const root = project({
      'screens/Home.tsx': 'export default function Home() { return null; }',
      'screens/__tests__/Home.test.tsx': "import Home from '../Home';\nit('renders', () => Home);",
    });
    assert.deepEqual(untestedScreens(root, ['apps/web']), { screens: 1, untested: [] });
  });

  it('a screen a test only mocks is not tested (vi.mock replaces it, so nothing of it renders)', () => {
    const root = project({
      'screens/Home.tsx': 'export default function Home() { return null; }',
      'screens/Pass.tsx': 'export default function Pass() { return null; }',
      'screens/__tests__/Pass.test.tsx': "import Pass from '../Pass';\nvi.mock('../Home', () => ({ default: () => null }));",
    });
    assert.deepEqual(untestedScreens(root, ['apps/web']).untested, ['apps/web/src/screens/Home.tsx']);
  });

  it('an import that is commented out does not count', () => {
    const root = project({
      'screens/Home.tsx': 'export default function Home() { return null; }',
      'screens/__tests__/Home.test.tsx': "// import Home from '../Home';\n/* import Home from '../Home'; */\nit('todo', () => {});",
    });
    assert.deepEqual(untestedScreens(root, ['apps/web']).untested, ['apps/web/src/screens/Home.tsx']);
  });

  it('a URL inside a string is not mistaken for a comment', () => {
    const root = project({
      'screens/Home.tsx': 'export default function Home() { return null; }',
      'screens/__tests__/Home.test.tsx': "const url = 'http://localhost/app'; import Home from '../Home';",
    });
    assert.deepEqual(untestedScreens(root, ['apps/web']).untested, []);
  });

  it('finding no screens at all is an error, not "all 0 screens are tested"', () => {
    const root = project({ 'lib/api.ts': 'export {};' });
    assert.throws(() => untestedScreens(root, ['apps/web']), /no screens/i);
  });
});
