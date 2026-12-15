import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { is } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { sqlite } from '../db/client.js';
import * as schema from '../db/schema/index.js';
import {
  tenantGuardStatements,
  tenantImmutableTriggerName,
  tenantKeyIndexName,
  tenantReferenceTriggerName,
  tenantTables,
} from '../db/tenant-guards.js';
import { NOT_TENANT_REFERENCES, PLATFORM_ACTOR_COLUMNS, TENANT_REFERENCES } from '../db/tenant-references.js';

/**
 * The database's tenant guards (ADR 0006) exist for every tenant-owned table
 * and every reference column, and nothing in the schema escapes the registry.
 * A new table or `*_id` column fails here until it is classified and its guard
 * migration generated (`pnpm -F @shark/api db:tenant-guards`).
 */

const objects = (type: 'index' | 'trigger'): Set<string> =>
  new Set(
    (sqlite.prepare('select name from sqlite_master where type = ?').all(type) as Array<{ name: string }>).map((row) => row.name),
  );

const parentsOf = (parents: string | readonly string[]): readonly string[] => (typeof parents === 'string' ? [parents] : parents);

function tableColumns(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const value of Object.values(schema)) {
    if (!is(value, SQLiteTable)) continue;
    const config = getTableConfig(value);
    out.set(config.name, config.columns.map((column) => column.name));
  }
  return out;
}

describe('tenant guards in the live database', () => {
  const tables = tenantTables();

  it('covers the 169 tenant-owned tables the schema has', () => {
    // `tenants`, `job_runs` and `achievements` are the only tables without a tenant.
    // S05 added devices, device_enrollments, device_punches, guest_visits, staff_clock_entries.
    // S06 added renewal_contacts (pipeline, renewals, referrals) and campaigns.
    // S07 added class_fees, booking_blocks, calendar_feeds (class rules, calendar feed) and
    // trainer_availability, trainer_availability_exceptions, diet_plans, trainer_notes (PT, trainer console).
    // S08 added announcement_reads, polls, poll_options, poll_votes, pr_high_fives, wearable_imports and
    // notification_preferences (member community, wearables, notification settings).
    // S09 (public API) added api_keys.
    // S09 (data exchange) added data_import_mappings, data_import_runs, sync_connections, sync_records,
    // sync_conflicts, sync_runs and schedule_feeds.
    // S10 (franchise) added branch_franchisees and royalty_rules.
    // S11 (personal data) added privacy_notices, notice_acceptances, consent_events, privacy_settings,
    // retention_runs, privacy_incidents, guardian_consents, health_notes and privacy_download_grants.
    expect(tables.length).toBe(169);
  });

  it('has a unique (tenant_id, key) index on every tenant-owned table', () => {
    const indexes = objects('index');
    const missing = tables.filter((table) => !table.keyIsPrimary && !indexes.has(tenantKeyIndexName(table.name)));
    expect(missing.map((table) => table.name)).toEqual([]);
    for (const table of tables) {
      // The index must lead with tenant_id (ENGINEERING-STANDARDS §2).
      if (table.keyIsPrimary) continue;
      const name = tenantKeyIndexName(table.name);
      const columns = (sqlite.prepare(`pragma index_info("${name}")`).all() as Array<{ name: string }>).map((row) => row.name);
      expect(columns, table.name).toEqual(['tenant_id', ...table.key]);
    }
  });

  it('gives every tenant-owned table a key, or a primary key that already starts with tenant_id', () => {
    expect(tables.filter((table) => table.key.length === 0).map((table) => table.name)).toEqual([]);
    // idempotency_keys: PRIMARY KEY (tenant_id, key) is the index itself.
    expect(tables.filter((table) => table.keyIsPrimary).map((table) => table.name)).toEqual(['idempotency_keys']);
    const pk = (sqlite.prepare('pragma table_info(idempotency_keys)').all() as Array<{ name: string; pk: number }>)
      .filter((column) => column.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map((column) => column.name);
    expect(pk).toEqual(['tenant_id', 'key']);
  });

  it('makes tenant_id immutable on every tenant-owned table', () => {
    const triggers = objects('trigger');
    expect(tables.filter((table) => !triggers.has(tenantImmutableTriggerName(table.name))).map((table) => table.name)).toEqual([]);
  });

  it('has insert and update reference triggers for every table in the registry', () => {
    const triggers = objects('trigger');
    const missing = Object.keys(TENANT_REFERENCES).flatMap((table) =>
      (['insert', 'update'] as const).map((event) => tenantReferenceTriggerName(table, event)).filter((name) => !triggers.has(name)),
    );
    expect(missing).toEqual([]);
  });

  it('runs the trigger SQL the registry generates today (a changed registry needs a new migration)', () => {
    const live = new Map(
      (sqlite.prepare("select name, sql from sqlite_master where type = 'trigger' and name like '%tenant%'").all() as Array<{
        name: string;
        sql: string;
      }>).map((row) => [row.name, row.sql.replace(/\s+/g, ' ').trim()]),
    );
    const generated = tenantGuardStatements()
      .filter((statement) => statement.startsWith('CREATE TRIGGER'))
      .map((statement) => statement.replace('CREATE TRIGGER IF NOT EXISTS', 'CREATE TRIGGER').replace(/\s+/g, ' ').trim());
    const stale = generated.filter((statement) => {
      const name = /CREATE TRIGGER "([^"]+)"/.exec(statement)?.[1] ?? '';
      return live.get(name) !== statement;
    });
    expect(stale.map((statement) => /"([^"]+)"/.exec(statement)?.[1])).toEqual([]);
  });
});

describe('the reference registry', () => {
  const columns = tableColumns();
  const tenantTableNames = new Set(tenantTables().map((table) => table.name));

  it('classifies every *_id column of every tenant-owned table', () => {
    const unclassified: string[] = [];
    for (const table of tenantTableNames) {
      for (const column of columns.get(table) ?? []) {
        if (!column.endsWith('_id') || column === 'tenant_id') continue;
        const key = `${table}.${column}`;
        if (TENANT_REFERENCES[table]?.[column] === undefined && NOT_TENANT_REFERENCES[key] === undefined) unclassified.push(key);
      }
    }
    expect(unclassified).toEqual([]);
  });

  it('names only real columns and real tenant-owned parents with an id', () => {
    const problems: string[] = [];
    for (const [table, references] of Object.entries(TENANT_REFERENCES)) {
      if (!tenantTableNames.has(table)) problems.push(`${table}: not a tenant-owned table`);
      for (const [column, parents] of Object.entries(references)) {
        if (!(columns.get(table) ?? []).includes(column)) problems.push(`${table}.${column}: no such column`);
        if (NOT_TENANT_REFERENCES[`${table}.${column}`]) problems.push(`${table}.${column}: also listed as not a reference`);
        for (const parent of parentsOf(parents)) {
          const parentColumns = columns.get(parent) ?? [];
          if (!parentColumns.includes('id') || !parentColumns.includes('tenant_id')) problems.push(`${table}.${column} → ${parent}: parent lacks id/tenant_id`);
        }
      }
    }
    for (const key of Object.keys(NOT_TENANT_REFERENCES)) {
      const [table, column] = key.split('.') as [string, string];
      if (!(columns.get(table) ?? []).includes(column)) problems.push(`${key}: exemption for a column that does not exist`);
    }
    for (const key of PLATFORM_ACTOR_COLUMNS) {
      const [table, column] = key.split('.') as [string, string];
      if (TENANT_REFERENCES[table]?.[column] === undefined) problems.push(`${key}: platform column not in the registry`);
    }
    expect(problems).toEqual([]);
  });

  it('finds no cross-tenant reference in the seeded data', () => {
    const offenders: string[] = [];
    for (const [table, references] of Object.entries(TENANT_REFERENCES)) {
      for (const [column, parents] of Object.entries(references)) {
        for (const parent of parentsOf(parents)) {
          const platform = PLATFORM_ACTOR_COLUMNS.has(`${table}.${column}`)
            ? ` and p.tenant_id not in (select id from tenants where kind = 'platform')`
            : '';
          const row = sqlite
            .prepare(
              `select count(*) as n from "${table}" c join "${parent}" p on p.id = c."${column}" where p.tenant_id <> c.tenant_id${platform}`,
            )
            .get() as { n: number };
          if (row.n > 0) offenders.push(`${table}.${column} → ${parent}: ${row.n}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('raw SQL in app code', () => {
  // The scoped compiler refuses a tenant table interpolated into raw SQL
  // (`${schema.members}`), but a table written as plain text in a raw chunk
  // (`sql\`select count(*) from bookings\``) is invisible to it. App code
  // writes sub-queries with the query builder; only the system-scope jobs
  // below may write raw table names.
  const ALLOWED = new Set(['src/services/maintenance.ts']);
  const root = resolve(import.meta.dirname, '..');
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === '__tests__' ? [] : files(path);
      return path.endsWith('.ts') ? [path] : [];
    });

  it('names no tenant table as text inside a raw sql template', () => {
    const tables = tenantTables().map((table) => table.name).join('|');
    const tableInRaw = new RegExp(`\\b(from|join)\\s+"?(${tables})"?\\b`, 'i');
    const offenders: string[] = [];
    for (const file of files(root)) {
      const name = relative(resolve(root, '..'), file);
      if (ALLOWED.has(name) || name.startsWith('src/db/')) continue;
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(/sql(?:<[^>]*>)?`([^`]*)`/g)) {
        if (tableInRaw.test(match[1]!)) offenders.push(`${name}: ${match[1]!.replace(/\s+/g, ' ').slice(0, 100)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('uses no sql.raw or sql.identifier outside the data layer (text the scoped compiler cannot see)', () => {
    const offenders = files(root)
      .map((file) => relative(resolve(root, '..'), file))
      .filter((name) => !name.startsWith('src/db/') && !ALLOWED.has(name))
      .filter((name) => /\bsql\.(raw|identifier)\(/.test(readFileSync(resolve(root, '..', name), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
