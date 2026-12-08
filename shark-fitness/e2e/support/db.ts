import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { API_ROOT } from './paths';

/**
 * Direct writes to the run's temporary database, for set-up a browser cannot
 * do in a test's time budget (making a session's last password check five
 * minutes old). Never used to assert product behaviour.
 */
type Statement = { run: (...params: unknown[]) => unknown };
type Database = { prepare: (sql: string) => Statement; close: () => void };
const open = createRequire(resolve(API_ROOT, 'package.json'))('better-sqlite3') as new (path: string) => Database;

export function ageReauthentication(email: string, minutes = 6): void {
  const db = new open(process.env.SHARK_E2E_DATABASE!);
  try {
    db.prepare(
      `update sessions set reauthenticated_at = ? where revoked_at is null and user_id in (select id from users where email = ?)`,
    ).run(Date.now() - minutes * 60_000, email);
  } finally {
    db.close();
  }
}

/**
 * What the server knows about one person's sessions, for the message of a
 * failed set-up step (a saved session the server refused). Read-only.
 */
export function describeSessions(email: string): string {
  type Reader = { prepare: (sql: string) => { all: (...params: unknown[]) => unknown[] }; close: () => void };
  const db = new (open as unknown as new (path: string) => Reader)(process.env.SHARK_E2E_DATABASE!);
  try {
    const now = Date.now();
    const age = (value: unknown): string => (typeof value === 'number' ? `${Math.round((now - value) / 1000)}s ago` : String(value));
    const sessions = db
      .prepare(
        `select s.id, s.created_at, s.last_seen_at, s.last_active_at, s.reauthenticated_at, s.revoked_at, s.expires_at, s.mfa_state
         from sessions s join users u on u.id = s.user_id where u.email = ? order by s.created_at`,
      )
      .all(email) as Array<Record<string, unknown>>;
    const policy = db.prepare(`select t.policy from tenants t join users u on u.tenant_id = t.id where u.email = ?`).all(email) as Array<{ policy: string }>;
    return [
      `tenant policy: ${policy[0]?.policy ?? '(none)'}`,
      ...sessions.map(
        (s) =>
          `session ${String(s.id).slice(-6)}: created ${age(s.created_at)}, seen ${age(s.last_seen_at)}, active ${age(s.last_active_at)}, reauth ${age(s.reauthenticated_at)}, revoked ${age(s.revoked_at)}, expires ${age(s.expires_at)}, mfa ${String(s.mfa_state)}`,
      ),
    ].join('\n');
  } finally {
    db.close();
  }
}
