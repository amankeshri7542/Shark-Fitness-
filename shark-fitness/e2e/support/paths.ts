import { resolve } from 'node:path';

export const E2E_ROOT = resolve(import.meta.dirname, '..');
export const WORKSPACE_ROOT = resolve(E2E_ROOT, '..');
export const API_ROOT = resolve(WORKSPACE_ROOT, 'apps/api');
/**
 * Run state (server pid, TOTP steps used, the owner's saved session). One
 * directory per run; SHARK_E2E_STATE_DIR moves it, so two checkouts or two
 * runs on one machine do not share it.
 */
export const STATE_DIR = resolve(E2E_ROOT, process.env.SHARK_E2E_STATE_DIR ?? '.state');
/** Where global setup records the server it started, for teardown. */
export const STATE_FILE = resolve(STATE_DIR, 'run.json');
/** The demo owner's signed-in browser state (cookies), made once per run. */
export const OWNER_STATE = resolve(STATE_DIR, 'owner.json');
/** Accessibility scan results: one JSON line per scanned page, per worker. */
export const A11Y_DIR = resolve(STATE_DIR, 'a11y');
/** The merged accessibility report (reported, not gating; P11 gates it). */
export const A11Y_REPORT = resolve(E2E_ROOT, 'reports/a11y.json');

export interface RunState {
  pid: number;
  tempDir: string;
  baseURL: string;
  serverLog: string;
  database: string;
  ownerTotpSecret: string;
}
