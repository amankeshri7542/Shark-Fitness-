import { and, asc, eq, gt, gte, inArray, isNull, lt, or, type SQL } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import type {
  ApiCheckIn,
  ApiClassSession,
  ApiContact,
  ApiInvoice,
  ApiKeyInfo,
  ApiLead,
  ApiLeadCreate,
  ApiLeadCreated,
  ApiMember,
  ApiMembership,
  ApiPayment,
} from '@shark/contracts/public-api';
import type {
  ApiCheckInsQuery,
  ApiClassesQuery,
  ApiInvoicesQuery,
  ApiLeadsQuery,
  ApiMembersQuery,
  ApiMembershipsQuery,
  ApiPaymentsQuery,
} from '@shark/contracts/public-api';
import type { Page } from '@shark/contracts';
import type { z } from 'zod';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchScope, requireBranch, type RequestContext } from '../lib/context.js';
import { invalid, notFound } from '../lib/errors.js';
import { id, normalizeEmail, normalizePhone } from '../lib/ids.js';
import { DAY, now } from '../lib/time.js';
import type { ApiKeyPrincipal } from './api-keys.js';
import { emitIntegrationEvent } from './integration-events.js';
import { findDuplicateLead } from './leads.js';
import { memberScopeCondition } from './members.js';

/* ============================================================================
   The public REST API's reads and its one write (S09). Every read is scoped
   twice: to the key's gym (the request is bound to it) and to the key's
   branches (one branch, or every branch of the gym). A record outside either
   answers 404, the same as one that does not exist.

   Lists use cursor pagination (`PageQuery`, `pageOf`; K-08): ordered by a
   time column and the id, the cursor holds the last row's pair, so a row
   added while a client pages never shifts what it has not read yet.
   ========================================================================= */

type Query<T extends z.ZodTypeAny> = z.infer<T>;

const MAX_CLASS_WINDOW_MS = 92 * DAY;
const DEFAULT_CLASS_WINDOW_MS = 14 * DAY;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}
function isoOrNull(ms: number | null | undefined): string | null {
  return ms ? new Date(ms).toISOString() : null;
}

/* — Cursor ———————————————————————————————————————————————————————— */

interface Cursor {
  at: number;
  id: string;
}

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify([cursor.at, cursor.id]), 'utf8').toString('base64url');
}

function badCursor() {
  return invalid('That cursor is not one this API gave out. Start again without it.', [
    { path: 'cursor', code: 'invalid_cursor', message: 'Pass back `nextCursor` exactly as it came.' },
  ]);
}

export function decodeCursor(raw: string | undefined): Cursor | null {
  if (raw === undefined) return null;
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(raw)) throw badCursor();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw badCursor();
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) throw badCursor();
  const [at, rowId] = parsed as [unknown, unknown];
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || typeof rowId !== 'string' || rowId.length === 0 || rowId.length > 80) throw badCursor();
  return { at, id: rowId };
}

/** `(time, id) > cursor`, for an ascending walk. */
function after(timeColumn: SQLiteColumn, idColumn: SQLiteColumn, cursor: Cursor | null): SQL | undefined {
  if (!cursor) return undefined;
  return or(gt(timeColumn, cursor.at), and(eq(timeColumn, cursor.at), gt(idColumn, cursor.id)));
}

function page<Row, Item>(rows: Row[], limit: number, cursorOf: (row: Row) => Cursor, map: (row: Row) => Item): Page<Item> {
  const more = rows.length > limit;
  const kept = more ? rows.slice(0, limit) : rows;
  return { items: kept.map(map), nextCursor: more && kept.length > 0 ? encodeCursor(cursorOf(kept[kept.length - 1]!)) : null };
}

/* — Scope ————————————————————————————————————————————————————————— */

/** The branches a list covers: the key's, or one of them named in the query. */
function branchesFor(ctx: RequestContext, requested: string | undefined): string[] {
  return branchScope(ctx, requested ?? null);
}

function withContact(principal: ApiKeyPrincipal, contact: ApiContact): { contact?: ApiContact } {
  return principal.scopes.includes('contacts:read') ? { contact } : {};
}

/* — The key itself ———————————————————————————————————————————————— */

export function keyInfo(principal: ApiKeyPrincipal): ApiKeyInfo {
  return {
    id: principal.keyId,
    name: principal.name,
    prefix: principal.prefix,
    scopes: principal.scopes,
    branchId: principal.branchId,
    expiresAt: isoOrNull(principal.expiresAt),
    tenant: { slug: principal.tenantSlug },
  };
}

/* — Members ———————————————————————————————————————————————————————— */

type MemberRow = typeof schema.members.$inferSelect;

function toMember(principal: ApiKeyPrincipal, row: MemberRow): ApiMember {
  return {
    id: row.id,
    memberNo: row.memberNo,
    firstName: row.firstName,
    lastName: row.lastName,
    homeBranchId: row.homeBranchId,
    lifecycle: row.lifecycle as ApiMember['lifecycle'],
    joinedOn: row.joinedOn,
    lastVisitAt: isoOrNull(row.lastVisitAt),
    updatedAt: iso(row.updatedAt),
    ...withContact(principal, { email: row.email, phone: row.phone }),
  };
}

function memberCondition(ctx: RequestContext, branches: string[]): SQL {
  return and(eq(schema.members.tenantId, ctx.tenantId), isNull(schema.members.deletedAt), memberScopeCondition({ tenantId: ctx.tenantId, branchIds: branches }))!;
}

export function listMembers(principal: ApiKeyPrincipal, query: Query<typeof ApiMembersQuery>): Page<ApiMember> {
  const { ctx } = principal;
  const cursor = decodeCursor(query.cursor);
  const rows = db
    .select()
    .from(schema.members)
    .where(
      and(
        memberCondition(ctx, branchesFor(ctx, query.branchId)),
        query.lifecycle ? eq(schema.members.lifecycle, query.lifecycle) : undefined,
        after(schema.members.createdAt, schema.members.id, cursor),
      ),
    )
    .orderBy(asc(schema.members.createdAt), asc(schema.members.id))
    .limit(query.limit + 1)
    .all();
  return page(rows, query.limit, (row) => ({ at: row.createdAt, id: row.id }), (row) => toMember(principal, row));
}

export function getMember(principal: ApiKeyPrincipal, memberId: string): ApiMember {
  const { ctx } = principal;
  const row = db
    .select()
    .from(schema.members)
    .where(and(eq(schema.members.id, memberId), memberCondition(ctx, branchesFor(ctx, undefined))))
    .get();
  if (!row) throw notFound('That member');
  return toMember(principal, row);
}

/* — Memberships ——————————————————————————————————————————————————— */

type MembershipRow = typeof schema.memberships.$inferSelect;

function toMembership(row: MembershipRow): ApiMembership {
  return {
    id: row.id,
    memberId: row.memberId,
    productId: row.productId,
    planName: row.productName,
    state: row.state as ApiMembership['state'],
    startedOn: row.startedOn,
    endsOn: row.endsOn,
    autoRenew: row.autoRenew,
    priceMinor: row.priceMinor,
    currency: row.currency,
    updatedAt: iso(row.updatedAt),
  };
}

export function listMemberships(principal: ApiKeyPrincipal, query: Query<typeof ApiMembershipsQuery>): Page<ApiMembership> {
  const { ctx } = principal;
  const cursor = decodeCursor(query.cursor);
  const rows = db
    .select({ membership: schema.memberships })
    .from(schema.memberships)
    .innerJoin(schema.members, eq(schema.members.id, schema.memberships.memberId))
    .where(
      and(
        eq(schema.memberships.tenantId, ctx.tenantId),
        memberCondition(ctx, branchesFor(ctx, undefined)),
        query.memberId ? eq(schema.memberships.memberId, query.memberId) : undefined,
        query.state ? eq(schema.memberships.state, query.state) : undefined,
        after(schema.memberships.createdAt, schema.memberships.id, cursor),
      ),
    )
    .orderBy(asc(schema.memberships.createdAt), asc(schema.memberships.id))
    .limit(query.limit + 1)
    .all()
    .map((row) => row.membership);
  return page(rows, query.limit, (row) => ({ at: row.createdAt, id: row.id }), toMembership);
}

export function getMembership(principal: ApiKeyPrincipal, membershipId: string): ApiMembership {
  const { ctx } = principal;
  const row = db
    .select({ membership: schema.memberships })
    .from(schema.memberships)
    .innerJoin(schema.members, eq(schema.members.id, schema.memberships.memberId))
    .where(and(eq(schema.memberships.id, membershipId), eq(schema.memberships.tenantId, ctx.tenantId), memberCondition(ctx, branchesFor(ctx, undefined))))
    .get();
  if (!row) throw notFound('That membership');
  return toMembership(row.membership);
}

/* — Check-ins ————————————————————————————————————————————————————— */

function toCheckIn(row: typeof schema.checkIns.$inferSelect): ApiCheckIn {
  return {
    id: row.id,
    memberId: row.memberId,
    branchId: row.branchId,
    method: row.method as ApiCheckIn['method'],
    decision: row.decision as ApiCheckIn['decision'],
    enteredAt: iso(row.enteredAt),
    exitedAt: isoOrNull(row.exitedAt),
  };
}

export function listCheckIns(principal: ApiKeyPrincipal, query: Query<typeof ApiCheckInsQuery>): Page<ApiCheckIn> {
  const { ctx } = principal;
  const cursor = decodeCursor(query.cursor);
  const rows = db
    .select()
    .from(schema.checkIns)
    .where(
      and(
        eq(schema.checkIns.tenantId, ctx.tenantId),
        inArray(schema.checkIns.branchId, branchesFor(ctx, query.branchId)),
        query.memberId ? eq(schema.checkIns.memberId, query.memberId) : undefined,
        query.from ? gte(schema.checkIns.enteredAt, Date.parse(query.from)) : undefined,
        query.to ? lt(schema.checkIns.enteredAt, Date.parse(query.to)) : undefined,
        after(schema.checkIns.enteredAt, schema.checkIns.id, cursor),
      ),
    )
    .orderBy(asc(schema.checkIns.enteredAt), asc(schema.checkIns.id))
    .limit(query.limit + 1)
    .all();
  return page(rows, query.limit, (row) => ({ at: row.enteredAt, id: row.id }), toCheckIn);
}

/* — Classes ———————————————————————————————————————————————————————— */

export function listClasses(principal: ApiKeyPrincipal, query: Query<typeof ApiClassesQuery>): Page<ApiClassSession> {
  const { ctx } = principal;
  const from = query.from ? Date.parse(query.from) : now();
  const to = query.to ? Date.parse(query.to) : from + DEFAULT_CLASS_WINDOW_MS;
  if (to <= from || to - from > MAX_CLASS_WINDOW_MS) {
    throw invalid('Ask for at most 92 days of classes, with `to` after `from`.', [
      { path: 'to', code: 'range', message: 'At most 92 days after `from`.' },
    ]);
  }
  const cursor = decodeCursor(query.cursor);
  const rows = db
    .select({ session: schema.classSessions, className: schema.classTypes.name, category: schema.classTypes.category })
    .from(schema.classSessions)
    .innerJoin(schema.classTypes, eq(schema.classTypes.id, schema.classSessions.classTypeId))
    .where(
      and(
        eq(schema.classSessions.tenantId, ctx.tenantId),
        inArray(schema.classSessions.branchId, branchesFor(ctx, query.branchId)),
        gte(schema.classSessions.startsAt, from),
        lt(schema.classSessions.startsAt, to),
        after(schema.classSessions.startsAt, schema.classSessions.id, cursor),
      ),
    )
    .orderBy(asc(schema.classSessions.startsAt), asc(schema.classSessions.id))
    .limit(query.limit + 1)
    .all();
  return page(
    rows,
    query.limit,
    (row) => ({ at: row.session.startsAt, id: row.session.id }),
    ({ session, className, category }): ApiClassSession => ({
      id: session.id,
      branchId: session.branchId,
      classTypeId: session.classTypeId,
      className,
      category,
      roomId: session.roomId,
      trainerId: session.trainerId,
      startsAt: iso(session.startsAt),
      endsAt: iso(session.endsAt),
      capacity: session.capacity,
      booked: session.booked,
      state: session.state as ApiClassSession['state'],
    }),
  );
}

/* — Invoices and payments ————————————————————————————————————————— */

function toInvoice(row: typeof schema.invoices.$inferSelect): ApiInvoice {
  return {
    id: row.id,
    number: row.number,
    memberId: row.memberId,
    branchId: row.branchId,
    state: row.state as ApiInvoice['state'],
    issuedOn: row.issuedOn,
    dueOn: row.dueOn,
    currency: row.currency,
    subtotalMinor: row.subtotalMinor,
    discountMinor: row.discountMinor,
    taxMinor: row.taxMinor,
    totalMinor: row.totalMinor,
    paidMinor: row.paidMinor,
    refundedMinor: row.refundedMinor,
    voided: row.voided,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function listInvoices(principal: ApiKeyPrincipal, query: Query<typeof ApiInvoicesQuery>): Page<ApiInvoice> {
  const { ctx } = principal;
  const cursor = decodeCursor(query.cursor);
  const rows = db
    .select()
    .from(schema.invoices)
    .where(
      and(
        eq(schema.invoices.tenantId, ctx.tenantId),
        inArray(schema.invoices.branchId, branchesFor(ctx, undefined)),
        query.memberId ? eq(schema.invoices.memberId, query.memberId) : undefined,
        query.state ? eq(schema.invoices.state, query.state) : undefined,
        after(schema.invoices.createdAt, schema.invoices.id, cursor),
      ),
    )
    .orderBy(asc(schema.invoices.createdAt), asc(schema.invoices.id))
    .limit(query.limit + 1)
    .all();
  return page(rows, query.limit, (row) => ({ at: row.createdAt, id: row.id }), toInvoice);
}

export function getInvoice(principal: ApiKeyPrincipal, invoiceId: string): ApiInvoice {
  const { ctx } = principal;
  const row = db
    .select()
    .from(schema.invoices)
    .where(and(eq(schema.invoices.id, invoiceId), eq(schema.invoices.tenantId, ctx.tenantId), inArray(schema.invoices.branchId, branchesFor(ctx, undefined))))
    .get();
  if (!row) throw notFound('That invoice');
  return toInvoice(row);
}

function toPayment(row: typeof schema.payments.$inferSelect): ApiPayment {
  return {
    id: row.id,
    invoiceId: row.invoiceId,
    memberId: row.memberId,
    branchId: row.branchId,
    method: row.method,
    state: row.state as ApiPayment['state'],
    amountMinor: row.amountMinor,
    currency: row.currency,
    provider: row.provider,
    providerRef: row.providerRef,
    createdAt: iso(row.createdAt),
    settledAt: isoOrNull(row.settledAt),
  };
}

export function listPayments(principal: ApiKeyPrincipal, query: Query<typeof ApiPaymentsQuery>): Page<ApiPayment> {
  const { ctx } = principal;
  const branches = branchesFor(ctx, undefined);
  const cursor = decodeCursor(query.cursor);
  // A payment taken online carries no branch: it is in scope through its member.
  const scopedMembers = db
    .select({ id: schema.members.id })
    .from(schema.members)
    .where(memberCondition(ctx, branches));
  const rows = db
    .select()
    .from(schema.payments)
    .where(
      and(
        eq(schema.payments.tenantId, ctx.tenantId),
        or(inArray(schema.payments.branchId, branches), and(isNull(schema.payments.branchId), inArray(schema.payments.memberId, scopedMembers))),
        query.memberId ? eq(schema.payments.memberId, query.memberId) : undefined,
        query.invoiceId ? eq(schema.payments.invoiceId, query.invoiceId) : undefined,
        after(schema.payments.createdAt, schema.payments.id, cursor),
      ),
    )
    .orderBy(asc(schema.payments.createdAt), asc(schema.payments.id))
    .limit(query.limit + 1)
    .all();
  return page(rows, query.limit, (row) => ({ at: row.createdAt, id: row.id }), toPayment);
}

/* — Leads ————————————————————————————————————————————————————————— */

function toLead(principal: ApiKeyPrincipal, row: typeof schema.leads.$inferSelect): ApiLead {
  return {
    id: row.id,
    branchId: row.branchId,
    name: row.name,
    stage: row.stage as ApiLead['stage'],
    source: row.source,
    campaign: row.campaign,
    convertedMemberId: row.convertedMemberId,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    ...withContact(principal, { email: row.email, phone: row.phone }),
  };
}

export function listLeads(principal: ApiKeyPrincipal, query: Query<typeof ApiLeadsQuery>): Page<ApiLead> {
  const { ctx } = principal;
  const cursor = decodeCursor(query.cursor);
  const rows = db
    .select()
    .from(schema.leads)
    .where(
      and(
        eq(schema.leads.tenantId, ctx.tenantId),
        inArray(schema.leads.branchId, branchesFor(ctx, query.branchId)),
        query.stage ? eq(schema.leads.stage, query.stage) : undefined,
        after(schema.leads.createdAt, schema.leads.id, cursor),
      ),
    )
    .orderBy(asc(schema.leads.createdAt), asc(schema.leads.id))
    .limit(query.limit + 1)
    .all();
  return page(rows, query.limit, (row) => ({ at: row.createdAt, id: row.id }), (row) => toLead(principal, row));
}

/**
 * A lead from another system: source `api`, stage `new`, no owner (it waits in
 * the follow-up pool), no consent recorded. The fields the caller may set are
 * exactly `ApiLeadCreate`'s; anything else in the body was refused by the
 * strict schema before this runs.
 */
export function createLead(principal: ApiKeyPrincipal, body: ApiLeadCreate): ApiLeadCreated {
  const { ctx } = principal;
  requireBranch(ctx, body.branchId);
  const branch = db
    .select({ id: schema.branches.id, state: schema.branches.state })
    .from(schema.branches)
    .where(and(eq(schema.branches.id, body.branchId), eq(schema.branches.tenantId, ctx.tenantId)))
    .get();
  if (!branch || branch.state === 'archived') throw notFound('That branch');

  const phoneNormalized = normalizePhone(body.phone);
  const emailNormalized = normalizeEmail(body.email);
  const duplicate = findDuplicateLead(ctx.tenantId, phoneNormalized, emailNormalized);
  const leadId = id('lead');
  const at = now();
  transact(() => {
    db.insert(schema.leads)
      .values({
        id: leadId,
        tenantId: ctx.tenantId,
        branchId: body.branchId,
        name: body.name,
        phone: body.phone ?? null,
        email: body.email ?? null,
        phoneNormalized,
        emailNormalized,
        source: 'api',
        campaign: body.campaign ?? null,
        stage: 'new',
        ownerId: null,
        expectedValueMinor: 0,
        nextActionAt: null,
        nextActionLabel: null,
        lastTouchedAt: at,
        lossReason: null,
        convertedMemberId: null,
        duplicateOfId: duplicate?.id ?? null,
        tags: [],
        createdAt: at,
        updatedAt: at,
      })
      .run();
    db.insert(schema.leadActivities)
      .values({
        id: id('lac'),
        tenantId: ctx.tenantId,
        leadId,
        kind: 'note',
        body: `Lead captured through the API (${principal.name}).`,
        actorId: ctx.userId,
        actorName: ctx.name,
        fromStage: null,
        toStage: 'new',
        at,
      })
      .run();
    audit(ctx, { action: 'lead.created', entityType: 'lead', entityId: leadId, entityLabel: body.name, branchId: body.branchId, after: { source: 'api', apiKeyId: principal.keyId } });
    emitIntegrationEvent({
      tenantId: ctx.tenantId,
      branchId: body.branchId,
      type: 'lead.created',
      data: { leadId, branchId: body.branchId, source: 'api', stage: 'new', duplicateOfId: duplicate?.id ?? null },
    });
  });
  const row = db.select().from(schema.leads).where(and(eq(schema.leads.id, leadId), eq(schema.leads.tenantId, ctx.tenantId))).get()!;
  return { lead: toLead(principal, row), duplicateOfId: duplicate?.id ?? null };
}
