import { AsyncLocalStorage } from 'node:async_hooks';
import { and, Column, eq, is, isNull, or, Param, sql, SQL, Subquery, Table } from 'drizzle-orm';
import {
  BaseSQLiteDatabase,
  SQLiteDeleteBase,
  SQLiteInsertBase,
  SQLiteSelectBase,
  SQLiteSelectQueryBuilderBase,
  SQLiteSyncDialect,
  SQLiteTable,
  SQLiteUpdateBase,
} from 'drizzle-orm/sqlite-core';

/**
 * Tenant scope: the SQLite stand-in for Postgres row-level security (ADR 0006).
 *
 * Aman decided on 8 Dec 2026 to stay on SQLite, which has no RLS. Isolation
 * used to be a `where tenant_id = …` that each of ~1,660 queries had to
 * remember. This module makes it a property of the connection instead:
 *
 * - A **scope** travels with the unit of work in `AsyncLocalStorage`, the way
 *   `set_config('app.current_tenant', …, true)` travels with a Postgres
 *   transaction. `withTenant(id, fn)` binds one tenant; `asSystem(reason, fn)`
 *   is the named bypass (the BYPASSRLS role); every HTTP request opens a scope
 *   that stays *unbound* until authentication binds the session's tenant.
 * - The Drizzle `db` compiles every query through `TenantScopedDialect`, which
 *   rewrites it for the scope in force: the tenant predicate on the FROM table
 *   and on every joined tenant-owned table; UPDATE/DELETE narrowed the same way;
 *   INSERT rows checked to belong to the scope. Sub-queries, CTEs and unions
 *   compile through the same dialect, so they are scoped too.
 * - It **fails closed**: a query that touches a tenant-owned table while no
 *   tenant is in scope throws `TenantScopeError` instead of reading every gym.
 *
 * The explicit `tenant_id` predicates in services stay. They are redundant now,
 * and harmless: they keep each query readable on its own, and a scoped query
 * that names another tenant simply matches nothing.
 */

/* ——— Scope ————————————————————————————————————————————————— */

type Scope =
  | { kind: 'tenant'; tenantId: string; label: string }
  | { kind: 'system'; reason: string }
  /** One HTTP request. Mutable on purpose: `authenticate` binds it once the
   *  session resolves, and everything later in the request sees the binding. */
  | { kind: 'request'; tenantId: string | null; label: string };

export class TenantScopeError extends Error {
  readonly code = 'TENANT_SCOPE';
  constructor(message: string) {
    super(`TENANT_SCOPE: ${message}`);
    this.name = 'TenantScopeError';
  }
}

const storage = new AsyncLocalStorage<Scope>();

/**
 * What a query outside any scope gets. `deny` in the server: an HTTP request,
 * a job and a realtime connection each open their own scope, so an unscoped
 * query there is a bug. Scripts (migrate, seed, fixtures) and test fixture code
 * opt into `system` explicitly — they are the database administrator.
 */
let unscopedPolicy: { mode: 'deny' } | { mode: 'system'; reason: string } = { mode: 'deny' };

export function setUnscopedPolicy(mode: 'deny'): void;
export function setUnscopedPolicy(mode: 'system', reason: string): void;
export function setUnscopedPolicy(mode: 'deny' | 'system', reason?: string): void {
  unscopedPolicy = mode === 'system' ? { mode, reason: reason ?? 'unspecified' } : { mode };
}

export function unscopedPolicyMode(): 'deny' | 'system' {
  return unscopedPolicy.mode;
}

const TENANT_ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

function checkTenantId(tenantId: string): string {
  if (typeof tenantId !== 'string' || !TENANT_ID_SHAPE.test(tenantId)) {
    throw new TenantScopeError('a tenant scope needs a tenant id.');
  }
  return tenantId;
}

/** Runs `fn` with exactly one tenant in scope (≈ `SET LOCAL app.current_tenant`). */
export function withTenant<T>(tenantId: string, fn: () => T, label = 'withTenant'): T {
  return storage.run({ kind: 'tenant', tenantId: checkTenantId(tenantId), label }, fn);
}

/**
 * Runs `fn` with tenant scoping switched off: the BYPASSRLS role. Every caller
 * names why, and the import is allow-listed by the `shark/tenant-scope-boundary`
 * lint rule, so a new bypass is a reviewed change rather than an accident.
 */
export function asSystem<T>(reason: string, fn: () => T): T {
  if (!reason.trim()) throw new TenantScopeError('asSystem needs a reason.');
  return storage.run({ kind: 'system', reason }, fn);
}

/** Opens an unbound request scope around `fn` (the app's first middleware). */
export function runInRequestScope<T>(label: string, fn: () => T): T {
  return storage.run({ kind: 'request', tenantId: null, label }, fn);
}

/**
 * Binds the current request to one tenant. Called where a request learns whose
 * it is: session resolution, a door reader's key, a public site's slug.
 *
 * Binding twice to the same tenant is a no-op; to a different one is refused —
 * one request never speaks for two gyms. Inside an explicit `withTenant` the
 * tenant must match; inside `asSystem` binding is refused (the caller is
 * already above every tenant and must say which one it means with withTenant).
 */
export function bindRequestTenant(tenantId: string): void {
  checkTenantId(tenantId);
  const scope = storage.getStore();
  if (!scope) throw new TenantScopeError('bindRequestTenant was called outside a request scope.');
  if (scope.kind === 'request') {
    if (scope.tenantId === null) {
      scope.tenantId = tenantId;
      return;
    }
    if (scope.tenantId === tenantId) return;
    throw new TenantScopeError('this request is already bound to another tenant.');
  }
  if (scope.kind === 'tenant' && scope.tenantId === tenantId) return;
  throw new TenantScopeError(`cannot bind a request tenant inside a ${scope.kind} scope.`);
}

type Effective = { mode: 'system' } | { mode: 'tenant'; tenantId: string } | { mode: 'deny'; why: string };

function effectiveScope(): Effective {
  const scope = storage.getStore();
  if (!scope) {
    return unscopedPolicy.mode === 'system'
      ? { mode: 'system' }
      : { mode: 'deny', why: 'no tenant scope is open (wrap the work in withTenant or asSystem)' };
  }
  switch (scope.kind) {
    case 'system':
      return { mode: 'system' };
    case 'tenant':
      return { mode: 'tenant', tenantId: scope.tenantId };
    case 'request':
      return scope.tenantId
        ? { mode: 'tenant', tenantId: scope.tenantId }
        : { mode: 'deny', why: `the request (${scope.label}) has no tenant yet` };
  }
}

/** The tenant in scope, or null under `system` / no binding. For assertions and logs. */
export function currentTenantId(): string | null {
  const effective = effectiveScope();
  return effective.mode === 'tenant' ? effective.tenantId : null;
}

/** A short description of the scope in force, for logs and error reports. */
export function describeScope(): string {
  const scope = storage.getStore();
  if (!scope) return `none (${unscopedPolicy.mode})`;
  if (scope.kind === 'system') return `system: ${scope.reason}`;
  if (scope.kind === 'tenant') return `tenant ${scope.tenantId} (${scope.label})`;
  return scope.tenantId ? `request ${scope.label} → tenant ${scope.tenantId}` : `request ${scope.label} (unbound)`;
}

/* ——— Which tables are scoped ——————————————————————————————— */

/** Rows with `tenant_id IS NULL` are a library every gym reads and none edits. */
const SHARED_READ_TABLES = new Set(['exercises']);

type Tenancy =
  | { kind: 'global' }
  /** `tenant_id` column (JS key `key`). */
  | { kind: 'owned'; key: string; shared: boolean }
  /** The `tenants` table itself: a tenant may see and edit only its own row. */
  | { kind: 'root'; key: string };

const tenancyCache = new Map<string, Tenancy>();

/** Drizzle keeps a table's real name and columns under symbols it does not
 *  type publicly; aliases (`alias(members, 'm2')`) answer them too. */
const TableSymbols = (Table as unknown as { Symbol: { OriginalName: symbol; Columns: symbol } }).Symbol;

function originalName(table: SQLiteTable): string {
  return (table as unknown as Record<symbol, string>)[TableSymbols.OriginalName] as string;
}

function tenancyOf(source: unknown): Tenancy & { name: string } {
  if (!is(source, SQLiteTable)) return { kind: 'global', name: '(subquery)' };
  const name = originalName(source);
  let tenancy = tenancyCache.get(name);
  if (!tenancy) {
    const columns = (source as unknown as Record<symbol, Record<string, Column>>)[TableSymbols.Columns] ?? {};
    const tenantKey = Object.keys(columns).find((key) => columns[key]?.name === 'tenant_id');
    if (name === 'tenants') {
      const idKey = Object.keys(columns).find((key) => columns[key]?.name === 'id');
      tenancy = idKey ? { kind: 'root', key: idKey } : { kind: 'global' };
    } else if (tenantKey) {
      tenancy = { kind: 'owned', key: tenantKey, shared: SHARED_READ_TABLES.has(name) };
    } else {
      tenancy = { kind: 'global' };
    }
    tenancyCache.set(name, tenancy);
  }
  return { ...tenancy, name };
}

/** True when a table is scoped by tenant (for the registry and tests). */
export function isTenantScopedTable(table: SQLiteTable): boolean {
  return tenancyOf(table).kind !== 'global';
}

function columnOf(table: unknown, key: string): Column {
  return (table as Record<string, Column>)[key]!;
}

/** The predicate that keeps a table inside one tenant, or undefined for a global table. */
function predicateFor(table: unknown, tenantId: string, purpose: 'read' | 'write'): SQL | undefined {
  const tenancy = tenancyOf(table);
  switch (tenancy.kind) {
    case 'global':
      return undefined;
    case 'root':
      return eq(columnOf(table, tenancy.key), tenantId);
    case 'owned': {
      const column = columnOf(table, tenancy.key);
      return tenancy.shared && purpose === 'read' ? or(eq(column, tenantId), isNull(column)) : eq(column, tenantId);
    }
  }
}

/**
 * The scope's tenant for a statement touching `tables`, `null` when the
 * statement may run unscoped (system scope, or only global tables), or a throw.
 */
function tenantFor(tables: unknown[], statement: string): string | null {
  const scoped = tables.filter((table) => tenancyOf(table).kind !== 'global');
  if (scoped.length === 0) return null;
  const effective = effectiveScope();
  if (effective.mode === 'system') return null;
  if (effective.mode === 'tenant') return effective.tenantId;
  const names = scoped.map((table) => tenancyOf(table).name).join(', ');
  throw new TenantScopeError(`${statement} on ${names} refused: ${effective.why}.`);
}

/* ——— Things compiled ahead of time ——————————————————————————— */

/**
 * The scope a query compiled now is compiled for, as a comparable key.
 *
 * Most builders compile when they run, under the scope in force then. Three
 * things compile when they are *built*: a `.as('sq')` sub-query, a
 * `$with(...).as(...)` CTE and a `.prepare()`d statement. Each is tagged with
 * the scope it was compiled in and refused anywhere else: a sub-query built
 * as the system and used in a gym's scope would carry every gym's rows into it.
 */
function scopeKey(): string {
  const effective = effectiveScope();
  return effective.mode === 'tenant' ? `tenant:${effective.tenantId}` : effective.mode;
}

const compiledIn = new WeakMap<object, string>();

/** Refuses a FROM/JOIN/CTE source this scope cannot vouch for. */
function guardDerivedSources(sources: unknown[], statement: string): void {
  if (effectiveScope().mode === 'system') return;
  for (const source of sources) {
    if (source === undefined || source === null || is(source, SQLiteTable)) continue;
    if (is(source, Subquery)) {
      const builtIn = compiledIn.get(source as object);
      if (builtIn !== scopeKey()) {
        throw new TenantScopeError(
          `${statement} from a sub-query compiled in another scope (${builtIn ?? 'unknown'}); build it in the scope that uses it.`,
        );
      }
      continue;
    }
    // Raw SQL or a view in FROM/JOIN names tables the dialect cannot see.
    throw new TenantScopeError(`${statement} from raw SQL or a view is not tenant-scoped; it is allowed only in a system scope.`);
  }
}

/**
 * Refuses raw SQL that names a tenant-owned table outside the system scope.
 *
 * The dialect scopes the tables a builder knows about (FROM, JOIN, sub-query
 * builders). A table interpolated into a raw chunk (`sql\`(select count(*)
 * from ${table})\``) compiles as a bare name it never sees, so it would read
 * every gym. Write such sub-queries with the query builder instead.
 */
function guardEmbeddedTables(nodes: unknown[], statement: string): void {
  if (effectiveScope().mode === 'system') return;
  const found = new Set<string>();
  const seen = new Set<unknown>();
  // `inRaw`: inside an SQL chunk. A table there is compiled as a bare name.
  // Outside one, a table is a selection (`select({ member: schema.members })`),
  // which Drizzle expands into that table's columns: scoped like any other.
  const visit = (node: unknown, inRaw: boolean): void => {
    if (node === null || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (is(node, SQLiteTable)) {
      const tenancy = tenancyOf(node);
      if (inRaw && tenancy.kind !== 'global') found.add(tenancy.name);
      return;
    }
    if (is(node, Column) || is(node, Subquery)) return;
    if (is(node, SQL)) return node.queryChunks.forEach((chunk) => visit(chunk, true));
    if (is(node, SQL.Aliased)) return visit(node.sql, inRaw);
    if (Array.isArray(node)) return node.forEach((item) => visit(item, inRaw));
    // Selection maps (`{ id: col, n: sql… }`) are plain objects; builders are
    // compiled through this dialect on their own and are not walked.
    if (Object.getPrototypeOf(node) === Object.prototype) Object.values(node).forEach((value) => visit(value, inRaw));
  };
  nodes.forEach((node) => visit(node, false));
  if (found.size > 0) {
    throw new TenantScopeError(
      `${statement} with raw SQL naming ${[...found].join(', ')} is not tenant-scoped; write the sub-query with the query builder.`,
    );
  }
}

/** A caller's condition, parenthesised: `and()` does not, so a raw `a or b`
 *  would otherwise bind looser than the tenant predicate beside it. */
const grouped = (condition: SQL | undefined): SQL | undefined => (condition ? sql`(${condition})` : undefined);

type Prototype = { prototype: Record<string, unknown> };

function tagOnBuild(): void {
  const selectProto = (SQLiteSelectQueryBuilderBase as unknown as Prototype).prototype;
  const as = selectProto.as as (this: unknown, alias: string) => object;
  selectProto.as = function (this: unknown, alias: string) {
    const subquery = as.call(this, alias);
    compiledIn.set(subquery, scopeKey());
    return subquery;
  };

  const dbProto = (BaseSQLiteDatabase as unknown as Prototype).prototype;
  const $with = dbProto.$with as (this: unknown, alias: string) => { as: (qb: unknown) => object };
  dbProto.$with = function (this: unknown, alias: string) {
    const builder = $with.call(this, alias);
    return {
      as: (qb: unknown) => {
        const cte = builder.as(qb);
        compiledIn.set(cte, scopeKey());
        return cte;
      },
    };
  };

  for (const builder of [SQLiteSelectBase, SQLiteInsertBase, SQLiteUpdateBase, SQLiteDeleteBase] as unknown as Prototype[]) {
    const prepare = builder.prototype.prepare as (this: unknown, ...args: unknown[]) => object;
    builder.prototype.prepare = function (this: unknown, ...args: unknown[]) {
      const key = scopeKey();
      const prepared = prepare.apply(this, args);
      return new Proxy(prepared, {
        get(target, property, receiver) {
          const value = Reflect.get(target, property, receiver) as unknown;
          if (typeof value !== 'function' || !['all', 'get', 'run', 'values', 'execute'].includes(String(property))) return value;
          return (...callArgs: unknown[]) => {
            if (scopeKey() !== key) {
              throw new TenantScopeError(`a prepared statement runs only in the scope it was prepared in (${key}).`);
            }
            return (value as (...a: unknown[]) => unknown).apply(target, callArgs);
          };
        },
      });
    };
  }
}

// Installed once, when the data layer loads. Drizzle's SQLite builders are
// used only through `db` in this process.
tagOnBuild();

/* ——— The dialect ——————————————————————————————————————————— */

type SelectConfig = Parameters<SQLiteSyncDialect['buildSelectQuery']>[0];
type UpdateConfig = Parameters<SQLiteSyncDialect['buildUpdateQuery']>[0];
type DeleteConfig = Parameters<SQLiteSyncDialect['buildDeleteQuery']>[0];
type InsertConfig = Parameters<SQLiteSyncDialect['buildInsertQuery']>[0];

/** The value a mapped insert/update field carries, or a marker for SQL. */
function plainValue(value: unknown): unknown {
  if (is(value, Param)) return value.value;
  if (is(value, SQL)) return SQL_EXPRESSION;
  return value;
}
const SQL_EXPRESSION = Symbol('sql-expression');

export class TenantScopedDialect extends SQLiteSyncDialect {
  override buildSelectQuery(config: SelectConfig): SQL {
    const joins = config.joins ?? [];
    const sources = [config.table, ...joins.map((join) => join.table)];
    guardDerivedSources([...sources, ...(config.withList ?? [])], 'SELECT');
    guardEmbeddedTables([config.fields, config.where, config.having, config.orderBy, config.groupBy, ...joins.map((join) => join.on)], 'SELECT');
    const tenantId = tenantFor(sources, 'SELECT');
    if (tenantId === null) return super.buildSelectQuery(config);
    return super.buildSelectQuery({
      ...config,
      where: and(predicateFor(config.table, tenantId, 'read'), grouped(config.where)),
      joins: config.joins?.map((join) => {
        const predicate = predicateFor(join.table, tenantId, 'read');
        return predicate ? { ...join, on: and(grouped(join.on), predicate) } : join;
      }),
    });
  }

  override buildUpdateQuery(config: UpdateConfig): SQL {
    const joins = config.joins ?? [];
    guardDerivedSources([config.from, ...joins.map((join) => join.table), ...(config.withList ?? [])], 'UPDATE');
    guardEmbeddedTables([config.set, config.where, ...joins.map((join) => join.on)], 'UPDATE');
    const tenantId = tenantFor([config.table, config.from, ...joins.map((join) => join.table)], 'UPDATE');
    if (tenantId === null) return super.buildUpdateQuery(config);
    const tenancy = tenancyOf(config.table);
    if (config.from !== undefined && tenancyOf(config.from).kind !== 'global') {
      throw new TenantScopeError(`UPDATE ${tenancy.name} … FROM a tenant table is not supported in a tenant scope.`);
    }
    if (tenancy.kind !== 'global') {
      const set = config.set as Record<string, unknown>;
      if (tenancy.key in set && plainValue(set[tenancy.key]) !== tenantId) {
        throw new TenantScopeError(`UPDATE ${tenancy.name} may not move a row to another tenant.`);
      }
    }
    return super.buildUpdateQuery({
      ...config,
      where: and(predicateFor(config.table, tenantId, 'write'), grouped(config.where)),
      joins: config.joins?.map((join) => {
        const predicate = predicateFor(join.table, tenantId, 'read');
        return predicate ? { ...join, on: and(grouped(join.on), predicate) } : join;
      }),
    });
  }

  override buildDeleteQuery(config: DeleteConfig): SQL {
    guardDerivedSources(config.withList ?? [], 'DELETE');
    guardEmbeddedTables([config.where], 'DELETE');
    const tenantId = tenantFor([config.table], 'DELETE');
    if (tenantId === null) return super.buildDeleteQuery(config);
    return super.buildDeleteQuery({ ...config, where: and(predicateFor(config.table, tenantId, 'write'), grouped(config.where)) });
  }

  override buildInsertQuery(config: InsertConfig): SQL {
    if (!config.select) guardEmbeddedTables([config.values], 'INSERT');
    const tenantId = tenantFor([config.table], 'INSERT');
    if (tenantId === null) return super.buildInsertQuery(config);
    const tenancy = tenancyOf(config.table);
    if (tenancy.kind === 'root') {
      throw new TenantScopeError('a tenant scope cannot create tenants.');
    }
    if (tenancy.kind === 'owned') {
      if (config.select) {
        throw new TenantScopeError(`INSERT INTO ${tenancy.name} … SELECT is not supported in a tenant scope.`);
      }
      for (const row of config.values as Array<Record<string, unknown>>) {
        const value = plainValue(row[tenancy.key]);
        if (value !== tenantId) {
          throw new TenantScopeError(
            value === undefined || value === null
              ? `INSERT INTO ${tenancy.name} without tenant_id in a tenant scope.`
              : `INSERT INTO ${tenancy.name} for another tenant refused.`,
          );
        }
      }
      if (config.onConflict && /\bdo update\b/i.test(this.sqlToQuery(config.onConflict).sql)) {
        // The conflicting row may belong to another tenant when the unique key
        // does not start with tenant_id. None exist today; refuse loudly
        // rather than update a row the scope cannot see.
        throw new TenantScopeError(`INSERT INTO ${tenancy.name} … ON CONFLICT DO UPDATE is not supported in a tenant scope.`);
      }
    }
    return super.buildInsertQuery(config);
  }

  override buildRelationalQuery(...args: Parameters<SQLiteSyncDialect['buildRelationalQuery']>) {
    if (effectiveScope().mode !== 'system') {
      throw new TenantScopeError('relational queries (db.query.*) are not tenant-scoped; use the query builder.');
    }
    return super.buildRelationalQuery(...args);
  }
}

/**
 * Raw SQL (`db.run/all/get/values(sql…)`, `$count`) cannot be rewritten, so it
 * is refused outside system scope. App code has none; scripts run as system.
 */
export function assertRawSqlAllowed(method: string): void {
  const effective = effectiveScope();
  if (effective.mode !== 'system') {
    throw new TenantScopeError(`db.${method}() with raw SQL is only allowed in a system scope.`);
  }
}
