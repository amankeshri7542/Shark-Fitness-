import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
