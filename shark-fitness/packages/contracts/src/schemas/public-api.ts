import { z } from 'zod';
import { AccessDecision, CheckInMethod, InvoiceState, LeadStage, MemberLifecycle, MembershipState, PaymentState, SessionState } from '../enums.js';
import { PageQuery, pageOf } from '../envelope.js';
import { ApiKeyScope } from './api-keys.js';
import { Id, IsoDate, IsoDateTime } from './identity.js';

/* ============================================================================
   Public REST API v1 (S09): the resources a gym's own systems read with an API
   key, mounted at `/v1/api`. docs/api/openapi.yaml is generated from these
   schemas, and the contract tests parse every real answer with them.

   Every response object is `.strict()`: a field the server sends that is not
   documented here fails the contract tests. That is the guard against a
   handler quietly widening what leaves the building.

   **Minimal data.** Ids, states, dates and amounts. Never date of birth,
   gender, address, emergency contact, health, notes, tags, photos or staff
   names. Email and phone only with the `contacts:read` scope (`contact`).
   ========================================================================= */

/** Email and phone, present only when the key holds `contacts:read`. */
export const ApiContact = z.object({ email: z.string().nullable(), phone: z.string().nullable() }).strict();
export type ApiContact = z.infer<typeof ApiContact>;

export const ApiMember = z
  .object({
    id: Id,
    memberNo: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    homeBranchId: Id,
    lifecycle: MemberLifecycle,
    joinedOn: IsoDate,
    lastVisitAt: IsoDateTime.nullable(),
    updatedAt: IsoDateTime,
    contact: ApiContact.optional(),
  })
  .strict();
export type ApiMember = z.infer<typeof ApiMember>;

export const ApiMembership = z
  .object({
    id: Id,
    memberId: Id,
    productId: Id,
    planName: z.string(),
    state: MembershipState,
    startedOn: IsoDate,
    endsOn: IsoDate.nullable(),
    autoRenew: z.boolean(),
    priceMinor: z.number().int(),
    currency: z.string(),
    updatedAt: IsoDateTime,
  })
  .strict();
export type ApiMembership = z.infer<typeof ApiMembership>;

export const ApiCheckIn = z
  .object({
    id: Id,
    /** Null for a guest visit. */
    memberId: Id.nullable(),
    branchId: Id,
    method: CheckInMethod,
    decision: AccessDecision,
    enteredAt: IsoDateTime,
    exitedAt: IsoDateTime.nullable(),
  })
  .strict();
export type ApiCheckIn = z.infer<typeof ApiCheckIn>;

export const ApiClassSession = z
  .object({
    id: Id,
    branchId: Id,
    classTypeId: Id,
    className: z.string(),
    category: z.string(),
    roomId: Id.nullable(),
    trainerId: Id.nullable(),
    startsAt: IsoDateTime,
    endsAt: IsoDateTime,
    capacity: z.number().int(),
    booked: z.number().int(),
    state: SessionState,
  })
  .strict();
export type ApiClassSession = z.infer<typeof ApiClassSession>;

export const ApiInvoice = z
  .object({
    id: Id,
    number: z.string(),
    memberId: Id,
    branchId: Id,
    state: InvoiceState,
    issuedOn: IsoDate,
    dueOn: IsoDate,
    currency: z.string(),
    subtotalMinor: z.number().int(),
    discountMinor: z.number().int(),
    taxMinor: z.number().int(),
    totalMinor: z.number().int(),
    paidMinor: z.number().int(),
    refundedMinor: z.number().int(),
    voided: z.boolean(),
    createdAt: IsoDateTime,
    updatedAt: IsoDateTime,
  })
  .strict();
export type ApiInvoice = z.infer<typeof ApiInvoice>;

export const ApiPayment = z
  .object({
    id: Id,
    invoiceId: Id.nullable(),
    memberId: Id,
    branchId: Id.nullable(),
    method: z.string(),
    state: PaymentState,
    amountMinor: z.number().int(),
    currency: z.string(),
    provider: z.string().nullable(),
    providerRef: z.string().nullable(),
    createdAt: IsoDateTime,
    settledAt: IsoDateTime.nullable(),
  })
  .strict();
export type ApiPayment = z.infer<typeof ApiPayment>;

export const ApiLead = z
  .object({
    id: Id,
    branchId: Id,
    name: z.string(),
    stage: LeadStage,
    source: z.string(),
    campaign: z.string().nullable(),
    convertedMemberId: Id.nullable(),
    createdAt: IsoDateTime,
    updatedAt: IsoDateTime,
    contact: ApiContact.optional(),
  })
  .strict();
export type ApiLead = z.infer<typeof ApiLead>;

/** What the key itself is: `GET /v1/api/key`. */
export const ApiKeyInfo = z
  .object({
    id: Id,
    name: z.string(),
    prefix: z.string(),
    scopes: z.array(ApiKeyScope),
    branchId: Id.nullable(),
    expiresAt: IsoDateTime.nullable(),
    tenant: z.object({ slug: z.string() }).strict(),
  })
  .strict();
export type ApiKeyInfo = z.infer<typeof ApiKeyInfo>;

/* — Queries ———————————————————————————————————————————————————————— */

/**
 * Every list takes `cursor` and `limit` (1–100, default 25) and answers
 * `{ items, nextCursor }`. The cursor is opaque: pass back `nextCursor` as
 * it came. Order is oldest first (by creation, or by start for classes and
 * check-ins), so a sync that walks to the end and keeps the last cursor
 * picks up only what was added after it.
 */
const Page = PageQuery.extend({ cursor: z.string().max(200).optional() });

export const ApiMembersQuery = Page.extend({ branchId: Id.optional(), lifecycle: MemberLifecycle.optional() }).strict();
export const ApiMembershipsQuery = Page.extend({ memberId: Id.optional(), state: MembershipState.optional() }).strict();
export const ApiCheckInsQuery = Page.extend({
  branchId: Id.optional(),
  memberId: Id.optional(),
  from: IsoDateTime.optional(),
  to: IsoDateTime.optional(),
}).strict();
/** Classes from `from` (default now) to `to` (default 14 days after `from`; at most 92 days). */
export const ApiClassesQuery = Page.extend({ branchId: Id.optional(), from: IsoDateTime.optional(), to: IsoDateTime.optional() }).strict();
export const ApiInvoicesQuery = Page.extend({ memberId: Id.optional(), state: InvoiceState.optional() }).strict();
export const ApiPaymentsQuery = Page.extend({ memberId: Id.optional(), invoiceId: Id.optional() }).strict();
export const ApiLeadsQuery = Page.extend({ branchId: Id.optional(), stage: LeadStage.optional() }).strict();

/* — Writes ————————————————————————————————————————————————————————— */

/**
 * A lead from another system (a landing page, a marketplace). It enters the
 * pipeline as source `api`, stage `new`, with no owner. No marketing consent
 * is recorded: the gym collects that itself before any campaign reaches the
 * person. Needs an `Idempotency-Key` header.
 */
export const ApiLeadCreate = z
  .object({
    branchId: Id,
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().min(6).max(20).optional(),
    email: z.string().trim().email().max(200).optional(),
    campaign: z.string().trim().max(80).optional(),
  })
  .strict()
  .refine((body) => Boolean(body.phone || body.email), { message: 'Send a phone number or an email.', path: ['phone'] });
export type ApiLeadCreate = z.infer<typeof ApiLeadCreate>;

export const ApiLeadCreated = z
  .object({ lead: ApiLead, duplicateOfId: Id.nullable() })
  .strict();
export type ApiLeadCreated = z.infer<typeof ApiLeadCreated>;

/* — Pages ————————————————————————————————————————————————————————— */

export const ApiMemberPage = pageOf(ApiMember).strict();
export const ApiMembershipPage = pageOf(ApiMembership).strict();
export const ApiCheckInPage = pageOf(ApiCheckIn).strict();
export const ApiClassSessionPage = pageOf(ApiClassSession).strict();
export const ApiInvoicePage = pageOf(ApiInvoice).strict();
export const ApiPaymentPage = pageOf(ApiPayment).strict();
export const ApiLeadPage = pageOf(ApiLead).strict();
