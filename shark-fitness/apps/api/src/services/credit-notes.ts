import { and, desc, eq, like, sql } from 'drizzle-orm';
import type { CreditNoteRecord } from '@shark/contracts';
import { creditNoteAmounts, creditNoteNumber, financialYear, splitGst } from '@shark/domain';
import { db, schema } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchTimeZone } from '../lib/branch-time.js';
import type { RequestContext } from '../lib/context.js';
import { conflict, invalid } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { isoDate, now } from '../lib/time.js';
import { FITNESS_SERVICE_CODE, taxDocumentFor } from './tax-invoice.js';

type InvoiceRow = typeof schema.invoices.$inferSelect;
type CreditNoteRow = typeof schema.creditNotes.$inferSelect;

/**
 * Credit notes (S04): a downgrade reduces the taxable value of a supply that
 * was already invoiced, so it is documented the way GST documents it, as a
 * credit note against the original invoice at the original rate.
 *
 * One series per gym and financial year, separate from invoices. A note is
 * frozen when issued: its supplier details, the tax split and the reference to
 * the original invoice are written once, and database triggers (migration 0028)
 * refuse any later update or delete. A mistake is corrected by another
 * document, never by editing this one.
 *
 * A note records a credit owed to the member. It does not pay anything out:
 * there are no automatic cash refunds, and applying the credit to a later
 * invoice is an owner decision this phase leaves to staff.
 */

function nextCreditNoteNumber(tenantId: string, issuedOn: string): string {
  const fy = financialYear(issuedOn);
  const series = `CN/${fy}/`;
  const row = db
    .select({ max: sql<number>`max(cast(substr(${schema.creditNotes.number}, ${series.length + 1}) as integer))` })
    .from(schema.creditNotes)
    .where(and(eq(schema.creditNotes.tenantId, tenantId), like(schema.creditNotes.number, `${series}%`)))
    .get();
  const next = (row?.max ?? 0) + 1;
  if (next > 99_999) throw conflict(`The credit note series ${series} is full.`);
  return creditNoteNumber(fy, next);
}

/** Taxable value an invoice can still be credited: its own, less earlier notes against it. */
export function creditableTaxableMinor(tenantId: string, invoice: InvoiceRow): number {
  const credited = db
    .select({ total: sql<number>`coalesce(sum(${schema.creditNotes.taxableMinor}), 0)` })
    .from(schema.creditNotes)
    .where(and(eq(schema.creditNotes.tenantId, tenantId), eq(schema.creditNotes.invoiceId, invoice.id)))
    .get();
  return Math.max(0, invoice.subtotalMinor - invoice.discountMinor - Number(credited?.total ?? 0));
}

/** The rate the original supply was taxed at: its first line's. */
export function invoiceTaxRateBp(tenantId: string, invoiceId: string): number {
  const line = db
    .select({ taxRateBp: schema.invoiceLines.taxRateBp })
    .from(schema.invoiceLines)
    .where(and(eq(schema.invoiceLines.tenantId, tenantId), eq(schema.invoiceLines.invoiceId, invoiceId)))
    .get();
  return line?.taxRateBp ?? 0;
}

/**
 * Issues a credit note against `invoice`. Call inside the caller's
 * transaction, so the note cannot exist without the change that raised it.
 */
export function issueCreditNote(input: {
  ctx: RequestContext;
  invoice: InvoiceRow;
  membershipId: string | null;
  taxableMinor: number;
  reason: string;
}): CreditNoteRow {
  const { ctx, invoice } = input;
  if (!Number.isInteger(input.taxableMinor) || input.taxableMinor <= 0) throw invalid('A credit note needs a positive amount.');
  if (invoice.voided) throw conflict('A voided invoice cannot be credited.');
  if (input.taxableMinor > creditableTaxableMinor(ctx.tenantId, invoice)) {
    throw conflict('That is more than is left to credit on the original invoice.');
  }

  const rateBp = invoiceTaxRateBp(ctx.tenantId, invoice.id);
  const amounts = creditNoteAmounts(input.taxableMinor, rateBp);
  const issuedOn = isoDate(now(), branchTimeZone(ctx.tenantId, invoice.branchId));

  // The supplier the original was issued under, as frozen with it. An invoice
  // from before tax documents existed is credited as a plain credit note.
  const original = db
    .select()
    .from(schema.invoiceTaxDocuments)
    .where(and(eq(schema.invoiceTaxDocuments.tenantId, ctx.tenantId), eq(schema.invoiceTaxDocuments.invoiceId, invoice.id)))
    .get();
  const snapshot = original
    ? (original.document as Record<string, unknown>)
    : (() => {
        const tenant = db.select().from(schema.tenants).where(eq(schema.tenants.id, ctx.tenantId)).get()!;
        const branch = db.select().from(schema.branches)
          .where(and(eq(schema.branches.tenantId, ctx.tenantId), eq(schema.branches.id, invoice.branchId))).get()!;
        const today = taxDocumentFor({ tenant, branch, currency: invoice.currency, lines: [], lineCode: FITNESS_SERVICE_CODE });
        return { ...today, kind: 'invoice', supplier: { ...today.supplier, gstin: null, stateCode: null, stateName: null }, placeOfSupply: null };
      })();
  const gst = original?.kind === 'gst_tax_invoice';
  const interState = Boolean((snapshot as { interState?: boolean }).interState);
  const split = splitGst(amounts.taxMinor, rateBp, interState);

  const row: CreditNoteRow = {
    id: id('crn'),
    tenantId: ctx.tenantId,
    branchId: invoice.branchId,
    memberId: invoice.memberId,
    invoiceId: invoice.id,
    membershipId: input.membershipId,
    number: nextCreditNoteNumber(ctx.tenantId, issuedOn),
    kind: gst ? 'gst_credit_note' : 'credit_note',
    issuedOn,
    currency: invoice.currency,
    taxableMinor: amounts.taxableMinor,
    taxRateBp: rateBp,
    taxMinor: amounts.taxMinor,
    totalMinor: amounts.totalMinor,
    reason: input.reason,
    document: {
      supplier: (snapshot as { supplier?: unknown }).supplier ?? null,
      taxLabel: (snapshot as { taxLabel?: unknown }).taxLabel ?? 'Tax',
      placeOfSupply: (snapshot as { placeOfSupply?: unknown }).placeOfSupply ?? null,
      interState,
      sacCode: FITNESS_SERVICE_CODE,
      originalInvoice: { id: invoice.id, number: invoice.number, issuedOn: invoice.issuedOn },
      split,
    },
    issuedById: ctx.userId === 'system' ? null : ctx.userId,
    createdAt: now(),
  };
  db.insert(schema.creditNotes).values(row).run();
  audit(ctx, {
    action: 'credit_note.issued',
    entityType: 'invoice',
    entityId: invoice.id,
    entityLabel: row.number,
    reason: input.reason,
    branchId: invoice.branchId,
    after: { number: row.number, kind: row.kind, taxableMinor: row.taxableMinor, taxMinor: row.taxMinor, totalMinor: row.totalMinor },
  });
  return row;
}

export function creditNoteRecord(row: CreditNoteRow): CreditNoteRecord {
  const document = row.document as { split?: ReturnType<typeof splitGst>; originalInvoice?: { number?: string } };
  return {
    id: row.id,
    number: row.number,
    kind: row.kind as CreditNoteRecord['kind'],
    issuedOn: row.issuedOn,
    invoiceId: row.invoiceId,
    invoiceNumber: document.originalInvoice?.number ?? '',
    currency: row.currency,
    taxableMinor: row.taxableMinor,
    taxRateBp: row.taxRateBp,
    cgstMinor: document.split?.cgstMinor ?? 0,
    sgstMinor: document.split?.sgstMinor ?? 0,
    igstMinor: document.split?.igstMinor ?? 0,
    taxMinor: row.taxMinor,
    totalMinor: row.totalMinor,
    reason: row.reason,
  };
}

export function listCreditNotes(tenantId: string, memberId: string): CreditNoteRecord[] {
  return db
    .select()
    .from(schema.creditNotes)
    .where(and(eq(schema.creditNotes.tenantId, tenantId), eq(schema.creditNotes.memberId, memberId)))
    .orderBy(desc(schema.creditNotes.createdAt), desc(schema.creditNotes.id))
    .all()
    .map(creditNoteRecord);
}
