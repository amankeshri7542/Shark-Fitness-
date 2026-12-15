import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import { parseCsv, splitGst } from '@shark/domain';
import { app } from '../app.js';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { DAY, MINUTE, addDays, isoDate, now } from '../lib/time.js';
import { taxInvoiceRecord } from '../services/tax-invoice.js';
import { creditableTaxableMinor, invoiceTaxRateBp, issueCreditNote } from '../services/credit-notes.js';
import { systemContext } from '../services/membership-pauses.js';
import { mockGymSoftware } from '../services/sync/mock.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { call, signIn, staffIdFor, userIdFor, type TestSession } from './helpers/session.js';

/* ============================================================================
   S09 data exchange: CSV import and export, sync and its conflict queue, the
   accounting export and the staff and branch calendar feeds, proved through
   the HTTP routes. Every record made here carries a source name unique to
   this run and is removed in afterAll.
   ========================================================================= */

const SHARK = 'ten_shark';
const API = '/v1/admin/data';
const RUN = Date.now().toString(36);
const SOURCE = `legacy-${RUN}`;
const SYNC_SOURCE = `mock-${RUN}`;
const sources = [SOURCE, SYNC_SOURCE, `other-${RUN}`];

let owner: TestSession;
let manager: TestSession;
let reception: TestSession;
let trainer: TestSession;
let accountant: TestSession;
let reefOwner: TestSession;

const digits = () => String(Math.floor(1_000_000 + Math.random() * 8_999_999));
const phone = () => `+91 98${digits()}${Math.floor(Math.random() * 10)}`;

beforeAll(async () => {
  owner = await signIn('owner@sharkfitness.in');
  manager = await signIn('manager@sharkfitness.in');
  reception = await signIn('reception@sharkfitness.in');
  trainer = await signIn('rehan@sharkfitness.in');
  accountant = await signIn('accounts@sharkfitness.in');
  reefOwner = await signIn('owner@reefathletic.in', 'reef');
  freshen('owner@sharkfitness.in');
});

// Each test stays under the per-minute caps; the caps themselves are proved below.
beforeEach(() => resetRateLimitsForTest());

afterAll(() => {
  const memberIds = db.select({ id: schema.members.id, userId: schema.members.userId }).from(schema.members).where(and(eq(schema.members.tenantId, SHARK), inArray(schema.members.externalSource, sources))).all();
  const membershipIds = db.select({ id: schema.memberships.id }).from(schema.memberships).where(and(eq(schema.memberships.tenantId, SHARK), inArray(schema.memberships.externalSource, sources))).all().map((row) => row.id);
  db.delete(schema.checkIns).where(and(eq(schema.checkIns.tenantId, SHARK), inArray(schema.checkIns.externalSource, sources))).run();
  if (membershipIds.length) {
    db.delete(schema.membershipEvents).where(inArray(schema.membershipEvents.membershipId, membershipIds)).run();
    db.delete(schema.memberships).where(inArray(schema.memberships.id, membershipIds)).run();
  }
  const connections = db.select({ id: schema.syncConnections.id }).from(schema.syncConnections).where(and(eq(schema.syncConnections.tenantId, SHARK), inArray(schema.syncConnections.externalSource, sources))).all().map((row) => row.id);
  if (connections.length) {
    db.delete(schema.syncConflicts).where(inArray(schema.syncConflicts.connectionId, connections)).run();
    db.delete(schema.syncRecords).where(inArray(schema.syncRecords.connectionId, connections)).run();
    db.delete(schema.syncRuns).where(inArray(schema.syncRuns.connectionId, connections)).run();
    db.delete(schema.syncConnections).where(inArray(schema.syncConnections.id, connections)).run();
  }
  db.delete(schema.dataImportRuns).where(and(eq(schema.dataImportRuns.tenantId, SHARK), inArray(schema.dataImportRuns.externalSource, sources))).run();
  db.delete(schema.dataImportMappings).where(and(eq(schema.dataImportMappings.tenantId, SHARK), like(schema.dataImportMappings.name, `%${RUN}%`))).run();
  if (memberIds.length) {
    db.delete(schema.members).where(inArray(schema.members.id, memberIds.map((row) => row.id))).run();
    const userIds = memberIds.map((row) => row.userId).filter((value): value is string => Boolean(value));
    if (userIds.length) db.delete(schema.users).where(inArray(schema.users.id, userIds)).run();
  }
  db.delete(schema.scheduleFeeds).where(eq(schema.scheduleFeeds.tenantId, SHARK)).run();
});

/** Step-up: a sign-in counts as a fresh proof for five minutes. */
function freshen(email: string, ago = 0): void {
  db.update(schema.sessions).set({ reauthenticatedAt: now() - ago }).where(eq(schema.sessions.userId, userIdFor(email))).run();
}

async function json<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

interface Preview {
  rows: Array<{ row: number; action: string; messages: string[]; changes: Array<{ field: string; from: string | null; to: string | null }>; externalId: string | null; localId?: string }>;
  summary: Record<string, number>;
  previewToken: string;
  mapping: Record<string, string>;
}

const MEMBER_MAPPING = { externalId: 'Member ID', firstName: 'First name', lastName: 'Last name', email: 'Email', phone: 'Mobile', dob: 'Birth date' };

function memberCsv(rows: Array<[string, string, string, string, string, string]>): string {
  return ['Member ID,First name,Last name,Email,Mobile,Birth date', ...rows.map((row) => row.map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(','))].join('\r\n');
}

async function preview(session: TestSession, body: Record<string, unknown>): Promise<Response> {
  return call(session, 'POST', `${API}/imports/preview`, { branchId: 'br_kor', externalSource: SOURCE, ...body });
}

async function previewOk(body: Record<string, unknown>): Promise<Preview> {
  const response = await preview(owner, body);
  const payload = await json<Preview>(response);
  expect(response.status, JSON.stringify(payload)).toBe(200);
  return payload;
}

async function commit(body: Record<string, unknown>, token: string, key: string | null = id('idem')): Promise<Response> {
  return call(owner, 'POST', `${API}/imports/commit`, { branchId: 'br_kor', externalSource: SOURCE, ...body, previewToken: token, confirmed: true }, key ? { 'idempotency-key': key } : {});
}

async function importAll(body: Record<string, unknown>): Promise<Preview> {
  const shown = await previewOk(body);
  const response = await commit(body, shown.previewToken);
  const result = await json<Preview>(response);
  expect(response.status, JSON.stringify(result)).toBe(200);
  return result;
}

function memberByExternal(externalId: string, source = SOURCE) {
  return db.select().from(schema.members).where(and(eq(schema.members.tenantId, SHARK), eq(schema.members.externalSource, source), eq(schema.members.externalId, externalId))).get();
}

/* ============================================================================
   CSV import
   ========================================================================= */

describe('S09 CSV import of members', () => {
  const people: Array<[string, string, string, string, string, string]> = [
    ['EXT-1', 'Asha', 'Rao', `asha.${RUN}@example.test`, phone(), '1990-05-01'],
    ['EXT-2', 'Vikram', 'Shetty', `vikram.${RUN}@example.test`, phone(), ''],
    ['EXT-3', 'Leela', '', '', phone(), ''],
  ];
  const body = () => ({ entity: 'members', csv: memberCsv(people), mapping: MEMBER_MAPPING });

  it('previews without writing, commits once with an idempotency key, and a re-import changes nothing', async () => {
    const shown = await previewOk(body());
    expect(shown.summary).toEqual({ create: 3, update: 0, unchanged: 0, rejected: 0, skipped: 0 });
    expect(memberByExternal('EXT-1')).toBeUndefined();

    const noKey = await commit(body(), shown.previewToken, null);
    expect(noKey.status).toBe(422);
    expect(memberByExternal('EXT-1')).toBeUndefined();

    const key = id('idem');
    const first = await commit(body(), shown.previewToken, key);
    const result = await json<Preview & { importId: string }>(first);
    expect(first.status, JSON.stringify(result)).toBe(200);
    expect(result.summary.create).toBe(3);
    const asha = memberByExternal('EXT-1')!;
    expect(asha).toMatchObject({ firstName: 'Asha', lastName: 'Rao', homeBranchId: 'br_kor', lifecycle: 'trial', dob: '1990-05-01' });
    expect(result.rows[0]!.localId).toBe(asha.id);

    // The same key replays the same answer and writes nothing again.
    const again = await json<{ importId: string }>(await commit(body(), shown.previewToken, key));
    expect(again.importId).toBe(result.importId);
    const count = db.select({ n: sql<number>`count(*)` }).from(schema.members).where(and(eq(schema.members.tenantId, SHARK), eq(schema.members.externalSource, SOURCE))).get()!.n;
    expect(count).toBe(3);

    // Re-importing the same file: every row unchanged, nothing to write.
    const reimport = await previewOk(body());
    expect(reimport.summary).toEqual({ create: 0, update: 0, unchanged: 3, rejected: 0, skipped: 0 });

    const runs = await json<{ items: Array<{ id: string; summary: { create: number } }> }>(await call(owner, 'GET', `${API}/imports`));
    expect(runs.items.find((run) => run.id === result.importId)?.summary.create).toBe(3);
    const detail = await call(owner, 'GET', `${API}/imports/${result.importId}`);
    expect(detail.status).toBe(200);
  });

  it('refuses a commit whose file changed since the preview, or a forged token', async () => {
    const shown = await previewOk(body());
    const changed = { ...body(), csv: memberCsv([...people, ['EXT-9', 'Late', 'Row', '', phone(), '']]) };
    expect((await commit(changed, shown.previewToken)).status).toBe(409);
    const [expiry] = shown.previewToken.split('.');
    expect((await commit(body(), `${expiry}.${'0'.repeat(64)}`)).status).toBe(409);
    expect((await commit(body(), `${Date.now() - 1}.abc`)).status).toBe(409);
    expect(memberByExternal('EXT-9')).toBeUndefined();
  });

  it('needs a fresh sign-in to commit', async () => {
    const extra = { entity: 'members', csv: memberCsv([['EXT-STEP', 'Step', 'Up', '', phone(), '']]), mapping: MEMBER_MAPPING };
    const shown = await previewOk(extra);
    freshen('owner@sharkfitness.in', 10 * MINUTE);
    try {
      const response = await commit(extra, shown.previewToken);
      expect(response.status).toBe(401);
      expect((await json<{ error: { code: string } }>(response)).error.code).toBe('STEP_UP_REQUIRED');
      expect(memberByExternal('EXT-STEP')).toBeUndefined();
    } finally {
      freshen('owner@sharkfitness.in');
    }
  });

  it('updates only the profile fields that changed, and never a contact', async () => {
    const before = memberByExternal('EXT-2')!;
    const edited = people.map((row) => [...row] as typeof row);
    edited[1]![2] = 'Shetty-Kamath';
    edited[1]![3] = `someone.else.${RUN}@example.test`;
    const input = { entity: 'members', csv: memberCsv(edited), mapping: MEMBER_MAPPING };
    const shown = await previewOk(input);
    const row = shown.rows.find((candidate) => candidate.externalId === 'EXT-2')!;
    expect(row.action).toBe('update');
    expect(row.changes).toEqual([{ field: 'lastName', from: 'Shetty', to: 'Shetty-Kamath' }]);
    expect(row.messages.join(' ')).toMatch(/Correct identity/);
    const response = await commit(input, shown.previewToken);
    expect(response.status).toBe(200);
    const after = memberByExternal('EXT-2')!;
    expect(after.lastName).toBe('Shetty-Kamath');
    expect(after.email).toBe(before.email);
    expect(after.version).toBe(before.version + 1);
  });

  it('refuses fields an import may not set (mass assignment)', async () => {
    for (const mapping of [{ ...MEMBER_MAPPING, memberNo: 'Member ID' }, { ...MEMBER_MAPPING, lifecycle: 'First name' }, { ...MEMBER_MAPPING, tenantId: 'Email' }, { ...MEMBER_MAPPING, homeBranchId: 'Email' }]) {
      const response = await preview(owner, { entity: 'members', csv: memberCsv(people), mapping });
      expect(response.status).toBe(422);
      expect(JSON.stringify(await response.json())).toMatch(/Not a members field/);
    }
    for (const extra of [{ role: 'owner' }, { tenantId: 'ten_reef' }, { memberId: 'mbr_x' }]) {
      const response = await preview(owner, { entity: 'members', csv: memberCsv(people), mapping: MEMBER_MAPPING, ...extra });
      expect(response.status).toBe(422);
    }
    // An unmapped column called like a protected field is ignored, not applied.
    const csv = ['externalId,firstName,lifecycle,homeBranchId', `EXT-1,Asha,former,br_hsr`].join('\n');
    const shown = await previewOk({ entity: 'members', csv });
    expect(shown.mapping).toEqual({ externalId: 'externalId', firstName: 'firstName' });
    expect(shown.rows[0]!.action).toBe('unchanged');
  });

  it('reports each bad row with why, and imports the rest', async () => {
    const taken = db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, userIdFor('owner@sharkfitness.in'))).get()!.email!;
    const csv = memberCsv([
      ['NEW-1', 'Good', 'Row', `good.${RUN}@example.test`, phone(), ''],
      ['NEW-2', 'Bad', 'Dob', '', phone(), '2999-01-01'],
      ['NEW-3', '', 'NoName', '', phone(), ''],
      ['NEW-1', 'Twice', 'Row', '', phone(), ''],
      ['NEW-4', 'No', 'Contact', '', '', ''],
      ['NEW-5', 'Taken', 'Email', taken, '', ''],
      ['', 'No', 'Id', '', phone(), ''],
    ]);
    const shown = await previewOk({ entity: 'members', csv, mapping: MEMBER_MAPPING });
    const actions = shown.rows.map((row) => row.action);
    expect(actions).toEqual(['create', 'rejected', 'rejected', 'rejected', 'rejected', 'skipped', 'rejected']);
    expect(shown.rows[1]!.messages.join(' ')).toMatch(/dob/);
    expect(shown.rows[3]!.messages.join(' ')).toMatch(/more than once/);
    expect(shown.rows[5]!.messages.join(' ')).toMatch(/already belongs/);
    const ragged = await previewOk({ entity: 'members', csv: 'externalId,firstName\nA,B,C\n' });
    expect(ragged.rows[0]!.messages).toContain('Column count does not match the header.');
    const badSource = await previewOk({ entity: 'members', csv: 'externalSource,externalId,firstName\nNOT A SLUG!,A,B\n' });
    expect(badSource.rows[0]!.action).toBe('rejected');
  });

  it('caps previews at 20 a minute for each person', async () => {
    const small = { entity: 'members', csv: 'externalId,firstName\nCAP-1,Cap\n' };
    for (let i = 0; i < 20; i += 1) expect((await preview(owner, small)).status).toBe(200);
    expect((await preview(owner, small)).status).toBe(429);
    expect((await preview(reefOwner, { ...small, branchId: 'brn_reef_main' })).status).not.toBe(429);
  });

  it('refuses a branch of another gym, or one outside the caller’s scope', async () => {
    expect((await preview(owner, { ...body(), branchId: 'brn_reef_main' })).status).toBe(404);
    expect((await preview(reefOwner, { ...body(), branchId: 'br_kor' })).status).toBe(404);
    expect((await preview(owner, { ...body(), branchId: 'br_missing' })).status).toBe(404);
  });

  it('refuses huge, long, binary or malformed files before judging a row', async () => {
    const header = 'externalId,firstName,phone\n';
    const tooManyRows = header + Array.from({ length: 5_001 }, (_, i) => `R${i},N,`).join('\n');
    const rows = await preview(owner, { entity: 'members', csv: tooManyRows });
    expect(rows.status).toBe(422);
    expect(JSON.stringify(await rows.json())).toMatch(/5,000 rows/);
    expect((await preview(owner, { entity: 'members', csv: header + 'x'.repeat(750_001) })).status).toBe(422);
    const bigButLegal = header + `A,${'y'.repeat(1_001)},\n`;
    expect(JSON.stringify(await (await preview(owner, { entity: 'members', csv: bigButLegal })).json())).toMatch(/1,000 characters/);
    expect(JSON.stringify(await (await preview(owner, { entity: 'members', csv: `${header}A,B\u0000,\n` })).json())).toMatch(/not a text CSV/);
    expect(JSON.stringify(await (await preview(owner, { entity: 'members', csv: `${header}A,"B,\n` })).json())).toMatch(/unfinished quoted/);
    expect(JSON.stringify(await (await preview(owner, { entity: 'members', csv: `${header}A,B"x",\n` })).json())).toMatch(/Malformed CSV quoting/);
    expect((await preview(owner, { entity: 'members', csv: 'externalId,firstName\n' })).status).toBe(422);
    const wide = Array.from({ length: 41 }, (_, i) => `c${i}`).join(',');
    expect(JSON.stringify(await (await preview(owner, { entity: 'members', csv: `${wide}\n${wide}` })).json())).toMatch(/40 CSV columns/);
  });

  it('under the native source, matches our own ids and never creates', async () => {
    const asha = memberByExternal('EXT-1')!;
    const csv = `externalSource,externalId,firstName\nshark,${asha.id},Asha\nshark,mbr_does_not_exist,Ghost\n`;
    const shown = await previewOk({ entity: 'members', csv });
    // Asha came from SOURCE, so under `shark` her id is not one of ours to match: shark matches by id.
    expect(shown.rows[0]!.action).toBe('unchanged');
    expect(shown.rows[1]!.action).toBe('rejected');
    expect(shown.rows[1]!.messages.join(' ')).toMatch(/never create/);
  });

  it('is the owner’s alone: other roles are refused, and saved mappings follow the same rule', async () => {
    for (const session of [manager, reception, trainer, accountant]) {
      expect((await preview(session, body())).status).toBe(403);
      expect((await call(session, 'GET', `${API}/mappings`)).status).toBe(403);
    }
    const saved = await call(owner, 'POST', `${API}/mappings`, { entity: 'members', name: `Legacy ${RUN}`, externalSource: SOURCE, mapping: MEMBER_MAPPING });
    expect(saved.status).toBe(200);
    const mapping = await json<{ id: string }>(saved);
    const listed = await json<{ items: Array<{ id: string; mapping: Record<string, string> }> }>(await call(owner, 'GET', `${API}/mappings`));
    expect(listed.items.find((item) => item.id === mapping.id)?.mapping).toEqual(MEMBER_MAPPING);
    expect((await json<{ items: Array<{ id: string }> }>(await call(reefOwner, 'GET', `${API}/mappings`))).items.some((item) => item.id === mapping.id)).toBe(false);
    expect((await call(owner, 'POST', `${API}/mappings`, { entity: 'members', name: `Bad ${RUN}`, externalSource: SOURCE, mapping: { role: 'Email' } })).status).toBe(422);
    expect((await call(reefOwner, 'DELETE', `${API}/mappings/${mapping.id}`)).status).toBe(404);
    expect((await call(reception, 'DELETE', `${API}/mappings/${mapping.id}`)).status).toBe(403);
    expect((await call(owner, 'DELETE', `${API}/mappings/${mapping.id}`)).status).toBe(200);
    expect((await call(reefOwner, 'GET', `${API}/imports/dir_sample_s09`)).status).toBe(404);
  });
});

describe('S09 CSV import of memberships and visits', () => {
  it('links memberships to imported members, maps plans and states, and refuses a second current plan', async () => {
    const asha = memberByExternal('EXT-1')!;
    const csv = ['Plan ID,Member,Plan,Status,From,To', 'PL-1,EXT-1,Gold 12M,Live,2026-01-01,2026-12-31', 'PL-2,EXT-1,Depot Monthly,active,2026-02-01,2026-02-28', 'PL-3,EXT-2,Unknown plan,active,2026-01-01,', 'PL-4,EXT-2,Depot Monthly,paused-ish,2026-01-01,', 'PL-5,EXT-404,Depot Monthly,active,2026-01-01,'].join('\n');
    const input = {
      entity: 'memberships',
      csv,
      mapping: { externalId: 'Plan ID', memberExternalId: 'Member', plan: 'Plan', state: 'Status', startedOn: 'From', endsOn: 'To' },
      planMap: { 'Gold 12M': 'prd_elite_annual' },
      stateMap: { Live: 'active' },
    };
    const shown = await previewOk(input);
    expect(shown.rows.map((row) => row.action)).toEqual(['create', 'rejected', 'rejected', 'rejected', 'rejected']);
    expect(shown.rows[1]!.messages.join(' ')).toMatch(/already has a current plan/);
    expect(shown.rows[2]!.messages.join(' ')).toMatch(/matches no membership plan/);
    expect(shown.rows[3]!.messages.join(' ')).toMatch(/state/);
    expect(shown.rows[4]!.messages.join(' ')).toMatch(/Import the members first/);
    const result = await json<Preview>(await commit(input, shown.previewToken));
    const membership = db.select().from(schema.memberships).where(eq(schema.memberships.id, result.rows[0]!.localId!)).get()!;
    expect(membership).toMatchObject({ memberId: asha.id, productId: 'prd_elite_annual', state: 'active', priceMinor: 0, autoRenew: false, externalSource: SOURCE, externalId: 'PL-1' });
    expect(db.select().from(schema.invoices).where(and(eq(schema.invoices.refType, 'membership'), eq(schema.invoices.refId, membership.id))).all()).toEqual([]);
    expect(db.select().from(schema.members).where(eq(schema.members.id, asha.id)).get()!.lifecycle).toBe('active');
    const again = await previewOk(input);
    expect(again.rows[0]!.action).toBe('unchanged');
  });

  it('records past visits once, and refuses impossible times', async () => {
    const asha = memberByExternal('EXT-1')!;
    const entered = new Date(now() - 3 * DAY);
    const exited = new Date(entered.getTime() + 75 * MINUTE);
    const csv = [
      'Visit,Member,In,Out',
      `V-1,EXT-1,${entered.toISOString()},${exited.toISOString()}`,
      `V-2,EXT-1,${new Date(now() + 2 * DAY).toISOString()},`,
      `V-3,EXT-1,${exited.toISOString()},${entered.toISOString()}`,
      `V-4,EXT-1,2026-13-40 25:00,`,
      `V-5,EXT-1,${isoDate(now() - 2 * DAY, 'Asia/Kolkata')} 06:30,`,
    ].join('\n');
    const input = { entity: 'attendance', csv, mapping: { externalId: 'Visit', memberExternalId: 'Member', enteredAt: 'In', exitedAt: 'Out' } };
    const shown = await previewOk(input);
    expect(shown.rows.map((row) => row.action)).toEqual(['create', 'rejected', 'rejected', 'rejected', 'create']);
    const result = await json<Preview>(await commit(input, shown.previewToken));
    const visit = db.select().from(schema.checkIns).where(eq(schema.checkIns.id, result.rows[0]!.localId!)).get()!;
    expect(visit).toMatchObject({ memberId: asha.id, branchId: 'br_kor', decision: 'granted', method: 'manual', enteredAt: entered.getTime(), exitedAt: exited.getTime() });
    expect((await previewOk(input)).rows.filter((row) => row.action === 'unchanged')).toHaveLength(2);
  });
});

/* ============================================================================
   Export, round trips and formula safety
   ========================================================================= */

async function exportCsv(body: Record<string, unknown>, session = owner): Promise<{ csv: string; rows: number; status: number }> {
  const response = await call(session, 'POST', `${API}/exports`, body);
  if (response.status !== 200) return { csv: '', rows: 0, status: response.status };
  return { ...(await json<{ csv: string; rows: number }>(response)), status: 200 };
}

describe('S09 CSV export', () => {
  it('defuses every formula-like cell, and the import takes the guard off again', async () => {
    const hostile = memberCsv([
      ['INJ-1', '=HYPERLINK("http://evil.example","x")', '+1-1', '', phone(), ''],
      ['INJ-2', '@SUM(A1)', '-2+3', '', phone(), ''],
      ['INJ-3', '＝1+1', '−5', '', phone(), ''],
    ]);
    await importAll({ entity: 'members', csv: hostile, mapping: MEMBER_MAPPING });
    expect(memberByExternal('INJ-1')!.firstName).toBe('=HYPERLINK("http://evil.example","x")');

    const exported = await exportCsv({ entity: 'members' });
    expect(exported.status).toBe(200);
    expect(exported.csv.startsWith('﻿')).toBe(true);
    const cells = parseCsv(exported.csv, { maxBytes: 5_000_000, maxRows: 50_000, maxColumns: 40, maxFieldLength: 5_000 }).flat();
    for (const value of cells) expect(value, value).not.toMatch(/^[\s\u00a0\u200b\ufeff]*[=+\-@\uff1d\uff0b\uff0d\uff20\u2212\t\r]/);
    expect(cells).toContain(`'=HYPERLINK("http://evil.example","x")`);
    expect(cells.some((value) => /^\+91/.test(value))).toBe(false);

    const back = await previewOk({ entity: 'members', csv: exported.csv, externalSource: 'shark' });
    expect(back.summary.create).toBe(0);
    expect(back.summary.update).toBe(0);
    expect(back.summary.rejected).toBe(0);
    expect(back.rows.find((row) => row.externalId === 'INJ-1')!.action).toBe('unchanged');
  });

  it('round-trips memberships and visits: an export brought back changes nothing', async () => {
    const memberships = await exportCsv({ entity: 'memberships' });
    expect(memberships.rows).toBeGreaterThan(0);
    const backMemberships = await previewOk({ entity: 'memberships', csv: memberships.csv, externalSource: 'shark' });
    expect(backMemberships.summary).toMatchObject({ create: 0, update: 0, rejected: 0 });

    const from = isoDate(now() - 10 * DAY, 'Asia/Kolkata');
    const visits = await exportCsv({ entity: 'attendance', from, to: null });
    expect(visits.rows).toBeGreaterThan(0);
    const backVisits = await previewOk({ entity: 'attendance', csv: visits.csv, externalSource: 'shark' });
    expect(backVisits.summary).toMatchObject({ create: 0, update: 0, rejected: 0 });
  });

  it('exports only the caller’s branches, needs a fresh sign-in, and is the owner’s alone', async () => {
    const oneBranch = await exportCsv({ entity: 'members', branchId: 'br_hsr' });
    const homes = db.select({ id: schema.members.id, home: schema.members.homeBranchId }).from(schema.members).where(eq(schema.members.tenantId, SHARK)).all();
    const rows = parseCsv(oneBranch.csv, { maxBytes: 5_000_000, maxRows: 50_000, maxColumns: 40, maxFieldLength: 5_000 }).slice(1);
    for (const [sourceName, externalId] of rows) if (sourceName === 'shark') expect(homes.find((home) => home.id === externalId)?.home).toBe('br_hsr');
    expect((await exportCsv({ entity: 'members', branchId: 'brn_reef_main' })).status).toBe(403);
    for (const session of [manager, reception, trainer, accountant]) expect((await exportCsv({ entity: 'members' }, session)).status).toBe(403);
    expect((await exportCsv({ entity: 'members', role: 'owner' })).status).toBe(422);
    freshen('owner@sharkfitness.in', 10 * MINUTE);
    try {
      expect((await exportCsv({ entity: 'members' })).status).toBe(401);
    } finally {
      freshen('owner@sharkfitness.in');
    }
  });
});

/* ============================================================================
   Sync and the conflict queue
   ========================================================================= */

describe('S09 sync with other gym software', () => {
  let connectionId = '';
  const ref = () => ({ id: connectionId, tenantId: SHARK });
  const member = (externalId: string, overrides: Record<string, string | null> = {}) => ({
    externalId,
    firstName: 'Sync',
    lastName: externalId,
    email: null,
    phone: phone(),
    dob: null,
    addressLine: null,
    joinedOn: '2025-06-01',
    ...overrides,
  });
  const run = async () => json<{ state: string; counts: Record<string, number>; error: string | null; problems: Array<{ reason: string }> }>(await call(owner, 'POST', `${API}/sync/connections/${connectionId}/run`));

  it('connects only with data.sync and a fresh sign-in, and never under the native source name', async () => {
    const input = { adapter: 'mock_gym_software', label: `Mock ${RUN}`, externalSource: SYNC_SOURCE, branchId: 'br_kor' };
    expect((await call(reception, 'POST', `${API}/sync/connections`, input)).status).toBe(403);
    expect((await call(owner, 'POST', `${API}/sync/connections`, { ...input, externalSource: 'shark' })).status).toBe(422);
    expect((await call(owner, 'POST', `${API}/sync/connections`, { ...input, adapter: 'real_vendor' })).status).toBe(422);
    expect((await call(owner, 'POST', `${API}/sync/connections`, { ...input, branchId: 'brn_reef_main' })).status).toBe(404);
    const created = await call(owner, 'POST', `${API}/sync/connections`, input);
    const connection = await json<{ id: string; scheduleEnabled: boolean; state: string }>(created);
    expect(created.status).toBe(201);
    expect(connection).toMatchObject({ scheduleEnabled: false, state: 'active' });
    connectionId = connection.id;
    expect((await call(owner, 'POST', `${API}/sync/connections`, input)).status).toBe(409);
    expect((await call(reefOwner, 'POST', `${API}/sync/connections/${connectionId}/run`)).status).toBe(404);
  });

  it('creates members once, takes their changes, sends ours, and holds a record both sides changed', async () => {
    mockGymSoftware.putMember(ref(), member('S-1'));
    mockGymSoftware.putMember(ref(), member('S-2'));
    const first = await run();
    expect(first.state, JSON.stringify(first)).toBe('succeeded');
    expect(first.counts.created).toBe(2);
    const second = await run();
    expect(second.counts).toMatchObject({ created: 0, unchanged: 2, conflicts: 0 });
    expect(db.select({ n: sql<number>`count(*)` }).from(schema.members).where(and(eq(schema.members.externalSource, SYNC_SOURCE))).get()!.n).toBe(2);

    // Their change comes in.
    mockGymSoftware.putMember(ref(), { ...mockGymSoftware.member(ref(), 'S-1')!, lastName: 'Theirs' });
    expect((await run()).counts.updated).toBe(1);
    expect(memberByExternal('S-1', SYNC_SOURCE)!.lastName).toBe('Theirs');

    // Our change goes out.
    const s2 = memberByExternal('S-2', SYNC_SOURCE)!;
    db.update(schema.members).set({ addressLine: 'Ours, 4th Cross' }).where(eq(schema.members.id, s2.id)).run();
    expect((await run()).counts.pushed).toBe(1);
    expect(mockGymSoftware.member(ref(), 'S-2')!.addressLine).toBe('Ours, 4th Cross');

    // Both sides change the same field differently: a conflict, and nothing applied.
    db.update(schema.members).set({ firstName: 'OurName' }).where(eq(schema.members.id, s2.id)).run();
    mockGymSoftware.putMember(ref(), { ...mockGymSoftware.member(ref(), 'S-2')!, firstName: 'TheirName', lastName: 'Also-Theirs' });
    const clash = await run();
    expect(clash.counts.conflicts).toBe(1);
    expect(memberByExternal('S-2', SYNC_SOURCE)!).toMatchObject({ firstName: 'OurName', lastName: 'S-2' });
    // Held while open.
    expect((await run()).counts.held).toBe(1);
    // Every run is listed, newest first, for this gym only.
    const runs = await json<{ items: Array<{ trigger: string; state: string }> }>(await call(owner, 'GET', `${API}/sync/connections/${connectionId}/runs`));
    expect(runs.items.length).toBeGreaterThanOrEqual(6);
    expect(runs.items.every((item) => item.trigger === 'manual')).toBe(true);
    expect((await call(reefOwner, 'GET', `${API}/sync/connections/${connectionId}/runs`)).status).toBe(404);
  });

  it('resolves a conflict field by field, with data.sync only', async () => {
    const list = await json<{ items: Array<{ id: string; externalId: string; reason: string; fields: Array<{ field: string }> }> }>(await call(owner, 'GET', `${API}/sync/conflicts`));
    const conflict = list.items.find((item) => item.externalId === 'S-2')!;
    expect(conflict.reason).toBe('both_changed');
    expect(conflict.fields.map((field) => field.field)).toEqual(['firstName']);
    expect((await call(reception, 'GET', `${API}/sync/conflicts`)).status).toBe(403);
    expect((await call(manager, 'POST', `${API}/sync/conflicts/${conflict.id}/resolve`, { resolution: 'keep_ours' })).status).toBe(403);
    expect((await call(reefOwner, 'POST', `${API}/sync/conflicts/${conflict.id}/resolve`, { resolution: 'keep_ours' })).status).toBe(404);
    expect((await call(owner, 'POST', `${API}/sync/conflicts/${conflict.id}/resolve`, { resolution: 'merge', choices: {} })).status).toBe(422);
    expect((await call(owner, 'POST', `${API}/sync/conflicts/${conflict.id}/resolve`, { resolution: 'merge', choices: { firstName: 'ours', role: 'theirs' } })).status).toBe(422);
    const resolved = await call(owner, 'POST', `${API}/sync/conflicts/${conflict.id}/resolve`, { resolution: 'merge', choices: { firstName: 'theirs' } });
    expect(resolved.status).toBe(200);
    expect(memberByExternal('S-2', SYNC_SOURCE)!.firstName).toBe('TheirName');
    expect((await call(owner, 'POST', `${API}/sync/conflicts/${conflict.id}/resolve`, { resolution: 'keep_ours' })).status).toBe(409);
    // Afterwards the record syncs again: their other change (last name) comes in.
    const after = await run();
    expect(after.counts.held).toBe(0);
    expect(memberByExternal('S-2', SYNC_SOURCE)!.lastName).toBe('Also-Theirs');
  });

  it('keeping ours sends it to the other software; dismissing writes neither side', async () => {
    const s1 = memberByExternal('S-1', SYNC_SOURCE)!;
    db.update(schema.members).set({ dob: '1991-01-01' }).where(eq(schema.members.id, s1.id)).run();
    mockGymSoftware.putMember(ref(), { ...mockGymSoftware.member(ref(), 'S-1')!, dob: '1992-02-02' });
    await run();
    let open = await json<{ items: Array<{ id: string; externalId: string }> }>(await call(owner, 'GET', `${API}/sync/conflicts`));
    const keep = open.items.find((item) => item.externalId === 'S-1')!;
    expect((await call(owner, 'POST', `${API}/sync/conflicts/${keep.id}/resolve`, { resolution: 'keep_ours' })).status).toBe(200);
    expect(mockGymSoftware.member(ref(), 'S-1')!.dob).toBe('1991-01-01');

    db.update(schema.members).set({ dob: '1993-03-03' }).where(eq(schema.members.id, s1.id)).run();
    mockGymSoftware.putMember(ref(), { ...mockGymSoftware.member(ref(), 'S-1')!, dob: '1994-04-04' });
    await run();
    open = await json(await call(owner, 'GET', `${API}/sync/conflicts`));
    const dismiss = open.items.find((item) => item.externalId === 'S-1')!;
    expect((await call(owner, 'POST', `${API}/sync/conflicts/${dismiss.id}/dismiss`)).status).toBe(200);
    expect(memberByExternal('S-1', SYNC_SOURCE)!.dob).toBe('1993-03-03');
    expect(mockGymSoftware.member(ref(), 'S-1')!.dob).toBe('1994-04-04');
    const dismissed = await json<{ items: Array<{ id: string }> }>(await call(owner, 'GET', `${API}/sync/conflicts?state=dismissed`));
    expect(dismissed.items.map((item) => item.id)).toContain(dismiss.id);
    expect((await call(owner, 'GET', `${API}/sync/conflicts?state=everything`)).status).toBe(422);
  });

  it('pulls memberships through the plan map and visits once', async () => {
    mockGymSoftware.putMembership(ref(), { externalId: 'M-1', memberExternalId: 'S-1', plan: 'Monthly Plus', state: 'active', startedOn: '2026-01-01', endsOn: null });
    const unmapped = await run();
    expect(unmapped.problems.map((problem) => problem.reason).join(' ')).toMatch(/not mapped/);
    expect((await call(owner, 'PATCH', `${API}/sync/connections/${connectionId}`, { planMap: { 'Monthly Plus': 'prd_does_not_exist' } })).status).toBe(422);
    expect((await call(owner, 'PATCH', `${API}/sync/connections/${connectionId}`, { planMap: { 'Monthly Plus': 'prd_monthly' } })).status).toBe(200);
    const visitAt = new Date(now() - 2 * DAY).toISOString();
    mockGymSoftware.putVisit(ref(), { externalId: 'VS-1', memberExternalId: 'S-1', enteredAt: visitAt, exitedAt: null });
    const pulled = await run();
    expect(pulled.counts.created).toBe(2);
    expect((await run()).counts.created).toBe(0);
    const s1 = memberByExternal('S-1', SYNC_SOURCE)!;
    expect(db.select().from(schema.memberships).where(eq(schema.memberships.memberId, s1.id)).get()).toMatchObject({ productId: 'prd_monthly', state: 'active' });
  });

  it('treats what the other software sends as untrusted, and fails a run without changing anything', async () => {
    const before = db.select({ n: sql<number>`count(*)` }).from(schema.members).where(eq(schema.members.tenantId, SHARK)).get()!.n;
    for (const raw of [
      { members: [{ externalId: 'X', firstName: 'Y', tenantId: 'ten_reef', lastName: null, email: null, phone: null, dob: null, addressLine: null, joinedOn: null }], memberships: [], attendance: [] },
      { members: 'all of them', memberships: [], attendance: [] },
      { members: Array.from({ length: 5_001 }, (_, i) => member(`BULK-${i}`)), memberships: [], attendance: [] },
      null,
    ]) {
      mockGymSoftware.setRaw(ref(), raw);
      const result = await run();
      expect(result.state).toBe('failed');
      expect(result.error).toMatch(/Nothing was changed/);
    }
    mockGymSoftware.setRaw(ref(), undefined);
    mockGymSoftware.setOffline(ref(), true);
    expect((await run()).state).toBe('failed');
    mockGymSoftware.setOffline(ref(), false);
    expect(db.select({ n: sql<number>`count(*)` }).from(schema.members).where(eq(schema.members.tenantId, SHARK)).get()!.n).toBe(before);
  });

  it('runs on the schedule only when the owner turns it on, with a fresh sign-in', async () => {
    freshen('owner@sharkfitness.in', 10 * MINUTE);
    try {
      expect((await call(owner, 'PATCH', `${API}/sync/connections/${connectionId}`, { scheduleEnabled: true })).status).toBe(401);
      expect((await call(owner, 'PATCH', `${API}/sync/connections/${connectionId}`, { label: 'Renamed' })).status).toBe(200);
    } finally {
      freshen('owner@sharkfitness.in');
    }
    expect((await call(owner, 'PATCH', `${API}/sync/connections/${connectionId}`, { scheduleEnabled: true, adapter: 'x' })).status).toBe(422);
    const list = await json<{ items: Array<{ id: string; scheduleEnabled: boolean }> }>(await call(owner, 'GET', `${API}/sync/connections`));
    expect(list.items.find((item) => item.id === connectionId)!.scheduleEnabled).toBe(false);
  });
});

/* ============================================================================
   Accounting export
   ========================================================================= */

describe('S09 accounting export', () => {
  const tz = 'Asia/Kolkata';
  const to = isoDate(now(), tz);
  const from = addDays(to, -364);
  let creditNoteId = '';

  beforeAll(() => {
    // Issued through the real service, as a plan change would. Credit notes
    // are immutable, so this one stays in the test database by design.
    const ctx = systemContext(SHARK, 's09-accounting-test');
    const invoice = db.select().from(schema.invoices).where(and(eq(schema.invoices.tenantId, SHARK), eq(schema.invoices.voided, false), sql`${schema.invoices.state} <> 'draft'`)).all()
      .find((row) => invoiceTaxRateBp(SHARK, row.id) > 0 && creditableTaxableMinor(SHARK, row) >= 10_000)!;
    creditNoteId = issueCreditNote({ ctx, invoice, membershipId: null, taxableMinor: 10_000, reason: 'SAMPLE credit note for the S09 reconciliation test' }).id;
  });

  const exportRegister = async (body: Record<string, unknown>, session = owner) => call(session, 'POST', `${API}/accounting/export`, { from, to, layout: 'generic', ...body });

  it('adds up to the tax invoices, document by document', async () => {
    const response = await exportRegister({});
    const result = await json<{ csv: string; totals: Record<string, number>; missingLedgers: string[] }>(response);
    expect(response.status, JSON.stringify(result)).toBe(200);

    const invoices = db.select().from(schema.invoices).where(and(eq(schema.invoices.tenantId, SHARK), sql`${schema.invoices.issuedOn} between ${from} and ${to}`, sql`${schema.invoices.state} <> 'draft'`)).all();
    const live = invoices.filter((invoice) => !invoice.voided && invoice.state !== 'void');
    const records = live.map((invoice) => taxInvoiceRecord(SHARK, invoice.id));
    const note = db.select().from(schema.creditNotes).where(eq(schema.creditNotes.id, creditNoteId)).get()!;
    const noteSplit = splitGst(note.taxMinor, note.taxRateBp, taxInvoiceRecord(SHARK, note.invoiceId).document.interState);
    const sum = (pick: (record: (typeof records)[number]) => number) => records.reduce((total, record) => total + pick(record), 0);

    expect(result.totals.invoices).toBe(live.length);
    expect(result.totals.voidedExcluded).toBe(invoices.length - live.length);
    expect(result.totals.creditNotes).toBeGreaterThanOrEqual(1);
    expect(result.totals.invoiceTotalMinor).toBe(sum((record) => record.totals.totalMinor));
    const notes = db.select().from(schema.creditNotes).where(and(eq(schema.creditNotes.tenantId, SHARK), sql`${schema.creditNotes.issuedOn} between ${from} and ${to}`)).all();
    const otherNotesTaxable = notes.filter((row) => row.id !== creditNoteId).reduce((total, row) => total + row.taxableMinor, 0);
    expect(result.totals.taxableMinor).toBe(sum((record) => record.totals.taxableMinor) - note.taxableMinor - otherNotesTaxable);
    if (notes.length === 1) {
      expect(result.totals.cgstMinor).toBe(sum((record) => record.totals.cgstMinor) - noteSplit.cgstMinor);
      expect(result.totals.sgstMinor).toBe(sum((record) => record.totals.sgstMinor) - noteSplit.sgstMinor);
      expect(result.totals.igstMinor).toBe(sum((record) => record.totals.igstMinor) - noteSplit.igstMinor);
    }

    // Every invoice row: taxable + CGST + SGST + IGST is its total, to the paisa.
    const rows = parseCsv(result.csv, { maxBytes: 20_000_000, maxRows: 100_000, maxColumns: 20, maxFieldLength: 2_000 });
    const [header, ...body] = rows;
    const at = (name: string) => header!.indexOf(name);
    const paise = (value: string) => Math.round(Number(value) * 100);
    // CSV injection: a cell may open with a formula character only when it is a plain number (a negative amount).
    for (const cell of rows.flat()) if (/^[\s\u00a0\u200b\ufeff]*[=+\-@\uff1d\uff0b\uff0d\uff20\u2212\t\r]/.test(cell)) expect(cell, cell).toMatch(/^-\d+(\.\d+)?$/);
    for (const row of body.filter((cells) => cells[at('Document')] === 'Tax invoice' || cells[at('Document')] === 'Credit note')) {
      expect(paise(row[at('Taxable')]!) + paise(row[at('CGST')]!) + paise(row[at('SGST')]!) + paise(row[at('IGST')]!)).toBe(paise(row[at('Total')]!));
    }
    for (const record of records) {
      const row = body.find((cells) => cells[at('Number')] === record.invoice.number)!;
      expect(paise(row[at('Total')]!)).toBe(record.totals.totalMinor);
      expect(paise(row[at('CGST')]!)).toBe(record.totals.cgstMinor);
    }
    const noteRow = body.find((cells) => cells[at('Number')] === note.number)!;
    expect(paise(noteRow[at('CGST')]!)).toBe(noteSplit.cgstMinor);
    expect(result.missingLedgers).toContain('sales');
  });

  it('balances every Tally voucher, and names ledgers only from the owner’s settings', async () => {
    const before = await json<{ ledgers: Record<string, string | null> }>(await call(owner, 'GET', `${API}/accounting/settings`));
    expect(Object.values(before.ledgers).every((value) => value === null)).toBe(true);
    const blank = await json<{ csv: string; missingLedgers: string[] }>(await exportRegister({ layout: 'tally' }));
    expect(blank.missingLedgers).toEqual(expect.arrayContaining(['sales', 'debtors', 'cgst', 'sgst']));

    const ledgers = { sales: 'Membership Sales (SAMPLE)', debtors: 'Members (SAMPLE)', cgst: 'Output CGST (SAMPLE)', sgst: 'Output SGST (SAMPLE)', igst: 'Output IGST (SAMPLE)', cash: 'Cash (SAMPLE)', card: 'Card (SAMPLE)', upi: 'UPI (SAMPLE)', bank: 'Bank (SAMPLE)', online: 'Gateway (SAMPLE)', other: 'Other (SAMPLE)' };
    expect((await call(accountant, 'PUT', `${API}/accounting/settings`, { ledgers })).status).toBe(403);
    expect((await call(owner, 'PUT', `${API}/accounting/settings`, { ledgers: { ...ledgers, extra: 'x' } })).status).toBe(422);
    expect((await call(owner, 'PUT', `${API}/accounting/settings`, { ledgers })).status).toBe(200);
    try {
      const named = await json<{ csv: string; missingLedgers: string[] }>(await exportRegister({ layout: 'tally' }, accountant));
      expect(named.missingLedgers).toEqual([]);
      const [header, ...rows] = parseCsv(named.csv, { maxBytes: 20_000_000, maxRows: 100_000, maxColumns: 20, maxFieldLength: 2_000 });
      expect(header).toEqual(['Date', 'Voucher Type', 'Voucher No', 'Ledger', 'Debit', 'Credit', 'Narration']);
      const balance = new Map<string, number>();
      for (const row of rows) {
        const voucher = `${row[1]}|${row[2]}`;
        balance.set(voucher, (balance.get(voucher) ?? 0) + Math.round(Number(row[4] || 0) * 100) - Math.round(Number(row[5] || 0) * 100));
        expect(row[0]).toMatch(/^\d{2}-\d{2}-\d{4}$/);
        expect(Object.values(ledgers)).toContain(row[3]);
      }
      expect(balance.size).toBeGreaterThan(0);
      for (const [voucher, net] of balance) expect(net, voucher).toBe(0);
    } finally {
      const tenant = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, SHARK)).get()!;
      const { accounting: _accounting, ...rest } = tenant.policy as Record<string, unknown>;
      db.update(schema.tenants).set({ policy: rest }).where(eq(schema.tenants.id, SHARK)).run();
    }
  });

  it('is for the owner and the accountant, within a year, and needs a fresh sign-in', async () => {
    for (const session of [reception, trainer, manager]) expect((await exportRegister({}, session)).status).toBe(403);
    expect((await call(reception, 'GET', `${API}/accounting/settings`)).status).toBe(403);
    expect((await exportRegister({ from: addDays(to, -400) })).status).toBe(422);
    expect((await exportRegister({ from: to, to: from })).status).toBe(422);
    expect((await exportRegister({ branchId: 'brn_reef_main' })).status).toBe(403);
    freshen('accounts@sharkfitness.in', 10 * MINUTE);
    try {
      expect((await exportRegister({}, accountant)).status).toBe(401);
    } finally {
      freshen('accounts@sharkfitness.in');
    }
  });
});

/* ============================================================================
   Calendar feeds for staff
   ========================================================================= */

describe('S09 staff and branch calendar feeds', () => {
  const memberNames = () =>
    db
      .select({ firstName: schema.members.firstName, lastName: schema.members.lastName })
      .from(schema.members)
      .where(eq(schema.members.tenantId, SHARK))
      .all()
      .map((row) => `${row.firstName} ${row.lastName}`.trim())
      .filter((name) => name.length > 3);

  it('gives a trainer their own schedule with no member named, and a reset or revoke kills the old address', async () => {
    const made = await call(trainer, 'POST', '/v1/admin/schedule/feeds/mine/reset');
    expect(made.status).toBe(200);
    expect(made.headers.get('cache-control')).toBe('no-store');
    const { path } = await json<{ path: string }>(made);
    expect(path).toMatch(/^\/v1\/calendar\/scf_[A-Za-z0-9_-]+\.ics$/);
    const feed = await app.request(path);
    expect(feed.status).toBe(200);
    expect(feed.headers.get('content-type')).toMatch(/text\/calendar/);
    const body = await feed.text();
    expect(body).toMatch(/BEGIN:VCALENDAR/);
    for (const name of memberNames()) expect(body.includes(name), name).toBe(false);
    const token = path.split('/').pop()!.replace('.ics', '');
    const stored = db.select().from(schema.scheduleFeeds).where(eq(schema.scheduleFeeds.staffId, staffIdFor('rehan@sharkfitness.in'))).all();
    expect(JSON.stringify(stored)).not.toContain(token);

    const rotated = await json<{ path: string }>(await call(trainer, 'POST', '/v1/admin/schedule/feeds/mine/reset'));
    expect((await app.request(path)).status).toBe(404);
    expect((await app.request(rotated.path)).status).toBe(200);
    expect((await call(trainer, 'DELETE', '/v1/admin/schedule/feeds/mine')).status).toBe(200);
    expect((await app.request(rotated.path)).status).toBe(404);
    expect((await app.request('/v1/calendar/scf_unknownunknownunknownunknown.ics')).status).toBe(404);
  });

  it('stops answering when the person is no longer active staff', async () => {
    const { path } = await json<{ path: string }>(await call(trainer, 'POST', '/v1/admin/schedule/feeds/mine/reset'));
    const staffId = staffIdFor('rehan@sharkfitness.in');
    db.update(schema.staff).set({ employmentStatus: 'inactive' }).where(eq(schema.staff.id, staffId)).run();
    try {
      expect((await app.request(path)).status).toBe(404);
    } finally {
      db.update(schema.staff).set({ employmentStatus: 'active' }).where(eq(schema.staff.id, staffId)).run();
    }
  });

  it('publishes a branch timetable for schedule managers only, with classes and no people', async () => {
    expect((await call(reception, 'POST', '/v1/admin/schedule/feeds/branches/br_kor/reset')).status).toBe(403);
    expect((await call(trainer, 'POST', '/v1/admin/schedule/feeds/branches/br_kor/reset')).status).toBe(403);
    expect((await call(reefOwner, 'POST', '/v1/admin/schedule/feeds/branches/br_kor/reset')).status).toBe(404);
    const trainerView = await json<{ mine: unknown; branches: unknown[] }>(await call(trainer, 'GET', '/v1/admin/schedule/feeds'));
    expect(trainerView.branches).toEqual([]);
    expect(trainerView.mine).not.toBeNull();

    const { path } = await json<{ path: string }>(await call(owner, 'POST', '/v1/admin/schedule/feeds/branches/br_kor/reset'));
    const body = await (await app.request(path)).text();
    expect(body).toMatch(/BEGIN:VEVENT/);
    for (const name of memberNames()) expect(body.includes(name), name).toBe(false);
    const trainerName = db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, userIdFor('rehan@sharkfitness.in'))).get()!.name;
    expect(body.includes(trainerName)).toBe(false);
    const ownerView = await json<{ branches: Array<{ branchId: string; active: boolean }> }>(await call(owner, 'GET', '/v1/admin/schedule/feeds'));
    expect(ownerView.branches.find((branch) => branch.branchId === 'br_kor')!.active).toBe(true);
    expect((await call(owner, 'DELETE', '/v1/admin/schedule/feeds/branches/br_kor')).status).toBe(200);
    expect((await app.request(path)).status).toBe(404);
  });
});
