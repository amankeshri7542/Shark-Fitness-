import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { MINUTE, addDays, isoDate, now } from '../lib/time.js';
import { testTotp } from './helpers/mfa.js';
import { call, signIn, userIdFor, type TestSession } from './helpers/session.js';

/* ============================================================================
   S10 owner analytics over HTTP: who may read which totals, and what a hostile
   query string gets. The figures themselves are proven to the paisa in
   s10-analytics-figures; here the seeded gym is enough.

   Shark Fitness has one region, "Bengaluru (SAMPLE)", holding all three
   branches. The seeded branch manager and reception reach Koramangala only.
   ========================================================================= */

const SHARK = 'ten_shark';
const BASE = '/v1/admin/reports/analytics';
let owner: TestSession;
let manager: TestSession;
let reception: TestSession;
let trainer: TestSession;
let accountant: TestSession;
let reefOwner: TestSession;
let range = '';
let from = '';
let to = '';
let licenceRow: typeof schema.tenantModuleLicences.$inferSelect | undefined;

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;
const errorCode = async (response: Response): Promise<string> => (await json<{ error: { code: string } }>(response)).error.code;

interface Overview {
  meta: { scope: { level: string; partial: boolean; branchIds: string[]; name: string }; restricted: string[]; canSeeFinancial: boolean };
  figures: Record<string, number | null>;
  children: Array<{ level: string; name: string; regionId: string | null; branchId: string | null; partial: boolean }>;
}

beforeAll(async () => {
  [owner, manager, reception, trainer, accountant, reefOwner] = await Promise.all([
    signIn('owner@sharkfitness.in', 'shark', true),
    signIn('manager@sharkfitness.in', 'shark', true),
    signIn('reception@sharkfitness.in', 'shark', true),
    signIn('rehan@sharkfitness.in', 'shark', true),
    signIn('accounts@sharkfitness.in', 'shark', true),
    signIn('owner@reefathletic.in', 'reef', true),
  ]);
  to = addDays(isoDate(now(), 'Asia/Kolkata'), -1);
  from = addDays(to, -27);
  range = `from=${from}&to=${to}`;
  licenceRow = db
    .select()
    .from(schema.tenantModuleLicences)
    .where(and(eq(schema.tenantModuleLicences.tenantId, SHARK), eq(schema.tenantModuleLicences.module, 'reports')))
    .get();
  expect(licenceRow, 'Shark is licensed for reports in the seed').toBeTruthy();
});

afterAll(() => {
  if (licenceRow && !db.select().from(schema.tenantModuleLicences).where(eq(schema.tenantModuleLicences.id, licenceRow.id)).get()) {
    db.insert(schema.tenantModuleLicences).values(licenceRow).run();
  }
});

describe('S10 analytics over HTTP: every read', () => {
  it('answers the owner on every report, gym-wide and drilled down', async () => {
    const scopes = await json<{ regions: Array<{ id: string; partial: boolean }>; branches: Array<{ id: string }> }>(await call(owner, 'GET', `${BASE}/scopes`));
    expect(scopes.regions).toEqual([expect.objectContaining({ id: 'reg_blr', partial: false })]);
    expect(scopes.branches.map((b) => b.id).sort()).toEqual(['br_hsr', 'br_ind', 'br_kor']);

    for (const path of ['overview', 'revenue', 'members', 'cohorts', 'peak-hours', 'utilisation', 'leads', 'staff', 'dues', 'store']) {
      const response = await call(owner, 'GET', `${BASE}/${path}?${range}`);
      expect(response.status, path).toBe(200);
    }
    const list = await call(owner, 'GET', `${BASE}/members/list?${range}&kind=new`);
    expect(list.status).toBe(200);
    expect((await call(owner, 'GET', `${BASE}/staff?${range}&sort=collected`)).status).toBe(200);

    const gym = await json<Overview>(await call(owner, 'GET', `${BASE}/overview?${range}`));
    expect(gym.meta.scope).toMatchObject({ level: 'tenant', partial: false });
    expect(gym.children.map((c) => [c.level, c.regionId])).toEqual([['region', 'reg_blr']]);
    const region = await json<Overview>(await call(owner, 'GET', `${BASE}/overview?${range}&regionId=reg_blr`));
    expect(region.children.map((c) => c.branchId).sort()).toEqual(['br_hsr', 'br_ind', 'br_kor']);
    // The region's visits are its branches' visits, added up.
    let sum = 0;
    for (const child of region.children) {
      const branch = await json<Overview>(await call(owner, 'GET', `${BASE}/overview?${range}&branchId=${child.branchId}`));
      sum += branch.figures.visits!;
    }
    expect(region.figures.visits).toBe(sum);
    expect(region.figures.visits).toBeGreaterThan(0);
  });
});

describe('S10 analytics over HTTP: reach', () => {
  it('shows a branch manager their own branch under a region marked partial, and nothing of the others', async () => {
    const gym = await json<Overview>(await call(manager, 'GET', `${BASE}/overview?${range}`));
    expect(gym.meta.scope).toMatchObject({ partial: true, branchIds: ['br_kor'] });
    expect(gym.children).toEqual([expect.objectContaining({ regionId: 'reg_blr', partial: true })]);
    const region = await json<Overview>(await call(manager, 'GET', `${BASE}/overview?${range}&regionId=reg_blr`));
    expect(region.meta.scope.branchIds).toEqual(['br_kor']);
    expect(region.children.map((c) => c.branchId)).toEqual(['br_kor']);
    const own = await json<Overview>(await call(manager, 'GET', `${BASE}/overview?${range}&branchId=br_kor`));
    // The partial region total is exactly the manager's branch, not the region's.
    expect(region.figures).toEqual(own.figures);
    const text = JSON.stringify(region);
    expect(text).not.toContain('br_ind');
    expect(text).not.toContain('Indiranagar');
    const scopes = await json<{ regions: Array<{ branchIds: string[]; partial: boolean }> }>(await call(manager, 'GET', `${BASE}/scopes`));
    expect(scopes.regions).toEqual([expect.objectContaining({ branchIds: ['br_kor'], partial: true })]);
  });

  it('refuses another branch, and every report that is only money, to a branch manager', async () => {
    for (const path of ['overview', 'members', 'peak-hours', 'utilisation', 'leads', 'store', 'cohorts']) {
      const response = await call(manager, 'GET', `${BASE}/${path}?${range}&branchId=br_ind`);
      expect(response.status, path).toBe(403);
    }
    expect((await call(manager, 'GET', `${BASE}/revenue?${range}`)).status).toBe(403);
    expect((await call(manager, 'GET', `${BASE}/dues?${range}`)).status).toBe(403);
    const overview = await json<Overview>(await call(manager, 'GET', `${BASE}/overview?${range}`));
    expect(overview.figures.billedMinor).toBeNull();
    expect(overview.meta.canSeeFinancial).toBe(false);
  });

  it('refuses roles without report.view, and the staff report to a role without staff.view', async () => {
    for (const session of [reception, trainer]) {
      expect((await call(session, 'GET', `${BASE}/overview?${range}`)).status).toBe(403);
      expect((await call(session, 'GET', `${BASE}/scopes`)).status).toBe(403);
    }
    expect((await call(accountant, 'GET', `${BASE}/revenue?${range}`)).status).toBe(200);
    expect((await call(accountant, 'GET', `${BASE}/staff?${range}`)).status).toBe(403);
  });

  it('does not find this gym\'s region or branch for another gym, and shows that gym none of these figures', async () => {
    const region = await call(reefOwner, 'GET', `${BASE}/overview?${range}&regionId=reg_blr`);
    expect(region.status).toBe(404);
    const branch = await call(reefOwner, 'GET', `${BASE}/revenue?${range}&branchId=br_kor`);
    expect(branch.status).toBe(404);
    const theirs = await call(reefOwner, 'GET', `${BASE}/overview?${range}`);
    expect(theirs.status).toBe(200);
    const text = await theirs.text();
    expect(text).not.toContain('br_kor');
    expect(text).not.toContain('Bengaluru');
  });

  it('refuses everything when the gym is not licensed for reports', async () => {
    db.delete(schema.tenantModuleLicences).where(eq(schema.tenantModuleLicences.id, licenceRow!.id)).run();
    try {
      for (const path of [`${BASE}/overview?${range}`, `${BASE}/scopes`]) {
        const response = await call(owner, 'GET', path);
        expect(response.status).toBe(403);
        expect(await errorCode(response)).toBe('MODULE_NOT_LICENSED');
      }
    } finally {
      db.insert(schema.tenantModuleLicences).values(licenceRow!).run();
    }
    expect((await call(owner, 'GET', `${BASE}/overview?${range}`)).status).toBe(200);
  });

  it('needs a session', async () => {
    const { app } = await import('../app.js');
    const response = await app.request(`${BASE}/overview?${range}`, { headers: { origin: 'http://localhost:5173' } });
    expect(response.status).toBe(401);
  });
});

describe('S10 analytics over HTTP: hostile input', () => {
  it('caps the period at 400 days and refuses dates that are not dates', async () => {
    const tooLong = await call(owner, 'GET', `${BASE}/overview?from=2025-01-01&to=2026-02-05`);
    expect(tooLong.status).toBe(422);
    expect(await errorCode(tooLong)).toBe('VALIDATION_FAILED');
    expect((await call(owner, 'GET', `${BASE}/overview?from=2026-02-30&to=2026-03-05`)).status).toBe(422);
    expect((await call(owner, 'GET', `${BASE}/overview?from=2026-03-05&to=2026-03-01`)).status).toBe(422);
    for (const bad of ['from=2026-1-1&to=2026-01-31', 'from=0000-00-00T00:00&to=2026-01-31', `to=${to}`, 'from=99999-01-01&to=99999-01-31']) {
      const response = await call(owner, 'GET', `${BASE}/overview?${bad}`);
      expect(response.status, bad).toBe(422);
    }
  });

  it('refuses injection in ids, sorts and unknown parameters before any query runs', async () => {
    const attempts = [
      `${BASE}/overview?${range}&regionId=${encodeURIComponent("reg_blr' OR '1'='1")}`,
      `${BASE}/overview?${range}&branchId=${encodeURIComponent('br_kor;drop table invoices')}`,
      `${BASE}/overview?${range}&branchId=${encodeURIComponent('br_kor%')}`,
      `${BASE}/staff?${range}&sort=${encodeURIComponent('name desc; --')}`,
      `${BASE}/staff?${range}&sort=createdAt`,
      `${BASE}/overview?${range}&orderBy=${encodeURIComponent('1; select * from users')}`,
      `${BASE}/overview?${range}&tenantId=ten_reef`,
      `${BASE}/members/list?${range}&kind=${encodeURIComponent("new' --")}`,
      `${BASE}/overview?${range}&regionId=${'r'.repeat(65)}`,
    ];
    for (const path of attempts) {
      const response = await call(owner, 'GET', path);
      expect(response.status, path).toBe(422);
      expect(await errorCode(response), path).toBe('VALIDATION_FAILED');
    }
    // The tables are still there.
    expect(db.select({ id: schema.invoices.id }).from(schema.invoices).limit(1).all()).toHaveLength(1);
  });
});

describe('S10 analytics over HTTP: CSV export', () => {
  it('needs report.export, report.financial for money-only kinds, and a fresh sign-in', async () => {
    expect((await call(reception, 'POST', `${BASE}/export`, { kind: 'overview', from, to })).status).toBe(403);
    expect((await call(manager, 'POST', `${BASE}/export`, { kind: 'revenue', from, to })).status).toBe(403);
    expect((await call(manager, 'POST', `${BASE}/export`, { kind: 'dues', from, to })).status).toBe(403);
    expect((await call(owner, 'POST', `${BASE}/export`, { kind: 'overview', from, to, extra: 'x' })).status).toBe(422);
    expect((await call(owner, 'POST', `${BASE}/export`, { kind: 'everything', from, to })).status).toBe(422);

    const ownerId = userIdFor('owner@sharkfitness.in');
    db.update(schema.sessions).set({ reauthenticatedAt: now() - 10 * MINUTE }).where(eq(schema.sessions.userId, ownerId)).run();
    const stale = await call(owner, 'POST', `${BASE}/export`, { kind: 'revenue', from, to });
    expect(stale.status).toBe(401);
    expect(await errorCode(stale)).toBe('STEP_UP_REQUIRED');
    expect((await call(owner, 'POST', '/v1/auth/step-up', { password: 'shark1234', code: testTotp(ownerId) })).status).toBe(200);

    const response = await call(owner, 'POST', `${BASE}/export`, { kind: 'revenue', from, to, regionId: 'reg_blr' });
    expect(response.status).toBe(200);
    const body = await json<{ filename: string; rows: number; csv: string; contentType: string }>(response);
    expect(body.filename).toBe(`shark-analytics-revenue-${from}-to-${to}.csv`);
    expect(body.contentType).toBe('text/csv');
    const lines = body.csv.trim().split('\n');
    expect(lines[0]).toBe('level,scope,invoices,taxable_minor,cgst_minor,sgst_minor,igst_minor,tax_minor,billed_minor,discount_minor,payments,collected_gross_minor,refunded_minor,collected_net_minor');
    expect(body.rows).toBe(4); // the region, then its three branches
    const audit = db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.tenantId, SHARK), eq(schema.auditLog.action, 'report.export'), eq(schema.auditLog.entityId, 'analytics_revenue')))
      .orderBy(desc(schema.auditLog.at))
      .get();
    expect(audit).toBeTruthy();
  });

  it('defuses a formula that came in from the website', async () => {
    const leadId = id('lead');
    const createdAt = now() - 3 * 24 * 60 * MINUTE;
    db.insert(schema.leads)
      .values({ id: leadId, tenantId: SHARK, branchId: 'br_kor', name: 'SAMPLE S10 formula', source: '=HYPERLINK("http://x.invalid")', stage: 'new', tags: [], createdAt, updatedAt: createdAt })
      .run();
    try {
      const response = await call(owner, 'POST', `${BASE}/export`, { kind: 'leads', from, to: isoDate(now(), 'Asia/Kolkata') });
      expect(response.status).toBe(200);
      const { csv } = await json<{ csv: string }>(response);
      expect(csv).toContain(`source,"'=HYPERLINK(""http://x.invalid"")"`);
      expect(csv.split('\n').some((line) => /(^|,)=/.test(line))).toBe(false);
    } finally {
      db.delete(schema.leads).where(eq(schema.leads.id, leadId)).run();
    }
  });

  it('exports every kind for the owner, and a branch manager\'s export holds their branch only with money left empty', async () => {
    for (const kind of ['overview', 'members', 'cohorts', 'peak_hours', 'class_utilisation', 'pt_utilisation', 'staff', 'dues', 'store']) {
      const response = await call(owner, 'POST', `${BASE}/export`, { kind, from, to });
      expect(response.status, kind).toBe(200);
    }
    const managerId = userIdFor('manager@sharkfitness.in');
    expect((await call(manager, 'POST', '/v1/auth/step-up', { password: 'shark1234', code: testTotp(managerId) })).status).toBe(200);
    const response = await call(manager, 'POST', `${BASE}/export`, { kind: 'overview', from, to });
    expect(response.status).toBe(200);
    const { csv } = await json<{ csv: string }>(response);
    const [header, total] = csv.trim().split('\n');
    expect(header!.split(',')[2]).toBe('billed_minor');
    expect(total!.split(',')[1]).toContain('your branches only');
    expect(total!.split(',')[2]).toBe('');
    expect(csv).not.toContain('Indiranagar');
  });
});

/** A minimal ZIP reader for a downloaded workbook: entry name → text (as in s10-franchise). */
function unzip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = bytes.length - 22;
  expect(view.getUint32(eocd, true)).toBe(0x06054b50);
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const out = new Map<string, string>();
  for (let i = 0; i < count; i += 1) {
    const method = view.getUint16(offset + 10, true);
    const compressed = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extra = view.getUint16(offset + 30, true);
    const comment = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + compressed);
    out.set(name, new TextDecoder().decode(method === 8 ? inflateRawSync(raw) : raw));
    offset += 46 + nameLength + extra + comment;
  }
  return out;
}

describe('S10 analytics over HTTP: Excel and CSV through the report download', () => {
  const DOWNLOAD = '/v1/admin/reports/download';
  const download = (session: TestSession, body: Record<string, unknown>) => call(session, 'POST', DOWNLOAD, body);

  it('needs what the CSV export needs: report.export, report.financial for money-only kinds, and a fresh sign-in', async () => {
    expect((await download(reception, { format: 'xlsx', kind: 'analytics', report: 'overview', from, to })).status).toBe(403);
    expect((await download(trainer, { format: 'xlsx', kind: 'analytics', report: 'overview', from, to })).status).toBe(403);
    expect((await download(manager, { format: 'xlsx', kind: 'analytics', report: 'revenue', from, to })).status).toBe(403);
    expect((await download(manager, { format: 'csv', kind: 'analytics', report: 'dues', from, to })).status).toBe(403);
    for (const body of [
      { format: 'xlsx', kind: 'analytics', report: 'everything', from, to },
      { format: 'xlsx', kind: 'analytics', from, to },
      { format: 'xlsx', kind: 'analytics', report: 'overview', fromMonth: '2026-11', toMonth: '2026-11' },
      { format: 'xlsx', kind: 'analytics', report: 'overview', from, to, tenantId: 'ten_reef' },
      { format: 'xlsx', kind: 'analytics', report: 'overview', from, to, branchId: 'br_kor;drop table invoices' },
      { format: 'pdf', kind: 'analytics', report: 'overview', from, to },
    ]) {
      expect((await download(owner, body)).status, JSON.stringify(body)).toBe(422);
    }

    const ownerId = userIdFor('owner@sharkfitness.in');
    db.update(schema.sessions).set({ reauthenticatedAt: now() - 10 * MINUTE }).where(eq(schema.sessions.userId, ownerId)).run();
    const stale = await download(owner, { format: 'xlsx', kind: 'analytics', report: 'revenue', from, to });
    expect(stale.status).toBe(401);
    expect(await errorCode(stale)).toBe('STEP_UP_REQUIRED');
    expect((await call(owner, 'POST', '/v1/auth/step-up', { password: 'shark1234', code: testTotp(ownerId) })).status).toBe(200);
  });

  it('writes a report as a workbook that opens, audited with its format', async () => {
    const response = await download(owner, { format: 'xlsx', kind: 'analytics', report: 'revenue', from, to, regionId: 'reg_blr' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(response.headers.get('content-disposition')).toBe(`attachment; filename="shark-analytics-revenue-${from}-to-${to}.xlsx"`);
    expect(response.headers.get('x-report-rows')).toBe('4'); // the region, then its three branches
    const parts = unzip(new Uint8Array(await response.arrayBuffer()));
    const workbook = parts.get('xl/workbook.xml')!;
    expect(workbook).toContain('<sheet name="Revenue billed and collected, w"');
    expect(workbook).toContain('<sheet name="About"');
    const sheet = parts.get('xl/worksheets/sheet1.xml')!;
    expect(sheet).toContain('<t xml:space="preserve">Taxable value</t>');
    expect(sheet).toContain('<t xml:space="preserve">Bengaluru (SAMPLE)</t>');
    expect(sheet).not.toMatch(/<f[ >]/);
    expect(parts.get('xl/worksheets/sheet2.xml')).toContain(`Period ${from} to ${to}`);

    const audit = db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.tenantId, SHARK), eq(schema.auditLog.action, 'report.export'), eq(schema.auditLog.entityId, 'analytics_revenue')))
      .orderBy(desc(schema.auditLog.at))
      .get();
    expect(audit!.changes).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'format', to: 'xlsx' }), expect.objectContaining({ field: 'regionId', to: 'reg_blr' })]));
  });

  it('gives the same CSV, byte for byte, as the analytics export', async () => {
    for (const report of ['overview', 'cohorts', 'class_utilisation', 'store']) {
      const exported = await json<{ csv: string }>(await call(owner, 'POST', `${BASE}/export`, { kind: report, from, to }));
      const response = await download(owner, { format: 'csv', kind: 'analytics', report, from, to });
      expect(response.status, report).toBe(200);
      expect(response.headers.get('content-disposition')).toBe(`attachment; filename="shark-analytics-${report.replace(/_/g, '-')}-${from}-to-${to}.csv"`);
      expect(await response.text(), report).toBe(exported.csv);
    }
  });

  it('gives a branch manager their branch only, with money left empty in the workbook too', async () => {
    const managerId = userIdFor('manager@sharkfitness.in');
    expect((await call(manager, 'POST', '/v1/auth/step-up', { password: 'shark1234', code: testTotp(managerId) })).status).toBe(200);
    const response = await download(manager, { format: 'xlsx', kind: 'analytics', report: 'overview', from, to });
    expect(response.status).toBe(200);
    const sheet = unzip(new Uint8Array(await response.arrayBuffer())).get('xl/worksheets/sheet1.xml')!;
    expect(sheet).toContain('your branches only');
    expect(sheet).not.toContain('Indiranagar');
    // Billed (column C) is withheld for the role: no cell at all, not 0.00.
    expect(sheet).not.toContain('r="C2"');
    expect((await download(manager, { format: 'xlsx', kind: 'analytics', report: 'overview', from, to, branchId: 'br_ind' })).status).toBe(403);
  });
});
