import { is } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as schema from './schema/index.js';
import { PLATFORM_ACTOR_COLUMNS, TENANT_REFERENCES } from './tenant-references.js';

/**
 * The database's own tenant guards, generated from the schema and the
 * reference registry (ADR 0006). The SQL is committed as forward-only
 * migrations (`pnpm -F @shark/api db:tenant-guards` prints it); this module is
 * also what `tenant-guards.integration.test.ts` compares the live database
 * against, so a new table or reference column without its guard fails CI.
 *
 * Three guards, all additive (no table rebuilds):
 * 1. `UNIQUE (tenant_id, <key>)` on every tenant-owned table: the target a
 *    composite foreign key needs, and the index starting with `tenant_id` that
 *    ENGINEERING-STANDARDS §2 asks every tenant table to have.
 * 2. `tenant_id` is immutable: a row never moves between gyms.
 * 3. A child row may not reference a parent row of another gym (the isolation
 *    half of a composite foreign key), on insert and on update of the reference.
 */

export interface TenantTable {
  name: string;
  /** The columns that identify a row within its tenant (`id`, else the primary key). */
  key: string[];
  /** The primary key already is `(tenant_id, …key)`, so no extra index is needed. */
  keyIsPrimary: boolean;
}

const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** Every table with a `tenant_id` column, with its row key. */
export function tenantTables(): TenantTable[] {
  const tables: TenantTable[] = [];
  for (const value of Object.values(schema)) {
    if (!is(value, SQLiteTable)) continue;
    const config = getTableConfig(value);
    const columns = config.columns.map((column) => column.name);
    if (!columns.includes('tenant_id')) continue;
    const primary = config.primaryKeys[0]?.columns.map((column) => column.name) ??
      config.columns.filter((column) => column.primary).map((column) => column.name);
    const unique = config.indexes.find((index) => index.config.unique && !index.config.where)?.config.columns
      .map((column) => (column as { name: string }).name);
    const key = columns.includes('id') ? ['id'] : primary.length > 0 ? primary : (unique ?? []);
    tables.push({
      name: config.name,
      key: key.filter((column) => column !== 'tenant_id'),
      keyIsPrimary: primary[0] === 'tenant_id' && primary.length === key.length,
    });
  }
  return tables.sort((a, b) => a.name.localeCompare(b.name));
}

export const tenantKeyIndexName = (table: string): string => `${table}_tenant_key_uq`;
export const tenantImmutableTriggerName = (table: string): string => `${table}_tenant_immutable`;
export const tenantReferenceTriggerName = (table: string, event: 'insert' | 'update'): string => `${table}_tenant_refs_${event}`;

function parentCheck(table: string, column: string, parent: string): string {
  const platform = PLATFORM_ACTOR_COLUMNS.has(`${table}.${column}`)
    ? ` AND p."tenant_id" NOT IN (SELECT "id" FROM "tenants" WHERE "kind" = 'platform')`
    : '';
  // `<>` is NULL (false) for a shared-library parent whose tenant_id is NULL.
  return `EXISTS (SELECT 1 FROM ${quote(parent)} p WHERE p."id" = NEW.${quote(column)} AND p."tenant_id" <> NEW."tenant_id"${platform})`;
}

function referenceBody(table: string, references: Readonly<Record<string, string | readonly string[]>>): string {
  return Object.entries(references)
    .map(([column, parents]) => {
      const checks = (typeof parents === 'string' ? [parents] : parents).map((parent) => parentCheck(table, column, parent));
      return `  SELECT RAISE(ABORT, 'TENANT_MISMATCH: ${table}.${column}') WHERE NEW.${quote(column)} IS NOT NULL AND (${checks.join(' OR ')});`;
    })
    .join('\n');
}

/** The full set of guard statements, each idempotent (`IF NOT EXISTS`). */
export function tenantGuardStatements(): string[] {
  const statements: string[] = [];
  for (const table of tenantTables()) {
    const keyColumns = ['tenant_id', ...table.key];
    // A primary key of exactly (tenant_id, key) already is this index.
    if (!table.keyIsPrimary) {
      statements.push(
        `CREATE UNIQUE INDEX IF NOT EXISTS ${quote(tenantKeyIndexName(table.name))} ON ${quote(table.name)} (${keyColumns.map(quote).join(', ')})`,
      );
    }
    statements.push(
      `CREATE TRIGGER IF NOT EXISTS ${quote(tenantImmutableTriggerName(table.name))}\n` +
        `BEFORE UPDATE OF "tenant_id" ON ${quote(table.name)}\n` +
        `WHEN NEW."tenant_id" IS NOT OLD."tenant_id"\n` +
        `BEGIN\n  SELECT RAISE(ABORT, 'TENANT_IMMUTABLE: ${table.name}.tenant_id');\nEND`,
    );
  }
  for (const [table, references] of Object.entries(TENANT_REFERENCES).sort(([a], [b]) => a.localeCompare(b))) {
    const body = referenceBody(table, references);
    const watched = ['tenant_id', ...Object.keys(references)].map(quote).join(', ');
    statements.push(
      `CREATE TRIGGER IF NOT EXISTS ${quote(tenantReferenceTriggerName(table, 'insert'))}\nBEFORE INSERT ON ${quote(table)}\nBEGIN\n${body}\nEND`,
      `CREATE TRIGGER IF NOT EXISTS ${quote(tenantReferenceTriggerName(table, 'update'))}\nBEFORE UPDATE OF ${watched} ON ${quote(table)}\nBEGIN\n${body}\nEND`,
    );
  }
  return statements;
}
