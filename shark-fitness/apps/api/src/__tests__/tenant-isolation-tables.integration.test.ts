import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, getTableColumns, is, sql, type Column, type SQL } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type * as Client from '../db/client.js';
import * as schema from '../db/schema/index.js';
import { tenantTables, type TenantTable } from '../db/tenant-guards.js';
import { PLATFORM_ACTOR_COLUMNS, TENANT_REFERENCES } from '../db/tenant-references.js';
import { asSystem, TenantScopeError, withTenant } from '../db/tenant-scope.js';
import { id } from '../lib/ids.js';

/**
 * Two-tenant isolation for **every** tenant-owned table (ENGINEERING-STANDARDS
 * §2 "an integration test per repository function proves tenant B cannot
 * read/update/delete tenant A rows, including via FK").
 *
 * Every repository area reads and writes through the same scoped `db`, so the
 * guarantee is proved per table rather than per service: a row of gym A is
 * planted in each of the 121 tables, and gym B's scope then tries to read it
 * (by key, by count), change it, delete it, write a row as gym A, and point one
 * of its own rows at it. Each attempt is refused or matches nothing, and the
 * row is unchanged afterwards.
 *
 * The planted rows are deliberately nonsense (placeholder references, a branch
 * whose time zone is "sample-…"), so the suite runs on a private copy of the
 * test database and leaves the shared one exactly as it found it.
 */

const A = 'ten_shark';
const B = 'ten_reef';
const PLATFORM = 'ten_platform';

type AnyTable = SQLiteTable & Record<string, Column>;

const byName = new Map<string, AnyTable>();
for (const value of Object.values(schema)) {
  if (is(value, SQLiteTable)) byName.set(getTableConfig(value).name, value as unknown as AnyTable);
}

let counter = 0;

/** A row that satisfies the table's NOT NULL columns, with unique values so
 *  no unique index collides. References get placeholders unless overridden. */
function syntheticRow(table: AnyTable, tenantId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const [key, column] of Object.entries(getTableColumns(table))) {
    counter += 1;
    if (column.name === 'tenant_id') row[key] = tenantId;
    else if (column.name === 'id') row[key] = id('iso');
    else if (!column.notNull || column.hasDefault) continue;
    else if (column.columnType === 'SQLiteTextJson' || column.columnType === 'SQLiteBlobJson') row[key] = {};
    else if (column.columnType === 'SQLiteBoolean') row[key] = false;
    else if (column.dataType === 'number') row[key] = 9_000_000 + counter;
    else if (column.dataType === 'boolean') row[key] = false;
    else if (column.dataType === 'date') row[key] = new Date(0);
    else row[key] = `sample-${counter}-${id('v')}`;
  }
  for (const [name, value] of Object.entries(overrides)) {
    const key = Object.entries(getTableColumns(table)).find(([, column]) => column.name === name)?.[0];
    if (key) row[key] = value;
  }
  return row;
}

function keyWhere(table: AnyTable, meta: TenantTable, row: Record<string, unknown>): SQL {
  const columns = Object.entries(getTableColumns(table));
  const parts = (meta.key.length > 0 ? meta.key : ['key']).map((name) => {
    const [key, column] = columns.find(([, c]) => c.name === name)!;
    return eq(column, row[key] as string);
  });
  return and(...parts)!;
}

const tables = tenantTables();
const planted = new Map<string, Record<string, unknown>>();

let db: typeof Client.db;
let connection: typeof Client.sqlite;

// Copied and opened at module level, not in beforeAll: a setup file's hook
// (helpers/route-recorder.ts, on when SHARK_ROUTE_COVERAGE_LOG is set, as in CI)
// runs before this file's hooks and imports the app, which opens the shared
// database first. Module-level code runs before any hook, so the client is
// bound to this file's copy whichever loads it.
const shared = process.env.SHARK_DB!;
const copyDir = mkdtempSync(join(tmpdir(), 'shark-tenant-tables-'));
const copy = join(copyDir, 'shark.db');
const source = new Database(shared, { readonly: true });
source.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
source.close();
// The client opens SHARK_DB when first imported in this file's module graph.
process.env.SHARK_DB = copy;
try {
  ({ db, sqlite: connection } = await import('../db/client.js'));
} finally {
  process.env.SHARK_DB = shared;
}

beforeAll(async () => {
  expect(connection.name).toBe(copy);

  asSystem('test: plant one row of gym A in every tenant table', () => {
    for (const meta of tables) {
      const table = byName.get(meta.name)!;
      const row = syntheticRow(table, A);
      db.insert(table).values(row).run();
      planted.set(meta.name, row);
    }
  });
});

afterAll(() => {
  connection?.close();
  if (copyDir) rmSync(copyDir, { recursive: true, force: true });
});

const snapshot = (meta: TenantTable): unknown =>
  asSystem('test: read the planted row back', () => {
    const table = byName.get(meta.name)!;
    return db.select().from(table).where(keyWhere(table, meta, planted.get(meta.name)!)).get();
  });

describe.each(tables.map((meta) => [meta.name, meta] as const))('%s', (_name, meta) => {
  const table = (): AnyTable => byName.get(meta.name)!;
  const row = (): Record<string, unknown> => planted.get(meta.name)!;

  it('gym B cannot read gym A’s row, by key or by count', () => {
    const before = snapshot(meta);
    expect(before).toBeDefined();
    withTenant(B, () => {
      expect(db.select().from(table()).where(keyWhere(table(), meta, row())).all()).toEqual([]);
      const counted = db.select({ n: sql<number>`count(*)` }).from(table()).where(keyWhere(table(), meta, row())).get();
      expect(counted?.n).toBe(0);
    });
    // Gym A sees it in its own scope: the planting worked and reads are not simply empty.
    withTenant(A, () => {
      expect(db.select().from(table()).where(keyWhere(table(), meta, row())).all()).toHaveLength(1);
    });
  });

  it('gym B cannot change or delete gym A’s row', () => {
    const before = snapshot(meta);
    const tenantColumn = Object.entries(getTableColumns(table())).find(([, c]) => c.name === 'tenant_id')![0];
    withTenant(B, () => {
      const updated = db
        .update(table())
        .set({ [tenantColumn]: B })
        .where(keyWhere(table(), meta, row()))
        .run();
      expect(updated.changes).toBe(0);
      const deleted = db.delete(table()).where(keyWhere(table(), meta, row())).run();
      expect(deleted.changes).toBe(0);
    });
    expect(snapshot(meta)).toEqual(before);
  });

  it('gym B cannot write a row as gym A, or move a row to gym A', () => {
    withTenant(B, () => {
      expect(() => db.insert(table()).values(syntheticRow(table(), A)).run()).toThrow(TenantScopeError);
    });
    const tenantColumn = Object.entries(getTableColumns(table())).find(([, c]) => c.name === 'tenant_id')![0];
    withTenant(B, () => {
      expect(() => db.update(table()).set({ [tenantColumn]: A }).run()).toThrow(TenantScopeError);
    });
  });

  it('the database refuses to move gym A’s row to gym B, even as the system', () => {
    const tenantColumn = Object.entries(getTableColumns(table())).find(([, c]) => c.name === 'tenant_id')![0];
    expect(() =>
      asSystem('test: try to move a row between gyms', () =>
        db.update(table()).set({ [tenantColumn]: B }).where(keyWhere(table(), meta, row())).run(),
      ),
    ).toThrow(/TENANT_IMMUTABLE|append-only/);
    expect((snapshot(meta) as Record<string, unknown>)[tenantColumn]).toBe(A);
  });
});

/** Tables with a unique index on tenant_id alone: one row per gym. */
const ONE_ROW_PER_GYM = new Set(['privacy_settings']);

const references = Object.entries(TENANT_REFERENCES).flatMap(([table, columns]) =>
  Object.entries(columns).flatMap(([column, parents]) =>
    (typeof parents === 'string' ? [parents] : parents).map((parent) => [`${table}.${column} → ${parent}`, table, column, parent] as const),
  ),
);

describe('a gym B row may not point at a gym A row (composite-key equivalent)', () => {
  it.each(references)('%s', (_label, tableName, column, parentName) => {
    const table = byName.get(tableName)!;
    const parentOfA = planted.get(parentName)!;
    const parentId = parentOfA[Object.entries(getTableColumns(byName.get(parentName)!)).find(([, c]) => c.name === 'id')![0]];
    // Inserted as the system: this is the database's own guard, below the scoped query layer.
    expect(() =>
      asSystem('test: cross-gym reference', () => db.insert(table).values(syntheticRow(table, B, { [column]: parentId })).run()),
    ).toThrow(`TENANT_MISMATCH: ${tableName}.${column}`);

    const key = Object.entries(getTableColumns(table)).find(([, c]) => c.name === column)![0];
    const meta = tables.find((candidate) => candidate.name === tableName)!;

    // The same reference inside gym A is accepted. A table that holds one row per gym (a unique index on
    // tenant_id, such as S11's privacy_settings) already has gym A's planted row, so the reference is set on it.
    if (ONE_ROW_PER_GYM.has(tableName)) {
      asSystem('test: same-gym reference', () => db.update(table).set({ [key]: parentId }).where(keyWhere(table, meta, planted.get(tableName)!)).run());
    } else {
      asSystem('test: same-gym reference', () => db.insert(table).values(syntheticRow(table, A, { [column]: parentId })).run());
    }

    // And an existing gym B row cannot be re-pointed at gym A's parent either.
    const own = syntheticRow(table, B);
    asSystem('test: plant a gym B row', () => db.insert(table).values(own).run());
    expect(() =>
      asSystem('test: re-point across gyms', () => db.update(table).set({ [key]: parentId }).where(keyWhere(table, meta, own)).run()),
    ).toThrow(/TENANT_MISMATCH|append-only/);
  });

  it('lets a gym row name a platform operator only where support acts inside a gym', () => {
    const operator = asSystem('test: platform operator', () =>
      db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.tenantId, PLATFORM)).get(),
    );
    expect(operator).toBeDefined();
    for (const key of PLATFORM_ACTOR_COLUMNS) {
      const [tableName, column] = key.split('.') as [string, string];
      const table = byName.get(tableName)!;
      asSystem('test: platform operator in a gym row', () => db.insert(table).values(syntheticRow(table, A, { [column]: operator!.id })).run());
    }
    // Anywhere else, a platform user is another tenant like any other.
    expect(() =>
      asSystem('test: platform user as a member’s user', () =>
        db.insert(schema.staff).values(syntheticRow(byName.get('staff')!, A, { user_id: operator!.id }) as typeof schema.staff.$inferInsert).run(),
      ),
    ).toThrow('TENANT_MISMATCH: staff.user_id');
  });

  it('lets any gym reference the shared exercise library, and no gym another gym’s own exercise', () => {
    const shared = asSystem('test: a shared exercise', () =>
      db.select({ id: schema.exercises.id }).from(schema.exercises).where(sql`${schema.exercises.tenantId} is null`).get(),
    );
    expect(shared).toBeDefined();
    const items = byName.get('program_items')!;
    asSystem('test: gym B uses a shared exercise', () => db.insert(items).values(syntheticRow(items, B, { exercise_id: shared!.id })).run());
    const custom = planted.get('exercises')!;
    expect(() =>
      asSystem('test: gym B uses gym A’s exercise', () =>
        db.insert(items).values(syntheticRow(items, B, { exercise_id: custom.id })).run(),
      ),
    ).toThrow('TENANT_MISMATCH: program_items.exercise_id');
  });
});
