import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { db, schema, sqlite } from '../db/client.js';
import { giveSeededMembersPassword } from '../db/e2e-accounts.js';
import { verifyPassword } from '../lib/crypto.js';

/**
 * The end-to-end fixture that gives seeded members a sign-in password
 * (src/db/e2e-accounts.ts). It writes credentials, so its reach is pinned
 * here: the SAMPLE tenant's active members who have no password, and nobody else.
 * Each test runs inside a transaction that is rolled back, so the shared test
 * database is left exactly as the seed made it.
 */
type Row = { id: string; tenantId: string; role: string; accountState: string; passwordHash: string | null; deletedAt: number | null };
const users = (): Row[] =>
  db
    .select({ id: schema.users.id, tenantId: schema.users.tenantId, role: schema.users.role, accountState: schema.users.accountState, passwordHash: schema.users.passwordHash, deletedAt: schema.users.deletedAt })
    .from(schema.users)
    .all();

describe('e2e member-password fixture', () => {
  beforeEach(() => sqlite.exec('BEGIN'));
  afterEach(() => sqlite.exec('ROLLBACK'));

  it('gives the password to SAMPLE members who had none, and says how many', () => {
    const before = users();
    const eligible = before.filter((u) => u.tenantId === 'ten_shark' && u.role === 'member' && u.accountState === 'active' && u.passwordHash === null && u.deletedAt === null);
    expect(eligible.length).toBeGreaterThan(10);

    expect(giveSeededMembersPassword('fixture-password-1')).toBe(eligible.length);

    const after = new Map(users().map((u) => [u.id, u]));
    for (const user of eligible) expect(verifyPassword('fixture-password-1', after.get(user.id)!.passwordHash!)).toBe(true);
  });

  it('never touches another tenant, staff, a deleted account or a password that already exists', () => {
    // A deleted SAMPLE member with no password: must stay without one.
    const victim = users().find((u) => u.tenantId === 'ten_shark' && u.role === 'member' && u.passwordHash === null && u.deletedAt === null)!;
    db.update(schema.users).set({ deletedAt: 1 }).where(eq(schema.users.id, victim.id)).run();
    const before = users();
    const untouchable = before.filter((u) => u.tenantId !== 'ten_shark' || u.role !== 'member' || u.passwordHash !== null || u.deletedAt !== null);
    expect(untouchable.some((u) => u.tenantId !== 'ten_shark')).toBe(true);
    expect(untouchable.some((u) => u.tenantId === 'ten_shark' && u.role !== 'member')).toBe(true);
    expect(untouchable.some((u) => u.tenantId === 'ten_shark' && u.role === 'member' && u.passwordHash !== null)).toBe(true);

    giveSeededMembersPassword('fixture-password-2');

    const after = new Map(users().map((u) => [u.id, u]));
    for (const user of untouchable) expect(after.get(user.id)!.passwordHash, `${user.tenantId} ${user.role} ${user.id}`).toBe(user.passwordHash);
    expect(after.get(victim.id)!.passwordHash).toBeNull();
  });

  it('never gives a password to an account that cannot sign in: invited, disabled, erased or on its way out', () => {
    // Erasure (services/privacy.ts) and a deletion request leave deletedAt empty; the account state says it.
    const states = ['invited', 'disabled', 'deletion_requested', 'anonymized', 'erased', 'legal_hold'];
    const victims = users()
      .filter((u) => u.tenantId === 'ten_shark' && u.role === 'member' && u.passwordHash === null && u.deletedAt === null && u.accountState === 'active')
      .slice(0, states.length);
    expect(victims).toHaveLength(states.length);
    victims.forEach((victim, i) => db.update(schema.users).set({ accountState: states[i]! }).where(eq(schema.users.id, victim.id)).run());

    giveSeededMembersPassword('fixture-password-4');

    const after = new Map(users().map((u) => [u.id, u]));
    for (const victim of victims) expect(after.get(victim.id)!.passwordHash, `${after.get(victim.id)!.accountState} ${victim.id}`).toBeNull();
  });

  it('is idempotent: a second run finds nobody left to change', () => {
    giveSeededMembersPassword('fixture-password-3');
    const first = new Map(users().map((u) => [u.id, u.passwordHash]));
    expect(giveSeededMembersPassword('another-password')).toBe(0);
    for (const user of users()) expect(user.passwordHash).toBe(first.get(user.id));
  });
});

/**
 * [S01-ADV] The command line is the only way the fixture runs, and the image
 * ships src/ with SHARK_DB set, so the command refuses unless the end-to-end
 * setup asked for it (SHARK_E2E_FIXTURES=true, given to the fixture scripts
 * only, never to the server). Run against a copy of the test database.
 */
describe('e2e member-password fixture, run from the command line', () => {
  const apiRoot = resolve(import.meta.dirname, '../..');
  const passwordless = (file: string): number => {
    const copy = new Database(file, { readonly: true });
    try {
      return (copy.prepare("select count(*) as n from users where tenant_id = 'ten_shark' and role = 'member' and password_hash is null").get() as { n: number }).n;
    } finally {
      copy.close();
    }
  };
  const run = (database: string, extra: Record<string, string>) => {
    const env: Record<string, string | undefined> = { ...process.env, SHARK_DB: database, ...extra };
    if (!('SHARK_E2E_FIXTURES' in extra)) delete env.SHARK_E2E_FIXTURES;
    return spawnSync(process.execPath, ['--import', 'tsx', 'src/db/e2e-accounts.ts', 'fixture-cli-password'], { cwd: apiRoot, env, encoding: 'utf8' });
  };

  it('refuses to write anything unless the end-to-end setup asked for it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shark-e2e-accounts-'));
    try {
      const database = join(dir, 'shark.db');
      await sqlite.backup(database);
      const before = passwordless(database);
      expect(before).toBeGreaterThan(10);

      const refused = run(database, {});
      expect(refused.status, refused.stdout + refused.stderr).toBe(2);
      expect(refused.stderr).toContain('SHARK_E2E_FIXTURES');
      expect(passwordless(database)).toBe(before);

      const wrongValue = run(database, { SHARK_E2E_FIXTURES: '1' });
      expect(wrongValue.status).toBe(2);
      expect(passwordless(database)).toBe(before);

      const asked = run(database, { SHARK_E2E_FIXTURES: 'true' });
      expect(asked.status, asked.stdout + asked.stderr).toBe(0);
      expect(passwordless(database)).toBeLessThan(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
