// Run by global-setup.ts with the E2E server's environment (SHARK_DB = the
// run's temporary database), before the server starts:
//
//   node --import tsx <this file> <password>
//
// The demo seed gives only Aman and Rohit a password. Specs that change a
// member's data (bookings, waitlist, credits, photos, payments) each sign in
// as their own seeded member (support/accounts.ts), so parallel workers never
// touch the same person. This gives every other active Shark Fitness member
// login the same demo password. It writes to the database named by SHARK_DB
// and nothing else; never run it against a database real people use.
import { and, eq, isNull } from 'drizzle-orm';
import { db, schema, sqlite } from '../../apps/api/src/db/client.js';
import { hashPassword } from '../../apps/api/src/lib/crypto.js';

const password = process.argv[2];
if (!password) {
  console.error('Usage: seed-accounts.ts <password>');
  process.exit(2);
}
const members = db
  .select({ id: schema.users.id, email: schema.users.email })
  .from(schema.users)
  .where(and(eq(schema.users.tenantId, 'ten_shark'), eq(schema.users.role, 'member'), isNull(schema.users.passwordHash), isNull(schema.users.deletedAt)))
  .all();
const hash = hashPassword(password);
for (const member of members) db.update(schema.users).set({ passwordHash: hash }).where(eq(schema.users.id, member.id)).run();
console.log(`e2e accounts: ${members.length} members can sign in`);
sqlite.close();
