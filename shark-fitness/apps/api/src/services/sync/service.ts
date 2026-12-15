import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { planSync, resolveConflictFields, type FieldConflict, type FieldValues } from '@shark/domain';
import {
  SyncConflictResolution,
  SyncConnectionInput,
  SyncConnectionPatch,
  type DataEntity,
  type SyncAdapterKind,
  type SyncConflictView,
  type SyncConnectionView,
  type SyncRunView,
} from '@shark/contracts/data-exchange';
import { db, schema, transact } from '../../db/client.js';
import { audit } from '../../lib/audit.js';
import { branchScope, requirePermission, type RequestContext } from '../../lib/context.js';
import { conflict, invalid, notFound } from '../../lib/errors.js';
import { id } from '../../lib/ids.js';
import { branchTimeZone } from '../../lib/branch-time.js';
import { MINUTE, now } from '../../lib/time.js';
import { assertWithinLimit } from '../licences.js';
import { profileChanged } from '../member-operations.js';
import {
  GymIndex,
  checkInsBySource,
  checkMemberFields,
  checkVisitTimes,
  createAttendance,
  createMember,
  createMembership,
  key,
  parseInstant,
  resolvePlan,
  resolveState,
  updateMember,
  updateMembership,
  validDay,
  type MemberRow,
  type MembershipRow,
  type Values,
} from '../data-exchange/records.js';
import { SyncPullSchema, SyncUnreachableError, type MemberPush, type SyncConnectionRef, type SyncPull } from './adapter.js';
import { syncAdapterFor } from './registry.js';

/* ============================================================================
   Sync with other gym software (S09): connections, runs and the conflict queue.

   Directions. Members are two-way for their profile fields (first and last
   name, birth date, address, join date): a change on either side reaches
   the other. Contacts are never synced after a member is created (changing
   a sign-in address is Correct identity, with its own checks). Memberships
   and visits only come in. Nothing is ever created in the other software,
   and nothing is deleted here because it vanished there.

   Conflicts (domain `planSync`). Each linked record remembers the values
   both sides agreed on at its last sync (`sync_records.base`). A field
   changed on one side moves to the other; changed on both sides to
   different values is a conflict. A record seen for the first time that
   already exists here (imported earlier from a CSV under the same source) has
   nothing to compare with, so any difference is a conflict ("first link").
   A record with a conflict is held whole, nothing of it applied, until
   someone resolves it: keep ours, take theirs, merge field by field, or
   dismiss (nothing written now; their values become the agreed point, so
   later syncs treat ours as the newer).

   Runs are on demand, or on the job schedule only for a connection whose
   owner switched it on (off by default). The adapter is called outside any
   transaction; what it returns is validated before use.
   ========================================================================= */

export const MEMBER_SYNC_FIELDS = ['firstName', 'lastName', 'dob', 'addressLine', 'joinedOn'] as const;
export const MEMBERSHIP_SYNC_FIELDS = ['planId', 'state', 'startedOn', 'endsOn'] as const;
/** A run older than this still marked running is taken to have died. */
const RUN_LEASE_MS = 10 * MINUTE;
const MAX_PROBLEMS = 200;

type Connection = typeof schema.syncConnections.$inferSelect;
type ConflictRow = typeof schema.syncConflicts.$inferSelect;
type RunRow = typeof schema.syncRuns.$inferSelect;
type Problem = { entity: string; externalId: string; reason: string };

/* ——— Views ————————————————————————————————————————————————— */

function runView(run: RunRow): SyncRunView {
  return {
    id: run.id,
    trigger: run.trigger as SyncRunView['trigger'],
    state: run.state as SyncRunView['state'],
    counts: run.counts,
    problems: run.problems,
    error: run.error,
    startedAt: new Date(run.startedAt).toISOString(),
    finishedAt: run.finishedAt ? new Date(run.finishedAt).toISOString() : null,
  };
}

function connectionView(connection: Connection): SyncConnectionView {
  const open = db
    .select({ n: sql<number>`count(*)` })
    .from(schema.syncConflicts)
    .where(and(eq(schema.syncConflicts.tenantId, connection.tenantId), eq(schema.syncConflicts.connectionId, connection.id), eq(schema.syncConflicts.state, 'open')))
    .get();
  const last = db
    .select()
    .from(schema.syncRuns)
    .where(and(eq(schema.syncRuns.tenantId, connection.tenantId), eq(schema.syncRuns.connectionId, connection.id)))
    .orderBy(desc(schema.syncRuns.startedAt))
    .limit(1)
    .get();
  return {
    id: connection.id,
    adapter: connection.adapter as SyncAdapterKind,
    adapterLabel: syncAdapterFor(connection.adapter).label,
    label: connection.label,
    externalSource: connection.externalSource,
    branchId: connection.branchId,
    state: connection.state as SyncConnectionView['state'],
    scheduleEnabled: connection.scheduleEnabled,
    planMap: connection.planMap,
    lastSyncedAt: connection.lastSyncedAt ? new Date(connection.lastSyncedAt).toISOString() : null,
    openConflicts: open?.n ?? 0,
    lastRun: last ? runView(last) : null,
  };
}

function loadConnection(ctx: RequestContext, connectionId: string): Connection {
  requirePermission(ctx, 'data.sync');
  const connection = db
    .select()
    .from(schema.syncConnections)
    .where(and(eq(schema.syncConnections.tenantId, ctx.tenantId), eq(schema.syncConnections.id, connectionId)))
    .get();
  if (!connection || !branchScope(ctx).includes(connection.branchId)) throw notFound('That connection');
  return connection;
}

/* ——— Connections ————————————————————————————————————————————— */

export function listConnections(ctx: RequestContext): SyncConnectionView[] {
  requirePermission(ctx, 'data.sync');
  const scope = branchScope(ctx);
  return db
    .select()
    .from(schema.syncConnections)
    .where(eq(schema.syncConnections.tenantId, ctx.tenantId))
    .orderBy(schema.syncConnections.label)
    .all()
    .filter((connection) => scope.includes(connection.branchId))
    .map(connectionView);
}

export function createConnection(ctx: RequestContext, raw: unknown): SyncConnectionView {
  requirePermission(ctx, 'data.sync');
  const input = SyncConnectionInput.parse(raw);
  const branch = db.select().from(schema.branches).where(and(eq(schema.branches.id, input.branchId), eq(schema.branches.tenantId, ctx.tenantId))).get();
  if (!branch || branch.state !== 'active' || !branchScope(ctx).includes(input.branchId)) throw notFound('An active branch in your scope');
  const taken = db
    .select({ id: schema.syncConnections.id })
    .from(schema.syncConnections)
    .where(and(eq(schema.syncConnections.tenantId, ctx.tenantId), eq(schema.syncConnections.externalSource, input.externalSource)))
    .get();
  if (taken) throw conflict('Another connection already uses that source name.');
  const at = now();
  const connectionId = id('syc');
  transact(() => {
    db.insert(schema.syncConnections)
      .values({
        id: connectionId,
        tenantId: ctx.tenantId,
        adapter: input.adapter,
        label: input.label,
        externalSource: input.externalSource,
        branchId: input.branchId,
        state: 'active',
        scheduleEnabled: false,
        planMap: {},
        lastSyncedAt: null,
        createdByUserId: ctx.userId,
        createdAt: at,
        updatedAt: at,
      })
      .run();
    audit(ctx, { action: 'sync_connection.created', entityType: 'sync_connection', entityId: connectionId, entityLabel: input.label, branchId: input.branchId, after: { adapter: input.adapter, externalSource: input.externalSource } });
  });
  return connectionView(loadConnection(ctx, connectionId));
}

export function updateConnection(ctx: RequestContext, connectionId: string, raw: unknown): SyncConnectionView {
  const connection = loadConnection(ctx, connectionId);
  const patch = SyncConnectionPatch.parse(raw);
  if (patch.planMap) {
    const products = db.select({ id: schema.products.id }).from(schema.products).where(and(eq(schema.products.tenantId, ctx.tenantId), eq(schema.products.kind, 'membership'))).all();
    const ids = new Set(products.map((product) => product.id));
    const unknown = Object.values(patch.planMap).filter((productId) => !ids.has(productId));
    if (unknown.length) throw invalid('Map each plan to one of this gym\'s membership plans.');
  }
  const next = { ...patch, updatedAt: now() };
  transact(() => {
    db.update(schema.syncConnections).set(next).where(eq(schema.syncConnections.id, connection.id)).run();
    audit(ctx, {
      action: 'sync_connection.updated',
      entityType: 'sync_connection',
      entityId: connection.id,
      entityLabel: patch.label ?? connection.label,
      branchId: connection.branchId,
      before: { label: connection.label, state: connection.state, scheduleEnabled: connection.scheduleEnabled, planMap: connection.planMap },
      after: patch,
    });
  });
  return connectionView(loadConnection(ctx, connectionId));
}

export function listRuns(ctx: RequestContext, connectionId: string): SyncRunView[] {
  const connection = loadConnection(ctx, connectionId);
  return db
    .select()
    .from(schema.syncRuns)
    .where(and(eq(schema.syncRuns.tenantId, ctx.tenantId), eq(schema.syncRuns.connectionId, connection.id)))
    .orderBy(desc(schema.syncRuns.startedAt))
    .limit(20)
    .all()
    .map(runView);
}

/* ——— Runs ————————————————————————————————————————————————— */

const refOf = (connection: Connection): SyncConnectionRef => ({ id: connection.id, tenantId: connection.tenantId, adapter: connection.adapter as SyncAdapterKind });

/** A run on demand, by someone allowed to sync. */
export async function runSync(ctx: RequestContext, connectionId: string): Promise<SyncRunView> {
  const connection = loadConnection(ctx, connectionId);
  if (connection.state !== 'active') throw conflict('This connection is paused. Resume it before syncing.');
  return runConnection(ctx, connection, 'manual');
}

/**
 * One sync of one connection. Never throws for the other system's failure:
 * an unreachable system or bad data ends the run as failed, with why.
 */
export async function runConnection(ctx: RequestContext, connection: Connection, trigger: 'manual' | 'schedule'): Promise<SyncRunView> {
  const runId = id('syr');
  const startedAt = now();
  transact(() => {
    const running = db
      .select({ id: schema.syncRuns.id })
      .from(schema.syncRuns)
      .where(and(eq(schema.syncRuns.tenantId, connection.tenantId), eq(schema.syncRuns.connectionId, connection.id), eq(schema.syncRuns.state, 'running'), sql`${schema.syncRuns.startedAt} > ${startedAt - RUN_LEASE_MS}`))
      .get();
    if (running) throw conflict('A sync of this connection is already running.');
    db.insert(schema.syncRuns)
      .values({ id: runId, tenantId: connection.tenantId, connectionId: connection.id, trigger, state: 'running', actorUserId: trigger === 'manual' ? ctx.userId : null, counts: {}, problems: [], error: null, startedAt, finishedAt: null })
      .run();
  });

  const adapter = syncAdapterFor(connection.adapter);
  const counts: Record<string, number> = { created: 0, updated: 0, pushed: 0, unchanged: 0, conflicts: 0, held: 0, problems: 0 };
  const problems: Problem[] = [];
  const finish = (state: 'succeeded' | 'failed', error: string | null): SyncRunView => {
    const finishedAt = now();
    transact(() => {
      db.update(schema.syncRuns).set({ state, counts, problems: problems.slice(0, MAX_PROBLEMS), error, finishedAt }).where(eq(schema.syncRuns.id, runId)).run();
      if (state === 'succeeded') db.update(schema.syncConnections).set({ lastSyncedAt: finishedAt }).where(eq(schema.syncConnections.id, connection.id)).run();
      audit(ctx, { action: 'sync.run', entityType: 'sync_connection', entityId: connection.id, entityLabel: connection.label, branchId: connection.branchId, after: { runId, trigger, state, ...counts, error } });
    });
    return runView(db.select().from(schema.syncRuns).where(eq(schema.syncRuns.id, runId)).get()!);
  };

  let pulled: SyncPull;
  try {
    const parsed = SyncPullSchema.safeParse(await adapter.pull(refOf(connection)));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return finish('failed', `The other software sent data that does not fit (${issue?.path.join('.') || 'records'}: ${issue?.message ?? 'not valid'}). Nothing was changed.`);
    }
    pulled = parsed.data;
  } catch (error) {
    return finish('failed', error instanceof SyncUnreachableError ? error.message : 'The other software could not be read. Nothing was changed.');
  }

  let pushes: PendingPush[];
  try {
    pushes = transact(() => applyPull(ctx, connection, runId, pulled, counts, problems));
  } catch (error) {
    return finish('failed', error instanceof Error && 'code' in error ? error.message : 'The sync could not be applied. Nothing was changed.');
  }

  if (pushes.length > 0) {
    try {
      const result = await adapter.pushMembers(refOf(connection), pushes.map((pending) => pending.push));
      const done = new Set(result.done);
      transact(() => {
        for (const pending of pushes) {
          if (done.has(pending.push.externalId)) {
            saveRecord(connection, 'members', pending.push.externalId, pending.localId, pending.base);
            counts.pushed! += 1;
          }
        }
      });
      for (const failed of result.failed) problem(problems, counts, 'members', failed.externalId, `The other software refused the change: ${failed.reason.slice(0, 200)}`);
    } catch {
      for (const pending of pushes) problem(problems, counts, 'members', pending.push.externalId, 'The other software did not take our change; it is sent again on the next sync.');
    }
  }
  return finish('succeeded', null);
}

interface PendingPush {
  push: MemberPush;
  localId: string;
  base: FieldValues;
}

function problem(problems: Problem[], counts: Record<string, number>, entity: string, externalId: string, reason: string): void {
  counts.problems! += 1;
  if (problems.length < MAX_PROBLEMS) problems.push({ entity, externalId, reason });
}

function saveRecord(connection: Connection, entity: DataEntity, externalId: string, localId: string, base: FieldValues): void {
  const at = now();
  // Read then write: the tenant scope refuses INSERT ... ON CONFLICT, and a
  // run holds the connection's lease, so no other writer races this record.
  const where = and(
    eq(schema.syncRecords.tenantId, connection.tenantId),
    eq(schema.syncRecords.connectionId, connection.id),
    eq(schema.syncRecords.entity, entity),
    eq(schema.syncRecords.externalId, externalId),
  );
  const existing = db.select({ id: schema.syncRecords.id }).from(schema.syncRecords).where(where).get();
  if (existing) db.update(schema.syncRecords).set({ localId, base, syncedAt: at }).where(eq(schema.syncRecords.id, existing.id)).run();
  else db.insert(schema.syncRecords).values({ id: id('syk'), tenantId: connection.tenantId, connectionId: connection.id, entity, externalId, localId, base, syncedAt: at }).run();
}

function storedBase(connection: Connection, entity: DataEntity, externalId: string): FieldValues | null {
  const record = db
    .select({ base: schema.syncRecords.base })
    .from(schema.syncRecords)
    .where(and(eq(schema.syncRecords.tenantId, connection.tenantId), eq(schema.syncRecords.connectionId, connection.id), eq(schema.syncRecords.entity, entity), eq(schema.syncRecords.externalId, externalId)))
    .get();
  return record?.base ?? null;
}

function raiseConflict(connection: Connection, runId: string | null, entity: DataEntity, externalId: string, localId: string, reason: 'first_link' | 'both_changed', fields: FieldConflict[], theirs: FieldValues): void {
  db.insert(schema.syncConflicts)
    .values({ id: id('syx'), tenantId: connection.tenantId, connectionId: connection.id, entity, externalId, localId, reason, fields, theirs, state: 'open', resolution: null, resolvedByUserId: null, resolvedAt: null, runId, createdAt: now() })
    .run();
}

const blankToNull = (value: string | null | undefined): string | null => {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? null : trimmed;
};

export function memberSyncValues(member: MemberRow): FieldValues {
  return { firstName: member.firstName, lastName: member.lastName || null, dob: member.dob, addressLine: member.addressLine, joinedOn: member.joinedOn };
}

export function membershipSyncValues(membership: MembershipRow): FieldValues {
  return { planId: membership.productId, state: membership.state, startedOn: membership.startedOn, endsOn: membership.endsOn };
}

function applyPull(ctx: RequestContext, connection: Connection, runId: string, pulled: SyncPull, counts: Record<string, number>, problems: Problem[]): PendingPush[] {
  const index = new GymIndex(connection.tenantId);
  const source = connection.externalSource;
  const records = new Map(
    db
      .select()
      .from(schema.syncRecords)
      .where(and(eq(schema.syncRecords.tenantId, connection.tenantId), eq(schema.syncRecords.connectionId, connection.id)))
      .all()
      .map((record) => [key(record.entity, record.externalId), record]),
  );
  const held = new Set(
    db
      .select({ entity: schema.syncConflicts.entity, externalId: schema.syncConflicts.externalId })
      .from(schema.syncConflicts)
      .where(and(eq(schema.syncConflicts.tenantId, connection.tenantId), eq(schema.syncConflicts.connectionId, connection.id), eq(schema.syncConflicts.state, 'open')))
      .all()
      .map((row) => key(row.entity, row.externalId)),
  );
  const actorName = `Sync: ${connection.label}`;
  const reason = `Synced from ${connection.label}`;
  const pushes: PendingPush[] = [];
  const touched = new Set<string>();

  const memberOf = (externalId: string): MemberRow | null => {
    const record = records.get(key('members', externalId));
    if (record) {
      const member = index.members.get(record.localId);
      return member && !member.deletedAt && !member.mergedIntoId ? member : null;
    }
    return index.member(source, externalId);
  };

  /* Members: two-way on profile fields. */
  const seenMembers = new Set<string>();
  for (const their of pulled.members) {
    if (seenMembers.has(their.externalId)) {
      problem(problems, counts, 'members', their.externalId, 'Sent twice in one sync; the first was used.');
      continue;
    }
    seenMembers.add(their.externalId);
    const recordKey = key('members', their.externalId);
    if (held.has(recordKey)) {
      counts.held! += 1;
      continue;
    }
    const theirs: FieldValues = Object.fromEntries(MEMBER_SYNC_FIELDS.map((field) => [field, blankToNull(their[field])]));
    const fieldProblems = checkMemberFields(theirs as Values);
    if (fieldProblems.length) {
      problem(problems, counts, 'members', their.externalId, fieldProblems.join(' '));
      continue;
    }
    const record = records.get(recordKey);
    const local = memberOf(their.externalId);
    if (!local) {
      if (record) {
        problem(problems, counts, 'members', their.externalId, 'The member linked to this record no longer exists here.');
        continue;
      }
      const email = blankToNull(their.email);
      const phone = blankToNull(their.phone);
      const contactProblems = checkMemberFields({ email, phone });
      if (!email && !phone) contactProblems.push('No email or phone to create the member with.');
      if (contactProblems.length) {
        problem(problems, counts, 'members', their.externalId, contactProblems.join(' '));
        continue;
      }
      if (index.contactTaken(email, phone)) {
        problem(problems, counts, 'members', their.externalId, 'A phone or email of this member already belongs to someone here. Nothing is merged automatically.');
        continue;
      }
      try {
        // Plan limit (S03): each member a sync creates counts, and a full plan stops creation, not the run.
        assertWithinLimit(connection.tenantId, 'activeMembers');
      } catch {
        problem(problems, counts, 'members', their.externalId, 'The gym\'s plan limit on active members is reached; this member was not created.');
        continue;
      }
      const member = createMember(ctx, index, { branchId: connection.branchId, source, externalId: their.externalId, values: { ...theirs, email, phone } });
      audit(ctx, { action: 'member.synced', entityType: 'member', entityId: member.id, entityLabel: member.memberNo, branchId: member.homeBranchId, after: { connectionId: connection.id, externalId: their.externalId, created: true } });
      saveRecord(connection, 'members', their.externalId, member.id, theirs);
      touched.add(member.id);
      counts.created! += 1;
      continue;
    }
    const plan = planSync(MEMBER_SYNC_FIELDS, record?.base ?? null, memberSyncValues(local), theirs, { twoWay: true });
    if (plan.kind === 'conflict') {
      raiseConflict(connection, runId, 'members', their.externalId, local.id, plan.reason, plan.conflicts, theirs);
      counts.conflicts! += 1;
      continue;
    }
    if (Object.keys(plan.pull).length) {
      const before = Object.fromEntries(Object.keys(plan.pull).map((field) => [field, memberSyncValues(local)[field] ?? null]));
      updateMember(ctx, index, local, plan.pull as Values);
      audit(ctx, { action: 'member.synced', entityType: 'member', entityId: local.id, entityLabel: local.memberNo, branchId: local.homeBranchId, before, after: { ...plan.pull, connectionId: connection.id } });
      touched.add(local.id);
      counts.updated! += 1;
    }
    if (Object.keys(plan.push).length) {
      // Remember the old agreed values for the pushed fields until the other side confirms.
      const pending = { ...plan.base };
      for (const field of Object.keys(plan.push)) pending[field] = record?.base[field] ?? null;
      saveRecord(connection, 'members', their.externalId, local.id, pending);
      pushes.push({ push: { externalId: their.externalId, values: plan.push }, localId: local.id, base: plan.base });
    } else {
      saveRecord(connection, 'members', their.externalId, local.id, plan.base);
    }
    if (plan.kind === 'in_sync') counts.unchanged! += 1;
  }

  /* Memberships: come in only. */
  const seenMemberships = new Set<string>();
  for (const their of pulled.memberships) {
    if (seenMemberships.has(their.externalId)) {
      problem(problems, counts, 'memberships', their.externalId, 'Sent twice in one sync; the first was used.');
      continue;
    }
    seenMemberships.add(their.externalId);
    const recordKey = key('memberships', their.externalId);
    if (held.has(recordKey)) {
      counts.held! += 1;
      continue;
    }
    const member = memberOf(their.memberExternalId);
    if (!member) {
      problem(problems, counts, 'memberships', their.externalId, 'Its member is not here yet.');
      continue;
    }
    const product = resolvePlan(index.products, connection.planMap, null, their.plan);
    if (!product) {
      problem(problems, counts, 'memberships', their.externalId, `Plan "${their.plan.slice(0, 100)}" is not mapped to a plan here.`);
      continue;
    }
    const state = resolveState({}, their.state);
    if (!state) {
      problem(problems, counts, 'memberships', their.externalId, `State "${their.state.slice(0, 40)}" is not one we take.`);
      continue;
    }
    if (!validDay(their.startedOn) || (their.endsOn && (!validDay(their.endsOn) || their.endsOn < their.startedOn))) {
      problem(problems, counts, 'memberships', their.externalId, 'Its dates are not valid.');
      continue;
    }
    const theirs: FieldValues = { planId: product.id, state, startedOn: their.startedOn, endsOn: their.endsOn };
    const record = records.get(recordKey);
    const local = record ? index.memberships.get(record.localId) ?? null : index.membership(source, their.externalId);
    if (local && local.memberId !== member.id) {
      problem(problems, counts, 'memberships', their.externalId, 'Linked here to another member.');
      continue;
    }
    const current = ['active', 'frozen'].includes(state) ? index.currentMembership(member.id, local?.id) : null;
    if (!local) {
      if (current) {
        problem(problems, counts, 'memberships', their.externalId, 'The member already has a current plan here.');
        continue;
      }
      const membership = createMembership(ctx, index, { member, product, state, startedOn: their.startedOn, endsOn: their.endsOn, source, externalId: their.externalId, actorName, reason });
      saveRecord(connection, 'memberships', their.externalId, membership.id, theirs);
      touched.add(member.id);
      counts.created! += 1;
      continue;
    }
    const plan = planSync(MEMBERSHIP_SYNC_FIELDS, record?.base ?? null, membershipSyncValues(local), theirs, { twoWay: false });
    if (plan.kind === 'conflict') {
      raiseConflict(connection, runId, 'memberships', their.externalId, local.id, plan.reason, plan.conflicts, theirs);
      counts.conflicts! += 1;
      continue;
    }
    if (Object.keys(plan.pull).length) {
      if (plan.pull.state && current) {
        problem(problems, counts, 'memberships', their.externalId, 'The member already has a current plan here.');
        continue;
      }
      updateMembership(ctx, index, local, {
        product: plan.pull.planId ? product : null,
        state: plan.pull.state ?? null,
        startedOn: plan.pull.startedOn ?? null,
        endsOn: 'endsOn' in plan.pull ? plan.pull.endsOn ?? null : undefined,
        actorName,
        reason,
      });
      touched.add(member.id);
      counts.updated! += 1;
    } else counts.unchanged! += 1;
    saveRecord(connection, 'memberships', their.externalId, local.id, plan.base);
  }

  /* Visits: come in only, and once. */
  const tz = branchTimeZone(connection.tenantId, connection.branchId);
  const existing = checkInsBySource(connection.tenantId, source, [...new Set(pulled.attendance.map((visit) => visit.externalId))]);
  const seenVisits = new Set<string>();
  for (const their of pulled.attendance) {
    if (existing.has(their.externalId) || seenVisits.has(their.externalId)) {
      counts.unchanged! += 1;
      continue;
    }
    seenVisits.add(their.externalId);
    const member = memberOf(their.memberExternalId);
    if (!member) {
      problem(problems, counts, 'attendance', their.externalId, 'Its member is not here yet.');
      continue;
    }
    const enteredAt = parseInstant(their.enteredAt, tz);
    const exitedAt = their.exitedAt ? parseInstant(their.exitedAt, tz) : null;
    const timeProblem = enteredAt === null || (their.exitedAt && exitedAt === null) ? 'Its times are not valid.' : checkVisitTimes(enteredAt, exitedAt);
    if (timeProblem || enteredAt === null) {
      problem(problems, counts, 'attendance', their.externalId, timeProblem ?? 'Its times are not valid.');
      continue;
    }
    createAttendance(ctx, { member, branchId: connection.branchId, enteredAt, exitedAt, source, externalId: their.externalId });
    counts.created! += 1;
  }

  for (const memberId of touched) profileChanged(ctx, memberId, index.members.get(memberId)?.homeBranchId ?? connection.branchId);
  return pushes;
}

/* ——— Conflict queue ——————————————————————————————————————————— */

function labelFor(tenantId: string, conflictRow: ConflictRow): string {
  if (conflictRow.entity === 'members') {
    const member = db.select({ firstName: schema.members.firstName, lastName: schema.members.lastName, memberNo: schema.members.memberNo }).from(schema.members).where(and(eq(schema.members.tenantId, tenantId), eq(schema.members.id, conflictRow.localId))).get();
    return member ? `${member.firstName} ${member.lastName}`.trim() + ` (${member.memberNo})` : conflictRow.externalId;
  }
  const row = db
    .select({ productName: schema.memberships.productName, firstName: schema.members.firstName, lastName: schema.members.lastName })
    .from(schema.memberships)
    .innerJoin(schema.members, eq(schema.members.id, schema.memberships.memberId))
    .where(and(eq(schema.memberships.tenantId, tenantId), eq(schema.memberships.id, conflictRow.localId)))
    .get();
  return row ? `${row.productName}, ${`${row.firstName} ${row.lastName}`.trim()}` : conflictRow.externalId;
}

function conflictView(tenantId: string, row: ConflictRow, connectionLabel: string): SyncConflictView {
  return {
    id: row.id,
    connectionId: row.connectionId,
    connectionLabel,
    entity: row.entity as DataEntity,
    externalId: row.externalId,
    localId: row.localId,
    label: labelFor(tenantId, row),
    reason: row.reason as SyncConflictView['reason'],
    fields: row.fields,
    state: row.state as SyncConflictView['state'],
    resolution: row.resolution as SyncConflictView['resolution'],
    createdAt: new Date(row.createdAt).toISOString(),
    resolvedAt: row.resolvedAt ? new Date(row.resolvedAt).toISOString() : null,
  };
}

export function listConflicts(ctx: RequestContext, state: 'open' | 'resolved' | 'dismissed' = 'open'): SyncConflictView[] {
  requirePermission(ctx, 'data.sync');
  const scope = branchScope(ctx);
  const connections = db.select().from(schema.syncConnections).where(eq(schema.syncConnections.tenantId, ctx.tenantId)).all().filter((connection) => scope.includes(connection.branchId));
  if (connections.length === 0) return [];
  const labels = new Map(connections.map((connection) => [connection.id, connection.label]));
  return db
    .select()
    .from(schema.syncConflicts)
    .where(and(eq(schema.syncConflicts.tenantId, ctx.tenantId), eq(schema.syncConflicts.state, state), inArray(schema.syncConflicts.connectionId, [...labels.keys()])))
    .orderBy(desc(schema.syncConflicts.createdAt))
    .limit(200)
    .all()
    .map((row) => conflictView(ctx.tenantId, row, labels.get(row.connectionId)!));
}

function loadConflict(ctx: RequestContext, conflictId: string): { row: ConflictRow; connection: Connection } {
  requirePermission(ctx, 'data.sync');
  const row = db.select().from(schema.syncConflicts).where(and(eq(schema.syncConflicts.tenantId, ctx.tenantId), eq(schema.syncConflicts.id, conflictId))).get();
  if (!row) throw notFound('That conflict');
  const connection = loadConnection(ctx, row.connectionId);
  if (row.state !== 'open') throw conflict('This conflict was already closed.');
  return { row, connection };
}

/**
 * Applies a person's answer to a conflict. For members, values kept from our
 * side are sent to the other software first; if it refuses, nothing changes
 * here and the conflict stays open. Memberships only come in, so keeping
 * ours writes nothing there and takes their value as the agreed point.
 */
export async function resolveConflict(ctx: RequestContext, conflictId: string, raw: unknown): Promise<SyncConflictView> {
  const { row, connection } = loadConflict(ctx, conflictId);
  const input = SyncConflictResolution.parse(raw);
  const entity = row.entity as DataEntity;
  if (entity !== 'members' && entity !== 'memberships') throw conflict('Only member and membership conflicts can be resolved.');

  const index = new GymIndex(ctx.tenantId);
  const member = entity === 'members' ? index.members.get(row.localId) : null;
  const membership = entity === 'memberships' ? index.memberships.get(row.localId) : null;
  if ((entity === 'members' && (!member || member.deletedAt || member.mergedIntoId)) || (entity === 'memberships' && !membership)) {
    throw conflict('The record here no longer exists. Dismiss this conflict instead.');
  }
  const ours = member ? memberSyncValues(member) : membershipSyncValues(membership!);
  const fields: FieldConflict[] = row.fields.map((field) => ({ ...field, ours: ours[field.field] ?? null }));
  const choices: Record<string, 'ours' | 'theirs'> =
    input.resolution === 'merge' ? input.choices : Object.fromEntries(fields.map((field) => [field.field, input.resolution === 'keep_ours' ? 'ours' : 'theirs']));
  let resolved: ReturnType<typeof resolveConflictFields>;
  try {
    resolved = resolveConflictFields(fields, choices);
  } catch (error) {
    throw invalid(error instanceof Error ? error.message : 'Choose a value for every field.');
  }
  const twoWay = entity === 'members';
  const push = twoWay ? resolved.push : {};
  // One-way: keeping ours means their value becomes the agreed point, so the record is not raised again.
  const agreed: FieldValues = twoWay ? resolved.base : Object.fromEntries(fields.map((field) => [field.field, field.theirs]));
  // Fields that were not in conflict keep the last agreed value, so the next
  // sync moves them as usual; a first link had none, and they matched.
  const base: FieldValues = { ...(storedBase(connection, entity, row.externalId) ?? row.theirs), ...agreed };

  if (entity === 'members') {
    const problems = checkMemberFields(resolved.pull as Values);
    if (problems.length) throw invalid(problems.join(' '));
  } else if (resolved.pull.state && ['active', 'frozen'].includes(resolved.pull.state) && index.currentMembership(membership!.memberId, membership!.id)) {
    throw conflict('The member already has another current plan here.');
  }
  const product = entity === 'memberships' && resolved.pull.planId ? index.products.find((candidate) => candidate.id === resolved.pull.planId) ?? null : null;
  if (entity === 'memberships' && resolved.pull.planId && !product) throw conflict('Their plan is no longer one of this gym\'s plans.');

  if (Object.keys(push).length) {
    const adapter = syncAdapterFor(connection.adapter);
    let result;
    try {
      result = await adapter.pushMembers(refOf(connection), [{ externalId: row.externalId, values: push }]);
    } catch {
      throw conflict('The other software did not answer. Nothing was changed; try again later.');
    }
    if (!result.done.includes(row.externalId)) throw conflict(`The other software refused the change: ${result.failed[0]?.reason.slice(0, 200) ?? 'no reason given'}. Nothing was changed here.`);
  }

  transact(() => {
    const still = db.select({ state: schema.syncConflicts.state }).from(schema.syncConflicts).where(eq(schema.syncConflicts.id, row.id)).get();
    if (still?.state !== 'open') throw conflict('This conflict was already closed.');
    if (Object.keys(resolved.pull).length) {
      if (member) updateMember(ctx, index, member, resolved.pull as Values);
      else
        updateMembership(ctx, index, membership!, {
          product,
          state: resolved.pull.state ?? null,
          startedOn: resolved.pull.startedOn ?? null,
          endsOn: 'endsOn' in resolved.pull ? resolved.pull.endsOn ?? null : undefined,
          actorName: ctx.name,
          reason: `Sync conflict resolved (${connection.label})`,
        });
    }
    saveRecord(connection, entity, row.externalId, row.localId, base);
    db.update(schema.syncConflicts)
      .set({ state: 'resolved', resolution: input.resolution, resolvedByUserId: ctx.userId, resolvedAt: now() })
      .where(eq(schema.syncConflicts.id, row.id))
      .run();
    audit(ctx, {
      action: 'sync_conflict.resolved',
      entityType: entity === 'members' ? 'member' : 'membership',
      entityId: row.localId,
      entityLabel: labelFor(ctx.tenantId, row),
      branchId: connection.branchId,
      before: ours,
      after: { resolution: input.resolution, pulled: resolved.pull, pushed: push, conflictId: row.id },
    });
  });
  if (member && Object.keys(resolved.pull).length) profileChanged(ctx, member.id, member.homeBranchId);
  const updated = db.select().from(schema.syncConflicts).where(eq(schema.syncConflicts.id, row.id)).get()!;
  return conflictView(ctx.tenantId, updated, connection.label);
}

/** Closes a conflict without writing either side. Their values become the agreed point. */
export function dismissConflict(ctx: RequestContext, conflictId: string): SyncConflictView {
  const { row, connection } = loadConflict(ctx, conflictId);
  transact(() => {
    const exists =
      row.entity === 'members'
        ? db.select({ id: schema.members.id }).from(schema.members).where(and(eq(schema.members.tenantId, ctx.tenantId), eq(schema.members.id, row.localId))).get()
        : db.select({ id: schema.memberships.id }).from(schema.memberships).where(and(eq(schema.memberships.tenantId, ctx.tenantId), eq(schema.memberships.id, row.localId))).get();
    if (exists) {
      const agreed = Object.fromEntries(row.fields.map((field) => [field.field, field.theirs]));
      saveRecord(connection, row.entity as DataEntity, row.externalId, row.localId, { ...(storedBase(connection, row.entity as DataEntity, row.externalId) ?? row.theirs), ...agreed });
    }
    db.update(schema.syncConflicts).set({ state: 'dismissed', resolution: null, resolvedByUserId: ctx.userId, resolvedAt: now() }).where(eq(schema.syncConflicts.id, row.id)).run();
    audit(ctx, { action: 'sync_conflict.dismissed', entityType: 'sync_conflict', entityId: row.id, entityLabel: row.externalId, branchId: connection.branchId, before: { state: 'open' }, after: { state: 'dismissed' } });
  });
  const updated = db.select().from(schema.syncConflicts).where(eq(schema.syncConflicts.id, row.id)).get()!;
  return conflictView(ctx.tenantId, updated, connection.label);
}
