import { and, eq, isNull, or } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { db, schema } from '../db/client.js';
import { notFound } from './errors.js';

/**
 * Checks for an id a request body names as a parent row (ADR 0006).
 *
 * The database refuses a row that points at another gym's row, and the scoped
 * query layer hides that row from every read; these checks make a service say
 * "not found" in its own words before the write, the answer a read of the same
 * id gives, so the database guard is a backstop rather than the only line.
 */

type Owned = SQLiteTable & { id: SQLiteColumn; tenantId: SQLiteColumn };

/** 404 unless `id` (when given) is a row of `table` in the caller's gym. */
export function requireOwnRow(tenantId: string, table: Owned, id: string | null | undefined, what: string): void {
  if (!id) return;
  const row = db.select({ id: table.id }).from(table).where(and(eq(table.id, id), eq(table.tenantId, tenantId))).get();
  if (!row) throw notFound(what);
}

/** 404 unless `id` (when given) is a user or a member of staff of the caller's gym. */
export function requireOwnPerson(tenantId: string, id: string | null | undefined, what: string): void {
  if (!id) return;
  const user = db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.id, id), eq(schema.users.tenantId, tenantId))).get();
  if (user) return;
  requireOwnRow(tenantId, schema.staff, id, what);
}

/** 404 unless `id` (when given) is a shared-library exercise or one of the gym's own. */
export function requireVisibleExercise(tenantId: string, id: string | null | undefined, what = 'That exercise'): void {
  if (!id) return;
  const row = db
    .select({ id: schema.exercises.id })
    .from(schema.exercises)
    .where(and(eq(schema.exercises.id, id), or(isNull(schema.exercises.tenantId), eq(schema.exercises.tenantId, tenantId))))
    .get();
  if (!row) throw notFound(what);
}
