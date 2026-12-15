import { createHash, createHmac } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { CsvError, parseCsv, restoreCsvField, type CsvErrorCode } from '@shark/domain';
import {
  DATA_FIELDS,
  DATA_IMPORT_LIMITS,
  DATA_REQUIRED_FIELDS,
  DataImportCommit,
  DataImportInput,
  DataMappingInput,
  ExternalSource,
  IMPORTABLE_MEMBERSHIP_STATES,
  NATIVE_SOURCE,
  type DataEntity,
  type DataImportPreview,
  type DataImportResult,
  type DataImportRunView,
  type DataImportSummary,
  type DataMappingView,
  type DataRowResult,
} from '@shark/contracts/data-exchange';
import { z } from 'zod';
import { db, schema } from '../../db/client.js';
import { audit } from '../../lib/audit.js';
import { branchScope, requirePermission, type RequestContext } from '../../lib/context.js';
import { runtimeConfig } from '../../lib/config.js';
import { constantTimeEqual, requestHash } from '../../lib/crypto.js';
import { conflict, invalid, notFound } from '../../lib/errors.js';
import { id, normalizeEmail, normalizePhone } from '../../lib/ids.js';
import { runIdempotently } from '../../lib/idempotency.js';
import { branchTimeZone } from '../../lib/branch-time.js';
import { now } from '../../lib/time.js';
import { assertWithinLimit } from '../licences.js';
import { profileChanged } from '../member-operations.js';
import {
  GymIndex,
  MEMBER_UPDATABLE,
  cell,
  checkInsBySource,
  checkMemberFields,
  checkVisitTimes,
  contactKeys,
  createAttendance,
  createMember,
  createMembership,
  key,
  parseInstant,
  resolvePlan,
  resolveState,
  updateAttendance,
  updateMember,
  updateMembership,
  validDay,
  type CheckInRow,
  type MemberRow,
  type MembershipRow,
  type ProductRow,
  type Values,
} from './records.js';

/* ============================================================================
   CSV import (S09): members, memberships and attendance from another gym
   software, or an export of ours brought back.

   Preview first: every row is judged against the gym as it is now and the
   answer says what would happen to it (create, update with the fields that
   change, unchanged, rejected with why, skipped). The preview is signed over
   the file, the mapping, the actor and those row outcomes; commit judges the
   rows again and refuses unless the outcome is exactly what was previewed,
   so what someone confirmed is what is written. Commit needs a fresh sign-in
   (step-up) and an Idempotency-Key, and runs in one transaction.

   Re-importing the same file is a no-op: records are matched by
   `(external_source, external_id)` and an unchanged row writes nothing.

   Caps (engineering, not business, numbers; PHASE-NOTES-data-exchange.md):
   750 KB of CSV, 5,000 rows, 40 columns, 1,000 characters a field. The CSV
   is read by the shared reader (`@shark/domain` csv), which refuses binary
   files and malformed quoting and checks each cap as it reads.
   ========================================================================= */

const REFUSALS: Record<CsvErrorCode, string> = {
  too_large: 'A CSV file is limited to 750 KB. Split it and import each part.',
  too_many_rows: 'Import at most 5,000 rows at a time. Split the file and import each part.',
  too_many_columns: 'Use at most 40 CSV columns.',
  field_too_long: 'A CSV field exceeds 1,000 characters.',
  bad_quoting: 'Malformed CSV quoting. Save the file as CSV (UTF-8) again.',
  unterminated_quote: 'The CSV contains an unfinished quoted field.',
  binary: 'This file is not a text CSV. Save it as CSV (UTF-8) and try again.',
  empty: 'Include a header row and at least one row.',
};

/** Row results kept with the run record: the ones that were not plain "unchanged". */
const STORED_ROWS = 500;
const PREVIEW_TTL_MS = 30 * 60_000;

type Input = z.infer<typeof DataImportInput>;

type Op =
  | { kind: 'member.create'; source: string; externalId: string; values: Values }
  | { kind: 'member.update'; member: MemberRow; values: Values }
  | { kind: 'membership.create'; member: MemberRow; product: ProductRow; state: string; startedOn: string; endsOn: string | null; source: string; externalId: string }
  | { kind: 'membership.update'; membership: MembershipRow; product: ProductRow | null; state: string | null; startedOn: string | null; endsOn: string | null | undefined }
  | { kind: 'attendance.create'; member: MemberRow; enteredAt: number; exitedAt: number | null; source: string; externalId: string }
  | { kind: 'attendance.update'; checkIn: CheckInRow; enteredAt: number; exitedAt: number | null };

interface Judged {
  headers: string[];
  mapping: Record<string, string>;
  rows: DataRowResult[];
  ops: Array<Op | null>;
  index: GymIndex;
}

/** The branch an import writes to: active, in this gym and in the caller's scope. */
function importBranch(ctx: RequestContext, branchId: string): void {
  requirePermission(ctx, 'data.import');
  const branch = db.select().from(schema.branches).where(and(eq(schema.branches.id, branchId), eq(schema.branches.tenantId, ctx.tenantId))).get();
  if (!branch || branch.state !== 'active' || !branchScope(ctx).includes(branchId)) throw notFound('An active branch in your scope');
}

function readCsv(csv: string): string[][] {
  let rows: string[][];
  try {
    rows = parseCsv(csv, DATA_IMPORT_LIMITS);
  } catch (error) {
    if (error instanceof CsvError) throw invalid(REFUSALS[error.code]);
    throw error;
  }
  if (rows.length < 2) throw invalid(REFUSALS.empty);
  return rows;
}

/** Field → header: what was sent, plus columns named exactly like a field. Refuses fields the entity does not have. */
function resolveMapping(entity: DataEntity, headers: string[], sent: Record<string, string>): Record<string, string> {
  const fields: readonly string[] = DATA_FIELDS[entity];
  const unknown = Object.keys(sent).filter((field) => !fields.includes(field));
  if (unknown.length) throw invalid(`Not a ${entity} field: ${unknown.slice(0, 5).join(', ')}. Map only the fields listed for this import.`);
  const mapping: Record<string, string> = {};
  for (const field of fields) {
    const header = sent[field] ?? (headers.includes(field) ? field : undefined);
    if (header !== undefined) mapping[field] = header;
  }
  const used = Object.values(mapping);
  if (used.some((header) => !headers.includes(header))) throw invalid('Map each field to a column in this file.');
  if (new Set(used).size !== used.length) throw invalid('Map each CSV column to one field at most.');
  const missing = DATA_REQUIRED_FIELDS[entity].filter((field) => !mapping[field]);
  if (entity === 'memberships' && !mapping.planId && !mapping.plan) missing.push('plan or planId');
  if (missing.length) throw invalid(`Map a column to each required field: ${missing.join(', ')}.`);
  return mapping;
}

const result = (row: number, source: string | null, externalId: string | null, action: DataRowResult['action'], messages: string[] = [], changes: DataRowResult['changes'] = []): DataRowResult => ({
  row,
  externalSource: source,
  externalId,
  action,
  changes,
  messages,
});

function judge(ctx: RequestContext, input: Input): Judged {
  importBranch(ctx, input.branchId);
  const [rawHeaders = [], ...data] = readCsv(input.csv);
  const headers = rawHeaders.map((header) => restoreCsvField(header).trim());
  if (headers.some((header) => !header || header.length > 100) || new Set(headers).size !== headers.length) {
    throw invalid('CSV column names must be unique, nonempty and at most 100 characters.');
  }
  const mapping = resolveMapping(input.entity, headers, input.mapping);
  const column = Object.fromEntries(Object.entries(mapping).map(([field, header]) => [field, headers.indexOf(header)]));
  const index = new GymIndex(ctx.tenantId);
  const scope = new Set(branchScope(ctx));
  const timeZone = branchTimeZone(ctx.tenantId, input.branchId);

  // Visits already linked, fetched per source in one pass.
  const visitIds = new Map<string, string[]>();
  const records = data.map((cells) => {
    const values: Values = {};
    for (const [field, at] of Object.entries(column)) values[field] = cell(restoreCsvField(cells[at] ?? ''));
    return { cells, values };
  });
  if (input.entity === 'attendance') {
    for (const { values } of records) {
      const source = values.externalSource ?? input.externalSource;
      if (values.externalId) visitIds.set(source, [...(visitIds.get(source) ?? []), values.externalId]);
    }
  }
  const visits = new Map<string, Map<string, CheckInRow>>();
  for (const [source, ids] of visitIds) visits.set(source, checkInsBySource(ctx.tenantId, source, [...new Set(ids)]));

  const seen = new Map<string, number>();
  const claimedContacts = new Set<string>();
  const pendingCurrent = new Set<string>();
  const rows: DataRowResult[] = [];
  const ops: Array<Op | null> = [];

  records.forEach(({ cells, values }, i) => {
    const line = i + 2;
    const push = (row: DataRowResult, op: Op | null = null) => {
      rows.push(row);
      ops.push(op);
    };
    if (cells.every((value) => !value.trim())) return push(result(line, null, null, 'skipped', ['Empty row.']));
    const rawSource = values.externalSource ?? null;
    const sourceCheck = rawSource ? ExternalSource.safeParse(rawSource) : null;
    const source = sourceCheck?.success ? sourceCheck.data : input.externalSource;
    const externalId = values.externalId ?? null;
    if (cells.length !== headers.length) return push(result(line, source, externalId, 'rejected', ['Column count does not match the header.']));
    if (sourceCheck && !sourceCheck.success) return push(result(line, rawSource, externalId, 'rejected', [`externalSource: ${sourceCheck.error.issues[0]?.message}`]));
    if (!externalId) return push(result(line, source, null, 'rejected', ['externalId: Required. It is how a re-import finds this record again.']));
    if (externalId.length > 100) return push(result(line, source, externalId.slice(0, 100), 'rejected', ['externalId: At most 100 characters.']));
    const recordKey = key(source, externalId);
    const first = seen.get(recordKey);
    if (first !== undefined) return push(result(line, source, externalId, 'rejected', [`This record appears more than once in the file (first on row ${first}).`]));
    seen.set(recordKey, line);

    const outcome =
      input.entity === 'members'
        ? judgeMember(values, source, externalId)
        : input.entity === 'memberships'
          ? judgeMembership(values, source, externalId)
          : judgeVisit(values, source, externalId);
    push({ row: line, externalSource: source, externalId, ...outcome.row }, outcome.op);
  });

  return { headers, mapping, rows, ops, index };

  type Outcome = { row: Omit<DataRowResult, 'row' | 'externalSource' | 'externalId'>; op: Op | null };
  function reject(...messages: string[]): Outcome {
    return { row: { action: 'rejected', changes: [], messages }, op: null };
  }

  function memberFor(values: Values, source: string): MemberRow | Outcome {
    const memberSource = values.memberExternalSource ?? source;
    const memberId = values.memberExternalId;
    if (!memberId) return reject('memberExternalId: Required.');
    const member = index.member(memberSource, memberId);
    if (!member) return reject(`No member "${memberId}" from ${memberSource} in this gym. Import the members first.`);
    if (!scope.has(member.homeBranchId)) return reject('That member belongs to a branch outside your scope.');
    return member;
  }

  function judgeMember(values: Values, source: string, externalId: string): Outcome {
    const existing = index.member(source, externalId);
    if (!existing) {
      if (source === NATIVE_SOURCE) return reject(`No member with id "${externalId}" in this gym. Rows from ${NATIVE_SOURCE} update records made here and never create one.`);
      const problems = checkMemberFields(values);
      if (!values.firstName) problems.unshift('firstName: Required.');
      if (!values.email && !values.phone) problems.push('Provide an email or phone for a new member.');
      if (problems.length) return reject(...new Set(problems));
      const contacts = contactKeys(values.email ?? null, values.phone ?? null);
      if (index.contactTaken(values.email ?? null, values.phone ?? null) || contacts.some((contact) => claimedContacts.has(contact))) {
        return { row: { action: 'skipped', changes: [], messages: ['A phone or email in this row already belongs to someone in this gym (or an earlier row). Nothing is merged automatically.'] }, op: null };
      }
      for (const contact of contacts) claimedContacts.add(contact);
      const fields: Values = {};
      for (const field of ['firstName', 'lastName', 'email', 'phone', 'dob', 'addressLine', 'joinedOn'] as const) if (field in values) fields[field] = values[field] ?? null;
      return { row: { action: 'create', changes: [], messages: [values.email ? 'Invited contact; issue private activation separately.' : 'Contact only; add an email before password activation.'] }, op: { kind: 'member.create', source, externalId, values: fields } };
    }
    if (!scope.has(existing.homeBranchId)) return reject('That member belongs to a branch outside your scope.');
    const messages: string[] = [];
    if ('email' in values && values.email && normalizeEmail(values.email) !== normalizeEmail(existing.email)) messages.push('The email differs from ours. Contacts are changed with Correct identity on the member page, not by import.');
    if ('phone' in values && values.phone && normalizePhone(values.phone) !== normalizePhone(existing.phone)) messages.push('The phone differs from ours. Contacts are changed with Correct identity on the member page, not by import.');
    const changes: DataRowResult['changes'] = [];
    const patch: Values = {};
    for (const field of MEMBER_UPDATABLE) {
      if (!(field in values)) continue;
      const incoming = values[field] ?? null;
      // An empty first name or join date means "not given", not "clear it".
      if (incoming === null && (field === 'firstName' || field === 'joinedOn')) continue;
      const ours = field === 'lastName' ? existing.lastName || null : (existing[field] ?? null);
      if (incoming === ours) continue;
      changes.push({ field, from: ours, to: incoming });
      patch[field] = incoming;
    }
    if (!changes.length) return { row: { action: 'unchanged', changes: [], messages }, op: null };
    const problems = checkMemberFields(patch);
    if (problems.length) return { row: { action: 'rejected', changes, messages: [...problems, ...messages] }, op: null };
    return { row: { action: 'update', changes, messages }, op: { kind: 'member.update', member: existing, values: patch } };
  }

  function judgeMembership(values: Values, source: string, externalId: string): Outcome {
    const member = memberFor(values, source);
    if (!('id' in member)) return member;
    const existing = index.membership(source, externalId);
    if (existing && existing.memberId !== member.id) return reject('This membership belongs to another member here.');
    const planGiven = Boolean(values.planId || values.plan);
    const product = planGiven ? resolvePlan(index.products, input.planMap, values.planId ?? null, values.plan ?? null) : null;
    const planProblem = planGiven && !product ? `Plan "${values.planId ?? values.plan}" matches no membership plan here. Map it to one of your plans.` : null;
    const startedOn = values.startedOn;
    const endsOn = 'endsOn' in values ? values.endsOn ?? null : undefined;
    const dateProblems: string[] = [];
    if (startedOn && !validDay(startedOn)) dateProblems.push('startedOn: Use YYYY-MM-DD.');
    if (endsOn && !validDay(endsOn)) dateProblems.push('endsOn: Use YYYY-MM-DD.');
    if (startedOn && endsOn && validDay(startedOn) && validDay(endsOn) && endsOn < startedOn) dateProblems.push('endsOn: Must not be before startedOn.');

    if (existing) {
      const changes: DataRowResult['changes'] = [];
      const stateLabel = values.state;
      const state = stateLabel && stateLabel !== existing.state ? resolveState(input.stateMap, stateLabel) : null;
      const samePlan = values.planId ? values.planId === existing.productId : product ? product.id === existing.productId : values.plan?.toLowerCase() === existing.productName.toLowerCase();
      if (planGiven && !samePlan) changes.push({ field: 'planId', from: existing.productId, to: product?.id ?? values.planId ?? values.plan ?? null });
      if (stateLabel && stateLabel !== existing.state && state !== existing.state) changes.push({ field: 'state', from: existing.state, to: state ?? stateLabel });
      if (startedOn && startedOn !== existing.startedOn) changes.push({ field: 'startedOn', from: existing.startedOn, to: startedOn });
      if (endsOn !== undefined && endsOn !== existing.endsOn) changes.push({ field: 'endsOn', from: existing.endsOn, to: endsOn });
      if (!changes.length) return { row: { action: 'unchanged', changes: [], messages: [] }, op: null };
      if (source === NATIVE_SOURCE) return { row: { action: 'rejected', changes, messages: ['Memberships made here are changed through billing, not by import.'] }, op: null };
      const problems = [...dateProblems];
      if (planProblem && !samePlan) problems.push(planProblem);
      if (stateLabel && stateLabel !== existing.state && !state) problems.push(`state: "${stateLabel}" is not one of ${IMPORTABLE_MEMBERSHIP_STATES.join(', ')}. Map it to one.`);
      const nextState = state ?? existing.state;
      if (['active', 'frozen'].includes(nextState) && (index.currentMembership(member.id, existing.id) || pendingCurrent.has(member.id))) problems.push('This member already has a current plan.');
      if (problems.length) return { row: { action: 'rejected', changes, messages: problems }, op: null };
      if (['active', 'frozen'].includes(nextState)) pendingCurrent.add(member.id);
      return { row: { action: 'update', changes, messages: [] }, op: { kind: 'membership.update', membership: existing, product, state, startedOn: startedOn ?? null, endsOn } };
    }
    if (source === NATIVE_SOURCE) return reject(`No membership with id "${externalId}" in this gym. Rows from ${NATIVE_SOURCE} never create one.`);
    const problems = [...dateProblems];
    if (!planGiven) problems.push('Give a plan or planId.');
    if (planProblem) problems.push(planProblem);
    if (!startedOn) problems.push('startedOn: Required.');
    const state = resolveState(input.stateMap, values.state ?? null);
    if (!state) problems.push(`state: "${values.state ?? ''}" is not one of ${IMPORTABLE_MEMBERSHIP_STATES.join(', ')}. Map it to one.`);
    if (state && ['active', 'frozen'].includes(state) && (index.currentMembership(member.id) || pendingCurrent.has(member.id))) problems.push('This member already has a current plan.');
    if (problems.length) return reject(...problems);
    if (['active', 'frozen'].includes(state!)) pendingCurrent.add(member.id);
    return {
      row: { action: 'create', changes: [], messages: ['No invoice is raised: the plan was paid in the other software.'] },
      op: { kind: 'membership.create', member, product: product!, state: state!, startedOn: startedOn!, endsOn: endsOn ?? null, source, externalId },
    };
  }

  function judgeVisit(values: Values, source: string, externalId: string): Outcome {
    const member = memberFor(values, source);
    if (!('id' in member)) return member;
    const enteredAt = values.enteredAt ? parseInstant(values.enteredAt, timeZone) : null;
    if (enteredAt === null) return reject('enteredAt: Use a date and time such as 2026-03-01T06:30:00+05:30, not in the future.');
    const exitedAt = values.exitedAt ? parseInstant(values.exitedAt, timeZone) : null;
    if (values.exitedAt && exitedAt === null) return reject('exitedAt: Use a date and time such as 2026-03-01T07:45:00+05:30.');
    const timeProblem = checkVisitTimes(enteredAt, exitedAt);
    const existing = visits.get(source)?.get(externalId);
    if (existing) {
      if (existing.memberId !== member.id) return reject('This visit belongs to another member here.');
      if (!scope.has(existing.branchId)) return reject('That visit was at a branch outside your scope.');
      const changes: DataRowResult['changes'] = [];
      if (existing.enteredAt !== enteredAt) changes.push({ field: 'enteredAt', from: new Date(existing.enteredAt).toISOString(), to: new Date(enteredAt).toISOString() });
      const exitGiven = 'exitedAt' in values;
      if (exitGiven && existing.exitedAt !== exitedAt) changes.push({ field: 'exitedAt', from: existing.exitedAt === null ? null : new Date(existing.exitedAt).toISOString(), to: exitedAt === null ? null : new Date(exitedAt).toISOString() });
      if (!changes.length) return { row: { action: 'unchanged', changes: [], messages: [] }, op: null };
      if (source === NATIVE_SOURCE) return { row: { action: 'rejected', changes, messages: ['Visits recorded here are not changed by import.'] }, op: null };
      if (timeProblem) return { row: { action: 'rejected', changes, messages: [timeProblem] }, op: null };
      return { row: { action: 'update', changes, messages: [] }, op: { kind: 'attendance.update', checkIn: existing, enteredAt, exitedAt: exitGiven ? exitedAt : existing.exitedAt } };
    }
    if (source === NATIVE_SOURCE) return reject(`No visit with id "${externalId}" in this gym. Rows from ${NATIVE_SOURCE} never create one.`);
    if (timeProblem) return reject(timeProblem);
    return { row: { action: 'create', changes: [], messages: [] }, op: { kind: 'attendance.create', member, enteredAt, exitedAt, source, externalId } };
  }
}

function summarise(rows: DataRowResult[]): DataImportSummary {
  const count = (action: DataRowResult['action']) => rows.filter((row) => row.action === action).length;
  return { create: count('create'), update: count('update'), unchanged: count('unchanged'), rejected: count('rejected'), skipped: count('skipped') };
}

function fingerprint(ctx: RequestContext, input: Input, rows: DataRowResult[], expiry: number): string {
  return createHmac('sha256', runtimeConfig.passSecret)
    .update(requestHash({ purpose: 'data-import', tenant: ctx.tenantId, actor: ctx.userId, input, rows, expiry }))
    .digest('hex');
}

export function previewImport(ctx: RequestContext, raw: unknown): DataImportPreview {
  requirePermission(ctx, 'data.import');
  const input = DataImportInput.parse(raw);
  const judged = judge(ctx, input);
  const expiry = now() + PREVIEW_TTL_MS;
  return {
    entity: input.entity,
    headers: judged.headers,
    mapping: judged.mapping,
    rows: judged.rows,
    summary: summarise(judged.rows),
    previewToken: `${expiry}.${fingerprint(ctx, input, judged.rows, expiry)}`,
    expiresAt: new Date(expiry).toISOString(),
  };
}

/** Writes what the preview showed. Call after the step-up check, outside any transaction. */
export function commitImport(ctx: RequestContext, raw: unknown, idempotencyKey: string | undefined): DataImportResult {
  const body = DataImportCommit.parse(raw);
  importBranch(ctx, body.branchId);
  if (!idempotencyKey || idempotencyKey.length > 200) throw invalid('An Idempotency-Key header is required to confirm an import.');
  return runIdempotently(ctx, `data.import:${ctx.userId}`, idempotencyKey, body, () => {
    const { previewToken, confirmed: _confirmed, ...rest } = body;
    const input = DataImportInput.parse(rest);
    const judged = judge(ctx, input);
    const [expiryText, signature, extra] = previewToken.split('.');
    const expiry = Number(expiryText);
    if (extra !== undefined || !Number.isSafeInteger(expiry) || expiry <= now() || !signature || !constantTimeEqual(signature, fingerprint(ctx, input, judged.rows, expiry))) {
      throw conflict('The preview expired, the file or the gym changed, or it belongs to another person. Preview again before confirming.');
    }
    // Plan limit (S03): the whole import fits, or none of it is imported.
    const creates = judged.ops.filter((op) => op?.kind === 'member.create').length;
    if (creates > 0) assertWithinLimit(ctx.tenantId, 'activeMembers', creates);

    const importId = id('dir');
    const reason = `Imported from ${input.externalSource} (${importId})`;
    const touchedMembers = new Map<string, string>();
    const rows = judged.rows.map((row, i): DataRowResult => {
      const op = judged.ops[i];
      if (!op) return row;
      switch (op.kind) {
        case 'member.create': {
          const member = createMember(ctx, judged.index, { branchId: input.branchId, source: op.source, externalId: op.externalId, values: op.values });
          audit(ctx, { action: 'member.imported', entityType: 'member', entityId: member.id, entityLabel: member.memberNo, branchId: input.branchId, after: { importId, row: row.row, externalSource: op.source, externalId: op.externalId } });
          touchedMembers.set(member.id, member.homeBranchId);
          return { ...row, localId: member.id };
        }
        case 'member.update': {
          const before = Object.fromEntries(Object.keys(op.values).map((field) => [field, (op.member as Record<string, unknown>)[field] ?? null]));
          updateMember(ctx, judged.index, op.member, op.values);
          audit(ctx, { action: 'member.import_updated', entityType: 'member', entityId: op.member.id, entityLabel: op.member.memberNo, branchId: op.member.homeBranchId, before, after: { ...op.values, importId } });
          touchedMembers.set(op.member.id, op.member.homeBranchId);
          return { ...row, localId: op.member.id };
        }
        case 'membership.create': {
          const membership = createMembership(ctx, judged.index, { ...op, actorName: ctx.name, reason });
          touchedMembers.set(op.member.id, op.member.homeBranchId);
          return { ...row, localId: membership.id };
        }
        case 'membership.update': {
          updateMembership(ctx, judged.index, op.membership, { ...op, actorName: ctx.name, reason });
          return { ...row, localId: op.membership.id };
        }
        case 'attendance.create': {
          const visit = createAttendance(ctx, { member: op.member, branchId: input.branchId, enteredAt: op.enteredAt, exitedAt: op.exitedAt, source: op.source, externalId: op.externalId });
          return { ...row, localId: visit.id };
        }
        case 'attendance.update': {
          updateAttendance(ctx, op.checkIn, op.enteredAt, op.exitedAt);
          return { ...row, localId: op.checkIn.id };
        }
      }
    });
    const summary = summarise(judged.rows);
    db.insert(schema.dataImportRuns)
      .values({
        id: importId,
        tenantId: ctx.tenantId,
        entity: input.entity,
        branchId: input.branchId,
        externalSource: input.externalSource,
        actorUserId: ctx.userId,
        fileSha256: createHash('sha256').update(input.csv).digest('hex'),
        rowCount: rows.length,
        created: summary.create,
        updated: summary.update,
        unchanged: summary.unchanged,
        rejected: summary.rejected,
        skipped: summary.skipped,
        rows: rows.filter((row) => row.action !== 'unchanged').slice(0, STORED_ROWS),
        createdAt: now(),
      })
      .run();
    audit(ctx, { action: 'data.imported', entityType: 'data_import', entityId: importId, entityLabel: `${input.entity} from ${input.externalSource}`, branchId: input.branchId, after: { entity: input.entity, externalSource: input.externalSource, ...summary } });
    for (const [memberId, branchId] of touchedMembers) profileChanged(ctx, memberId, branchId);
    return { importId, entity: input.entity, rows, summary };
  });
}

/* ——— Runs ————————————————————————————————————————————————— */

function runView(run: typeof schema.dataImportRuns.$inferSelect, actorName: string | null): DataImportRunView {
  return {
    id: run.id,
    entity: run.entity as DataEntity,
    branchId: run.branchId,
    externalSource: run.externalSource,
    actorName,
    rowCount: run.rowCount,
    summary: { create: run.created, update: run.updated, unchanged: run.unchanged, rejected: run.rejected, skipped: run.skipped },
    createdAt: new Date(run.createdAt).toISOString(),
  };
}

export function listImportRuns(ctx: RequestContext): DataImportRunView[] {
  requirePermission(ctx, 'data.import');
  const scope = branchScope(ctx);
  return db
    .select({ run: schema.dataImportRuns, actorName: schema.users.name })
    .from(schema.dataImportRuns)
    .leftJoin(schema.users, eq(schema.users.id, schema.dataImportRuns.actorUserId))
    .where(eq(schema.dataImportRuns.tenantId, ctx.tenantId))
    .orderBy(desc(schema.dataImportRuns.createdAt))
    .limit(50)
    .all()
    .filter(({ run }) => scope.includes(run.branchId))
    .map(({ run, actorName }) => runView(run, actorName));
}

export function getImportRun(ctx: RequestContext, importId: string): DataImportRunView & { rows: DataRowResult[] } {
  requirePermission(ctx, 'data.import');
  const found = db
    .select({ run: schema.dataImportRuns, actorName: schema.users.name })
    .from(schema.dataImportRuns)
    .leftJoin(schema.users, eq(schema.users.id, schema.dataImportRuns.actorUserId))
    .where(and(eq(schema.dataImportRuns.tenantId, ctx.tenantId), eq(schema.dataImportRuns.id, importId)))
    .get();
  if (!found || !branchScope(ctx).includes(found.run.branchId)) throw notFound('That import');
  return { ...runView(found.run, found.actorName), rows: found.run.rows as DataRowResult[] };
}

/* ——— Saved mappings ————————————————————————————————————————— */

function mappingView(row: typeof schema.dataImportMappings.$inferSelect): DataMappingView {
  return {
    id: row.id,
    entity: row.entity as DataEntity,
    name: row.name,
    externalSource: row.externalSource,
    mapping: row.mapping,
    planMap: row.planMap,
    stateMap: row.stateMap,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

export function listMappings(ctx: RequestContext): DataMappingView[] {
  requirePermission(ctx, 'data.import');
  return db.select().from(schema.dataImportMappings).where(eq(schema.dataImportMappings.tenantId, ctx.tenantId)).orderBy(schema.dataImportMappings.entity, schema.dataImportMappings.name).limit(200).all().map(mappingView);
}

/** Saves a mapping under its name, replacing one of the same name and entity. */
export function saveMapping(ctx: RequestContext, raw: unknown): DataMappingView {
  requirePermission(ctx, 'data.import');
  const input = DataMappingInput.parse(raw);
  const fields: readonly string[] = DATA_FIELDS[input.entity];
  const unknown = Object.keys(input.mapping).filter((field) => !fields.includes(field));
  if (unknown.length) throw invalid(`Not a ${input.entity} field: ${unknown.slice(0, 5).join(', ')}.`);
  const at = now();
  const existing = db
    .select()
    .from(schema.dataImportMappings)
    .where(and(eq(schema.dataImportMappings.tenantId, ctx.tenantId), eq(schema.dataImportMappings.entity, input.entity), eq(schema.dataImportMappings.name, input.name)))
    .get();
  const values = { externalSource: input.externalSource, mapping: input.mapping, planMap: input.planMap, stateMap: input.stateMap, updatedAt: at };
  const mappingId = existing?.id ?? id('dim');
  if (existing) {
    db.update(schema.dataImportMappings).set(values).where(eq(schema.dataImportMappings.id, existing.id)).run();
  } else {
    const count = db.select({ id: schema.dataImportMappings.id }).from(schema.dataImportMappings).where(eq(schema.dataImportMappings.tenantId, ctx.tenantId)).all().length;
    if (count >= 200) throw conflict('This gym already has 200 saved mappings. Delete one first.');
    db.insert(schema.dataImportMappings)
      .values({ id: mappingId, tenantId: ctx.tenantId, entity: input.entity, name: input.name, createdByUserId: ctx.userId, createdAt: at, ...values })
      .run();
  }
  audit(ctx, { action: existing ? 'data_mapping.updated' : 'data_mapping.created', entityType: 'data_mapping', entityId: mappingId, entityLabel: input.name, after: { entity: input.entity, externalSource: input.externalSource } });
  return mappingView(db.select().from(schema.dataImportMappings).where(eq(schema.dataImportMappings.id, mappingId)).get()!);
}

export function deleteMapping(ctx: RequestContext, mappingId: string): void {
  requirePermission(ctx, 'data.import');
  const existing = db
    .select()
    .from(schema.dataImportMappings)
    .where(and(eq(schema.dataImportMappings.tenantId, ctx.tenantId), eq(schema.dataImportMappings.id, mappingId)))
    .get();
  if (!existing) throw notFound('That mapping');
  db.delete(schema.dataImportMappings).where(eq(schema.dataImportMappings.id, existing.id)).run();
  audit(ctx, { action: 'data_mapping.deleted', entityType: 'data_mapping', entityId: existing.id, entityLabel: existing.name, before: { entity: existing.entity } });
}
