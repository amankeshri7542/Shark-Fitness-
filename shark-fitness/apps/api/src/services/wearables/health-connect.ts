import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { WearableSample } from '@shark/domain';
import { WearableFileError, findZipEntry, inflateEntry, looksLikeZip } from './zip.js';
import type { ParseLimits } from './apple-health.js';

/**
 * Health Connect export (Android 14+: Health Connect → Export data, which
 * writes `Health Connect.zip` holding one SQLite database).
 *
 * Format assumptions, written down because nothing here was checked against a
 * real phone (docs/phases/S08/PHASE-NOTES-community.md, KNOWN-ISSUES):
 *
 * - The archive holds one `*.db` SQLite file (`health_connect_export.db`).
 * - Steps are rows of `steps_record_table` with `count`, `start_time` and
 *   `end_time` in epoch milliseconds and `start_zone_offset` in seconds.
 * - Sleep is `sleep_session_record_table` (`start_time`, `end_time`,
 *   `end_zone_offset`). When `sleep_stages_table` exists with `parent_key`,
 *   `stage_start_time`, `stage_end_time` and `stage_type`, only the asleep
 *   stages count (2 sleeping, 4 light, 5 deep, 6 REM); otherwise the whole
 *   session does.
 * - `app_info_id` joins `application_info_table.row_id` for the app's name.
 *
 * A database someone else made is hostile input, so it is opened read-only
 * from a private temporary directory, with `trusted_schema` off (no function
 * in the file's schema runs), a quick integrity check first, and only real
 * tables are read, by names checked against the catalogue. Columns that are
 * missing make the table count as absent rather than an error.
 */

const MAX_DB_BYTES = 100 * 1024 * 1024;
const SQLITE_HEADER = 'SQLite format 3\u0000';
const ASLEEP_STAGES = new Set([2, 4, 5, 6]);

export async function parseHealthConnect(bytes: Buffer, limits: ParseLimits): Promise<WearableSample[]> {
  let database: Buffer;
  if (looksLikeZip(bytes)) {
    const entry = findZipEntry(bytes, (name) => name.toLowerCase().endsWith('.db'));
    if (!entry) throw new WearableFileError('WRONG_FILE', 'That archive has no Health Connect database in it.');
    const chunks: Buffer[] = [];
    await inflateEntry(entry, MAX_DB_BYTES, (chunk) => chunks.push(Buffer.from(chunk)));
    database = Buffer.concat(chunks);
  } else {
    database = bytes;
  }
  if (database.length > MAX_DB_BYTES) throw new WearableFileError('TOO_LARGE', 'That export is too large.');
  if (database.subarray(0, 16).toString('latin1') !== SQLITE_HEADER) {
    throw new WearableFileError('WRONG_FILE', 'That is not a Health Connect export.');
  }

  const dir = mkdtempSync(join(tmpdir(), 'shark-hc-'));
  const file = join(dir, 'export.db');
  try {
    writeFileSync(file, database, { mode: 0o600 });
    let sqlite: Database.Database;
    try {
      sqlite = new Database(file, { readonly: true, fileMustExist: true });
    } catch {
      throw new WearableFileError('UNREADABLE', 'That database could not be opened.');
    }
    try {
      return readSamples(sqlite, limits);
    } catch (error) {
      if (error instanceof WearableFileError) throw error;
      throw new WearableFileError('UNREADABLE', 'That database could not be read.');
    } finally {
      sqlite.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function readSamples(sqlite: Database.Database, limits: ParseLimits): WearableSample[] {
  sqlite.pragma('trusted_schema = OFF');
  sqlite.pragma('cell_size_check = ON');
  const check = sqlite.pragma('quick_check', { simple: true });
  if (check !== 'ok') throw new WearableFileError('UNREADABLE', 'That database is damaged.');

  const tables = new Set(
    (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name),
  );
  const columnsOf = (table: string): Set<string> =>
    tables.has(table)
      ? new Set((sqlite.prepare(`SELECT name FROM pragma_table_info(?)`).all(table) as Array<{ name: string }>).map((row) => row.name))
      : new Set();
  const has = (table: string, columns: string[]): boolean => {
    const present = columnsOf(table);
    return columns.every((column) => present.has(column));
  };

  if (!tables.has('steps_record_table') && !tables.has('sleep_session_record_table')) {
    throw new WearableFileError('WRONG_FILE', 'That database is not a Health Connect export.');
  }

  const appNames = new Map<number, string>();
  if (has('application_info_table', ['row_id', 'app_name'])) {
    for (const row of sqlite.prepare('SELECT row_id, app_name FROM application_info_table LIMIT 1000').all() as Array<{ row_id: number; app_name: string | null }>) {
      appNames.set(Number(row.row_id), String(row.app_name ?? 'Health Connect').slice(0, 80));
    }
  }
  const originOf = (appId: unknown): string => appNames.get(Number(appId)) ?? 'Health Connect';

  const samples: WearableSample[] = [];
  const push = (sample: WearableSample): void => {
    samples.push(sample);
    if (samples.length > limits.maxSamples) {
      throw new WearableFileError('TOO_MANY_RECORDS', 'That export holds more records than this importer reads at once.');
    }
  };
  const offsetOf = (seconds: unknown): number => {
    const value = Number(seconds);
    return Number.isFinite(value) && Math.abs(value) <= 18 * 3600 ? Math.round(value / 60) : 0;
  };

  if (has('steps_record_table', ['count', 'start_time', 'end_time'])) {
    const zone = columnsOf('steps_record_table').has('start_zone_offset') ? 'start_zone_offset' : 'NULL';
    const app = columnsOf('steps_record_table').has('app_info_id') ? 'app_info_id' : 'NULL';
    const rows = sqlite
      .prepare(`SELECT count, start_time, end_time, ${zone} AS zone, ${app} AS app FROM steps_record_table WHERE end_time >= ? AND start_time <= ?`)
      .iterate(limits.fromMs, limits.toMs) as Iterable<{ count: unknown; start_time: unknown; end_time: unknown; zone: unknown; app: unknown }>;
    for (const row of rows) {
      const value = Number(row.count);
      const startMs = Number(row.start_time);
      const endMs = Number(row.end_time);
      if (!Number.isFinite(value) || !Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
      push({ kind: 'steps', origin: originOf(row.app), startMs, endMs, offsetMinutes: offsetOf(row.zone), value });
    }
  }

  if (has('sleep_session_record_table', ['start_time', 'end_time'])) {
    const sessionColumns = columnsOf('sleep_session_record_table');
    const zone = sessionColumns.has('end_zone_offset') ? 'end_zone_offset' : 'NULL';
    const app = sessionColumns.has('app_info_id') ? 'app_info_id' : 'NULL';
    const key = sessionColumns.has('row_id') ? 'row_id' : 'NULL';
    const stages = sessionColumns.has('row_id') && has('sleep_stages_table', ['parent_key', 'stage_start_time', 'stage_end_time', 'stage_type'])
      ? sqlite.prepare('SELECT stage_start_time, stage_end_time, stage_type FROM sleep_stages_table WHERE parent_key = ? LIMIT 500')
      : null;
    const rows = sqlite
      .prepare(`SELECT start_time, end_time, ${zone} AS zone, ${app} AS app, ${key} AS id FROM sleep_session_record_table WHERE end_time >= ? AND start_time <= ?`)
      .all(limits.fromMs, limits.toMs) as Array<{ start_time: unknown; end_time: unknown; zone: unknown; app: unknown; id: unknown }>;
    for (const row of rows) {
      const startMs = Number(row.start_time);
      const endMs = Number(row.end_time);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
      const origin = originOf(row.app);
      const offsetMinutes = offsetOf(row.zone);
      const stageRows = stages ? (stages.all(row.id) as Array<{ stage_start_time: unknown; stage_end_time: unknown; stage_type: unknown }>) : [];
      if (stageRows.length === 0) {
        push({ kind: 'sleep', origin, startMs, endMs, offsetMinutes, value: 0 });
        continue;
      }
      // Stage intervals still count towards the night the session ended on.
      for (const stage of stageRows) {
        if (!ASLEEP_STAGES.has(Number(stage.stage_type))) continue;
        const from = Number(stage.stage_start_time);
        const to = Math.min(Number(stage.stage_end_time), endMs);
        if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue;
        push({ kind: 'sleep', origin, startMs: from, endMs: to, offsetMinutes, value: 0, dayMs: endMs });
      }
    }
  }
  return samples;
}
