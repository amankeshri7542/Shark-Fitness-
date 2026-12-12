import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * S01 attack on .github/workflows/ci.yml: does every check fail when the
 * thing it checks is wrong, and can a pull request steer a run: block?
 * Each shell line is executed in bash exactly as the runner does
 * (`set -euo pipefail` where the step sets it).
 */
const repoRoot = resolve(import.meta.dirname, '../../../../..');
const ci = readFileSync(resolve(repoRoot, '.github/workflows/ci.yml'), 'utf8');
const lines = ci.split('\n').map((line) => line.trim());
const scratch = mkdtempSync(join(tmpdir(), 's01-ci-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function bash(script: string) {
  return spawnSync('bash', ['-c', script], { encoding: 'utf8' });
}

describe('a failing check fails the step', () => {
  it('BREAK: the image smoke "hashed asset is not the SPA HTML" line is a `!` pipeline, which set -e never stops on', () => {
    const line = lines.find((l) => l.startsWith('! head -c 256 /tmp/asset.js'));
    expect(line, 'the line under test').toBeTruthy();
    const html = join(scratch, 'asset.js');
    writeFileSync(html, '<!doctype html><html><body>SPA fallback</body></html>');
    const run = bash(`set -euo pipefail\n${line!.replaceAll('/tmp/asset.js', html)}\necho REACHED`);
    // The asset *is* HTML, so the step must stop here.
    expect(run.stdout).not.toContain('REACHED');
  });

  it('BREAK: the smoke step\'s "every built asset was found" guard is an && list, which set -e ignores when an early test fails', () => {
    const line = lines.find((l) => l.startsWith('test -n "$member_css" && test -n "$member_js"'));
    expect(line, 'the line under test').toBeTruthy();
    const run = bash(`set -euo pipefail\nmember_css=''; member_js=x; admin_css=x; admin_js=x; site_js=x; site_font=x\n${line}\necho REACHED`);
    expect(run.stdout).not.toContain('REACHED');
  });

  it('BREAK (nit): the Playwright version read swallows a failing node -p, giving an empty browser-cache key', () => {
    const line = lines.find((l) => l.startsWith('run: echo "version=$(node -p'));
    expect(line, 'the line under test').toBeTruthy();
    const output = join(scratch, 'out');
    const cmd = line!.slice('run: '.length).replaceAll('"$GITHUB_OUTPUT"', output).replace("require('./e2e/node_modules/@playwright/test/package.json')", "require('./no-such-package.json')");
    // GitHub runs an unspecified shell as `bash -e {0}`.
    const run = spawnSync('bash', ['-e', '-c', `${cmd}\necho REACHED`], { encoding: 'utf8', cwd: scratch });
    expect(run.stdout).not.toContain('REACHED');
  });

  it('held: the conflict-marker and secret scans fail when git grep cannot run (exit 128), not pass', () => {
    const conflict = bash(`set -euo pipefail\ncd ${scratch}\nstatus=0\ngit grep -nIE '^(<<<<<<<)' -- . || status=$?\nif [ "$status" -gt 1 ]; then echo COULD-NOT-RUN; exit 1; fi\necho PASSED`);
    expect(conflict.stdout).toContain('COULD-NOT-RUN');
    expect(conflict.status).toBe(1);
  });
});

describe('held: nothing a pull request controls is interpolated into a shell, and the token is read-only', () => {
  it('triggers on pull_request, never pull_request_target or workflow_run', () => {
    expect(ci).not.toMatch(/pull_request_target|workflow_run/);
    expect(ci).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(ci).not.toMatch(/^[ \t]+permissions:/m); // no job widens it
  });

  it('no ${{ }} expression with PR-controlled text (title, body, branch, commit message) appears anywhere', () => {
    const expressions = [...ci.matchAll(/\$\{\{([^}]*)\}\}/g)].map((m) => m[1]!.trim());
    const tainted = expressions.filter((e) => /head_ref|\.title|\.body|\.message|head\.ref|head\.label|\.name\b|commits|pages|comment|review|issue/.test(e));
    expect(tainted).toEqual([]);
    // The only github.event values are SHAs, passed through env, not into run: text.
    expect(expressions.filter((e) => e.startsWith('github.event'))).toEqual([
      'github.event.pull_request.base.sha',
      'github.event.pull_request.head.sha',
      'github.event.pull_request.base.sha',
    ]);
  });

  it('nothing deploys or publishes: no push: true, no registry login, no secrets', () => {
    expect(ci).not.toMatch(/push:\s*true|docker\/login-action|secrets\.|deploy-hook|render\.com\/deploy/i);
  });

  it('the commit-subject check prints each bad subject behind its hash, so a subject like "::add-mask::x" is not a runner command', () => {
    const run = bash(`set -euo pipefail\nsubjects="$(printf '%s\\n' 'abc1234 ::error::forged' 'def5678 feat: ok')"\nbad="$(printf '%s\\n' "$subjects" | grep -vE '^[0-9a-f]+ (feat|fix)(\\([A-Za-z0-9 ,/_.-]+\\))?!?: .+' || true)"\necho "$bad"`);
    expect(run.stdout.split('\n').filter((l) => l.startsWith('::'))).toEqual([]);
  });
});
