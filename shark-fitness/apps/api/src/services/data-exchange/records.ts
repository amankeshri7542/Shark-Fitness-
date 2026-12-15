import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { IMPORTABLE_MEMBERSHIP_STATES, NATIVE_SOURCE, type DataEntity } from '@shark/contracts/data-exchange';
import { ContactPhone } from '@shark/contracts';
import type { Product } from '@shark/contracts';
import { db, schema } from '../../db/client.js';
import type { RequestContext } from '../../lib/context.js';
import { id, initialsOf, normalizeEmail, normalizePhone } from '../../lib/ids.js';
import { DAY, isoDate, localClockOnDay, now } from '../../lib/time.js';
import { branchTimeZone } from '../../lib/branch-time.js';
import { emitIntegrationEvent } from '../integration-events.js';

/* ============================================================================
   S09 data exchange: the records an import or a sync reads and writes, in one
   place, so the CSV import and every sync adapter judge and apply a row the
   same way.

   - A record is found by `(external_source, external_id)` within the gym.
     Under the native source (`shark`) the external id is our own id: the row
     is one an export of ours wrote, and it is matched by id, never created.
   - Values travel as strings (or null), in the shape of the export's columns,
     so "did anything change" is a string comparison both ways.
   - Contacts (email, phone) are set when a member is created and never
     changed by an import or a sync: changing the address an account signs in
     with is Correct identity on the member's page, with its own step-up.
   - Records made here (source `shark`) may have their profile fields
     corrected by import; their memberships and visits are compared only.
     Money and plan changes of our own records go through billing.
   ========================================================================= */

export type Values = Record<string, string | null>;

/** Member fields an import or a sync may change on an existing member. */
export const MEMBER_UPDATABLE = ['firstName', 'lastName', 'dob', 'addressLine', 'joinedOn'] as const;
export const MEMBER_CONTACT = ['email', 'phone'] as const;
export const MEMBERSHIP_COMPARED = ['planId', 'state', 'startedOn', 'endsOn'] as const;
export const ATTENDANCE_COMPARED = ['enteredAt', 'exitedAt'] as const;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function validDay(value: string): boolean {
  if (!ISO_DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value && value >= '1900-01-01' && value <= '2200-12-31';
}

/** A cell as a value: trimmed, and empty means null. */
export function cell(value: string | null | undefined): string | null {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? null : trimmed;
}

/* ——— Member ———————————————————————————————————————————————— */

export type MemberRow = typeof schema.members.$inferSelect;
export type MembershipRow = typeof schema.memberships.$inferSelect;
export type CheckInRow = typeof schema.checkIns.$inferSelect;

export function memberValues(member: MemberRow): Values {
  return {
    firstName: member.firstName,
    lastName: member.lastName || null,
    email: member.email,
    phone: member.phone,
    dob: member.dob,
    addressLine: member.addressLine,
    joinedOn: member.joinedOn,
  };
}

const SingleLine = (max: number) =>
  z
    .string()
    .max(max)
    .refine((s) => [...s].every((char) => char.charCodeAt(0) >= 32), 'Use a single line.');

/** Checks the member fields a row brings. Only fields present are checked. */
export function checkMemberFields(values: Values): string[] {
  const problems: string[] = [];
  const check = (field: string, schema: z.ZodTypeAny) => {
    const value = values[field];
    if (value === undefined || value === null) return;
    const parsed = schema.safeParse(value);
    if (!parsed.success) problems.push(`${field}: ${parsed.error.issues[0]?.message ?? 'not valid'}`);
  };
  check('firstName', SingleLine(100));
  check('lastName', SingleLine(100));
  check('email', z.string().email('Enter an email address.').max(254));
  check('phone', ContactPhone);
  check('addressLine', z.string().max(500));
  if (values.dob && (!validDay(values.dob) || values.dob > isoDate(now(), 'UTC'))) problems.push('dob: Use YYYY-MM-DD, not in the future.');
  if (values.joinedOn && !validDay(values.joinedOn)) problems.push('joinedOn: Use YYYY-MM-DD.');
  if ('firstName' in values && !values.firstName) problems.push('firstName: Required.');
  return problems;
}

/* ——— Membership ————————————————————————————————————————————— */

export function membershipValues(membership: MembershipRow): Values {
  return {
    planId: membership.productId,
    plan: membership.productName,
    state: membership.state,
    startedOn: membership.startedOn,
    endsOn: membership.endsOn,
  };
}

export type ProductRow = typeof schema.products.$inferSelect;

/**
 * Finds the plan a row means: our product id first, then the gym's own
 * mapping of the other software's label, then a membership plan with exactly
 * that name (case ignored). Null when none, or when a name fits two plans.
 */
export function resolvePlan(products: ProductRow[], planMap: Record<string, string>, planId: string | null, label: string | null): ProductRow | null {
  if (planId) return products.find((product) => product.id === planId) ?? null;
  if (!label) return null;
  const mapped = planMap[label] ?? Object.entries(planMap).find(([key]) => key.toLowerCase() === label.toLowerCase())?.[1];
  if (mapped) return products.find((product) => product.id === mapped) ?? null;
  const named = products.filter((product) => product.name.trim().toLowerCase() === label.toLowerCase());
  return named.length === 1 ? named[0]! : null;
}

export function resolveState(stateMap: Record<string, string>, label: string | null): string | null {
  if (!label) return null;
  const mapped = stateMap[label] ?? Object.entries(stateMap).find(([key]) => key.toLowerCase() === label.toLowerCase())?.[1] ?? label;
  const state = mapped.trim().toLowerCase();
  return (IMPORTABLE_MEMBERSHIP_STATES as readonly string[]).includes(state) ? state : null;
}

/* ——— Attendance ————————————————————————————————————————————— */

export function attendanceValues(checkIn: CheckInRow): Values {
  return {
    enteredAt: new Date(checkIn.enteredAt).toISOString(),
    exitedAt: checkIn.exitedAt === null ? null : new Date(checkIn.exitedAt).toISOString(),
  };
}

const INSTANT = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?$/;
/** The earliest visit an import takes: older than this is a typo, not history. */
const EARLIEST_VISIT = Date.UTC(2000, 0, 1);

/**
 * A visit time: ISO 8601 with an offset (`2026-03-01T06:30:00Z`), or a
 * branch-local wall clock (`2026-03-01 06:30`) read in the branch's zone.
 * Null when it is not one, is in the future or is before 2000.
 */
export function parseInstant(value: string, timeZone: string): number | null {
  const match = INSTANT.exec(value.trim());
  if (!match) return null;
  const [, day, hour, minute, second = '00', fraction = '0', offset] = match;
  if (!validDay(day!) || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  const ms = Number(fraction.padEnd(3, '0'));
  let at: number;
  if (offset) {
    const zone = offset === 'Z' ? 'Z' : offset.length === 5 ? `${offset.slice(0, 3)}:${offset.slice(3)}` : offset;
    at = Date.parse(`${day}T${hour}:${minute}:${second}.${String(ms).padStart(3, '0')}${zone}`);
  } else {
    at = localClockOnDay(day!, `${hour}:${minute}`, timeZone) + Number(second) * 1000 + ms;
  }
  if (!Number.isFinite(at) || at < EARLIEST_VISIT || at > now() + 5 * 60_000) return null;
  return at;
}

/* ——— The gym's records, read once per run ——————————————————————— */

/**
 * What one run needs to judge its rows without a query per row: the gym's
 * members and the contacts already taken, its membership plans, and the
 * records already linked to the sources in play.
 */
export class GymIndex {
  readonly members = new Map<string, MemberRow>();
  readonly membersByExternal = new Map<string, MemberRow>();
  readonly contacts = new Map<string, Set<string>>();
  readonly products: ProductRow[];
  readonly memberships = new Map<string, MembershipRow>();
  readonly membershipsByExternal = new Map<string, MembershipRow>();
  readonly membershipsByMember = new Map<string, MembershipRow[]>();
  private memberNoNext: number;

  constructor(readonly tenantId: string) {
    const members = db.select().from(schema.members).where(eq(schema.members.tenantId, tenantId)).all();
    for (const member of members) {
      this.members.set(member.id, member);
      if (member.externalSource && member.externalId) this.membersByExternal.set(key(member.externalSource, member.externalId), member);
      this.claimContacts(member.id, member.email, member.phone, member.userId);
    }
    const users = db.select({ id: schema.users.id, email: schema.users.email, phone: schema.users.phone }).from(schema.users).where(eq(schema.users.tenantId, tenantId)).all();
    for (const user of users) this.claimContacts(user.id, user.email, user.phone, null);
    this.products = db
      .select()
      .from(schema.products)
      .where(and(eq(schema.products.tenantId, tenantId), eq(schema.products.kind, 'membership')))
      .all();
    const memberships = db.select().from(schema.memberships).where(eq(schema.memberships.tenantId, tenantId)).all();
    for (const membership of memberships) this.addMembership(membership);
    const max = db
      .select({ max: sql<number>`max(cast(substr(${schema.members.memberNo}, 4) as integer))` })
      .from(schema.members)
      .where(eq(schema.members.tenantId, tenantId))
      .get();
    this.memberNoNext = (max?.max ?? 40000) + 1;
  }

  private claimContacts(ownerId: string, email: string | null, phone: string | null, alias: string | null): void {
    for (const contact of contactKeys(email, phone)) {
      const owners = this.contacts.get(contact) ?? new Set<string>();
      owners.add(ownerId);
      if (alias) owners.add(alias);
      this.contacts.set(contact, owners);
    }
  }

  addMembership(membership: MembershipRow): void {
    this.memberships.set(membership.id, membership);
    if (membership.externalSource && membership.externalId) this.membershipsByExternal.set(key(membership.externalSource, membership.externalId), membership);
    const list = (this.membershipsByMember.get(membership.memberId) ?? []).filter((m) => m.id !== membership.id);
    list.push(membership);
    this.membershipsByMember.set(membership.memberId, list);
  }

  /** A live member, by source and external id (or our id under `shark`). */
  member(source: string, externalId: string): MemberRow | null {
    const member = source === NATIVE_SOURCE ? this.members.get(externalId) : this.membersByExternal.get(key(source, externalId));
    return member && !member.deletedAt && !member.mergedIntoId ? member : null;
  }

  membership(source: string, externalId: string): MembershipRow | null {
    return (source === NATIVE_SOURCE ? this.memberships.get(externalId) : this.membershipsByExternal.get(key(source, externalId))) ?? null;
  }

  /** True when another person in this gym already holds the email or phone. */
  contactTaken(email: string | null, phone: string | null): boolean {
    return contactKeys(email, phone).some((contact) => (this.contacts.get(contact)?.size ?? 0) > 0);
  }

  /** A membership of this member that still counts (not ended), other than `exceptId`. */
  currentMembership(memberId: string, exceptId?: string): MembershipRow | null {
    return (this.membershipsByMember.get(memberId) ?? []).find((m) => m.id !== exceptId && !ENDED.includes(m.state)) ?? null;
  }

  nextMemberNo(): string {
    const memberNo = `SF-${this.memberNoNext}`;
    this.memberNoNext += 1;
    return memberNo;
  }

  addMember(member: MemberRow): void {
    this.members.set(member.id, member);
    if (member.externalSource && member.externalId) this.membersByExternal.set(key(member.externalSource, member.externalId), member);
    this.claimContacts(member.id, member.email, member.phone, member.userId);
  }
}

const ENDED = ['cancelled', 'expired'];

export function key(source: string, externalId: string): string {
  return `${source}\u0000${externalId}`;
}

export function contactKeys(email: string | null, phone: string | null): string[] {
  const out: string[] = [];
  const e = normalizeEmail(email);
  const p = normalizePhone(phone);
  if (e) out.push(`e:${e}`);
  if (p) out.push(`p:${p}`);
  return out;
}

/** Check-ins already linked to one source, by external id. */
export function checkInsBySource(tenantId: string, source: string, externalIds: string[]): Map<string, CheckInRow> {
  const out = new Map<string, CheckInRow>();
  if (externalIds.length === 0) return out;
  if (source === NATIVE_SOURCE) {
    for (let i = 0; i < externalIds.length; i += 500) {
      const rows = db.select().from(schema.checkIns).where(and(eq(schema.checkIns.tenantId, tenantId), inArray(schema.checkIns.id, externalIds.slice(i, i + 500)))).all();
      for (const row of rows) out.set(row.id, row);
    }
    return out;
  }
  for (let i = 0; i < externalIds.length; i += 500) {
    const rows = db
      .select()
      .from(schema.checkIns)
      .where(and(eq(schema.checkIns.tenantId, tenantId), eq(schema.checkIns.externalSource, source), inArray(schema.checkIns.externalId, externalIds.slice(i, i + 500))))
      .all();
    for (const row of rows) out.set(row.externalId!, row);
  }
  return out;
}

/* ——— Writes ——————————————————————————————————————————————— */

/**
 * Makes a member from another software's record: an invited login with no
 * password (activation is issued separately, as for the roster), lifecycle
 * `trial` until a membership says otherwise. Call inside a transaction, after
 * the plan limit was checked for the whole run.
 */
export function createMember(ctx: RequestContext, index: GymIndex, input: { branchId: string; source: string; externalId: string; values: Values }): MemberRow {
  const at = now();
  const userId = id('usr');
  const memberId = id('mbr');
  const firstName = input.values.firstName!.trim();
  const lastName = (input.values.lastName ?? '').trim();
  const name = `${firstName} ${lastName}`.trim();
  const email = normalizeEmail(input.values.email ?? null);
  const phone = input.values.phone?.trim() || null;
  const memberNo = index.nextMemberNo();
  db.insert(schema.users)
    .values({
      id: userId,
      tenantId: ctx.tenantId,
      email,
      phone,
      name,
      initials: initialsOf(name),
      role: 'member',
      accountState: 'invited',
      passwordHash: null,
      preferences: { register: 'predator', theme: 'dark', unitSystem: 'metric', haptics: true, reducedMotion: false },
      lastSeenAt: null,
      createdAt: at,
      updatedAt: at,
    })
    .run();
  const row: MemberRow = {
    id: memberId,
    tenantId: ctx.tenantId,
    userId,
    homeBranchId: input.branchId,
    memberNo,
    firstName,
    lastName,
    initials: initialsOf(name),
    email,
    phone,
    phoneNormalized: normalizePhone(phone),
    emailNormalized: email,
    dob: input.values.dob ?? null,
    minorFlag: false,
    gender: null,
    addressLine: input.values.addressLine ?? null,
    emergencyContact: null,
    lifecycle: 'trial',
    tags: [],
    trainerId: null,
    guardianId: null,
    corporateSponsorId: null,
    memberNotes: null,
    staffNotes: null,
    riskScore: null,
    riskReasons: null,
    joinedOn: input.values.joinedOn ?? isoDate(at, branchTimeZone(ctx.tenantId, input.branchId)),
    lastVisitAt: null,
    mergedIntoId: null,
    sourceLeadId: null,
    referralCode: null,
    externalSource: input.source,
    externalId: input.externalId,
    version: 1,
    createdAt: at,
    updatedAt: at,
    deletedAt: null,
  };
  db.insert(schema.members).values(row).run();
  index.addMember(row);
  emitIntegrationEvent({ tenantId: ctx.tenantId, branchId: input.branchId, type: 'member.created', data: { memberId, memberNo, homeBranchId: input.branchId, lifecycle: 'trial' } });
  return row;
}

/** Applies profile fields (never contacts) to an existing member. */
export function updateMember(ctx: RequestContext, index: GymIndex, member: MemberRow, values: Values): MemberRow {
  const patch: Partial<MemberRow> = {};
  for (const field of MEMBER_UPDATABLE) {
    if (!(field in values)) continue;
    const value = values[field] ?? null;
    if (field === 'firstName') patch.firstName = value ?? member.firstName;
    else if (field === 'lastName') patch.lastName = value ?? '';
    else if (field === 'joinedOn') patch.joinedOn = value ?? member.joinedOn;
    else patch[field] = value;
  }
  const firstName = patch.firstName ?? member.firstName;
  const lastName = patch.lastName ?? member.lastName;
  const next: MemberRow = { ...member, ...patch, initials: initialsOf(`${firstName} ${lastName}`.trim()), version: member.version + 1, updatedAt: now() };
  db.update(schema.members)
    .set({ ...patch, initials: next.initials, version: next.version, updatedAt: next.updatedAt })
    .where(and(eq(schema.members.id, member.id), eq(schema.members.tenantId, ctx.tenantId)))
    .run();
  index.addMember(next);
  return next;
}

/**
 * A membership as the other software holds it. No invoice is raised and the
 * price recorded is 0: the money was handled there, and our billing starts
 * with the next term sold here. Auto-renew is off.
 */
export function createMembership(
  ctx: RequestContext,
  index: GymIndex,
  input: { member: MemberRow; product: ProductRow; state: string; startedOn: string; endsOn: string | null; source: string; externalId: string; actorName: string; reason: string },
): MembershipRow {
  const at = now();
  const row: MembershipRow = {
    id: id('msh'),
    tenantId: ctx.tenantId,
    memberId: input.member.id,
    productId: input.product.id,
    productName: input.product.name,
    productSnapshot: input.product as unknown as Product,
    state: input.state,
    startedOn: input.startedOn,
    endsOn: input.endsOn,
    autoRenew: false,
    priceMinor: 0,
    currency: input.product.currency,
    freezeDaysUsed: 0,
    freezeStartedOn: null,
    freezeEndsOn: null,
    graceEndsOn: null,
    cancelEffectiveOn: null,
    previousMembershipId: null,
    primaryMembershipId: null,
    externalSource: input.source,
    externalId: input.externalId,
    version: 1,
    createdAt: at,
    updatedAt: at,
  };
  db.insert(schema.memberships).values(row).run();
  membershipEvent(ctx, row.id, 'draft', row.state, input.reason, input.actorName);
  index.addMembership(row);
  refreshLifecycle(ctx, index, input.member.id);
  return row;
}

export function updateMembership(
  ctx: RequestContext,
  index: GymIndex,
  membership: MembershipRow,
  input: { product: ProductRow | null; state: string | null; startedOn: string | null; endsOn: string | null | undefined; actorName: string; reason: string },
): MembershipRow {
  const patch: Partial<MembershipRow> = {};
  if (input.product && input.product.id !== membership.productId) {
    patch.productId = input.product.id;
    patch.productName = input.product.name;
    patch.productSnapshot = input.product as unknown as Product;
  }
  if (input.state && input.state !== membership.state) patch.state = input.state;
  if (input.startedOn && input.startedOn !== membership.startedOn) patch.startedOn = input.startedOn;
  if (input.endsOn !== undefined && input.endsOn !== membership.endsOn) patch.endsOn = input.endsOn;
  const next: MembershipRow = { ...membership, ...patch, version: membership.version + 1, updatedAt: now() };
  db.update(schema.memberships)
    .set({ ...patch, version: next.version, updatedAt: next.updatedAt })
    .where(and(eq(schema.memberships.id, membership.id), eq(schema.memberships.tenantId, ctx.tenantId)))
    .run();
  if (patch.state) membershipEvent(ctx, membership.id, membership.state, patch.state, input.reason, input.actorName);
  index.addMembership(next);
  refreshLifecycle(ctx, index, membership.memberId);
  return next;
}

function membershipEvent(ctx: RequestContext, membershipId: string, fromState: string, toState: string, reason: string, actorName: string): void {
  db.insert(schema.membershipEvents)
    .values({
      id: id('mev'),
      tenantId: ctx.tenantId,
      membershipId,
      fromState,
      toState,
      reason,
      actorId: ctx.userId === 'system' ? null : ctx.userId,
      actorName,
      source: ctx.userId === 'system' ? 'system' : 'staff',
      effectiveAt: now(),
    })
    .run();
}

/**
 * The member's lifecycle after imported memberships moved: a current plan
 * makes them active (or frozen), and a trial member whose only plans ended is
 * a former member. Anything else is left alone.
 */
function refreshLifecycle(ctx: RequestContext, index: GymIndex, memberId: string): void {
  const member = index.members.get(memberId);
  if (!member) return;
  const plans = index.membershipsByMember.get(memberId) ?? [];
  let lifecycle = member.lifecycle;
  if (plans.some((m) => ['active', 'grace', 'cancel_scheduled'].includes(m.state))) lifecycle = 'active';
  else if (plans.some((m) => m.state === 'frozen')) lifecycle = 'frozen';
  else if (member.lifecycle === 'trial' && plans.length > 0 && plans.every((m) => ENDED.includes(m.state))) lifecycle = 'former';
  if (lifecycle === member.lifecycle) return;
  db.update(schema.members).set({ lifecycle, updatedAt: now() }).where(and(eq(schema.members.id, memberId), eq(schema.members.tenantId, ctx.tenantId))).run();
  index.members.set(memberId, { ...member, lifecycle });
}

/**
 * A past visit. Recorded as a granted, staff-entered (`manual`) check-in at
 * the run's branch with no visit number, and the member's last visit moves
 * forward if it is newer.
 */
export function createAttendance(ctx: RequestContext, input: { member: MemberRow; branchId: string; enteredAt: number; exitedAt: number | null; source: string; externalId: string }): CheckInRow {
  const row: CheckInRow = {
    id: id('chk'),
    tenantId: ctx.tenantId,
    branchId: input.branchId,
    memberId: input.member.id,
    method: 'manual',
    decision: 'granted',
    enteredAt: input.enteredAt,
    exitedAt: input.exitedAt,
    autoClosed: false,
    overrideById: null,
    overrideByName: null,
    overrideReason: null,
    visitNumber: null,
    externalSource: input.source,
    externalId: input.externalId,
  };
  db.insert(schema.checkIns).values(row).run();
  bumpLastVisit(ctx, input.member.id, input.exitedAt ?? input.enteredAt);
  return row;
}

export function updateAttendance(ctx: RequestContext, checkIn: CheckInRow, enteredAt: number, exitedAt: number | null): void {
  db.update(schema.checkIns)
    .set({ enteredAt, exitedAt })
    .where(and(eq(schema.checkIns.id, checkIn.id), eq(schema.checkIns.tenantId, ctx.tenantId)))
    .run();
  if (checkIn.memberId) bumpLastVisit(ctx, checkIn.memberId, exitedAt ?? enteredAt);
}

function bumpLastVisit(ctx: RequestContext, memberId: string, at: number): void {
  db.update(schema.members)
    .set({ lastVisitAt: at })
    .where(and(eq(schema.members.id, memberId), eq(schema.members.tenantId, ctx.tenantId), sql`coalesce(${schema.members.lastVisitAt}, 0) < ${at}`))
    .run();
}

/** A visit's leaving time is after it started and within a day of it. */
export function checkVisitTimes(enteredAt: number, exitedAt: number | null): string | null {
  if (exitedAt === null) return null;
  if (exitedAt <= enteredAt) return 'exitedAt: Must be after enteredAt.';
  if (exitedAt - enteredAt > DAY) return 'exitedAt: A visit lasts at most a day.';
  return null;
}

/** Entities, for messages. */
export const ENTITY_NOUN: Record<DataEntity, string> = { members: 'member', memberships: 'membership', attendance: 'visit' };
