import { and, eq, isNull } from 'drizzle-orm';
import { db, schema, sqlite } from './client.js';
import { withTenant } from './tenant-scope.js';
import { hashPassword } from '../lib/crypto.js';
import { runtimeConfig } from '../lib/config.js';

/**
 * Gives every active seeded Shark Fitness member who has no password the same
 * demo password, so each end-to-end spec that changes member data (bookings,
 * waitlist, credits, photos, payments) can sign in as its own SAMPLE member
 * and parallel workers never act as the same person (e2e/support/accounts.ts).
 * The demo seed gives only two members a password.
 *
 *   SHARK_E2E_FIXTURES=true tsx src/db/e2e-accounts.ts <password>
 *
 * Run by e2e/global-setup.ts against the run's temporary database before the
 * server starts. It writes to the database named by SHARK_DB and nothing
 * else, is not reachable over HTTP, and only ever touches the SAMPLE tenant
 * the demo seed creates (`ten_shark`): a gym made by `pnpm db:bootstrap` has
 * its own generated id and is never matched. Never point it at a database
 * real people use.
 */
const SAMPLE_TENANT_ID = 'ten_shark';

export function giveSeededMembersPassword(password: string): number {
  const hash = hashPassword(password);
  // One statement carries every condition, so nothing can change between choosing a row and writing it.
  // `active` only: erasure and a deletion request leave deletedAt empty, and an invited, disabled or
  // legally held account cannot sign in, so a credential there is a credential nobody should hold.
  const result = withTenant(SAMPLE_TENANT_ID, () => db
    .update(schema.users)
    .set({ passwordHash: hash })
    .where(
      and(
        eq(schema.users.tenantId, SAMPLE_TENANT_ID),
        eq(schema.users.role, 'member'),
        eq(schema.users.accountState, 'active'),
        isNull(schema.users.passwordHash),
        isNull(schema.users.deletedAt),
      ),
    )
    .run(), 'e2e fixture');
  return result.changes;
}

if (process.argv[1]?.endsWith('e2e-accounts.ts')) {
  // The production image ships src/ with SHARK_DB set: only the end-to-end
  // setup, which passes this to its fixture scripts and never to the server,
  // may run it.
  if (!runtimeConfig.e2eFixtures) {
    console.error('e2e-accounts.ts gives SAMPLE members a known password and runs only for an end-to-end run (SHARK_E2E_FIXTURES=true, set by e2e/global-setup.ts).');
    process.exit(2);
  }
  const password = process.argv[2];
  if (!password) {
    console.error('usage: e2e-accounts.ts <password>');
    process.exit(2);
  }
  // Never print the password.
  console.log(`e2e accounts: ${giveSeededMembersPassword(password)} members can sign in`);
  sqlite.close();
}
