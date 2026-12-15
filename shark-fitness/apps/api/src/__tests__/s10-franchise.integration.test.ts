import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import type { RoyaltyLinesPage, RoyaltyReport, RoyaltyRuleView, SettlementNetReport, BranchOwnershipView } from '@shark/contracts/franchise';
import { db, schema, sqlite } from '../db/client.js';
import { id } from '../lib/ids.js';
import { now } from '../lib/time.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { setExportMaxRowsForTest } from '../services/royalty.js';
import { addStaff, auditActions } from './helpers/browser.js';
import { call, signIn, type TestSession } from './helpers/session.js';

/* ============================================================================
   S10 franchise: branch ownership, royalty rules, the royalty statement with
   exact figures, the netted settlement report and CSV/XLSX downloads, proved
   through the HTTP routes.

   Two fixture branches of the Shark tenant carry everything: a franchised
   branch at UTC+14 (so a month boundary in the branch's zone is a different
   instant from India's) and a company-owned branch in Kolkata. Staff made for
   this file hold only those two branches, so seeded data never enters the
   figures. Every amount below is a SAMPLE chosen to make the arithmetic
   visible; none is a rate anyone set.
   ========================================================================= */

const SHARK = 'ten_shark';
const FR = 'br_s10_fr';
const CO = 'br_s10_co';
const FR_TZ = 'Etc/GMT-14'; // UTC+14
const API = '/v1/admin/franchise';
const REPORTS = '/v1/admin/reports';
const RUN = Date.now().toString(36);
const VALID_GSTIN = '27AAPFU0939F1ZV';

let owner: TestSession;
let accountant: TestSession;
let frManager: TestSession;
let coManager: TestSession;
let regional: TestSession;
let reception: TestSession;
let reefOwner: TestSession;
let ownerUserId: string;
let memberId: string;
let licenceRow: typeof schema.tenantModuleLicences.$inferSelect | undefined;

const ids = { invoices: [] as string[], payments: [] as string[], refunds: [] as string[], creditNotes: [] as string[], pos: [] as string[], settlement: [] as string[] };

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function freshen(userId: string, ago = 0): void {
  db.update(schema.sessions).set({ reauthenticatedAt: now() - ago }).where(eq(schema.sessions.userId, userId)).run();
}

function addBranch(branchId: string, name: string, timezone: string): void {
  db.insert(schema.branches)
    .values({
      id: branchId, tenantId: SHARK, name, slug: `${branchId}-${RUN}`, addressLine: '1 Test Way', city: 'Nowhere', timezone, capacity: 10,
      opensMinutes: 0, closesMinutes: 24 * 60 - 1, state: 'active', amenities: [], holidays: [], phone: null, email: null, hours: null,
      policy: {}, stateChangedAt: null, stateNote: null, createdAt: now(), updatedAt: now(),
    })
    .run();
}

const at = (instant: string) => Date.parse(instant);

function invoice(branchId: string, refType: string | null, totalMinor: number, taxMinor: number, issuedOn: string, voided = false): string {
  const invoiceId = id('inv');
  db.insert(schema.invoices)
    .values({
      id: invoiceId, tenantId: SHARK, branchId, memberId, number: `S10-${RUN}-${ids.invoices.length + 1}`, state: voided ? 'void' : 'open', issuedOn, dueOn: issuedOn,
      currency: 'INR', subtotalMinor: totalMinor - taxMinor, discountMinor: 0, taxMinor, totalMinor, paidMinor: 0, refundedMinor: 0, voided, voidReason: null,
      refType, refId: null, createdAt: now(), updatedAt: now(),
    })
    .run();
  ids.invoices.push(invoiceId);
  return invoiceId;
}

function payment(invoiceId: string | null, branchId: string, amountMinor: number, instant: string, state = 'succeeded'): string {
  const paymentId = id('pay');
  db.insert(schema.payments)
    .values({ id: paymentId, tenantId: SHARK, branchId, invoiceId, memberId, method: 'upi', state, amountMinor, currency: 'INR', idempotencyKey: `s10-${paymentId}`, createdAt: at(instant), settledAt: at(instant) })
    .run();
  ids.payments.push(paymentId);
  return paymentId;
}

function refund(paymentId: string, amountMinor: number, instant: string): void {
  const refundId = id('rfd');
  db.insert(schema.refunds).values({ id: refundId, tenantId: SHARK, paymentId, amountMinor, reason: 'S10 test', state: 'succeeded', actorName: 'Test', createdAt: at(instant) }).run();
  ids.refunds.push(refundId);
}

function creditNote(invoiceId: string, branchId: string, taxableMinor: number, taxMinor: number, issuedOn: string): void {
  const noteId = id('cn');
  db.insert(schema.creditNotes)
    .values({
      id: noteId, tenantId: SHARK, branchId, memberId, invoiceId, membershipId: null, number: `S10CN-${RUN}-${ids.creditNotes.length + 1}`, kind: 'credit_note', issuedOn,
      currency: 'INR', taxableMinor, taxRateBp: 1800, taxMinor, totalMinor: taxableMinor + taxMinor, reason: 'S10 test', document: {}, issuedById: null, createdAt: now(),
    })
    .run();
  ids.creditNotes.push(noteId);
}

function posOrder(branchId: string, kind: 'sale' | 'return', subtotalMinor: number, taxMinor: number, instant: string, state = 'paid'): void {
  const orderId = id('pos');
  db.insert(schema.posOrders)
    .values({
      id: orderId, tenantId: SHARK, branchId, reference: `S10-${RUN}-${ids.pos.length + 1}`, memberId: null, subtotalMinor, discountMinor: 0, taxMinor,
      totalMinor: subtotalMinor + taxMinor, state, kind, returnOfOrderId: null, voidReason: null, voidedAt: null, staffId: null, staffName: 'Test', invoiceId: null, createdAt: at(instant),
    })
    .run();
  ids.pos.push(orderId);
}

function settlement(owingBranchId: string, owedBranchId: string, amountMinor: number, month: string): void {
  const entryId = id('stl');
  db.insert(schema.settlementEntries)
    .values({ id: entryId, tenantId: SHARK, checkInId: id('chk'), memberId, owingBranchId, owedBranchId, basis: 'network_visit', amountMinor, currency: 'INR', month, visitOn: `${month}-10`, enteredAt: now(), createdAt: now() })
    .run();
  ids.settlement.push(entryId);
}

/** Deletes rows from tables whose triggers refuse deletes (rules, credit notes, the ledger), the way the seed wipe does. */
function deleteGuarded(deletes: Array<{ table: string; column: string; values: string[] }>): void {
  const tables = new Set(deletes.map((d) => d.table));
  const triggers = (sqlite.prepare("select name, tbl_name as tableName, sql from sqlite_master where type = 'trigger' and sql is not null").all() as Array<{ name: string; tableName: string; sql: string }>).filter((t) => tables.has(t.tableName));
  sqlite.transaction(() => {
    for (const trigger of triggers) sqlite.exec(`DROP TRIGGER "${trigger.name}"`);
    for (const { table, column, values } of deletes) {
      if (values.length === 0) continue;
      sqlite.prepare(`DELETE FROM "${table}" WHERE "${column}" IN (${values.map(() => '?').join(',')})`).run(...values);
    }
    for (const trigger of triggers) sqlite.exec(trigger.sql);
  })();
}

/** A minimal ZIP reader for the downloaded workbook: entry name → text. */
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

const ruleBody = (overrides: Record<string, unknown> = {}) => ({
  effectiveFrom: '2026-01-01',
  basis: 'collected',
  categoryRatesBp: { membership: 800, store: 500 },
  flatFeeMinor: null,
  minimumMinor: null,
  gstRateBp: null,
  ...overrides,
});

const franchisee = (overrides: Record<string, unknown> = {}) => ({
  legalName: 'SAMPLE Franchise Probe LLP',
  gstin: VALID_GSTIN,
  contactName: 'SAMPLE contact',
  contactPhone: '+91 98450 00000',
  contactEmail: 'sample@franchise.test',
  ...overrides,
});

function setReportsLicence(on: boolean): void {
  const reports = db.select().from(schema.tenantModuleLicences).where(and(eq(schema.tenantModuleLicences.tenantId, SHARK), eq(schema.tenantModuleLicences.module, 'reports'))).get();
  if (!on && reports) db.delete(schema.tenantModuleLicences).where(eq(schema.tenantModuleLicences.id, reports.id)).run();
  if (on && !reports && licenceRow) db.insert(schema.tenantModuleLicences).values(licenceRow).run();
}

beforeAll(async () => {
  addBranch(FR, `S10 Franchise probe ${RUN}`, FR_TZ);
  addBranch(CO, `S10 Company probe ${RUN}`, 'Asia/Kolkata');
  memberId = db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.tenantId, SHARK)).get()!.id;
  licenceRow = db.select().from(schema.tenantModuleLicences).where(and(eq(schema.tenantModuleLicences.tenantId, SHARK), eq(schema.tenantModuleLicences.module, 'reports'))).get();

  const staff = {
    owner: addStaff(SHARK, [FR, CO], 'owner', 'shark1234'),
    accountant: addStaff(SHARK, [FR, CO], 'accountant', 'shark1234'),
    frManager: addStaff(SHARK, [FR], 'branch_manager', 'shark1234'),
    coManager: addStaff(SHARK, [CO], 'branch_manager', 'shark1234'),
    regional: addStaff(SHARK, [FR, CO], 'regional_manager', 'shark1234'),
    reception: addStaff(SHARK, [FR], 'reception', 'shark1234'),
  };
  ownerUserId = staff.owner.userId;
  owner = await signIn(staff.owner.email);
  accountant = await signIn(staff.accountant.email);
  frManager = await signIn(staff.frManager.email);
  coManager = await signIn(staff.coManager.email);
  regional = await signIn(staff.regional.email);
  reception = await signIn(staff.reception.email);
  reefOwner = await signIn('owner@reefathletic.in', 'reef');

  /* ——— November 2026 at the franchised branch (UTC+14) ———
     Collected, membership: 100,000 + 5,000 − 10,000 = 95,000 net of GST.
     Store (till): 12,000 − 2,000 = 10,000. Billed, membership: 100,000 +
     10,000 − 20,000 = 90,000. Credit packs 50,000 on both bases. */
  const inv1 = invoice(FR, 'membership', 118_000, 18_000, '2026-11-01');
  payment(inv1, FR, 118_000, '2026-10-31T10:30:00Z'); // 1 Nov 00:30 at the branch; still October in India
  const p1 = ids.payments[ids.payments.length - 1]!;
  refund(p1, 11_800, '2026-11-15T00:00:00Z'); // −10,000 net
  creditNote(inv1, FR, 20_000, 3_600, '2026-11-25');
  const inv2 = invoice(FR, 'membership', 11_800, 1_800, '2026-11-20');
  payment(inv2, FR, 5_900, '2026-11-30T09:00:00Z'); // 30 Nov 23:00 at the branch: 5,000 net
  payment(inv2, FR, 5_900, '2026-11-30T10:30:00Z'); // 1 Dec 00:30 at the branch: December
  payment(inv2, FR, 5_900, '2026-11-20T00:00:00Z', 'failed'); // never counts
  const inv3 = invoice(FR, 'credit_pack', 50_000, 0, '2026-11-10');
  payment(inv3, FR, 50_000, '2026-11-10T00:00:00Z');
  invoice(FR, 'membership', 999_999, 0, '2026-11-11', true); // voided: never billed
  const till = invoice(FR, 'pos_order', 7_080, 1_080, '2026-11-12'); // raised by the till: the till order counts instead
  payment(till, FR, 7_080, '2026-11-12T00:00:00Z');
  posOrder(FR, 'sale', 12_000, 2_160, '2026-11-10T00:00:00Z');
  posOrder(FR, 'return', -2_000, -360, '2026-11-12T00:00:00Z');
  posOrder(FR, 'sale', 99_999, 0, '2026-11-13T00:00:00Z', 'voided');
  payment(null, FR, 4_321, '2026-11-05T00:00:00Z'); // no invoice: shown, not counted
  const elsewhere = invoice(CO, 'membership', 500_000, 0, '2026-11-05');
  payment(elsewhere, CO, 500_000, '2026-11-05T00:00:00Z'); // another branch

  /* ——— December 2026: a rule change on the 16th ——— */
  const inv4 = invoice(FR, 'membership', 236_000, 36_000, '2026-12-20');
  payment(inv4, FR, 236_000, '2026-12-19T12:00:00Z'); // 20 Dec 02:00 at the branch: 200,000 net

  /* ——— Settlement, November: the franchise owes 30,000, is owed 10,000 ——— */
  settlement(FR, CO, 10_000, '2026-11');
  settlement(FR, CO, 10_000, '2026-11');
  settlement(FR, CO, 10_000, '2026-11');
  settlement(CO, FR, 10_000, '2026-11');
});

beforeEach(() => {
  resetRateLimitsForTest();
  freshen(ownerUserId);
});

afterAll(() => {
  setExportMaxRowsForTest(null);
  setReportsLicence(true);
  deleteGuarded([
    { table: 'royalty_rules', column: 'branch_id', values: [FR, CO] },
    { table: 'branch_franchisees', column: 'branch_id', values: [FR, CO] },
    { table: 'settlement_entries', column: 'id', values: ids.settlement },
    { table: 'credit_notes', column: 'id', values: ids.creditNotes },
    { table: 'refunds', column: 'id', values: ids.refunds },
    { table: 'payments', column: 'id', values: ids.payments },
    { table: 'invoices', column: 'id', values: ids.invoices },
    { table: 'pos_orders', column: 'id', values: ids.pos },
  ]);
  db.delete(schema.branches).where(inArray(schema.branches.id, [FR, CO])).run();
});

describe('branch ownership', () => {
  it('starts every branch company-owned, with no franchisee', async () => {
    const response = await call(owner, 'GET', `${API}/branches`);
    expect(response.status).toBe(200);
    const { items } = await json<{ items: BranchOwnershipView[] }>(response);
    expect(items.map((b) => [b.branchId, b.ownershipType, b.franchisee, b.hasOpenRule])).toEqual([
      [CO, 'company_owned', null, false],
      [FR, 'company_owned', null, false],
    ]);
  });

  it('needs a fresh sign-in to change ownership', async () => {
    freshen(ownerUserId, 6 * 60_000);
    const response = await call(owner, 'PUT', `${API}/branches/${FR}`, { ownershipType: 'franchise', franchisee: franchisee() });
    expect(response.status).toBe(401);
    expect((await json<{ error: { code: string } }>(response)).error.code).toBe('STEP_UP_REQUIRED');
  });

  it('refuses a GSTIN that fails its check digit', async () => {
    const response = await call(owner, 'PUT', `${API}/branches/${FR}`, { ownershipType: 'franchise', franchisee: franchisee({ gstin: '29ABCDE1234F1Z5' }) });
    expect(response.status).toBe(422);
  });

  it('marks a branch franchised with its franchisee, audited', async () => {
    const response = await call(owner, 'PUT', `${API}/branches/${FR}`, { ownershipType: 'franchise', franchisee: franchisee({ gstin: VALID_GSTIN.toLowerCase(), contactEmail: null }) });
    expect(response.status).toBe(200);
    const body = await json<BranchOwnershipView>(response);
    expect(body.ownershipType).toBe('franchise');
    expect(body.franchisee).toMatchObject({ legalName: 'SAMPLE Franchise Probe LLP', gstin: VALID_GSTIN, contactEmail: null });
    expect(auditActions(SHARK, FR)).toContain('branch.ownership.update');
  });

  it('refuses unknown fields, and franchisee details on a company-owned branch', async () => {
    for (const body of [
      { ownershipType: 'franchise', franchisee: franchisee(), tenantId: 'ten_reef' },
      { ownershipType: 'franchise', franchisee: { ...franchisee(), id: 'frn_x' } },
      { ownershipType: 'company_owned', franchisee: franchisee() },
      { ownershipType: 'partner' },
    ]) {
      expect((await call(owner, 'PUT', `${API}/branches/${CO}`, body)).status).toBe(422);
    }
  });

  it('is the owner’s alone', async () => {
    for (const session of [accountant, frManager, regional, reception]) {
      expect((await call(session, 'GET', `${API}/branches`)).status).toBe(403);
      expect((await call(session, 'PUT', `${API}/branches/${FR}`, { ownershipType: 'company_owned' })).status).toBe(403);
    }
  });

  it('does not reach another gym’s branch', async () => {
    // Another gym's branch is missing to them, not merely refused.
    expect((await call(reefOwner, 'PUT', `${API}/branches/${FR}`, { ownershipType: 'company_owned' })).status).toBe(404);
    expect((await call(reefOwner, 'GET', `${API}/branches/${FR}/royalty-rules`)).status).toBe(404);
    const { items } = await json<{ items: BranchOwnershipView[] }>(await call(reefOwner, 'GET', `${API}/branches`));
    expect(items.map((b) => b.branchId)).not.toContain(FR);
  });
});

describe('royalty rules', () => {
  let r1: RoyaltyRuleView;
  let r2: RoyaltyRuleView;

  it('says "no rule set" before the owner writes one, and the statement shows no figure, not zero', async () => {
    const rules = await json<{ noRuleSet: boolean; items: RoyaltyRuleView[] }>(await call(owner, 'GET', `${API}/branches/${FR}/royalty-rules`));
    expect(rules).toMatchObject({ noRuleSet: true, items: [] });
    const report = await json<RoyaltyReport>(await call(owner, 'GET', `${REPORTS}/royalty?fromMonth=2026-11&toMonth=2026-11`));
    const branch = report.branches.find((b) => b.branchId === FR)!;
    expect(branch.noRuleSet).toBe(true);
    expect(branch.months[0]).toMatchObject({ status: 'no_rule', royaltyMinor: null, gstMinor: null, totalDueMinor: null });
  });

  it('refuses a rule for a company-owned branch', async () => {
    const response = await call(owner, 'POST', `${API}/branches/${CO}/royalty-rules`, ruleBody());
    expect(response.status).toBe(409);
    expect((await json<{ error: { details: { reason: string } } }>(response)).error.details.reason).toBe('NOT_FRANCHISED');
  });

  it('refuses negative, zero, fractional and absurd terms, and a rule that charges nothing', async () => {
    for (const body of [
      ruleBody({ categoryRatesBp: { membership: -100 } }),
      ruleBody({ categoryRatesBp: { membership: 0 } }),
      ruleBody({ categoryRatesBp: { membership: 10_001 } }),
      ruleBody({ categoryRatesBp: { membership: 12.5 } }),
      ruleBody({ categoryRatesBp: { tips: 100 } }),
      ruleBody({ flatFeeMinor: -1 }),
      ruleBody({ flatFeeMinor: 1_000_000_000_000 }),
      ruleBody({ gstRateBp: 20_000 }),
      ruleBody({ basis: null, categoryRatesBp: {} }),
      ruleBody({ basis: null }),
      ruleBody({ effectiveFrom: '2026-02-30x' }),
      ruleBody({ effectiveTo: '2025-12-31' }),
    ]) {
      expect((await call(owner, 'POST', `${API}/branches/${FR}/royalty-rules`, body)).status).toBe(422);
    }
  });

  it('refuses fields the server owns', async () => {
    for (const extra of [{ id: 'rr_x' }, { tenantId: 'ten_reef' }, { createdByUserId: 'usr_x' }, { withdrawnAt: 1 }, { closedByRuleId: 'rr_x' }, { branchId: CO }]) {
      expect((await call(owner, 'POST', `${API}/branches/${FR}/royalty-rules`, { ...ruleBody(), ...extra })).status).toBe(422);
    }
  });

  it('is written only by the owner, with a fresh sign-in', async () => {
    for (const session of [accountant, frManager, regional]) {
      expect((await call(session, 'POST', `${API}/branches/${FR}/royalty-rules`, ruleBody())).status).toBe(403);
    }
    freshen(ownerUserId, 6 * 60_000);
    expect((await call(owner, 'POST', `${API}/branches/${FR}/royalty-rules`, ruleBody())).status).toBe(401);
  });

  it('adds a backdated rule', async () => {
    const response = await call(owner, 'POST', `${API}/branches/${FR}/royalty-rules`, ruleBody({ note: 'SAMPLE terms for the test' }));
    expect(response.status).toBe(201);
    r1 = await json<RoyaltyRuleView>(response);
    expect(r1).toMatchObject({ effectiveFrom: '2026-01-01', effectiveTo: null, basis: 'collected', categoryRatesBp: { membership: 800, store: 500 }, flatFeeMinor: null, gstRateBp: null });
    expect(auditActions(SHARK, r1.id)).toEqual(['royalty_rule.create']);
  });

  it('ends the open rule the day before a new one starts', async () => {
    const response = await call(owner, 'POST', `${API}/branches/${FR}/royalty-rules`, ruleBody({ effectiveFrom: '2026-12-16', categoryRatesBp: { membership: 1_000 }, minimumMinor: 3_100_000, gstRateBp: 1_800 }));
    expect(response.status).toBe(201);
    r2 = await json<RoyaltyRuleView>(response);
    const { items } = await json<{ items: RoyaltyRuleView[] }>(await call(owner, 'GET', `${API}/branches/${FR}/royalty-rules`));
    expect(items.map((r) => [r.id, r.effectiveFrom, r.effectiveTo])).toEqual([
      [r2.id, '2026-12-16', null],
      [r1.id, '2026-01-01', '2026-12-15'],
    ]);
  });

  it('refuses a rule that would share a day with another', async () => {
    const response = await call(owner, 'POST', `${API}/branches/${FR}/royalty-rules`, ruleBody({ effectiveFrom: '2026-12-01', effectiveTo: '2026-12-10' }));
    expect(response.status).toBe(409);
    expect((await json<{ error: { details: { reason: string } } }>(response)).error.details.reason).toBe('ROYALTY_RULE_OVERLAP');
  });

  it('is refused by the database too: no overlap, no edits to terms, no deletes', () => {
    const insertOverlap = () =>
      db.insert(schema.royaltyRules)
        .values({ id: id('rr'), tenantId: SHARK, branchId: FR, effectiveFrom: '2026-06-01', effectiveTo: null, basis: 'billed', categoryRatesBp: { membership: 100 }, flatFeeMinor: null, minimumMinor: null, gstRateBp: null, note: null, closedByRuleId: null, withdrawnAt: null, withdrawnByUserId: null, createdByUserId: ownerUserId, createdAt: now(), updatedAt: now() })
        .run();
    expect(insertOverlap).toThrow(/ROYALTY_RULE_OVERLAP/);
    expect(() => db.update(schema.royaltyRules).set({ categoryRatesBp: { membership: 1 } }).where(eq(schema.royaltyRules.id, r1.id)).run()).toThrow(/ROYALTY_RULE_IMMUTABLE/);
    expect(() => db.update(schema.royaltyRules).set({ effectiveTo: '2026-12-01' }).where(eq(schema.royaltyRules.id, r1.id)).run()).toThrow(/ROYALTY_RULE_IMMUTABLE/);
    expect(() => db.delete(schema.royaltyRules).where(eq(schema.royaltyRules.id, r1.id)).run()).toThrow(/ROYALTY_RULE_IMMUTABLE/);
    expect(() => db.update(schema.royaltyRules).set({ tenantId: 'ten_reef' }).where(eq(schema.royaltyRules.id, r1.id)).run()).toThrow(/TENANT_(IMMUTABLE|MISMATCH)/);
  });

  it('withdraws a rule that has not started, reopening the one it ended', async () => {
    const future = await json<RoyaltyRuleView>(await call(owner, 'POST', `${API}/branches/${FR}/royalty-rules`, ruleBody({ effectiveFrom: '2099-01-01', basis: null, categoryRatesBp: {}, flatFeeMinor: 100 })));
    expect(future.status).toBe('scheduled');
    let { items } = await json<{ items: RoyaltyRuleView[] }>(await call(owner, 'GET', `${API}/branches/${FR}/royalty-rules`));
    expect(items.find((r) => r.id === r2.id)!.effectiveTo).toBe('2098-12-31');

    const withdrawn = await call(owner, 'POST', `${API}/royalty-rules/${future.id}/withdraw`, { reason: 'typed in error' });
    expect(withdrawn.status).toBe(200);
    expect((await json<RoyaltyRuleView>(withdrawn)).status).toBe('withdrawn');
    ({ items } = await json<{ items: RoyaltyRuleView[] }>(await call(owner, 'GET', `${API}/branches/${FR}/royalty-rules`)));
    expect(items.find((r) => r.id === r2.id)!.effectiveTo).toBeNull();
    expect((await call(owner, 'POST', `${API}/royalty-rules/${future.id}/withdraw`, {})).status).toBe(409);
    expect(auditActions(SHARK, future.id)).toEqual(['royalty_rule.create', 'royalty_rule.withdraw']);
  });

  it('never withdraws a rule that has started, and sets an end date once', async () => {
    expect((await call(owner, 'POST', `${API}/royalty-rules/${r1.id}/withdraw`, {})).status).toBe(409);
    expect((await call(owner, 'POST', `${API}/royalty-rules/${r1.id}/end`, { effectiveTo: '2026-12-20' })).status).toBe(409);
    expect((await call(owner, 'POST', `${API}/royalty-rules/${r2.id}/end`, { effectiveTo: '2026-12-01' })).status).toBe(422);
  });

  it('keeps a franchised branch franchised while a rule is open', async () => {
    const response = await call(owner, 'PUT', `${API}/branches/${FR}`, { ownershipType: 'company_owned' });
    expect(response.status).toBe(409);
    expect((await json<{ error: { details: { reason: string } } }>(response)).error.details.reason).toBe('ROYALTY_RULE_OPEN');
  });

  it('hides another gym’s rule and refuses another gym’s owner', async () => {
    expect((await call(reefOwner, 'POST', `${API}/royalty-rules/${r1.id}/end`, { effectiveTo: '2099-01-01' })).status).toBe(404);
    expect((await call(reefOwner, 'POST', `${API}/branches/${FR}/royalty-rules`, ruleBody())).status).toBe(404);
  });

  it('ends an open-ended rule on the day given, once, audited', async () => {
    // A far end date, so the statements below (November and December 2026) are unchanged.
    const ended = await call(owner, 'POST', `${API}/royalty-rules/${r2.id}/end`, { effectiveTo: '2098-12-31' });
    expect(ended.status).toBe(200);
    expect(await json<RoyaltyRuleView>(ended)).toMatchObject({ id: r2.id, effectiveFrom: '2026-12-16', effectiveTo: '2098-12-31', minimumMinor: 3_100_000 });
    const again = await call(owner, 'POST', `${API}/royalty-rules/${r2.id}/end`, { effectiveTo: '2098-06-30' });
    expect(again.status).toBe(409);
    expect((await json<{ error: { details: { reason: string } } }>(again)).error.details.reason).toBe('ROYALTY_RULE_ENDED');
    expect(auditActions(SHARK, r2.id).filter((action) => action === 'royalty_rule.end')).toHaveLength(1);
  });
});

describe('the royalty statement', () => {
  it('works out November exactly, on the branch’s own calendar', async () => {
    const response = await call(owner, 'GET', `${REPORTS}/royalty?fromMonth=2026-11&toMonth=2026-11`);
    expect(response.status).toBe(200);
    const report = await json<RoyaltyReport>(response);
    expect(report.canExport).toBe(true);
    expect(report.branches.map((b) => b.branchId)).toEqual([FR]); // the company-owned branch has no statement
    const [month] = report.branches[0]!.months;
    expect(month!.basisByCategory.collected).toEqual({ membership: 95_000, credit_packs: 50_000, class_fees: 0, store: 10_000, other: 0 });
    expect(month!.basisByCategory.billed).toEqual({ membership: 90_000, credit_packs: 50_000, class_fees: 0, store: 10_000, other: 0 });
    // 95,000 × 8 % = 7,600; 10,000 × 5 % = 500. No GST rate, so no GST.
    expect(month).toMatchObject({ status: 'computed', royaltyMinor: 8_100, gstMinor: null, totalDueMinor: 8_100, uncoveredDays: 0, unattributedPaymentsMinor: 4_321 });
    expect(month!.segments).toHaveLength(1);
    expect(month!.segments[0]).toMatchObject({ from: '2026-11-01', to: '2026-11-30', countedBasisMinor: 105_000, percentMinor: 8_100 });
  });

  it('splits December at the rule change: percentage by day, minimum prorated, GST only on the new rule', async () => {
    const report = await json<RoyaltyReport>(await call(owner, 'GET', `${REPORTS}/royalty?fromMonth=2026-12&toMonth=2026-12&branchId=${FR}`));
    const [month] = report.branches[0]!.months;
    expect(month!.segments.map((s) => [s.from, s.to, s.days, s.percentMinor, s.minimumMinor, s.royaltyMinor, s.gstMinor])).toEqual([
      // 1 Dec: 5,000 net × 8 % = 400.
      ['2026-12-01', '2026-12-15', 15, 400, null, 400, null],
      // 200,000 × 10 % = 20,000, below 3,100,000 × 16/31 = 1,600,000; GST 18 % of that.
      ['2026-12-16', '2026-12-31', 16, 20_000, 1_600_000, 1_600_000, 288_000],
    ]);
    expect(month).toMatchObject({ royaltyMinor: 1_600_400, gstMinor: 288_000, totalDueMinor: 1_888_400 });
  });

  it('shows a month before the first rule as "no rule", next to months that have one', async () => {
    const report = await json<RoyaltyReport>(await call(owner, 'GET', `${REPORTS}/royalty?fromMonth=2025-12&toMonth=2026-01&branchId=${FR}`));
    expect(report.branches[0]!.months.map((m) => [m.month, m.status, m.royaltyMinor])).toEqual([
      ['2025-12', 'no_rule', null],
      ['2026-01', 'computed', 0],
    ]);
  });

  it('drills down to the documents behind a figure', async () => {
    const response = await call(owner, 'GET', `${REPORTS}/royalty/${FR}/2026-11/lines?basis=collected&category=membership`);
    expect(response.status).toBe(200);
    const page = await json<RoyaltyLinesPage>(response);
    expect(page.items.map((l) => [l.kind, l.day, l.grossMinor, l.netMinor])).toEqual([
      ['payment', '2026-11-01', 118_000, 100_000],
      ['refund', '2026-11-15', -11_800, -10_000],
      ['payment', '2026-11-30', 5_900, 5_000],
    ]);
    expect(page.items.reduce((sum, l) => sum + l.netMinor, 0)).toBe(95_000);
    const store = await json<RoyaltyLinesPage>(await call(owner, 'GET', `${REPORTS}/royalty/${FR}/2026-11/lines?basis=billed&category=store`));
    expect(store.items.map((l) => [l.kind, l.netMinor])).toEqual([['pos_sale', 12_000], ['pos_return', -2_000]]);
    expect((await call(owner, 'GET', `${REPORTS}/royalty/${CO}/2026-11/lines`)).status).toBe(404);
    expect((await call(owner, 'GET', `${REPORTS}/royalty/${FR}/2026-13/lines`)).status).toBe(422);
    expect((await call(owner, 'GET', `${REPORTS}/royalty/${FR}/2026-11/lines?limit=100000`)).status).toBe(422);
  });

  it('shows the accountant every statement in scope, and the franchise’s manager theirs, read-only', async () => {
    const forAccountant = await json<RoyaltyReport>(await call(accountant, 'GET', `${REPORTS}/royalty?fromMonth=2026-11&toMonth=2026-11`));
    expect(forAccountant).toMatchObject({ canExport: true, ownStatementOnly: false });
    expect(forAccountant.branches[0]!.months[0]!.royaltyMinor).toBe(8_100);

    const forManager = await json<RoyaltyReport>(await call(frManager, 'GET', `${REPORTS}/royalty?fromMonth=2026-11&toMonth=2026-11`));
    expect(forManager).toMatchObject({ canExport: false, ownStatementOnly: true });
    expect(forManager.branches.map((b) => b.branchId)).toEqual([FR]);
    expect((await call(frManager, 'GET', `${REPORTS}/royalty/${FR}/2026-11/lines`)).status).toBe(200);
    expect((await call(frManager, 'POST', `${REPORTS}/download`, { format: 'xlsx', kind: 'royalty', fromMonth: '2026-11', toMonth: '2026-11' })).status).toBe(403);
  });

  it('refuses another branch’s manager, a regional manager, reception and another gym', async () => {
    expect((await call(coManager, 'GET', `${REPORTS}/royalty?fromMonth=2026-11&toMonth=2026-11&branchId=${FR}`)).status).toBe(403);
    expect((await call(coManager, 'GET', `${REPORTS}/royalty/${FR}/2026-11/lines`)).status).toBe(403);
    const own = await json<RoyaltyReport>(await call(coManager, 'GET', `${REPORTS}/royalty?fromMonth=2026-11&toMonth=2026-11`));
    expect(own.branches).toEqual([]);
    for (const session of [regional, reception]) {
      expect((await call(session, 'GET', `${REPORTS}/royalty?fromMonth=2026-11&toMonth=2026-11`)).status).toBe(403);
    }
    expect((await call(reefOwner, 'GET', `${REPORTS}/royalty?fromMonth=2026-11&toMonth=2026-11&branchId=${FR}`)).status).toBe(403);
    expect((await call(reefOwner, 'GET', `${REPORTS}/royalty/${FR}/2026-11/lines`)).status).toBe(404);
  });

  it('refuses a range that is reversed, too long, or not months', async () => {
    for (const query of ['fromMonth=2026-12&toMonth=2026-11', 'fromMonth=2020-01&toMonth=2026-11', 'fromMonth=2026-11-01&toMonth=2026-11', 'fromMonth=2026-11&toMonth=2026-11&extra=1']) {
      expect((await call(owner, 'GET', `${REPORTS}/royalty?${query}`)).status).toBe(422);
    }
  });
});

describe('settlement, netted per branch pair', () => {
  it('nets November between the franchise and the company branch, and flags the franchise', async () => {
    const response = await call(owner, 'GET', `${REPORTS}/settlement?fromMonth=2026-11&toMonth=2026-11`);
    expect(response.status).toBe(200);
    const report = await json<SettlementNetReport>(response);
    const row = report.rows.find((r) => r.branchA.id === CO && r.branchB.id === FR)!;
    expect(row).toMatchObject({
      month: '2026-11',
      aOwesBMinor: 10_000,
      aVisitsAtB: 1,
      bOwesAMinor: 30_000,
      bVisitsAtA: 3,
      netPayerBranchId: FR,
      netPayeeBranchId: CO,
      netMinor: 20_000,
      involvesFranchise: true,
    });
    expect(row.branchB.ownershipType).toBe('franchise');
  });

  it('shows a branch manager the pairs that involve their branch, and refuses reception', async () => {
    const report = await json<SettlementNetReport>(await call(coManager, 'GET', `${REPORTS}/settlement?fromMonth=2026-11&toMonth=2026-11`));
    expect(report.rows.map((r) => r.netMinor)).toEqual([20_000]);
    expect((await call(reception, 'GET', `${REPORTS}/settlement?fromMonth=2026-11&toMonth=2026-11`)).status).toBe(403);
    expect((await call(coManager, 'GET', `${REPORTS}/settlement?fromMonth=2026-11&toMonth=2026-11&branchId=${FR}`)).status).toBe(403);
  });
});

describe('downloads', () => {
  const download = (session: TestSession, body: Record<string, unknown>) => call(session, 'POST', `${REPORTS}/download`, body);

  it('writes the royalty statement and its documents as a workbook that opens', async () => {
    const response = await download(owner, { format: 'xlsx', kind: 'royalty', fromMonth: '2026-11', toMonth: '2026-12' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="shark-royalty-2026-11-to-2026-12.xlsx"');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const parts = unzip(new Uint8Array(await response.arrayBuffer()));
    expect(parts.get('xl/workbook.xml')).toContain('<sheet name="Royalty"');
    expect(parts.get('xl/workbook.xml')).toContain('<sheet name="Royalty documents"');
    const sheet = parts.get('xl/worksheets/sheet1.xml')!;
    // Royalty for November, 8,100 paise, as 81.00 in a money cell.
    expect(sheet).toMatch(/<c r="J2" s="2"><v>81\.00<\/v><\/c>/);
    // No rule had a flat fee: the cell is empty, not 0.00.
    expect(sheet).not.toContain('r="H2"');
    expect(sheet).not.toContain('<f>');
    expect(auditActions(SHARK, 'royalty').at(-1)).toBe('report.export');
  });

  it('writes a franchisee name that looks like a formula as text, never a formula', async () => {
    const hostile = '=HYPERLINK("http://evil.invalid","pay")';
    expect((await call(owner, 'PUT', `${API}/branches/${FR}`, { ownershipType: 'franchise', franchisee: franchisee({ legalName: hostile }) })).status).toBe(200);
    const xlsx = unzip(new Uint8Array(await (await download(owner, { format: 'xlsx', kind: 'royalty', fromMonth: '2026-11', toMonth: '2026-11' })).arrayBuffer()));
    const sheet = xlsx.get('xl/worksheets/sheet1.xml')!;
    expect(sheet).toContain('<c r="C2" s="5" t="inlineStr"><is><t xml:space="preserve">=HYPERLINK(&quot;http://evil.invalid&quot;,&quot;pay&quot;)</t></is></c>');
    expect(sheet).not.toMatch(/<f[ >]/);
    const csv = await (await download(owner, { format: 'csv', kind: 'royalty', fromMonth: '2026-11', toMonth: '2026-11' })).text();
    expect(csv).toContain(`"'=HYPERLINK(""http://evil.invalid"",""pay"")"`);
    await call(owner, 'PUT', `${API}/branches/${FR}`, { ownershipType: 'franchise', franchisee: franchisee() });
  });

  it('writes the netted settlement as CSV and XLSX', async () => {
    const csv = await (await download(owner, { format: 'csv', kind: 'settlement', fromMonth: '2026-11', toMonth: '2026-11' })).text();
    const [header, ...rows] = csv.trim().split('\n');
    expect(header).toBe('month,branch_a,branch_a_ownership,branch_b,branch_b_ownership,a_owes_b_minor,a_visits_at_b,b_owes_a_minor,b_visits_at_a,net_payer,net_payee,net_minor,involves_franchise');
    expect(rows.find((r) => r.includes('S10 Franchise probe'))).toContain(',company-owned,');
    expect(rows.find((r) => r.includes('S10 Franchise probe'))).toMatch(/,10000,1,30000,3,S10 Franchise probe \w+,S10 Company probe \w+,20000,yes$/);
    expect((await download(owner, { format: 'xlsx', kind: 'settlement', fromMonth: '2026-11', toMonth: '2026-11' })).status).toBe(200);
  });

  it('writes the five older reports as XLSX, and their CSV exactly as the CSV export does', async () => {
    for (const kind of ['revenue', 'membership', 'attendance', 'trainer', 'retention']) {
      const range = { from: '2026-11-01', to: '2026-11-30' };
      const xlsx = await download(owner, { format: 'xlsx', kind, ...range });
      expect(xlsx.status).toBe(200);
      expect(unzip(new Uint8Array(await xlsx.arrayBuffer())).has('xl/worksheets/sheet1.xml')).toBe(true);
      const legacy = await json<{ csv: string }>(await call(owner, 'POST', `${REPORTS}/export`, { kind, ...range }));
      const fresh = await (await download(owner, { format: 'csv', kind, ...range })).text();
      expect(fresh).toBe(legacy.csv);
    }
  });

  it('needs the export permission and a fresh sign-in, like the CSV export', async () => {
    freshen(ownerUserId, 6 * 60_000);
    expect((await download(owner, { format: 'xlsx', kind: 'revenue', from: '2026-11-01', to: '2026-11-30' })).status).toBe(401);
    expect((await download(reception, { format: 'xlsx', kind: 'revenue', from: '2026-11-01', to: '2026-11-30' })).status).toBe(403);
    expect((await download(regional, { format: 'xlsx', kind: 'royalty', fromMonth: '2026-11', toMonth: '2026-11' })).status).toBe(403);
  });

  it('refuses a mixed-up request rather than guessing', async () => {
    for (const body of [
      { format: 'xlsx', kind: 'royalty', from: '2026-11-01', to: '2026-11-30' },
      { format: 'xlsx', kind: 'revenue', fromMonth: '2026-11', toMonth: '2026-11' },
      { format: 'pdf', kind: 'revenue', from: '2026-11-01', to: '2026-11-30' },
      { format: 'csv', kind: 'royalty', fromMonth: '2026-11', toMonth: '2026-11', tenantId: 'ten_reef' },
    ]) {
      expect((await download(owner, body)).status).toBe(422);
    }
  });

  it('refuses an export over the row cap instead of cutting it short', async () => {
    setExportMaxRowsForTest(1);
    try {
      const response = await download(owner, { format: 'csv', kind: 'royalty', fromMonth: '2026-11', toMonth: '2026-12' });
      expect(response.status).toBe(422);
      expect((await json<{ error: { message: string } }>(response)).error.message).toMatch(/the most is 1/);
      expect((await download(owner, { format: 'xlsx', kind: 'royalty', fromMonth: '2026-11', toMonth: '2026-11' })).status).toBe(422);
    } finally {
      setExportMaxRowsForTest(null);
    }
  });
});

describe('licensing', () => {
  it('refuses ownership, rules, statements and downloads when the gym is not licensed for reports', async () => {
    setReportsLicence(false);
    try {
      for (const [method, path, body] of [
        ['GET', `${API}/branches`, undefined],
        ['GET', `${REPORTS}/royalty?fromMonth=2026-11&toMonth=2026-11`, undefined],
        ['GET', `${REPORTS}/settlement?fromMonth=2026-11&toMonth=2026-11`, undefined],
        ['POST', `${REPORTS}/download`, { format: 'csv', kind: 'revenue', from: '2026-11-01', to: '2026-11-30' }],
      ] as const) {
        const response = await call(owner, method, path, body);
        expect(response.status).toBe(403);
        expect((await json<{ error: { code: string } }>(response)).error.code).toBe('MODULE_NOT_LICENSED');
      }
    } finally {
      setReportsLicence(true);
    }
  });
});
