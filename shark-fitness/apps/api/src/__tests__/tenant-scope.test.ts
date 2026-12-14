import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, count, eq, inArray, isNull, or, sql, sum } from 'drizzle-orm';
import { alias, union, unionAll } from 'drizzle-orm/sqlite-core';
import type * as Client from '../db/client.js';
import * as schema from '../db/schema/index.js';
import {
  asSystem,
  bindRequestTenant,
  currentTenantId,
  describeScope,
  runInRequestScope,
  setUnscopedPolicy,
  TenantScopeError,
  withTenant,
} from '../db/tenant-scope.js';
import { id } from '../lib/ids.js';

/**
 * The tenant-scope layer itself (ADR 0006): the AsyncLocalStorage scope and the
 * dialect that compiles it into every query. `tenant-isolation-tables` proves
 * the guarantee table by table; this file proves the mechanics the guarantee
 * rests on: joins, sub-queries, CTEs, unions, aggregates, statements with no
 * WHERE, the insert checks, the special tables (`tenants`, the shared exercise
 * library, global tables), failing closed, nesting, async propagation,
 * transactions and raw SQL.
 *
 * Every row planted here is SAMPLE data with a unique marker, on a private copy
 * of the test database, because several cases update or delete a whole table
 * from inside one gym's scope.
 */

const A = 'ten_shark';
const B = 'ten_reef';
const REEF_BRANCH = 'brn_reef_main';

let db: typeof Client.db;
let connection: typeof Client.sqlite;
let transact: typeof Client.transact;
let sharkBranch: string;

const now = Date.now();
const marker = (label: string): string => `SAMPLE-${label}-${id('mk')}`;

const system = <T>(fn: () => T): T => asSystem('test: tenant-scope fixture', fn);

function plantMember(tenantId: string, lastName: string): string {
  const memberId = id('mem');
  system(() =>
    db
      .insert(schema.members)
      .values({
        id: memberId,
        tenantId,
        homeBranchId: tenantId === A ? sharkBranch : REEF_BRANCH,
        memberNo: `SAMPLE-${memberId}`,
        firstName: 'SAMPLE',
        lastName,
        initials: 'SS',
        tags: [],
        joinedOn: '2026-12-01',
        createdAt: now,
        updatedAt: now,
      })
      .run(),
  );
  return memberId;
}

function habitRow(tenantId: string, memberId: string, name: string, target = 1): typeof schema.habits.$inferInsert {
  return { id: id('hab'), tenantId, memberId, name, target, unit: 'SAMPLE', createdAt: now };
}

function plantHabit(tenantId: string, memberId: string, name: string, target = 1): string {
  const row = habitRow(tenantId, memberId, name, target);
  system(() => db.insert(schema.habits).values(row).run());
  return row.id;
}

function plantMeasurement(tenantId: string, memberId: string): string {
  const measurementId = id('mea');
  system(() =>
    db.insert(schema.measurements).values({ id: measurementId, tenantId, memberId, takenOn: '2026-12-01', createdAt: now }).run(),
  );
  return measurementId;
}

function plantExercise(tenantId: string | null, label: string): string {
  const exerciseId = id('exr');
  system(() =>
    db
      .insert(schema.exercises)
      .values({
        id: exerciseId,
        tenantId,
        slug: `sample-${exerciseId}`,
        name: label,
        aliases: [],
        equipment: 'SAMPLE',
        primaryMuscles: [],
        secondaryMuscles: [],
        instructions: [],
        cues: [],
        contraindications: [],
        substitutionIds: [],
      })
      .run(),
  );
  return exerciseId;
}

function plantJobRun(): string {
  const jobRunId = id('job');
  system(() => db.insert(schema.jobRuns).values({ id: jobRunId, job: 'SAMPLE tenant-scope test', startedAt: now }).run());
  return jobRunId;
}

/** One member of each gym sharing a last name, so an unscoped query would match both. */
function plantPair(label: string): { name: string; memberA: string; memberB: string } {
  const name = marker(label);
  return { name, memberA: plantMember(A, name), memberB: plantMember(B, name) };
}

const habitExists = (habitId: string): boolean =>
  system(() => db.select({ id: schema.habits.id }).from(schema.habits).where(eq(schema.habits.id, habitId)).all()).length === 1;

const iconOf = (habitId: string): string | undefined =>
  system(() => db.select({ icon: schema.habits.icon }).from(schema.habits).where(eq(schema.habits.id, habitId)).get())?.icon;

/**
 * The ids gym `tenantId` gets from `read`, or none when the layer refuses the
 * query. Where a query cannot be rewritten for the scope, refusing it and
 * returning only the gym's own rows are both acceptable; another gym's rows are not.
 */
function idsVisibleTo(tenantId: string, read: () => Array<{ id: string }>): string[] {
  try {
    return withTenant(tenantId, read).map((row) => row.id);
  } catch (error) {
    if (error instanceof TenantScopeError) return [];
    throw error;
  }
}

// Copied and opened at module level, not in beforeAll: a setup file's hook
// (helpers/route-recorder.ts, on when SHARK_ROUTE_COVERAGE_LOG is set, as in CI)
// runs before this file's hooks and imports the app, which opens the shared
// database first. Module-level code runs before any hook, so the client is
// bound to this file's copy whichever loads it.
const shared = process.env.SHARK_DB!;
const copyDir = mkdtempSync(join(tmpdir(), 'shark-tenant-scope-'));
const copy = join(copyDir, 'shark.db');
const source = new Database(shared, { readonly: true });
source.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
source.close();
// The client opens SHARK_DB when first imported in this file's module graph.
process.env.SHARK_DB = copy;
try {
  ({ db, sqlite: connection, transact } = await import('../db/client.js'));
} finally {
  process.env.SHARK_DB = shared;
}

beforeAll(async () => {
  expect(connection.name).toBe(copy);

  const branch = system(() => db.select({ id: schema.branches.id }).from(schema.branches).where(eq(schema.branches.tenantId, A)).get());
  expect(branch).toBeDefined();
  sharkBranch = branch!.id;
  const reef = system(() => db.select({ id: schema.branches.id }).from(schema.branches).where(eq(schema.branches.id, REEF_BRANCH)).get());
  expect(reef).toBeDefined();
});

afterAll(() => {
  setUnscopedPolicy('system', 'test fixtures');
  connection?.close();
  if (copyDir) rmSync(copyDir, { recursive: true, force: true });
});

describe('joins', () => {
  it('an inner join from a tenant table to a tenant table pairs only rows of the scope', () => {
    const { name, memberA, memberB } = plantPair('inner');
    plantHabit(A, memberA, name);
    const habitB = plantHabit(B, memberB, name);
    // Joined on a plain text match, not the reference: unscoped it is a 2 × 2 product.
    const query = (): Array<{ habitId: string; memberId: string; habitTenant: string; memberTenant: string }> =>
      db
        .select({
          habitId: schema.habits.id,
          memberId: schema.members.id,
          habitTenant: schema.habits.tenantId,
          memberTenant: schema.members.tenantId,
        })
        .from(schema.habits)
        .innerJoin(schema.members, eq(schema.members.lastName, schema.habits.name))
        .where(eq(schema.habits.name, name))
        .all();

    expect(system(query)).toHaveLength(4);
    expect(withTenant(B, query)).toEqual([{ habitId: habitB, memberId: memberB, habitTenant: B, memberTenant: B }]);
  });

  it('an inner join from a global table to a tenant table is narrowed on the joined side', () => {
    const { name, memberA, memberB } = plantPair('inner-global');
    const jobRunId = plantJobRun();
    const query = (): Array<{ memberId: string }> =>
      db
        .select({ memberId: schema.members.id })
        .from(schema.jobRuns)
        .innerJoin(schema.members, eq(schema.members.lastName, name))
        .where(eq(schema.jobRuns.id, jobRunId))
        .all();

    expect(system(query).map((row) => row.memberId).sort()).toEqual([memberA, memberB].sort());
    expect(withTenant(B, query)).toEqual([{ memberId: memberB }]);
    expect(withTenant(A, query)).toEqual([{ memberId: memberA }]);
  });

  it('a left join keeps the scope’s base rows and returns null for another gym’s matches', () => {
    const own = marker('left-own');
    const foreign = marker('left-foreign');
    const withOwnHabit = plantMember(B, own);
    const withForeignHabit = plantMember(B, foreign);
    const ownHabit = plantHabit(B, withOwnHabit, own);
    // Gym A has a habit whose name matches the second gym B member.
    const foreignHabit = plantHabit(A, plantMember(A, marker('left-a')), foreign);
    const query = (): Array<{ memberId: string; habitId: string | null }> =>
      db
        .select({ memberId: schema.members.id, habitId: schema.habits.id })
        .from(schema.members)
        .leftJoin(schema.habits, eq(schema.habits.name, schema.members.lastName))
        .where(inArray(schema.members.lastName, [own, foreign]))
        .all();
    const byMember = (rows: Array<{ memberId: string; habitId: string | null }>): Record<string, string | null> =>
      Object.fromEntries(rows.map((row) => [row.memberId, row.habitId]));

    // Unscoped, the second member is paired with gym A's habit.
    expect(byMember(system(query))).toEqual({ [withOwnHabit]: ownHabit, [withForeignHabit]: foreignHabit });
    const scoped = withTenant(B, query);
    expect(scoped).toHaveLength(2);
    expect(byMember(scoped)).toEqual({ [withOwnHabit]: ownHabit, [withForeignHabit]: null });
  });

  it('a join through alias(members, "m2") is scoped on the alias too', () => {
    const { name, memberB } = plantPair('alias');
    const m2 = alias(schema.members, 'm2');
    const joined = (): Array<{ left: string; right: string; rightTenant: string }> =>
      db
        .select({ left: schema.members.id, right: m2.id, rightTenant: m2.tenantId })
        .from(schema.members)
        .innerJoin(m2, eq(m2.lastName, schema.members.lastName))
        .where(eq(schema.members.lastName, name))
        .all();
    const fromAlias = (): Array<{ id: string }> => db.select({ id: m2.id }).from(m2).where(eq(m2.lastName, name)).all();

    expect(system(joined)).toHaveLength(4);
    expect(withTenant(B, joined)).toEqual([{ left: memberB, right: memberB, rightTenant: B }]);
    expect(system(fromAlias)).toHaveLength(2);
    expect(withTenant(B, fromAlias)).toEqual([{ id: memberB }]);
  });

  it('a join to a tenant table is refused while the request has no tenant, even from a global table', () => {
    const jobRunId = plantJobRun();
    runInRequestScope('test: unbound join', () => {
      expect(() =>
        db
          .select({ memberId: schema.members.id })
          .from(schema.jobRuns)
          .leftJoin(schema.members, sql`1 = 1`)
          .where(eq(schema.jobRuns.id, jobRunId))
          .all(),
      ).toThrow(TenantScopeError);
    });
  });
});

describe('sub-queries, CTEs and unions', () => {
  it('inArray(column, db.select(…)) compiles the inner select for the scope', () => {
    const { name, memberA, memberB } = plantPair('in-array');
    plantHabit(A, memberA, name);
    const habitB = plantHabit(B, memberB, name);
    const jobRunId = plantJobRun();
    const habits = (): Array<{ id: string }> =>
      db
        .select({ id: schema.habits.id })
        .from(schema.habits)
        .where(
          inArray(
            schema.habits.memberId,
            db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.lastName, name)),
          ),
        )
        .all();
    // The outer table is global, so only the inner select can keep gym A out.
    const jobRunIfMemberVisible = (memberId: string) => (): Array<{ id: string }> =>
      db
        .select({ id: schema.jobRuns.id })
        .from(schema.jobRuns)
        .where(
          and(eq(schema.jobRuns.id, jobRunId), inArray(sql`${memberId}`, db.select({ id: schema.members.id }).from(schema.members))),
        )
        .all();

    expect(system(habits)).toHaveLength(2);
    expect(withTenant(B, habits)).toEqual([{ id: habitB }]);
    expect(system(jobRunIfMemberVisible(memberA))).toHaveLength(1);
    expect(withTenant(B, jobRunIfMemberVisible(memberB))).toHaveLength(1);
    expect(withTenant(B, jobRunIfMemberVisible(memberA))).toEqual([]);
  });

  it('a .as("sq") sub-query is scoped when selected from and when joined', () => {
    const { name, memberB } = plantPair('subquery');
    const jobRunId = plantJobRun();
    const subquery = () =>
      db
        .select({ id: schema.members.id, tenantId: schema.members.tenantId })
        .from(schema.members)
        .where(eq(schema.members.lastName, name))
        .as('sq');
    const selected = (): Array<{ id: string; tenantId: string }> => db.select().from(subquery()).all();
    const joined = (): Array<{ memberId: string }> => {
      const sq = subquery();
      return db
        .select({ memberId: sq.id })
        .from(schema.jobRuns)
        .innerJoin(sq, sql`1 = 1`)
        .where(eq(schema.jobRuns.id, jobRunId))
        .all();
    };

    expect(system(selected)).toHaveLength(2);
    expect(withTenant(B, selected)).toEqual([{ id: memberB, tenantId: B }]);
    expect(system(joined)).toHaveLength(2);
    expect(withTenant(B, joined)).toEqual([{ memberId: memberB }]);
  });

  it('a CTE (db.$with … db.with) is scoped', () => {
    const { name, memberA, memberB } = plantPair('cte');
    const query = (): Array<{ id: string; tenantId: string }> => {
      const x = db
        .$with('x')
        .as(db.select({ id: schema.members.id, tenantId: schema.members.tenantId }).from(schema.members).where(eq(schema.members.lastName, name)));
      return db.with(x).select().from(x).all();
    };

    expect(system(query).map((row) => row.id).sort()).toEqual([memberA, memberB].sort());
    expect(withTenant(B, query)).toEqual([{ id: memberB, tenantId: B }]);
    expect(withTenant(A, query)).toEqual([{ id: memberA, tenantId: A }]);
  });

  it('union and unionAll scope both sides', () => {
    const { name, memberA, memberB } = plantPair('union');
    plantHabit(A, memberA, name);
    plantHabit(B, memberB, name);
    const fromMembers = () => db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.lastName, name));
    const fromHabits = () => db.select({ id: schema.habits.memberId }).from(schema.habits).where(eq(schema.habits.name, name));
    const distinct = (): Array<{ id: string }> => union(fromMembers(), fromHabits()).all();
    const all = (): Array<{ id: string }> => unionAll(fromMembers(), fromHabits()).all();

    expect(system(distinct).map((row) => row.id).sort()).toEqual([memberA, memberB].sort());
    expect(system(all)).toHaveLength(4);
    expect(withTenant(B, distinct)).toEqual([{ id: memberB }]);
    expect(withTenant(B, all)).toEqual([{ id: memberB }, { id: memberB }]);
  });
});

describe('aggregates', () => {
  it('count and sum with groupBy in gym B leave gym A’s rows out', () => {
    const { name, memberA, memberB } = plantPair('aggregate');
    plantHabit(A, memberA, name, 100);
    plantHabit(A, memberA, name, 1000);
    plantHabit(B, memberB, name, 3);
    plantHabit(B, memberB, name, 4);
    const query = (): Array<{ name: string; n: number; total: string | null }> =>
      db
        .select({ name: schema.habits.name, n: count(), total: sum(schema.habits.target) })
        .from(schema.habits)
        .where(eq(schema.habits.name, name))
        .groupBy(schema.habits.name)
        .all();

    const unscoped = system(query);
    expect(unscoped).toHaveLength(1);
    expect(unscoped[0]!.n).toBe(4);
    expect(Number(unscoped[0]!.total)).toBe(1107);
    const scoped = withTenant(B, query);
    expect(scoped).toHaveLength(1);
    expect(scoped[0]!.n).toBe(2);
    expect(Number(scoped[0]!.total)).toBe(7);
  });

  it('a whole-table count per member in gym B counts only gym B', () => {
    const { memberA, memberB } = plantPair('aggregate-all');
    plantHabit(A, memberA, marker('habit'));
    plantHabit(B, memberB, marker('habit'));
    const perMember = (): Array<{ memberId: string; n: number }> =>
      db.select({ memberId: schema.habits.memberId, n: count() }).from(schema.habits).groupBy(schema.habits.memberId).all();
    const total = (): number => db.select({ n: count() }).from(schema.members).get()!.n;

    const groups = withTenant(B, perMember).map((row) => row.memberId);
    expect(groups).toContain(memberB);
    expect(groups).not.toContain(memberA);
    const ofB = system(() => db.select({ n: count() }).from(schema.members).where(eq(schema.members.tenantId, B)).get()!.n);
    expect(withTenant(B, total)).toBe(ofB);
    expect(system(total)).toBeGreaterThan(ofB);
  });
});

describe('statements with no WHERE clause', () => {
  it('an UPDATE with no where in gym B changes only gym B’s rows', () => {
    const { memberA, memberB } = plantPair('update-all');
    const ofA = plantMeasurement(A, memberA);
    const ofB = plantMeasurement(B, memberB);
    const countOf = (tenantId: string): number =>
      system(() => db.select({ n: count() }).from(schema.measurements).where(eq(schema.measurements.tenantId, tenantId)).get()!.n);
    const sourceOf = (measurementId: string): string | undefined =>
      system(() => db.select({ source: schema.measurements.source }).from(schema.measurements).where(eq(schema.measurements.id, measurementId)).get())
        ?.source;
    const source = marker('bulk');

    const result = withTenant(B, () => db.update(schema.measurements).set({ source }).run());

    expect(result.changes).toBe(countOf(B));
    expect(result.changes).toBeGreaterThanOrEqual(1);
    expect(sourceOf(ofB)).toBe(source);
    expect(sourceOf(ofA)).toBe('self');
    const touched = system(() => db.select({ tenantId: schema.measurements.tenantId }).from(schema.measurements).where(eq(schema.measurements.source, source)).all());
    expect(new Set(touched.map((row) => row.tenantId))).toEqual(new Set([B]));
  });

  it('a DELETE with no where in gym B removes only gym B’s rows', () => {
    const { memberA, memberB } = plantPair('delete-all');
    const ofA = plantMeasurement(A, memberA);
    plantMeasurement(B, memberB);
    const countOf = (tenantId: string): number =>
      system(() => db.select({ n: count() }).from(schema.measurements).where(eq(schema.measurements.tenantId, tenantId)).get()!.n);
    const beforeA = countOf(A);
    const beforeB = countOf(B);
    expect(beforeB).toBeGreaterThanOrEqual(1);

    const result = withTenant(B, () => db.delete(schema.measurements).run());

    expect(result.changes).toBe(beforeB);
    expect(countOf(B)).toBe(0);
    expect(countOf(A)).toBe(beforeA);
    expect(system(() => db.select().from(schema.measurements).where(eq(schema.measurements.id, ofA)).all())).toHaveLength(1);
  });
});

describe('insert in a tenant scope', () => {
  it('accepts a row of the scope’s own tenant', () => {
    const { name, memberB } = plantPair('insert-own');
    const row = habitRow(B, memberB, name);
    expect(withTenant(B, () => db.insert(schema.habits).values(row).run()).changes).toBe(1);
    expect(habitExists(row.id)).toBe(true);
  });

  it('refuses a row with no tenantId', () => {
    const { name, memberB } = plantPair('insert-missing');
    const { tenantId: _omitted, ...withoutTenant } = habitRow(B, memberB, name);
    expect(() =>
      withTenant(B, () => db.insert(schema.habits).values(withoutTenant as unknown as typeof schema.habits.$inferInsert).run()),
    ).toThrow(TenantScopeError);
    expect(habitExists(withoutTenant.id)).toBe(false);
  });

  it('refuses a row carrying another gym’s tenantId', () => {
    const { name, memberA } = plantPair('insert-foreign');
    const row = habitRow(A, memberA, name);
    expect(() => withTenant(B, () => db.insert(schema.habits).values(row).run())).toThrow(/TENANT_SCOPE: INSERT INTO habits for another tenant/);
    expect(habitExists(row.id)).toBe(false);
  });

  it('refuses a tenantId given as a SQL expression it cannot read', () => {
    const { name, memberA } = plantPair('insert-sql');
    const row = { ...habitRow(A, memberA, name), tenantId: sql<string>`${A}` };
    expect(() => withTenant(B, () => db.insert(schema.habits).values(row).run())).toThrow(TenantScopeError);
    expect(habitExists(row.id)).toBe(false);
  });

  it('inserts nothing when one row of a multi-row insert belongs to another gym', () => {
    const { name, memberA, memberB } = plantPair('insert-multi');
    const own = habitRow(B, memberB, name);
    const second = habitRow(B, memberB, name);
    const foreign = habitRow(A, memberA, name);
    expect(() => withTenant(B, () => db.insert(schema.habits).values([own, foreign, second]).run())).toThrow(TenantScopeError);
    expect(habitExists(own.id)).toBe(false);
    expect(habitExists(second.id)).toBe(false);
    expect(habitExists(foreign.id)).toBe(false);
  });

  it('allows onConflictDoNothing', () => {
    const { name, memberB } = plantPair('insert-nothing');
    const row = habitRow(B, memberB, name);
    const insert = (): { changes: number } => withTenant(B, () => db.insert(schema.habits).values(row).onConflictDoNothing().run());
    expect(insert().changes).toBe(1);
    expect(insert().changes).toBe(0);
    expect(habitExists(row.id)).toBe(true);
  });

  it('refuses onConflictDoUpdate', () => {
    const { name, memberB } = plantPair('insert-upsert');
    const existing = plantHabit(B, memberB, name);
    const row = { ...habitRow(B, memberB, name), id: existing };
    expect(() =>
      withTenant(B, () =>
        db
          .insert(schema.habits)
          .values(row)
          .onConflictDoUpdate({ target: schema.habits.id, set: { name: 'SAMPLE-overwritten' } })
          .run(),
      ),
    ).toThrow(/TENANT_SCOPE: .*ON CONFLICT DO UPDATE/);
    const stored = system(() => db.select({ name: schema.habits.name }).from(schema.habits).where(eq(schema.habits.id, existing)).get());
    expect(stored?.name).toBe(name);
  });

  it('refuses insert().select()', () => {
    const { name, memberA } = plantPair('insert-select');
    plantHabit(A, memberA, name);
    const before = system(() => db.select({ n: count() }).from(schema.habits).get()!.n);
    expect(() =>
      withTenant(B, () =>
        db
          .insert(schema.habits)
          .select(db.select().from(schema.habits).where(eq(schema.habits.name, name)))
          .run(),
      ),
    ).toThrow(/TENANT_SCOPE: .*SELECT is not supported/);
    expect(system(() => db.select({ n: count() }).from(schema.habits).get()!.n)).toBe(before);
  });

  it('refuses every write to a tenant table while the request has no tenant', () => {
    const { name, memberB } = plantPair('insert-unbound');
    const existing = plantHabit(B, memberB, name);
    const row = habitRow(B, memberB, name);
    runInRequestScope('test: unbound writes', () => {
      expect(() => db.insert(schema.habits).values(row).run()).toThrow(TenantScopeError);
      expect(() => db.update(schema.habits).set({ icon: 'SAMPLE' }).where(eq(schema.habits.id, existing)).run()).toThrow(TenantScopeError);
      expect(() => db.delete(schema.habits).where(eq(schema.habits.id, existing)).run()).toThrow(TenantScopeError);
    });
    expect(habitExists(row.id)).toBe(false);
    expect(habitExists(existing)).toBe(true);
  });
});

describe('update in a tenant scope', () => {
  it('refuses to move a row to another gym through a SQL expression', () => {
    const { name, memberB } = plantPair('update-sql');
    const habit = plantHabit(B, memberB, name);
    expect(() =>
      withTenant(B, () =>
        db
          .update(schema.habits)
          .set({ tenantId: sql<string>`${A}` })
          .where(eq(schema.habits.id, habit))
          .run(),
      ),
    ).toThrow(TenantScopeError);
    const stored = system(() => db.select({ tenantId: schema.habits.tenantId }).from(schema.habits).where(eq(schema.habits.id, habit)).get());
    expect(stored?.tenantId).toBe(B);
  });

  it('lets a gym change its own row, and restating its own tenantId is harmless', () => {
    const { name, memberB } = plantPair('update-own');
    const habit = plantHabit(B, memberB, name);
    const result = withTenant(B, () => db.update(schema.habits).set({ tenantId: B, icon: 'SAMPLE-own' }).where(eq(schema.habits.id, habit)).run());
    expect(result.changes).toBe(1);
    const stored = system(() => db.select().from(schema.habits).where(eq(schema.habits.id, habit)).get());
    expect(stored).toMatchObject({ tenantId: B, icon: 'SAMPLE-own' });
  });
});

describe('the tenants table', () => {
  const tenantRow = (tenantId: string) =>
    system(() => db.select().from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get());

  it('shows a gym its own row and no other', () => {
    const visible = withTenant(B, () => db.select({ id: schema.tenants.id }).from(schema.tenants).all());
    expect(visible).toEqual([{ id: B }]);
    expect(withTenant(B, () => db.select().from(schema.tenants).where(eq(schema.tenants.id, A)).all())).toEqual([]);
    expect(withTenant(A, () => db.select({ id: schema.tenants.id }).from(schema.tenants).all())).toEqual([{ id: A }]);
  });

  it('an update or delete aimed at another gym’s row affects 0 rows', () => {
    const before = tenantRow(A);
    expect(before).toBeDefined();
    const updated = withTenant(B, () =>
      db.update(schema.tenants).set({ displayName: 'SAMPLE hijacked' }).where(eq(schema.tenants.id, A)).run(),
    );
    expect(updated.changes).toBe(0);
    const deleted = withTenant(B, () => db.delete(schema.tenants).where(eq(schema.tenants.id, A)).run());
    expect(deleted.changes).toBe(0);
    expect(tenantRow(A)).toEqual(before);
  });

  it('an update with no where touches only the gym’s own row', () => {
    const beforeA = tenantRow(A);
    const beforeB = tenantRow(B);
    expect(beforeB).toBeDefined();
    const result = withTenant(B, () => db.update(schema.tenants).set({ displayName: beforeB!.displayName }).run());
    expect(result.changes).toBe(1);
    expect(tenantRow(A)).toEqual(beforeA);
    expect(tenantRow(B)).toEqual(beforeB);
  });

  it('a gym cannot create a tenant', () => {
    const tenantId = id('ten');
    expect(() =>
      withTenant(B, () =>
        db
          .insert(schema.tenants)
          .values({
            id: tenantId,
            slug: `sample-${tenantId}`,
            legalName: 'SAMPLE',
            displayName: 'SAMPLE',
            featureFlags: {},
            quotas: {},
            branding: {},
            policy: {},
            createdAt: now,
            updatedAt: now,
          })
          .run(),
      ),
    ).toThrow(/TENANT_SCOPE: a tenant scope cannot create tenants/);
    expect(tenantRow(tenantId)).toBeUndefined();
  });

  it('the system scope sees both gyms', () => {
    const ids = system(() => db.select({ id: schema.tenants.id }).from(schema.tenants).all()).map((row) => row.id);
    expect(ids).toEqual(expect.arrayContaining([A, B]));
  });
});

describe('exercises: the shared library and a gym’s own additions', () => {
  const visibleTo = (tenantId: string, exerciseId: string): boolean =>
    withTenant(tenantId, () => db.select({ id: schema.exercises.id }).from(schema.exercises).where(eq(schema.exercises.id, exerciseId)).all())
      .length === 1;

  it('a shared row (tenant_id null) is visible to both gyms', () => {
    const shared = plantExercise(null, 'SAMPLE shared exercise');
    expect(visibleTo(A, shared)).toBe(true);
    expect(visibleTo(B, shared)).toBe(true);
    const seeded = withTenant(B, () => db.select({ n: count() }).from(schema.exercises).where(isNull(schema.exercises.tenantId)).get()!.n);
    expect(seeded).toBe(system(() => db.select({ n: count() }).from(schema.exercises).where(isNull(schema.exercises.tenantId)).get()!.n));
  });

  it('a gym’s own exercise is invisible to the other gym', () => {
    const ofA = plantExercise(A, 'SAMPLE exercise of gym A');
    const ofB = plantExercise(B, 'SAMPLE exercise of gym B');
    expect(visibleTo(A, ofA)).toBe(true);
    expect(visibleTo(B, ofA)).toBe(false);
    expect(visibleTo(B, ofB)).toBe(true);
    expect(visibleTo(A, ofB)).toBe(false);
    const tenantsSeenByB = withTenant(B, () => db.select({ tenantId: schema.exercises.tenantId }).from(schema.exercises).all());
    expect(tenantsSeenByB.every((row) => row.tenantId === null || row.tenantId === B)).toBe(true);
  });

  it('an update or delete of a shared row from a gym’s scope affects 0 rows', () => {
    const shared = plantExercise(null, 'SAMPLE shared exercise');
    const read = () => system(() => db.select().from(schema.exercises).where(eq(schema.exercises.id, shared)).get());
    const before = read();
    const updated = withTenant(B, () => db.update(schema.exercises).set({ name: 'SAMPLE defaced' }).where(eq(schema.exercises.id, shared)).run());
    expect(updated.changes).toBe(0);
    const deleted = withTenant(B, () => db.delete(schema.exercises).where(eq(schema.exercises.id, shared)).run());
    expect(deleted.changes).toBe(0);
    expect(read()).toEqual(before);
  });

  it('a gym can change its own exercise, and cannot add to the shared library', () => {
    const ofB = plantExercise(B, 'SAMPLE exercise of gym B');
    const updated = withTenant(B, () => db.update(schema.exercises).set({ name: 'SAMPLE renamed' }).where(eq(schema.exercises.id, ofB)).run());
    expect(updated.changes).toBe(1);
    const sharedId = id('exr');
    expect(() =>
      withTenant(B, () =>
        db
          .insert(schema.exercises)
          .values({
            id: sharedId,
            tenantId: null,
            slug: `sample-${sharedId}`,
            name: 'SAMPLE',
            aliases: [],
            equipment: 'SAMPLE',
            primaryMuscles: [],
            secondaryMuscles: [],
            instructions: [],
            cues: [],
            contraindications: [],
            substitutionIds: [],
          })
          .run(),
      ),
    ).toThrow(TenantScopeError);
    expect(system(() => db.select().from(schema.exercises).where(eq(schema.exercises.id, sharedId)).all())).toEqual([]);
  });
});

describe('global tables', () => {
  it('job_runs and achievements are readable in an unbound request scope', () => {
    const jobRunId = plantJobRun();
    const achievements = system(() => db.select({ n: count() }).from(schema.achievements).get()!.n);
    runInRequestScope('test: unbound global read', () => {
      expect(currentTenantId()).toBeNull();
      expect(db.select({ id: schema.jobRuns.id }).from(schema.jobRuns).where(eq(schema.jobRuns.id, jobRunId)).all()).toEqual([{ id: jobRunId }]);
      expect(db.select().from(schema.achievements).all()).toHaveLength(achievements);
    });
  });

  it('a gym’s scope does not narrow a global table', () => {
    const jobRunId = plantJobRun();
    expect(withTenant(B, () => db.select({ id: schema.jobRuns.id }).from(schema.jobRuns).where(eq(schema.jobRuns.id, jobRunId)).all())).toEqual([
      { id: jobRunId },
    ]);
    expect(withTenant(A, () => db.select({ id: schema.jobRuns.id }).from(schema.jobRuns).where(eq(schema.jobRuns.id, jobRunId)).all())).toEqual([
      { id: jobRunId },
    ]);
  });
});

describe('failing closed', () => {
  const selectMembers = (name: string) => (): Array<{ id: string }> =>
    db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.lastName, name)).all();

  it('a request scope refuses tenant tables until it is bound, then serves only its tenant', () => {
    const { name, memberB } = plantPair('request');
    runInRequestScope('test: request', () => {
      expect(selectMembers(name)).toThrow(TenantScopeError);
      expect(selectMembers(name)).toThrow(/has no tenant yet/);
      bindRequestTenant(B);
      expect(selectMembers(name)()).toEqual([{ id: memberB }]);
    });
  });

  it('binding the same tenant twice is a no-op', () => {
    const { name, memberB } = plantPair('rebind');
    runInRequestScope('test: rebind', () => {
      bindRequestTenant(B);
      expect(() => bindRequestTenant(B)).not.toThrow();
      expect(currentTenantId()).toBe(B);
      expect(selectMembers(name)()).toEqual([{ id: memberB }]);
    });
  });

  it('binding a second tenant is refused and the first binding stands', () => {
    const { name, memberB } = plantPair('rebind-other');
    runInRequestScope('test: rebind other', () => {
      bindRequestTenant(B);
      expect(() => bindRequestTenant(A)).toThrow(TenantScopeError);
      expect(currentTenantId()).toBe(B);
      expect(selectMembers(name)()).toEqual([{ id: memberB }]);
    });
  });

  it('bindRequestTenant outside any scope throws', () => {
    expect(() => bindRequestTenant(B)).toThrow(TenantScopeError);
  });

  it('bindRequestTenant cannot switch an explicit tenant scope or bind inside the system scope', () => {
    withTenant(B, () => {
      expect(() => bindRequestTenant(B)).not.toThrow();
      expect(() => bindRequestTenant(A)).toThrow(TenantScopeError);
      expect(currentTenantId()).toBe(B);
    });
    system(() => {
      expect(() => bindRequestTenant(B)).toThrow(TenantScopeError);
      expect(currentTenantId()).toBeNull();
    });
  });

  it('one request’s binding does not leak into another request', () => {
    const { name } = plantPair('two-requests');
    runInRequestScope('test: first request', () => bindRequestTenant(B));
    runInRequestScope('test: second request', () => {
      expect(currentTenantId()).toBeNull();
      expect(selectMembers(name)).toThrow(TenantScopeError);
    });
  });

  it('under the server policy (deny) a query outside any scope is refused', () => {
    const { name, memberA, memberB } = plantPair('deny');
    setUnscopedPolicy('deny');
    try {
      expect(selectMembers(name)).toThrow(TenantScopeError);
      expect(selectMembers(name)).toThrow(/no tenant scope is open/);
      expect(() => db.update(schema.members).set({ memberNotes: 'SAMPLE' }).where(eq(schema.members.id, memberB)).run()).toThrow(TenantScopeError);
      expect(() => db.delete(schema.members).where(eq(schema.members.id, memberB)).run()).toThrow(TenantScopeError);
      // Explicit scopes still work under deny.
      expect(withTenant(A, selectMembers(name))).toEqual([{ id: memberA }]);
    } finally {
      setUnscopedPolicy('system', 'test fixtures');
    }
    expect(selectMembers(name)()).toHaveLength(2);
  });

  it('asSystem works under the deny policy', () => {
    const { name } = plantPair('deny-system');
    setUnscopedPolicy('deny');
    try {
      expect(asSystem('test: system under deny', selectMembers(name))).toHaveLength(2);
    } finally {
      setUnscopedPolicy('system', 'test fixtures');
    }
  });

  it('asSystem needs a reason', () => {
    expect(() => asSystem('', () => 1)).toThrow(TenantScopeError);
    expect(() => asSystem('   ', () => 1)).toThrow(TenantScopeError);
  });

  it('withTenant refuses a malformed tenant id without running the work', () => {
    let ran = false;
    const work = (): void => {
      ran = true;
    };
    expect(() => withTenant('bad id!', work)).toThrow(TenantScopeError);
    expect(() => withTenant('', work)).toThrow(TenantScopeError);
    expect(() => withTenant("ten_reef' or '1'='1", work)).toThrow(TenantScopeError);
    expect(() => withTenant(undefined as unknown as string, work)).toThrow(TenantScopeError);
    expect(ran).toBe(false);
  });

  it('relational queries (db.query.*) are refused in a tenant scope', () => {
    expect(() => withTenant(B, () => db.query.members.findMany({ limit: 1 }).sync())).toThrow(TenantScopeError);
    expect(() => runInRequestScope('test: relational', () => db.query.members.findMany({ limit: 1 }).sync())).toThrow(TenantScopeError);
    expect(system(() => db.query.members.findMany({ limit: 1 }).sync())).toHaveLength(1);
  });
});

describe('nesting and propagation', () => {
  const tenantsSeen = (name: string): string[] =>
    db
      .select({ tenantId: schema.members.tenantId })
      .from(schema.members)
      .where(eq(schema.members.lastName, name))
      .all()
      .map((row) => row.tenantId)
      .sort();

  it('withTenant(A) inside withTenant(B) serves A, then B again', () => {
    const { name } = plantPair('nest');
    withTenant(B, () => {
      expect(tenantsSeen(name)).toEqual([B]);
      withTenant(A, () => {
        expect(currentTenantId()).toBe(A);
        expect(tenantsSeen(name)).toEqual([A]);
      });
      expect(currentTenantId()).toBe(B);
      expect(tenantsSeen(name)).toEqual([B]);
    });
  });

  it('asSystem inside a tenant scope lifts it, and the tenant scope returns afterwards', () => {
    const { name } = plantPair('nest-system');
    withTenant(B, () => {
      asSystem('test: nested system', () => {
        expect(currentTenantId()).toBeNull();
        expect(tenantsSeen(name)).toEqual([A, B].sort());
      });
      expect(currentTenantId()).toBe(B);
      expect(tenantsSeen(name)).toEqual([B]);
    });
  });

  it('a tenant scope inside the system scope narrows it, and a throw restores the outer scope', () => {
    const { name } = plantPair('nest-throw');
    system(() => {
      expect(() =>
        withTenant(B, () => {
          expect(tenantsSeen(name)).toEqual([B]);
          throw new Error('SAMPLE failure inside the scope');
        }),
      ).toThrow('SAMPLE failure inside the scope');
      expect(currentTenantId()).toBeNull();
      expect(tenantsSeen(name)).toEqual([A, B].sort());
    });
    expect(currentTenantId()).toBeNull();
  });

  it('the scope survives await, setTimeout and queueMicrotask continuations', async () => {
    const { name } = plantPair('async');
    await withTenant(B, async () => {
      await Promise.resolve();
      expect(currentTenantId()).toBe(B);
      expect(tenantsSeen(name)).toEqual([B]);

      await new Promise<void>((resolve) => setTimeout(resolve, 5));
      expect(tenantsSeen(name)).toEqual([B]);

      const fromTimer = await new Promise<string[]>((resolve, reject) => {
        setTimeout(() => {
          try {
            resolve(tenantsSeen(name));
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        }, 1);
      });
      expect(fromTimer).toEqual([B]);

      const fromMicrotask = await new Promise<string[]>((resolve, reject) => {
        queueMicrotask(() => {
          try {
            resolve(tenantsSeen(name));
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        });
      });
      expect(fromMicrotask).toEqual([B]);
    });
    expect(currentTenantId()).toBeNull();
  });

  it('interleaved async work for two gyms never sees the other gym’s scope', async () => {
    const { name } = plantPair('interleave');
    const order = [A, B, A, B, B, A];
    const seen = await Promise.all(
      order.map((tenantId, index) =>
        withTenant(tenantId, async () => {
          const rows: string[] = [];
          for (let step = 0; step < 4; step += 1) {
            await new Promise<void>((resolve) => setTimeout(resolve, (index * 3 + step * 2) % 5));
            expect(currentTenantId()).toBe(tenantId);
            rows.push(...tenantsSeen(name));
          }
          return rows;
        }),
      ),
    );
    seen.forEach((rows, index) => {
      expect(rows).toEqual([order[index], order[index], order[index], order[index]]);
    });
  });

  it('a request bound after an await is bound for the rest of that request', async () => {
    const { name } = plantPair('request-async');
    await runInRequestScope('test: async request', async () => {
      await Promise.resolve();
      expect(() => tenantsSeen(name)).toThrow(TenantScopeError);
      await new Promise<void>((resolve) => setTimeout(resolve, 1));
      bindRequestTenant(B);
      await Promise.resolve();
      expect(tenantsSeen(name)).toEqual([B]);
    });
  });

  it('holds inside transact()', () => {
    const { name, memberA, memberB } = plantPair('transact');
    const own = habitRow(B, memberB, name);
    const foreign = habitRow(A, memberA, name);
    withTenant(B, () => {
      transact(() => {
        expect(connection.inTransaction).toBe(true);
        expect(tenantsSeen(name)).toEqual([B]);
        db.insert(schema.habits).values(own).run();
      });
      // A refused statement aborts the transaction and everything in it.
      const second = habitRow(B, memberB, name);
      expect(() =>
        transact(() => {
          db.insert(schema.habits).values(second).run();
          db.insert(schema.habits).values(foreign).run();
        }),
      ).toThrow(TenantScopeError);
      expect(db.select().from(schema.habits).where(eq(schema.habits.id, second.id)).all()).toEqual([]);
    });
    expect(habitExists(own.id)).toBe(true);
    expect(habitExists(foreign.id)).toBe(false);
  });

  it('holds inside db.transaction()', () => {
    const { name, memberA, memberB } = plantPair('transaction');
    const own = habitRow(B, memberB, name);
    const rolledBack = habitRow(B, memberB, name);
    const foreign = habitRow(A, memberA, name);
    withTenant(B, () => {
      const seen = db.transaction((tx) => {
        tx.insert(schema.habits).values(own).run();
        return tx
          .select({ tenantId: schema.members.tenantId })
          .from(schema.members)
          .where(eq(schema.members.lastName, name))
          .all();
      });
      expect(seen).toEqual([{ tenantId: B }]);
      expect(() =>
        db.transaction((tx) => {
          tx.insert(schema.habits).values(rolledBack).run();
          tx.insert(schema.habits).values(foreign).run();
        }),
      ).toThrow(TenantScopeError);
    });
    expect(habitExists(own.id)).toBe(true);
    expect(habitExists(rolledBack.id)).toBe(false);
    expect(habitExists(foreign.id)).toBe(false);
  });

  it('a transaction opened by the system can do one gym’s work in a nested tenant scope', () => {
    const { name, memberA } = plantPair('transaction-nested');
    const foreign = habitRow(A, memberA, name);
    system(() =>
      db.transaction((tx) => {
        expect(tx.select().from(schema.members).where(eq(schema.members.lastName, name)).all()).toHaveLength(2);
        withTenant(B, () => {
          expect(tx.select().from(schema.members).where(eq(schema.members.lastName, name)).all()).toHaveLength(1);
          expect(() => tx.insert(schema.habits).values(foreign).run()).toThrow(TenantScopeError);
        });
      }),
    );
    expect(habitExists(foreign.id)).toBe(false);
  });
});

describe('raw SQL', () => {
  it('db.all(sql`select 1`) throws in a tenant scope and works as the system', () => {
    expect(() => withTenant(B, () => db.all(sql`select 1 as one`))).toThrow(TenantScopeError);
    expect(system(() => db.all<{ one: number }>(sql`select 1 as one`))).toEqual([{ one: 1 }]);
  });

  it('db.run, db.get and db.values are refused in a tenant scope and in an unbound request', () => {
    withTenant(B, () => {
      expect(() => db.run(sql`select 1`)).toThrow(TenantScopeError);
      expect(() => db.get(sql`select 1`)).toThrow(TenantScopeError);
      expect(() => db.values(sql`select 1`)).toThrow(TenantScopeError);
    });
    runInRequestScope('test: raw sql', () => {
      expect(() => db.all(sql`select 1`)).toThrow(TenantScopeError);
      expect(() => db.get(sql`select 1`)).toThrow(TenantScopeError);
    });
    expect(system(() => db.get<{ one: number }>(sql`select 1 as one`))).toEqual({ one: 1 });
    expect(system(() => db.values(sql`select 1`))).toEqual([[1]]);
  });

  it('db.$count(members) throws in a tenant scope and works as the system', async () => {
    expect(() => withTenant(B, () => db.$count(schema.members))).toThrow(TenantScopeError);
    const total = await asSystem('test: count as the system', () => db.$count(schema.members));
    const expected = system(() => db.select({ n: count() }).from(schema.members).get()!.n);
    expect(total).toBe(expected);
    expect(total).toBeGreaterThan(0);
  });

  it('a raw SQL table in from() cannot be used to read another gym from a tenant scope', () => {
    const { name, memberA } = plantPair('raw-from');
    const visible = idsVisibleTo(B, () =>
      db
        .select({ id: sql<string>`id` })
        .from(sql`members`)
        .where(sql`last_name = ${name}`)
        .all(),
    );
    expect(visible).not.toContain(memberA);
  });
});

describe('the scope is taken when a query runs, not when it is built', () => {
  it('a builder made once outside any scope returns each gym’s rows when run in that gym’s scope', () => {
    const { name, memberA, memberB } = plantPair('builder');
    const query = db
      .select({ id: schema.members.id, tenantId: schema.members.tenantId })
      .from(schema.members)
      .where(eq(schema.members.lastName, name));

    expect(withTenant(A, () => query.all())).toEqual([{ id: memberA, tenantId: A }]);
    expect(withTenant(B, () => query.all())).toEqual([{ id: memberB, tenantId: B }]);
    expect(withTenant(A, () => query.all())).toEqual([{ id: memberA, tenantId: A }]);
    expect(query.all()).toHaveLength(2);
    runInRequestScope('test: reused builder', () => {
      expect(() => query.all()).toThrow(TenantScopeError);
    });
  });

  it('an update builder made in one gym’s scope and run in another’s touches only the gym it runs in', () => {
    const { name, memberA, memberB } = plantPair('builder-update');
    const ofA = plantHabit(A, memberA, name);
    const ofB = plantHabit(B, memberB, name);
    const update = withTenant(A, () => db.update(schema.habits).set({ icon: 'SAMPLE-reused' }).where(eq(schema.habits.name, name)));

    expect(withTenant(B, () => update.run()).changes).toBe(1);
    expect(iconOf(ofB)).toBe('SAMPLE-reused');
    expect(iconOf(ofA)).toBe('dot');
  });

  it('a .as("sq") sub-query built as the system does not carry the system’s reach into a tenant scope', () => {
    const { name, memberA } = plantPair('subquery-reuse');
    const sq = system(() => db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.lastName, name)).as('sq'));
    expect(idsVisibleTo(B, () => db.select().from(sq).all())).not.toContain(memberA);
  });

  it('a .as("sq") sub-query built in gym A’s scope does not show gym A’s rows in gym B’s scope', () => {
    const { name, memberA } = plantPair('subquery-cross');
    const sq = withTenant(A, () => db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.lastName, name)).as('sq'));
    expect(idsVisibleTo(B, () => db.select().from(sq).all())).not.toContain(memberA);
  });

  it('a CTE built in gym A’s scope does not show gym A’s rows in gym B’s scope', () => {
    const { name, memberA } = plantPair('cte-cross');
    const x = withTenant(A, () =>
      db.$with('x').as(db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.lastName, name))),
    );
    expect(idsVisibleTo(B, () => db.with(x).select().from(x).all())).not.toContain(memberA);
  });

  it('a prepared statement made in gym A’s scope does not return gym A’s rows in gym B’s scope', () => {
    const { name, memberA } = plantPair('prepared');
    const prepared = withTenant(A, () =>
      db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.lastName, name)).prepare(),
    );
    expect(idsVisibleTo(B, () => prepared.all())).not.toContain(memberA);
  });
});

describe('explicit tenant predicates', () => {
  it('a whole table selected as a field (select({ member: members, branch: branches })) works in a scope and stays scoped', () => {
    // Regression (S02 gate): the raw-SQL table guard first mistook a table used
    // as a selection for a table named inside raw SQL, and refused the inbox,
    // search and moderation queries that select this way.
    const { name, memberA, memberB } = plantPair('whole-table-field');
    const rows = withTenant(B, () =>
      db
        .select({ member: schema.members, branch: schema.branches })
        .from(schema.members)
        .innerJoin(schema.branches, eq(schema.branches.id, schema.members.homeBranchId))
        .where(eq(schema.members.lastName, name))
        .all(),
    );
    expect(rows.map((row) => row.member.id)).toEqual([memberB]);
    expect(rows.map((row) => row.member.id)).not.toContain(memberA);
    expect(rows.every((row) => row.branch.tenantId === B)).toBe(true);
  });

  it('a predicate naming gym A inside gym B’s scope matches nothing', () => {
    const { name, memberA, memberB } = plantPair('explicit');
    const naming = (tenantId: string) => (): Array<{ id: string }> =>
      db
        .select({ id: schema.members.id })
        .from(schema.members)
        .where(and(eq(schema.members.tenantId, tenantId), eq(schema.members.lastName, name)))
        .all();

    expect(system(naming(A))).toEqual([{ id: memberA }]);
    expect(withTenant(B, naming(A))).toEqual([]);
    expect(withTenant(B, () => db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.id, memberA)).all())).toEqual([]);
    expect(withTenant(B, naming(B))).toEqual([{ id: memberB }]);
  });

  it('or() in the caller’s where cannot widen the scope', () => {
    const { memberA, memberB } = plantPair('or-builder');
    const rows = withTenant(B, () =>
      db
        .select({ id: schema.members.id })
        .from(schema.members)
        .where(or(eq(schema.members.id, memberB), eq(schema.members.id, memberA)))
        .all(),
    );
    expect(rows).toEqual([{ id: memberB }]);
  });

  it('a raw SQL where with a top-level OR cannot widen a SELECT beyond the scope', () => {
    const { memberA, memberB } = plantPair('or-select');
    const rows = withTenant(B, () =>
      db
        .select({ id: schema.members.id })
        .from(schema.members)
        .where(sql`${schema.members.id} = ${memberB} or ${schema.members.id} = ${memberA}`)
        .all(),
    );
    expect(rows).toEqual([{ id: memberB }]);
  });

  it('a raw SQL join condition with a top-level OR cannot pull in another gym’s rows', () => {
    const { memberA, memberB } = plantPair('or-join');
    const jobRunId = plantJobRun();
    const rows = withTenant(B, () =>
      db
        .select({ id: schema.members.id })
        .from(schema.jobRuns)
        .innerJoin(schema.members, sql`${schema.members.id} = ${memberA} or ${schema.members.id} = ${memberB}`)
        .where(eq(schema.jobRuns.id, jobRunId))
        .all(),
    );
    expect(rows).toEqual([{ id: memberB }]);
  });

  it('a raw SQL where with a top-level OR cannot make an UPDATE change another gym’s row', () => {
    const { name, memberA, memberB } = plantPair('or-update');
    const ofA = plantHabit(A, memberA, name);
    const ofB = plantHabit(B, memberB, name);
    const result = withTenant(B, () =>
      db
        .update(schema.habits)
        .set({ icon: 'SAMPLE-or' })
        .where(sql`${schema.habits.id} = ${ofB} or ${schema.habits.id} = ${ofA}`)
        .run(),
    );
    expect(iconOf(ofA)).toBe('dot');
    expect(iconOf(ofB)).toBe('SAMPLE-or');
    expect(result.changes).toBe(1);
  });

  it('a raw SQL where with a top-level OR cannot make a DELETE remove another gym’s row', () => {
    const { name, memberA, memberB } = plantPair('or-delete');
    const ofA = plantHabit(A, memberA, name);
    const ofB = plantHabit(B, memberB, name);
    const result = withTenant(B, () =>
      db
        .delete(schema.habits)
        .where(sql`${schema.habits.id} = ${ofB} or ${schema.habits.id} = ${ofA}`)
        .run(),
    );
    expect(habitExists(ofA)).toBe(true);
    expect(habitExists(ofB)).toBe(false);
    expect(result.changes).toBe(1);
  });
});

describe('currentTenantId() and describeScope()', () => {
  it('report no scope under each unscoped policy', () => {
    expect(currentTenantId()).toBeNull();
    expect(describeScope()).toBe('none (system)');
    setUnscopedPolicy('deny');
    try {
      expect(currentTenantId()).toBeNull();
      expect(describeScope()).toBe('none (deny)');
    } finally {
      setUnscopedPolicy('system', 'test fixtures');
    }
  });

  it('report a tenant scope with its label', () => {
    withTenant(B, () => {
      expect(currentTenantId()).toBe(B);
      expect(describeScope()).toBe(`tenant ${B} (withTenant)`);
    });
    withTenant(
      A,
      () => {
        expect(currentTenantId()).toBe(A);
        expect(describeScope()).toBe(`tenant ${A} (SAMPLE job)`);
      },
      'SAMPLE job',
    );
  });

  it('report the system scope with its reason', () => {
    asSystem('SAMPLE reason', () => {
      expect(currentTenantId()).toBeNull();
      expect(describeScope()).toBe('system: SAMPLE reason');
    });
  });

  it('report a request scope before and after it is bound', () => {
    runInRequestScope('GET /sample', () => {
      expect(currentTenantId()).toBeNull();
      expect(describeScope()).toBe('request GET /sample (unbound)');
      bindRequestTenant(B);
      expect(currentTenantId()).toBe(B);
      expect(describeScope()).toBe(`request GET /sample → tenant ${B}`);
    });
    expect(currentTenantId()).toBeNull();
  });
});
