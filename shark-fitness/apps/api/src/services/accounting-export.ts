import { and, asc, eq, gte, inArray, isNotNull, lte, ne } from 'drizzle-orm';
import { formatNumber, minorToDecimal, splitGst, tallyDate, toCsv } from '@shark/domain';
import {
  ACCOUNTING_LEDGERS,
  AccountingExportInput,
  AccountingSettingsInput,
  type AccountingExportResult,
  type AccountingLedger,
  type AccountingSettingsView,
  type AccountingTotals,
} from '@shark/contracts/data-exchange';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchScope, requirePermission, type RequestContext } from '../lib/context.js';
import { invalid } from '../lib/errors.js';
import { branchTimeZone } from '../lib/branch-time.js';
import { daysBetween, isoDate, localDayRange } from '../lib/time.js';
import { taxInvoiceRecord } from './tax-invoice.js';

/* ============================================================================
   Accounting export (S09): a GST sales register for a date range and branch:
   tax invoices, credit notes, payments received and refunds paid.

   - Every invoice's taxable value and CGST/SGST/IGST are those of its tax
     invoice (services/tax-invoice.ts `taxInvoiceRecord`), and a credit note
     is split the way its invoice was (intra- or inter-state), so the
     register adds up to the documents members were given. Voided invoices
     are left out and counted.
   - Two layouts. `tally`: one row per ledger entry of a voucher (Sales,
     Credit Note, Receipt, Payment), dates DD-MM-YYYY, amounts as plain
     decimals, ready to map in a Tally import. `generic`: one row per
     document, for any other accounts package or a spreadsheet.
   - Ledger names are the gym's own and start empty. The export never makes
     one up: a cell whose ledger is not set is left blank and the answer
     lists which ledgers were missing.
   - Payments are counted on the day they settled; credit applied from a
     credit note is not a receipt (the credit note already is the entry).
   ========================================================================= */

const MAX_DAYS = 366;
const MAX_DOCUMENTS = 20_000;

type Ledgers = Record<AccountingLedger, string | null>;

function emptyLedgers(): Ledgers {
  return Object.fromEntries(ACCOUNTING_LEDGERS.map((ledger) => [ledger, null])) as Ledgers;
}

function storedLedgers(tenantId: string): Ledgers {
  const tenant = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get();
  const accounting = (tenant?.policy as Record<string, unknown> | undefined)?.accounting as { ledgers?: Record<string, unknown> } | undefined;
  const ledgers = emptyLedgers();
  for (const ledger of ACCOUNTING_LEDGERS) {
    const value = accounting?.ledgers?.[ledger];
    ledgers[ledger] = typeof value === 'string' && value.trim() ? value.trim() : null;
  }
  return ledgers;
}

export function accountingSettings(ctx: RequestContext): AccountingSettingsView {
  requirePermission(ctx, 'accounting.export');
  return { ledgers: storedLedgers(ctx.tenantId) };
}

/** Saves the gym's ledger names. Owner only: they are the gym's chart of accounts. */
export function saveAccountingSettings(ctx: RequestContext, raw: unknown): AccountingSettingsView {
  requirePermission(ctx, 'settings.manage');
  const input = AccountingSettingsInput.parse(raw);
  const before = storedLedgers(ctx.tenantId);
  transact(() => {
    const tenant = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, ctx.tenantId)).get();
    const policy = { ...((tenant?.policy as Record<string, unknown>) ?? {}), accounting: { ledgers: input.ledgers } };
    db.update(schema.tenants).set({ policy }).where(eq(schema.tenants.id, ctx.tenantId)).run();
    audit(ctx, { action: 'accounting.ledgers_updated', entityType: 'tenant', entityId: ctx.tenantId, entityLabel: 'Accounting ledgers', before, after: input.ledgers });
  });
  return { ledgers: storedLedgers(ctx.tenantId) };
}

/* ——— The register ————————————————————————————————————————————— */

interface Party {
  memberNo: string;
  name: string;
}

interface InvoiceEntry {
  kind: 'invoice';
  day: string;
  number: string;
  branchId: string;
  party: Party;
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  totalMinor: number;
}

interface CreditNoteEntry extends Omit<InvoiceEntry, 'kind'> {
  kind: 'credit_note';
  invoiceNumber: string;
}

interface MoneyEntry {
  kind: 'payment' | 'refund';
  day: string;
  number: string;
  branchId: string | null;
  party: Party;
  amountMinor: number;
  ledger: AccountingLedger;
  method: string;
  invoiceNumber: string | null;
}

type Entry = InvoiceEntry | CreditNoteEntry | MoneyEntry;

/** Which ledger a payment lands in. Online gateway payments go to `online` whatever the instrument. */
export function ledgerForPayment(method: string, provider: string | null): AccountingLedger {
  if (provider) return 'online';
  switch (method) {
    case 'cash':
      return 'cash';
    case 'card':
      return 'card';
    case 'upi':
      return 'upi';
    case 'bank_transfer':
      return 'bank';
    default:
      return 'other';
  }
}

const RECEIVED_STATES = ['succeeded', 'partially_refunded', 'refunded', 'chargeback_open', 'chargeback_won', 'chargeback_lost'];

function register(ctx: RequestContext, from: string, to: string, branches: string[]): { entries: Entry[]; voided: number } {
  const tz = branchTimeZone(ctx.tenantId, branches.length === 1 ? branches[0]! : null);
  const range = localDayRange(from, to, tz);
  const parties = new Map<string, Party>();
  const partyOf = (memberId: string): Party => {
    let party = parties.get(memberId);
    if (!party) {
      const member = db.select({ memberNo: schema.members.memberNo, firstName: schema.members.firstName, lastName: schema.members.lastName }).from(schema.members).where(and(eq(schema.members.tenantId, ctx.tenantId), eq(schema.members.id, memberId))).get();
      party = { memberNo: member?.memberNo ?? '', name: member ? `${member.firstName} ${member.lastName}`.trim() : '' };
      parties.set(memberId, party);
    }
    return party;
  };

  const invoices = db
    .select()
    .from(schema.invoices)
    .where(and(eq(schema.invoices.tenantId, ctx.tenantId), inArray(schema.invoices.branchId, branches), gte(schema.invoices.issuedOn, from), lte(schema.invoices.issuedOn, to), ne(schema.invoices.state, 'draft')))
    .orderBy(asc(schema.invoices.issuedOn), asc(schema.invoices.number))
    .all();
  const creditNotes = db
    .select()
    .from(schema.creditNotes)
    .where(and(eq(schema.creditNotes.tenantId, ctx.tenantId), inArray(schema.creditNotes.branchId, branches), gte(schema.creditNotes.issuedOn, from), lte(schema.creditNotes.issuedOn, to)))
    .orderBy(asc(schema.creditNotes.issuedOn), asc(schema.creditNotes.number))
    .all();
  const payments = db
    .select({ payment: schema.payments, invoiceNumber: schema.invoices.number, invoiceBranchId: schema.invoices.branchId })
    .from(schema.payments)
    .leftJoin(schema.invoices, eq(schema.invoices.id, schema.payments.invoiceId))
    .where(and(eq(schema.payments.tenantId, ctx.tenantId), isNotNull(schema.payments.settledAt), gte(schema.payments.settledAt, range.from), lte(schema.payments.settledAt, range.to), inArray(schema.payments.state, RECEIVED_STATES), ne(schema.payments.method, 'credit_note')))
    .orderBy(asc(schema.payments.settledAt))
    .all()
    .filter(({ payment, invoiceBranchId }) => branches.includes(payment.branchId ?? invoiceBranchId ?? ''));
  const refunds = db
    .select({ refund: schema.refunds, payment: schema.payments, invoiceNumber: schema.invoices.number, invoiceBranchId: schema.invoices.branchId })
    .from(schema.refunds)
    .innerJoin(schema.payments, eq(schema.payments.id, schema.refunds.paymentId))
    .leftJoin(schema.invoices, eq(schema.invoices.id, schema.payments.invoiceId))
    .where(and(eq(schema.refunds.tenantId, ctx.tenantId), eq(schema.refunds.state, 'succeeded'), gte(schema.refunds.createdAt, range.from), lte(schema.refunds.createdAt, range.to)))
    .orderBy(asc(schema.refunds.createdAt))
    .all()
    .filter(({ payment, invoiceBranchId }) => branches.includes(payment.branchId ?? invoiceBranchId ?? ''));

  const documents = invoices.length + creditNotes.length + payments.length + refunds.length;
  if (documents > MAX_DOCUMENTS) throw invalid(`This export would hold ${formatNumber(documents)} documents; one file holds at most ${formatNumber(MAX_DOCUMENTS)}. Export a shorter range or one branch.`);

  const entries: Entry[] = [];
  let voided = 0;
  const interState = new Map<string, boolean>();
  const invoiceNumbers = new Map<string, string>();
  for (const invoice of invoices) {
    if (invoice.voided || invoice.state === 'void') {
      voided += 1;
      continue;
    }
    const record = taxInvoiceRecord(ctx.tenantId, invoice.id);
    interState.set(invoice.id, record.document.interState);
    entries.push({
      kind: 'invoice',
      day: invoice.issuedOn,
      number: invoice.number,
      branchId: invoice.branchId,
      party: partyOf(invoice.memberId),
      taxableMinor: record.totals.taxableMinor,
      cgstMinor: record.totals.cgstMinor,
      sgstMinor: record.totals.sgstMinor,
      igstMinor: record.totals.igstMinor,
      totalMinor: record.totals.totalMinor,
    });
  }
  for (const note of creditNotes) {
    let inter = interState.get(note.invoiceId);
    if (inter === undefined) {
      const record = taxInvoiceRecord(ctx.tenantId, note.invoiceId);
      inter = record.document.interState;
      interState.set(note.invoiceId, inter);
      invoiceNumbers.set(note.invoiceId, record.invoice.number);
    }
    const split = splitGst(note.taxMinor, note.taxRateBp, inter);
    entries.push({
      kind: 'credit_note',
      day: note.issuedOn,
      number: note.number,
      branchId: note.branchId,
      party: partyOf(note.memberId),
      taxableMinor: note.taxableMinor,
      cgstMinor: split.cgstMinor,
      sgstMinor: split.sgstMinor,
      igstMinor: split.igstMinor,
      totalMinor: note.totalMinor,
      invoiceNumber: invoiceNumbers.get(note.invoiceId) ?? invoices.find((invoice) => invoice.id === note.invoiceId)?.number ?? '',
    });
  }
  for (const { payment, invoiceNumber, invoiceBranchId } of payments) {
    const branchId = payment.branchId ?? invoiceBranchId;
    entries.push({
      kind: 'payment',
      day: isoDate(payment.settledAt!, branchTimeZone(ctx.tenantId, branchId)),
      number: payment.id,
      branchId,
      party: partyOf(payment.memberId),
      amountMinor: payment.amountMinor,
      ledger: ledgerForPayment(payment.method, payment.provider),
      method: payment.method,
      invoiceNumber,
    });
  }
  for (const { refund, payment, invoiceNumber, invoiceBranchId } of refunds) {
    const branchId = payment.branchId ?? invoiceBranchId;
    entries.push({
      kind: 'refund',
      day: isoDate(refund.createdAt, branchTimeZone(ctx.tenantId, branchId)),
      number: refund.id,
      branchId,
      party: partyOf(payment.memberId),
      amountMinor: refund.amountMinor,
      ledger: ledgerForPayment(payment.method, payment.provider),
      method: payment.method,
      invoiceNumber,
    });
  }
  const order = { invoice: 0, credit_note: 1, payment: 2, refund: 3 } as const;
  entries.sort((a, b) => a.day.localeCompare(b.day) || order[a.kind] - order[b.kind] || a.number.localeCompare(b.number));
  return { entries, voided };
}

export function totalsOf(entries: Entry[], voided: number): AccountingTotals {
  const totals: AccountingTotals = {
    invoices: 0,
    creditNotes: 0,
    payments: 0,
    refunds: 0,
    voidedExcluded: voided,
    taxableMinor: 0,
    cgstMinor: 0,
    sgstMinor: 0,
    igstMinor: 0,
    invoiceTotalMinor: 0,
    creditNoteTotalMinor: 0,
    paymentsMinor: 0,
    refundsMinor: 0,
  };
  for (const entry of entries) {
    if (entry.kind === 'invoice' || entry.kind === 'credit_note') {
      const sign = entry.kind === 'invoice' ? 1 : -1;
      totals.taxableMinor += sign * entry.taxableMinor;
      totals.cgstMinor += sign * entry.cgstMinor;
      totals.sgstMinor += sign * entry.sgstMinor;
      totals.igstMinor += sign * entry.igstMinor;
      if (entry.kind === 'invoice') {
        totals.invoices += 1;
        totals.invoiceTotalMinor += entry.totalMinor;
      } else {
        totals.creditNotes += 1;
        totals.creditNoteTotalMinor += entry.totalMinor;
      }
    } else if (entry.kind === 'payment') {
      totals.payments += 1;
      totals.paymentsMinor += entry.amountMinor;
    } else {
      totals.refunds += 1;
      totals.refundsMinor += entry.amountMinor;
    }
  }
  return totals;
}

const TALLY_HEADERS = ['Date', 'Voucher Type', 'Voucher No', 'Ledger', 'Debit', 'Credit', 'Narration'];
const GENERIC_HEADERS = ['Date', 'Document', 'Number', 'Branch', 'Member no', 'Party', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total', 'Method', 'Ledger', 'Against invoice'];

export function exportAccounting(ctx: RequestContext, raw: unknown): AccountingExportResult {
  requirePermission(ctx, 'accounting.export');
  const input = AccountingExportInput.parse(raw);
  if (input.to < input.from) throw invalid('The end date is before the start date.');
  if (daysBetween(input.from, input.to) + 1 > MAX_DAYS) throw invalid('Export at most 366 days at a time.');
  const branches = branchScope(ctx, input.branchId);
  const branchNames = new Map(db.select({ id: schema.branches.id, name: schema.branches.name }).from(schema.branches).where(eq(schema.branches.tenantId, ctx.tenantId)).all().map((branch) => [branch.id, branch.name]));
  const ledgers = storedLedgers(ctx.tenantId);
  const { entries, voided } = register(ctx, input.from, input.to, branches);
  const needed = new Set<AccountingLedger>();
  const ledger = (name: AccountingLedger): string | null => {
    needed.add(name);
    return ledgers[name];
  };
  const amount = (minor: number) => minorToDecimal(minor);

  let csv: string;
  if (input.layout === 'tally') {
    const rows: Array<Array<string | null>> = [];
    for (const entry of entries) {
      const date = tallyDate(entry.day);
      if (entry.kind === 'invoice' || entry.kind === 'credit_note') {
        const sale = entry.kind === 'invoice';
        const type = sale ? 'Sales' : 'Credit Note';
        const narration = sale ? `${entry.party.memberNo} ${entry.party.name}`.trim() : `${entry.party.memberNo} ${entry.party.name}, against ${entry.invoiceNumber}`.trim();
        // A sale debits the member and credits sales and tax; a credit note is the reverse.
        const dr = (minor: number) => (sale ? amount(minor) : null);
        const cr = (minor: number) => (sale ? null : amount(minor));
        rows.push([date, type, entry.number, ledger('debtors'), dr(entry.totalMinor), cr(entry.totalMinor), narration]);
        rows.push([date, type, entry.number, ledger('sales'), cr(entry.taxableMinor), dr(entry.taxableMinor), narration]);
        for (const [name, minor] of [['cgst', entry.cgstMinor], ['sgst', entry.sgstMinor], ['igst', entry.igstMinor]] as const) {
          if (minor === 0) continue;
          rows.push([date, type, entry.number, ledger(name), cr(minor), dr(minor), narration]);
        }
      } else {
        const receipt = entry.kind === 'payment';
        const type = receipt ? 'Receipt' : 'Payment';
        const narration = `${entry.party.memberNo} ${entry.party.name}${entry.invoiceNumber ? `, ${entry.invoiceNumber}` : ''}`.trim();
        // Money in: debit the cash or bank ledger, credit the member. A refund is the reverse.
        rows.push([date, type, entry.number, ledger(entry.ledger), receipt ? amount(entry.amountMinor) : null, receipt ? null : amount(entry.amountMinor), narration]);
        rows.push([date, type, entry.number, ledger('debtors'), receipt ? null : amount(entry.amountMinor), receipt ? amount(entry.amountMinor) : null, narration]);
      }
    }
    csv = toCsv(TALLY_HEADERS, rows, { bom: true, eol: '\r\n' });
  } else {
    const rows = entries.map((entry): Array<string | null> => {
      const branch = entry.branchId ? branchNames.get(entry.branchId) ?? '' : '';
      if (entry.kind === 'invoice' || entry.kind === 'credit_note') {
        return [entry.day, entry.kind === 'invoice' ? 'Tax invoice' : 'Credit note', entry.number, branch, entry.party.memberNo, entry.party.name, amount(entry.taxableMinor), amount(entry.cgstMinor), amount(entry.sgstMinor), amount(entry.igstMinor), amount(entry.totalMinor), null, ledger('sales'), entry.kind === 'credit_note' ? entry.invoiceNumber : null];
      }
      return [entry.day, entry.kind === 'payment' ? 'Payment received' : 'Refund paid', entry.number, branch, entry.party.memberNo, entry.party.name, null, null, null, null, amount(entry.amountMinor), entry.method, ledger(entry.ledger), entry.invoiceNumber];
    });
    csv = toCsv(GENERIC_HEADERS, rows, { bom: true, eol: '\r\n' });
  }

  const totals = totalsOf(entries, voided);
  const missingLedgers = ACCOUNTING_LEDGERS.filter((name) => needed.has(name) && !ledgers[name]);
  audit(ctx, {
    action: 'accounting.exported',
    entityType: 'accounting_export',
    entityId: `${input.from}..${input.to}`,
    entityLabel: `Sales register ${input.from} to ${input.to}`,
    branchId: input.branchId,
    after: { layout: input.layout, branches: branches.length, invoices: totals.invoices, creditNotes: totals.creditNotes, payments: totals.payments, refunds: totals.refunds, missingLedgers },
  });
  return { filename: `sales-register-${input.layout}-${input.from}-to-${input.to}.csv`, csv, layout: input.layout, totals, missingLedgers };
}
