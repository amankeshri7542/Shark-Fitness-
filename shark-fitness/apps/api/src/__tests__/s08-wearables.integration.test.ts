import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDeflateRaw, deflateRawSync } from 'node:zlib';
import Database from 'better-sqlite3';
import { and, eq, inArray } from 'drizzle-orm';
import { app } from '../app.js';
import { db, schema } from '../db/client.js';
import { addDays, isoDate, now } from '../lib/time.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { WearableFileError, findZipEntry, inflateEntry } from '../services/wearables/zip.js';
import { parseAppleDate } from '../services/wearables/apple-health.js';
import { createMember } from './support/fixtures.js';
import { call, headers, setConsent, signIn, type TestSession } from './helpers/session.js';

/* ============================================================================
   S08 wearable imports: Apple Health (export.xml or export.zip) and Health
   Connect (a zip holding a SQLite database), read on the server.

   Every file here is a SAMPLE built by the test, never a real person's export.
   Adversarial: no health consent, the same file twice, a figure the member
   typed, another member's imports, staff on the member route, a zip bomb, a
   billion-laughs and an external-entity XML, a file of the wrong kind, a
   damaged database, data from outside the window and a file over the limit.
   ========================================================================= */

const TZ = 'Asia/Kolkata';
const members: string[] = [];
const users: string[] = [];
let owner: TestSession;

const day = (offset: number) => addDays(isoDate(now(), TZ), offset);

type ErrorBody = { error: { code: string; details?: { code?: string; importId?: string } } };
interface ImportResult {
  import: { id: string; source: string; state: string; created: number; updated: number; unchanged: number; kept: number; firstDate: string | null; lastDate: string | null };
  repeated: boolean;
  collisions: number;
}

async function memberWithLogin(name: string, consent = true) {
  const member = createMember({ withLogin: true, firstName: name });
  members.push(member.memberId);
  users.push(member.userId!);
  if (consent) setConsent(member.userId!, 'health_data', true);
  resetRateLimitsForTest();
  return { ...member, session: await signIn(member.email!, 'shark', true) };
}

function upload(session: TestSession, source: string | null, bytes: Buffer, name = 'export.zip') {
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(bytes)]), name);
  if (source) form.set('source', source);
  const { 'content-type': _json, ...rest } = headers(session);
  return app.request('/v1/member/progress/wearables/imports', { method: 'POST', headers: rest, body: form });
}

async function refused(response: Response) {
  const body = (await response.json()) as ErrorBody;
  return { status: response.status, code: body.error.details?.code ?? body.error.code };
}

/** A minimal zip (no CRCs: the reader does not need them). */
function zip(entries: Array<{ name: string; data: Buffer; method?: 0 | 8; flags?: number }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.method ?? 8;
    const body = method === 8 ? deflateRawSync(entry.data) : entry.data;
    const name = Buffer.from(entry.name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(entry.flags ?? 0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const appleDate = (date: string, clock: string) => `${date} ${clock} +0530`;

function appleXml(records: string[]): Buffer {
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [
<!ELEMENT HealthData (ExportDate,Me,(Record|Workout)*)>
<!ATTLIST HealthData locale CDATA #REQUIRED>
]>
<HealthData locale="en_IN">
 <ExportDate value="${appleDate(day(0), '09:00:00')}"/>
 <Me HKCharacteristicTypeIdentifierBiologicalSex="HKBiologicalSexNotSet"/>
${records.join('\n')}
</HealthData>
`,
    'utf8',
  );
}

const steps = (source: string, date: string, from: string, to: string, value: number) =>
  ` <Record type="HKQuantityTypeIdentifierStepCount" sourceName="${source}" unit="count" startDate="${appleDate(date, from)}" endDate="${appleDate(date, to)}" value="${value}"/>`;
const sleep = (value: string, start: string, end: string) =>
  ` <Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="SAMPLE Watch" startDate="${start}" endDate="${end}" value="HKCategoryValueSleepAnalysis${value}"/>`;

/** One night and two days of steps from a phone and a watch (SAMPLE). */
function sampleApple(): Buffer {
  return appleXml([
    steps('SAMPLE iPhone', day(-1), '08:00:00', '08:10:00', 1200),
    steps('SAMPLE iPhone', day(-1), '18:00:00', '18:10:00', 800),
    steps('SAMPLE Watch', day(-1), '08:00:00', '08:10:00', 1500),
    steps('SAMPLE iPhone', day(-2), '09:00:00', '09:30:00', 3000),
    sleep('InBed', appleDate(day(-2), '23:00:00'), appleDate(day(-1), '07:00:00')),
    sleep('AsleepCore', appleDate(day(-2), '23:30:00'), appleDate(day(-1), '03:00:00')),
    sleep('AsleepDeep', appleDate(day(-1), '03:00:00'), appleDate(day(-1), '06:30:00')),
    sleep('Awake', appleDate(day(-1), '06:30:00'), appleDate(day(-1), '06:40:00')),
  ]);
}

/** A SAMPLE Health Connect export: the database, zipped as the phone does. */
function sampleHealthConnect(): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 's08-hc-'));
  try {
    const file = join(dir, 'health_connect_export.db');
    const sqlite = new Database(file);
    const start = (date: string, hour: number) => Date.parse(`${date}T${String(hour).padStart(2, '0')}:00:00+05:30`);
    sqlite.exec(`
      CREATE TABLE application_info_table (row_id INTEGER PRIMARY KEY, package_name TEXT, app_name TEXT);
      CREATE TABLE steps_record_table (row_id INTEGER PRIMARY KEY, count INTEGER, start_time INTEGER, end_time INTEGER, start_zone_offset INTEGER, app_info_id INTEGER);
      CREATE TABLE sleep_session_record_table (row_id INTEGER PRIMARY KEY, start_time INTEGER, end_time INTEGER, end_zone_offset INTEGER, app_info_id INTEGER);
      CREATE TABLE sleep_stages_table (parent_key INTEGER, stage_start_time INTEGER, stage_end_time INTEGER, stage_type INTEGER);
    `);
    sqlite.prepare('INSERT INTO application_info_table VALUES (1, ?, ?)').run('sample.fit', 'SAMPLE Fit');
    sqlite.prepare('INSERT INTO steps_record_table VALUES (1, 4000, ?, ?, 19800, 1)').run(start(day(-3), 10), start(day(-3), 11));
    sqlite.prepare('INSERT INTO sleep_session_record_table VALUES (1, ?, ?, 19800, 1)').run(start(day(-4), 22), start(day(-3), 6));
    // 22:00–02:00 light, 02:00–03:00 awake, 03:00–06:00 deep: 7 hours asleep.
    const stage = sqlite.prepare('INSERT INTO sleep_stages_table VALUES (1, ?, ?, ?)');
    stage.run(start(day(-4), 22), start(day(-3), 2), 4);
    stage.run(start(day(-3), 2), start(day(-3), 3), 1);
    stage.run(start(day(-3), 3), start(day(-3), 6), 5);
    sqlite.close();
    return zip([{ name: 'Health Connect/health_connect_export.db', data: readFileSync(file) }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A deflate stream that unpacks to `bytes` of zeros, built without holding them. */
async function deflatedZeros(bytes: number): Promise<Buffer> {
  const out: Buffer[] = [];
  const deflate = createDeflateRaw({ level: 9 });
  deflate.on('data', (chunk: Buffer) => out.push(chunk));
  const chunk = Buffer.alloc(1024 * 1024);
  for (let written = 0; written < bytes; written += chunk.length) {
    if (!deflate.write(chunk)) await new Promise((resolve) => deflate.once('drain', resolve));
  }
  await new Promise((resolve) => deflate.end(resolve));
  return Buffer.concat(out);
}

function bombZip(compressed: Buffer, declared: number): Buffer {
  // The archive lies about the size: the reader must count, not trust.
  const name = Buffer.from('health_connect_export.db');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(declared, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(declared, 24);
  central.writeUInt16LE(name.length, 28);
  const directory = Buffer.concat([central, name]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(30 + name.length + compressed.length, 16);
  return Buffer.concat([local, name, compressed, directory, end]);
}

function metricsOf(memberId: string, date: string) {
  return db
    .select()
    .from(schema.dailyMetrics)
    .where(and(eq(schema.dailyMetrics.memberId, memberId), eq(schema.dailyMetrics.onDate, date)))
    .get();
}

beforeAll(async () => {
  resetRateLimitsForTest();
  owner = await signIn('owner@sharkfitness.in', 'shark', true);
});

afterAll(() => {
  if (members.length) {
    db.delete(schema.dailyMetrics).where(inArray(schema.dailyMetrics.memberId, members)).run();
    db.delete(schema.wearableImports).where(inArray(schema.wearableImports.memberId, members)).run();
  }
  if (users.length) db.delete(schema.consents).where(inArray(schema.consents.userId, users)).run();
});

describe('the zip reader and date parser (no HTTP)', () => {
  it('stops inflating the moment output passes the cap, whatever the archive declares', async () => {
    const compressed = deflateRawSync(Buffer.alloc(4 * 1024 * 1024));
    const entry = findZipEntry(bombZip(compressed, 10), (name) => name.endsWith('.db'))!;
    let seen = 0;
    await expect(inflateEntry(entry, 1024 * 1024, (chunk) => (seen += chunk.length))).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(seen).toBeLessThanOrEqual(1024 * 1024);
  });

  it('refuses an encrypted entry, a damaged directory and an unknown compression', () => {
    expect(() => findZipEntry(zip([{ name: 'export.xml', data: Buffer.from('<x/>'), flags: 1 }]), () => true)).toThrow(WearableFileError);
    expect(() => findZipEntry(Buffer.from('PK\u0003\u0004 not really a zip'), () => true)).toThrow(WearableFileError);
    const archive = zip([{ name: 'export.xml', data: Buffer.from('<x/>'), method: 0 }]);
    archive.writeUInt16LE(12, 8);
    archive.writeUInt16LE(12, archive.length - 22 - 46 - 'export.xml'.length + 10);
    expect(() => findZipEntry(archive, () => true)).toThrow(WearableFileError);
  });

  it('reads Apple’s dates with their own offset', () => {
    expect(parseAppleDate('2026-01-02 07:00:00 +0530')).toEqual({ ms: Date.parse('2026-01-02T01:30:00Z'), offsetMinutes: 330 });
    expect(parseAppleDate('2026-01-02T07:00:00Z')).toBeNull();
  });
});

describe('importing an export', () => {
  it('needs the health consent, and says so', async () => {
    const member = await memberWithLogin('NoConsent', false);
    const view = await call(member.session, 'GET', '/v1/member/progress/wearables');
    expect(view.status).toBe(200);
    expect((await view.json()) as { consentGranted: boolean }).toMatchObject({ consentGranted: false });
    expect(await refused(await upload(member.session, 'apple_health', sampleApple(), 'export.xml'))).toEqual({ status: 412, code: 'HEALTH_CONSENT_REQUIRED' });
    expect(db.select().from(schema.wearableImports).where(eq(schema.wearableImports.memberId, member.memberId)).all()).toHaveLength(0);
  });

  it('reads Apple Health steps and asleep time per day, and the same file twice is one import', async () => {
    const member = await memberWithLogin('Apple');
    const response = await upload(member.session, 'apple_health', sampleApple(), 'export.xml');
    expect(response.status, await response.clone().text()).toBe(201);
    const result = (await response.json()) as ImportResult;
    expect(result.repeated).toBe(false);
    expect(result.import).toMatchObject({ state: 'completed', created: 2, firstDate: day(-2), lastDate: day(-1) });

    // The phone's 2,000 steps beat the watch's 1,500 for the same walk; they are not added.
    expect(metricsOf(member.memberId, day(-1))).toMatchObject({ steps: 2000, sleepMin: 420, lastSource: 'apple_health' });
    expect(metricsOf(member.memberId, day(-2))).toMatchObject({ steps: 3000, sleepMin: null });

    const again = await upload(member.session, 'apple_health', sampleApple(), 'export.xml');
    expect(again.status).toBe(200);
    expect(((await again.json()) as ImportResult).repeated).toBe(true);
    expect(db.select().from(schema.wearableImports).where(eq(schema.wearableImports.memberId, member.memberId)).all()).toHaveLength(1);
  });

  it('reads export.zip as well, and never overwrites what the member typed', async () => {
    const member = await memberWithLogin('Typed');
    const typed = await call(member.session, 'POST', '/v1/member/habits/metrics', { onDate: day(-2), steps: 5000 });
    expect(typed.status, await typed.clone().text()).toBe(200);
    const response = await upload(member.session, 'apple_health', zip([{ name: 'apple_health_export/export.xml', data: sampleApple() }]));
    expect(response.status, await response.clone().text()).toBe(201);
    expect(metricsOf(member.memberId, day(-2))).toMatchObject({ steps: 5000, lastSource: 'manual' });
    expect(metricsOf(member.memberId, day(-1))).toMatchObject({ steps: 2000 });
    expect(((await response.json()) as ImportResult).import.kept).toBe(1);
  });

  it('reads a Health Connect export, counting only asleep stages', async () => {
    const member = await memberWithLogin('Android');
    const response = await upload(member.session, 'health_connect', sampleHealthConnect());
    expect(response.status, await response.clone().text()).toBe(201);
    expect(metricsOf(member.memberId, day(-3))).toMatchObject({ steps: 4000, sleepMin: 420, lastSource: 'health_connect' });

    const view = (await (await call(member.session, 'GET', '/v1/member/progress/wearables')).json()) as {
      imports: Array<{ source: string }>;
      days: Array<{ date: string; steps: number | null }>;
    };
    expect(view.imports[0]?.source).toBe('health_connect');
    expect(view.days.find((d) => d.date === day(-3))?.steps).toBe(4000);
  });

  it('only shows a member their own imports', async () => {
    const other = await memberWithLogin('Nosy');
    const view = (await (await call(other.session, 'GET', '/v1/member/progress/wearables')).json()) as { imports: unknown[]; days: unknown[] };
    expect(view.imports).toHaveLength(0);
    expect(view.days).toHaveLength(0);
  });
});

describe('hostile and wrong files', () => {
  it('refuses a billion-laughs and an external-entity XML without expanding them', async () => {
    const member = await memberWithLogin('Laughs');
    const laughs = Buffer.from(
      '<?xml version="1.0"?><!DOCTYPE HealthData [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">]><HealthData>&lol3;</HealthData>',
    );
    expect(await refused(await upload(member.session, 'apple_health', laughs, 'export.xml'))).toEqual({ status: 422, code: 'UNSAFE_XML' });
    const xxe = Buffer.from('<?xml version="1.0"?><!DOCTYPE HealthData [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><HealthData>&xxe;</HealthData>');
    expect(await refused(await upload(member.session, 'apple_health', zip([{ name: 'export.xml', data: xxe }])))).toEqual({ status: 422, code: 'UNSAFE_XML' });
    const undeclared = Buffer.from('<?xml version="1.0"?><HealthData>&xxe;</HealthData>');
    expect(await refused(await upload(member.session, 'apple_health', undeclared, 'export.xml'))).toEqual({ status: 422, code: 'UNREADABLE' });
    const failed = db.select().from(schema.wearableImports).where(eq(schema.wearableImports.memberId, member.memberId)).all();
    expect(failed.map((row) => row.state)).toEqual(['failed', 'failed', 'failed']);
  });

  it('refuses a zip bomb before it unpacks', async () => {
    const member = await memberWithLogin('Bomb');
    const bomb = bombZip(await deflatedZeros(110 * 1024 * 1024), 1024);
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(await refused(await upload(member.session, 'health_connect', bomb))).toEqual({ status: 422, code: 'TOO_LARGE' });
  }, 60_000);

  it('refuses the wrong kind of file, a damaged database and old data', async () => {
    const member = await memberWithLogin('Wrong');
    expect(await refused(await upload(member.session, 'apple_health', Buffer.from('steps,sleep\n1,2\n'), 'export.csv'))).toEqual({ status: 422, code: 'WRONG_FILE' });
    expect(await refused(await upload(member.session, 'health_connect', sampleApple(), 'export.xml'))).toEqual({ status: 422, code: 'WRONG_FILE' });
    expect(await refused(await upload(member.session, 'apple_health', sampleHealthConnect()))).toEqual({ status: 422, code: 'WRONG_FILE' });
    expect(await refused(await upload(member.session, 'apple_health', Buffer.from(appleXml([]).toString().replaceAll('HealthData', 'Other')), 'export.xml'))).toMatchObject({ status: 422 });
    const damaged = Buffer.concat([Buffer.from('SQLite format 3\u0000', 'latin1'), Buffer.alloc(4096, 7)]);
    expect(await refused(await upload(member.session, 'health_connect', damaged, 'export.db'))).toEqual({ status: 422, code: 'UNREADABLE' });
    const old = appleXml([steps('SAMPLE iPhone', addDays(day(0), -800), '08:00:00', '09:00:00', 100)]);
    expect(await refused(await upload(member.session, 'apple_health', old, 'export.xml'))).toEqual({ status: 422, code: 'NO_DATA' });
  });

  it('refuses a file over 20 MB, a missing source and a missing file', async () => {
    const member = await memberWithLogin('Large');
    const large = await upload(member.session, 'apple_health', Buffer.alloc(21 * 1024 * 1024, 32), 'export.xml');
    expect(large.status).toBe(413);
    expect((await upload(member.session, null, sampleApple(), 'export.xml')).status).toBe(422);
    expect((await upload(member.session, 'fitbit', sampleApple(), 'export.xml')).status).toBe(422);
    const { 'content-type': _json, ...rest } = headers(member.session);
    const form = new FormData();
    form.set('source', 'apple_health');
    expect((await app.request('/v1/member/progress/wearables/imports', { method: 'POST', headers: rest, body: form })).status).toBe(422);
  });

  it('is for members only', async () => {
    expect((await call(owner, 'GET', '/v1/member/progress/wearables')).status).toBe(403);
    expect((await upload(owner, 'apple_health', sampleApple(), 'export.xml')).status).toBe(403);
  });

  it('a withdrawn consent stops the next import', async () => {
    const member = await memberWithLogin('Withdrawn');
    setConsent(member.userId!, 'health_data', false);
    expect(await refused(await upload(member.session, 'apple_health', sampleApple(), 'export.xml'))).toEqual({ status: 412, code: 'HEALTH_CONSENT_REQUIRED' });
  });

  it('a file whose days are all in the future writes nothing', async () => {
    const member = await memberWithLogin('Future');
    const future = appleXml([steps('SAMPLE iPhone', addDays(day(0), 30), '08:00:00', '09:00:00', 100)]);
    expect(await refused(await upload(member.session, 'apple_health', future, 'export.xml'))).toEqual({ status: 422, code: 'NO_DATA' });
    expect(db.select().from(schema.dailyMetrics).where(eq(schema.dailyMetrics.memberId, member.memberId)).all()).toHaveLength(0);
  });
});
