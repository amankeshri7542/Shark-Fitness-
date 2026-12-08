import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** e2e/audit */
export const AUDIT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const WORKSPACE_ROOT = resolve(AUDIT_ROOT, '../..');
/** docs/ux-audit: the committed deliverables. */
export const DOCS_DIR = resolve(WORKSPACE_ROOT, 'docs/ux-audit');
/** Compact machine-readable results the report is generated from (committed). */
export const DATA_DIR = resolve(DOCS_DIR, 'data');

/**
 * Screenshots and raw tool output are not committed (PNG and full axe /
 * Lighthouse reports are large). They go beside the tooling in
 * `e2e/audit/.out/screens` (git-ignored) unless SHARK_AUDIT_SCREENS_DIR names
 * another folder.
 */
export const SCREENS_DIR = process.env.SHARK_AUDIT_SCREENS_DIR
  ? resolve(process.env.SHARK_AUDIT_SCREENS_DIR)
  : resolve(AUDIT_ROOT, '.out/screens');

/**
 * How a screenshot is cited in the data files, the report and findings.json:
 * `screens/<path under SCREENS_DIR>`, so a citation means the same file on any
 * machine, wherever its screens folder is.
 */
export const SCREENS_PREFIX = 'screens/';

/** `screens/member/home/390x844-dark.png` → the file on this machine. */
export function screenshotFile(cited) {
  return resolve(SCREENS_DIR, String(cited).slice(SCREENS_PREFIX.length));
}
