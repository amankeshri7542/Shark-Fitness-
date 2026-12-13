/**
 * Prints the tenant guard SQL (ADR 0006) in drizzle's migration format.
 *
 *   pnpm exec drizzle-kit generate --custom --name tenant_guards_<change>
 *   pnpm -F @shark/api db:tenant-guards > ../../infrastructure/migrations/<that file>.sql
 *
 * Every statement is `IF NOT EXISTS`, so a new migration may carry the full
 * set: guards that exist are skipped and only the new table's or column's are
 * created. tenant-guards.integration.test.ts fails until that has been done.
 */
import { tenantGuardStatements } from '../src/db/tenant-guards.js';

process.stdout.write(`${tenantGuardStatements().join(';\n--> statement-breakpoint\n')};\n`);
