import { setUnscopedPolicy } from '../../db/tenant-scope.js';

/**
 * Test fixture code (inserting a member, reading a row back to assert on it)
 * acts as the database administrator, like the seed. This only covers code
 * outside a scope: every `app.request(...)` still opens its own request scope,
 * which stays fail-closed until the session binds a tenant (ADR 0006), and
 * `tenant-scope-entrypoints.integration.test.ts` runs the entry points with the
 * server's `deny` policy.
 */
setUnscopedPolicy('system', 'test fixtures');
