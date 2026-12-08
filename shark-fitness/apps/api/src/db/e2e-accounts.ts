import { and, eq, isNull } from 'drizzle-orm';
import { db, schema, sqlite } from './client.js';
import { hashPassword } from '../lib/crypto.js';

/**
 * Gives every seeded Shark Fitness member who has no password the same demo
 * password, so each end-to-end spec that changes member data (bookings,
 * waitlist, credits, photos, payments) can sign in as its own SAMPLE member
 * and parallel workers never act as the same person (e2e/support/accounts.ts).
 * The demo seed gives only two members a password.
 *
 *   tsx src/db/e2e-accounts.ts <password>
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
  const tenantId = SAMPLE_TENANT_ID;
  const members = db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(and(eq(schema.users.tenantId, tenantId), eq(schema.users.role, 'member'), isNull(schema.users.passwordHash), isNull(schema.users.deletedAt)))
    .all();
  const hash = hashPassword(password);
  for (const member of members) {
    db.update(schema.users)
      .set({ passwordHash: hash })
      .where(and(eq(schema.users.tenantId, tenantId), eq(schema.users.id, member.id)))
      .run();
  }
  return members.length;
}

if (process.argv[1]?.endsWith('e2e-accounts.ts')) {
  const password = process.argv[2];
  if (!password) {
    console.error('usage: e2e-accounts.ts <password>');
    process.exit(2);
  }
  // Never print the password.
  console.log(`e2e accounts: ${giveSeededMembersPassword(password)} members can sign in`);
  sqlite.close();
}
