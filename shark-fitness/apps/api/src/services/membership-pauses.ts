import { and, desc, eq, inArray } from 'drizzle-orm';
import { channels, type PauseRecord, type PauseWallet } from '@shark/contracts';
import {
  bookingsInPause,
  daysBetween,
  pauseIsDue,
  pauseStartOutcome,
  pauseWallet,
  pauseWindow,
  planEarlyResume,
  planPause,
  startOfZonedDay,
} from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchTimeZone } from '../lib/branch-time.js';
import type { RequestContext } from '../lib/context.js';
import { AppError, notFound } from '../lib/errors.js';
import { emit } from '../lib/events.js';
import { id } from '../lib/ids.js';
import { iso, isoDate, now } from '../lib/time.js';
import { LIVE_BOOKING_STATES, releaseBookingWithoutFault } from './schedule.js';
import { assertNotDependent, isLinkedMembership } from './family-links.js';

/**
 * The pause-days wallet (S04, PRD-v3 §5).
 *
 * A plan grants pause days per term (`freeze.maxDaysPerTerm`, from the frozen
 * product snapshot, so a catalogue edit never changes what a member bought).
 * Days are spent when a pause starts and held while one is scheduled; an early
 * resume gives the unused days back. A pause chosen "from" a day starts at the
 * end of that day in the branch's own zone.
 *
 * Where a pause is running the membership is `frozen` with the same dates in
 * `freeze_started_on`/`freeze_ends_on`, so access, booking and date
 * reconciliation keep reading the one place they always have.
 */

type MembershipRow = typeof schema.memberships.$inferSelect;
type MemberRow = typeof schema.members.$inferSelect;
type PauseRow = typeof schema.membershipPauses.$inferSelect;

const LIVE_PAUSE_STATES = ['scheduled', 'active'] as const;
const CURRENT_STATES = ['active', 'frozen', 'grace', 'cancel_scheduled', 'pending_payment', 'suspended'];

export type PauseSource = 'staff' | 'member';

/** Refusals carry the domain's code, so a client can say exactly why. */
export function refusal(message: string, code: string): AppError {
  return new AppError('PRECONDITION_FAILED', message, { details: { code } });
}

/** Rows written for the scheduler have no person behind them. */
export function actorOf(ctx: RequestContext): { actorId: string | null; actorName: string } {
  return { actorId: ctx.userId === 'system' ? null : ctx.userId, actorName: ctx.name };
}

export function systemContext(tenantId: string, name = 'System'): RequestContext {
  return {
    requestId: id('job'),
    sessionId: 'system',
    authMethod: 'reader',
    tenantId,
    userId: 'system',
    memberId: null,
    staffId: null,
    role: 'owner',
    name,
    branchIds: [],
    activeBranchId: null,
    permissions: [],
    ip: 'system',
    userAgent: 'scheduler',
    impersonatorId: null,
  };
}

/** The member's membership that is not over yet, newest first. */
export function currentMembership(tenantId: string, memberId: string): MembershipRow | undefined {
  return db
    .select()
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.tenantId, tenantId),
        eq(schema.memberships.memberId, memberId),
        inArray(schema.memberships.state, CURRENT_STATES),
      ),
    )
    .orderBy(desc(schema.memberships.updatedAt), desc(schema.memberships.id))
    .get();
}

function requireCurrentMembership(tenantId: string, memberId: string): MembershipRow {
  const membership = currentMembership(tenantId, memberId);
  if (!membership) throw notFound('A current membership');
  return membership;
}

function pausesOf(tenantId: string, membershipId: string): PauseRow[] {
  return db
    .select()
    .from(schema.membershipPauses)
    .where(and(eq(schema.membershipPauses.tenantId, tenantId), eq(schema.membershipPauses.membershipId, membershipId)))
    .orderBy(desc(schema.membershipPauses.createdAt), desc(schema.membershipPauses.id))
    .all();
}

/** Days held by a scheduled pause that has not started. */
export function reservedPauseDays(tenantId: string, membershipId: string): number {
  return pausesOf(tenantId, membershipId).filter((row) => row.state === 'scheduled').reduce((sum, row) => sum + row.days, 0);
}

export function pauseRecord(row: PauseRow): PauseRecord {
  return {
    id: row.id,
    state: row.state as PauseRecord['state'],
    startOn: row.startOn,
    pausedFrom: row.pausedFrom,
    resumesOn: row.resumesOn,
    days: row.days,
    daysUsed: row.daysUsed,
    extendedDays: row.extendedDays,
    effectiveAt: iso(row.effectiveAt),
    override: row.override,
    reason: row.reason,
    source: row.source as PauseRecord['source'],
  };
}

function memberTimeZone(member: MemberRow): string {
  return branchTimeZone(member.tenantId, member.homeBranchId);
}

export function readPauseWallet(member: MemberRow): PauseWallet {
  const membership = requireCurrentMembership(member.tenantId, member.id);
  const pauses = pausesOf(member.tenantId, membership.id);
  const rules = membership.productSnapshot.freeze;
  const reserved = pauses.filter((row) => row.state === 'scheduled').reduce((sum, row) => sum + row.days, 0);
  const figures = pauseWallet(rules, membership.freezeDaysUsed, reserved);
  const timeZone = memberTimeZone(member);
  const current = pauses.find((row) => (LIVE_PAUSE_STATES as readonly string[]).includes(row.state));
  return {
    membershipId: membership.id,
    // A family dependent's membership pauses with the payer's, never alone.
    allowed: rules.allowed && !isLinkedMembership(membership),
    grantedDays: figures.grantedDays,
    usedDays: figures.usedDays,
    reservedDays: figures.reservedDays,
    remainingDays: figures.remainingDays,
    minDaysPerPause: rules.minDaysPerFreeze,
    extendsExpiry: rules.extendsExpiry,
    endsOn: membership.endsOn,
    today: isoDate(now(), timeZone),
    timeZone,
    current: current ? pauseRecord(current) : null,
    history: pauses.map(pauseRecord),
  };
}

function recordEvent(ctx: RequestContext, membership: MembershipRow, from: string, to: string, reason: string, source: string): void {
  db.insert(schema.membershipEvents)
    .values({
      id: id('mev'),
      tenantId: membership.tenantId,
      membershipId: membership.id,
      fromState: from,
      toState: to,
      reason,
      ...actorOf(ctx),
      source,
      effectiveAt: now(),
    })
    .run();
}

/* ——— Schedule, cancel, resume ———————————————————————————————— */

export function schedulePause(
  ctx: RequestContext,
  input: {
    member: MemberRow;
    startOn: string;
    days: number;
    reason: string | null;
    source: PauseSource;
    /** Staff with `membership.override` only; the route checks the permission. */
    overrideReason: string | null;
  },
): { pause: PauseRecord; wallet: PauseWallet; message: string } {
  const { member } = input;
  const membership = requireCurrentMembership(ctx.tenantId, member.id);
  assertNotDependent(membership, 'be paused');
  const timeZone = memberTimeZone(member);
  const today = isoDate(now(), timeZone);
  const pauses = pausesOf(ctx.tenantId, membership.id);
  const reserved = pauses.filter((row) => row.state === 'scheduled').reduce((sum, row) => sum + row.days, 0);
  const hasLivePause = membership.state === 'frozen' || pauses.some((row) => (LIVE_PAUSE_STATES as readonly string[]).includes(row.state));

  const plan = planPause({
    today,
    startOn: input.startOn,
    days: input.days,
    membershipState: membership.state,
    endsOn: membership.endsOn,
    rules: membership.productSnapshot.freeze,
    usedDays: membership.freezeDaysUsed,
    reservedDays: reserved,
    hasLivePause,
    override: input.source === 'staff' && input.overrideReason !== null,
  });
  if (!plan.ok) throw refusal(plan.message, plan.code);

  const row: PauseRow = {
    id: id('mps'),
    tenantId: ctx.tenantId,
    membershipId: membership.id,
    memberId: member.id,
    state: 'scheduled',
    startOn: plan.startOn,
    pausedFrom: plan.pausedFrom,
    resumesOn: plan.resumesOn,
    days: plan.days,
    daysUsed: null,
    extendedDays: 0,
    effectiveAt: startOfZonedDay(plan.pausedFrom, timeZone),
    override: plan.overridden.length > 0,
    overrideReason: plan.overridden.length > 0 ? input.overrideReason : null,
    reason: input.reason,
    source: input.source,
    ...actorOf(ctx),
    startedAt: null,
    endedAt: null,
    createdAt: now(),
    updatedAt: now(),
  };
  const summary = `Pause of ${plan.days} ${plan.days === 1 ? 'day' : 'days'} scheduled after ${plan.startOn}, back on ${plan.resumesOn}`;

  transact(() => {
    db.insert(schema.membershipPauses).values(row).run();
    recordEvent(ctx, membership, membership.state, membership.state, input.reason ? `${summary}: ${input.reason}` : summary, input.source);
    audit(ctx, {
      action: 'membership.pause_scheduled',
      entityType: 'member',
      entityId: member.id,
      entityLabel: membership.productName,
      reason: input.reason,
      after: { pauseId: row.id, startOn: row.startOn, pausedFrom: row.pausedFrom, resumesOn: row.resumesOn, days: row.days },
    });
    if (row.override) {
      // Recorded on its own so an override is never lost inside a schedule entry.
      audit(ctx, {
        action: 'membership.pause_override',
        entityType: 'member',
        entityId: member.id,
        entityLabel: membership.productName,
        reason: input.overrideReason,
        after: { pauseId: row.id, lifted: plan.overridden, days: row.days },
      });
    }
  });

  return {
    pause: pauseRecord(row),
    wallet: readPauseWallet(member),
    message: `Paused from the end of ${plan.startOn}. Access returns on ${plan.resumesOn}.`,
  };
}

export function cancelScheduledPause(
  ctx: RequestContext,
  input: { member: MemberRow; reason: string | null; source: PauseSource },
): { pause: PauseRecord; wallet: PauseWallet; message: string } {
  const membership = requireCurrentMembership(ctx.tenantId, input.member.id);
  const pauses = pausesOf(ctx.tenantId, membership.id);
  const scheduled = pauses.find((row) => row.state === 'scheduled');
  if (!scheduled) {
    if (pauses.some((row) => row.state === 'active') || membership.state === 'frozen') {
      throw refusal('This pause has already started. Resume the membership instead.', 'PAUSE_STARTED');
    }
    throw notFound('A scheduled pause');
  }
  const updated: PauseRow = { ...scheduled, state: 'cancelled', daysUsed: 0, endedAt: now(), updatedAt: now() };
  transact(() => {
    db.update(schema.membershipPauses)
      .set({ state: 'cancelled', daysUsed: 0, endedAt: updated.endedAt, updatedAt: updated.updatedAt })
      .where(and(eq(schema.membershipPauses.id, scheduled.id), eq(schema.membershipPauses.state, 'scheduled')))
      .run();
    const why = `Scheduled pause from ${scheduled.pausedFrom} cancelled`;
    recordEvent(ctx, membership, membership.state, membership.state, input.reason ? `${why}: ${input.reason}` : why, input.source);
    audit(ctx, {
      action: 'membership.pause_cancelled',
      entityType: 'member',
      entityId: input.member.id,
      entityLabel: membership.productName,
      reason: input.reason,
      before: { pauseId: scheduled.id, state: 'scheduled', days: scheduled.days },
      after: { pauseId: scheduled.id, state: 'cancelled' },
    });
  });
  return {
    pause: pauseRecord(updated),
    wallet: readPauseWallet(input.member),
    message: `The pause is cancelled and its ${scheduled.days} ${scheduled.days === 1 ? 'day is' : 'days are'} back in the wallet.`,
  };
}

/**
 * Ends a running pause early. The days not taken go back in the wallet and
 * the extension they bought comes off the end date. Today counts as returned:
 * resuming in the morning gives the member today's access back.
 *
 * Works for a freeze started before the wallet existed too, from the dates on
 * the membership row.
 */
export function resumePause(
  ctx: RequestContext,
  input: { member: MemberRow; reason: string | null; source: PauseSource },
): { state: string; daysReturned: number; endsOn: string | null; wallet: PauseWallet; message: string } {
  const { member } = input;
  const membership = requireCurrentMembership(ctx.tenantId, member.id);
  assertNotDependent(membership, 'be resumed');
  const pauses = pausesOf(ctx.tenantId, membership.id);
  const active = pauses.find((row) => row.state === 'active');
  if (membership.state !== 'frozen') {
    if (pauses.some((row) => row.state === 'scheduled')) {
      throw refusal('This pause has not started yet. Cancel it instead.', 'PAUSE_NOT_STARTED');
    }
    throw refusal('There is no running pause to resume.', 'PAUSE_ALREADY_ENDED');
  }

  const timeZone = memberTimeZone(member);
  const today = isoDate(now(), timeZone);
  const pausedFrom = active?.pausedFrom ?? membership.freezeStartedOn;
  const resumesOn = active?.resumesOn ?? membership.freezeEndsOn;
  let daysReturned = 0;
  let daysUsed = 0;
  let endsOn = membership.endsOn;
  let extendedDays = active?.extendedDays ?? 0;
  if (pausedFrom && resumesOn) {
    const days = active?.days ?? Math.max(0, daysBetween(pausedFrom, resumesOn));
    if (!active) extendedDays = membership.productSnapshot.freeze.extendsExpiry ? days : 0;
    const outcome = planEarlyResume({ pausedFrom, resumesOn, days, today, endsOn: membership.endsOn, extendedDays });
    if (!outcome.ok) throw refusal(outcome.message, outcome.code);
    daysReturned = outcome.daysReturned;
    daysUsed = outcome.daysUsed;
    endsOn = outcome.endsOn;
    extendedDays = outcome.extendedDays;
  }
  const freezeDaysUsed = Math.max(0, membership.freezeDaysUsed - daysReturned);
  const why = daysReturned > 0
    ? `Resumed early; ${daysReturned} pause ${daysReturned === 1 ? 'day' : 'days'} returned`
    : 'Resumed early';

  transact(() => {
    db.update(schema.memberships)
      .set({
        state: 'active',
        endsOn,
        freezeDaysUsed,
        freezeStartedOn: null,
        freezeEndsOn: null,
        updatedAt: now(),
        version: membership.version + 1,
      })
      .where(eq(schema.memberships.id, membership.id))
      .run();
    if (active) {
      db.update(schema.membershipPauses)
        .set({ state: 'resumed_early', daysUsed, extendedDays, endedAt: now(), updatedAt: now() })
        .where(eq(schema.membershipPauses.id, active.id))
        .run();
    }
    db.update(schema.members).set({ lifecycle: 'active', updatedAt: now() }).where(eq(schema.members.id, member.id)).run();
    recordEvent(ctx, membership, 'frozen', 'active', input.reason ? `${why}: ${input.reason}` : why, input.source);
    audit(ctx, {
      action: 'membership.pause_resumed',
      entityType: 'member',
      entityId: member.id,
      entityLabel: membership.productName,
      reason: input.reason,
      before: { state: 'frozen', endsOn: membership.endsOn, freezeDaysUsed: membership.freezeDaysUsed },
      after: { state: 'active', endsOn, freezeDaysUsed, daysReturned },
    });
  });
  emit({
    tenantId: ctx.tenantId,
    channel: channels.member(member.id),
    topic: 'membership.state_changed',
    payload: { membershipId: membership.id, from: 'frozen', to: 'active' },
  });

  const state = db.select({ state: schema.memberships.state }).from(schema.memberships)
    .where(eq(schema.memberships.id, membership.id)).get()?.state ?? 'active';
  return {
    state,
    daysReturned,
    endsOn,
    wallet: readPauseWallet(member),
    message: daysReturned > 0
      ? `Membership is active again. ${daysReturned} pause ${daysReturned === 1 ? 'day was' : 'days were'} returned${endsOn ? ` and it now ends on ${endsOn}` : ''}.`
      : 'Membership is active again.',
  };
}

/* ——— The scheduler side ——————————————————————————————————— */

/**
 * Starts scheduled pauses whose first paused day has begun in the branch's
 * zone. Runs from date reconciliation (every read that reconciles) and its
 * own frequent job, so a pause begins at local midnight, not hours after.
 *
 * Starting a pause spends its days, extends the end date when the plan says
 * so, and gives up the member's bookings for classes inside the pause without
 * fault: credits come back and the freed seats go to the waitlist.
 */
export function startDuePauses(options: { memberId?: string; atMs?: number } = {}): number {
  const atMs = options.atMs ?? now();
  const due = db
    .select()
    .from(schema.membershipPauses)
    .where(and(
      eq(schema.membershipPauses.state, 'scheduled'),
      options.memberId ? eq(schema.membershipPauses.memberId, options.memberId) : undefined,
    ))
    .all();
  let started = 0;
  for (const pause of due) {
    const member = db.select().from(schema.members).where(eq(schema.members.id, pause.memberId)).get();
    const membership = db.select().from(schema.memberships).where(eq(schema.memberships.id, pause.membershipId)).get();
    if (!member || !membership) continue;
    const timeZone = memberTimeZone(member);
    const today = isoDate(atMs, timeZone);
    if (!pauseIsDue(pause.pausedFrom, today)) continue;
    const ctx = systemContext(pause.tenantId, 'Pause schedule');

    if (membership.state !== 'active') {
      // The membership ended, was cancelled or was frozen another way first.
      transact(() => {
        db.update(schema.membershipPauses)
          .set({ state: 'cancelled', daysUsed: 0, endedAt: atMs, updatedAt: atMs })
          .where(and(eq(schema.membershipPauses.id, pause.id), eq(schema.membershipPauses.state, 'scheduled')))
          .run();
        recordEvent(ctx, membership, membership.state, membership.state,
          `Scheduled pause not started: the membership was ${membership.state.replace('_', ' ')}`, 'system');
        audit(ctx, {
          action: 'membership.pause_cancelled',
          entityType: 'member',
          entityId: member.id,
          entityLabel: membership.productName,
          reason: `Membership was ${membership.state} when the pause was due`,
          before: { pauseId: pause.id, state: 'scheduled' },
          after: { pauseId: pause.id, state: 'cancelled' },
        });
      });
      continue;
    }

    const outcome = pauseStartOutcome({
      endsOn: membership.endsOn,
      days: pause.days,
      extendsExpiry: membership.productSnapshot.freeze.extendsExpiry,
    });
    const window = pauseWindow(pause, timeZone);
    transact(() => {
      db.update(schema.memberships)
        .set({
          state: 'frozen',
          endsOn: outcome.endsOn,
          freezeDaysUsed: membership.freezeDaysUsed + pause.days,
          freezeStartedOn: pause.pausedFrom,
          freezeEndsOn: pause.resumesOn,
          updatedAt: atMs,
          version: membership.version + 1,
        })
        .where(eq(schema.memberships.id, membership.id))
        .run();
      db.update(schema.membershipPauses)
        .set({ state: 'active', extendedDays: outcome.extendedDays, startedAt: atMs, updatedAt: atMs })
        .where(eq(schema.membershipPauses.id, pause.id))
        .run();
      db.update(schema.members).set({ lifecycle: 'frozen', updatedAt: atMs }).where(eq(schema.members.id, member.id)).run();
      recordEvent(ctx, membership, 'active', 'frozen', `Scheduled pause started, back on ${pause.resumesOn}`, 'system');
      audit(ctx, {
        action: 'membership.pause_started',
        entityType: 'member',
        entityId: member.id,
        entityLabel: membership.productName,
        before: { state: 'active', endsOn: membership.endsOn, freezeDaysUsed: membership.freezeDaysUsed },
        after: { state: 'frozen', endsOn: outcome.endsOn, freezeDaysUsed: membership.freezeDaysUsed + pause.days },
      });

      const live = db
        .select({ booking: schema.bookings, session: schema.classSessions })
        .from(schema.bookings)
        .innerJoin(schema.classSessions, eq(schema.classSessions.id, schema.bookings.sessionId))
        .where(and(
          eq(schema.bookings.tenantId, pause.tenantId),
          eq(schema.bookings.memberId, member.id),
          inArray(schema.bookings.state, [...LIVE_BOOKING_STATES]),
        ))
        .all()
        .map((row) => ({ ...row, startsAt: row.session.startsAt }));
      for (const row of bookingsInPause(live, window, atMs)) {
        releaseBookingWithoutFault(ctx, row.booking, row.session, 'Membership paused', atMs);
      }
    });
    emit({
      tenantId: pause.tenantId,
      channel: channels.member(member.id),
      topic: 'membership.state_changed',
      payload: { membershipId: membership.id, from: 'active', to: 'frozen' },
    });
    started += 1;
  }
  return started;
}

/** Running pauses whose membership is no longer frozen ran their full course. */
export function completeEndedPauses(memberId?: string): number {
  const running = db
    .select({ pause: schema.membershipPauses, state: schema.memberships.state })
    .from(schema.membershipPauses)
    .innerJoin(schema.memberships, eq(schema.memberships.id, schema.membershipPauses.membershipId))
    .where(and(
      eq(schema.membershipPauses.state, 'active'),
      memberId ? eq(schema.membershipPauses.memberId, memberId) : undefined,
    ))
    .all();
  let completed = 0;
  for (const { pause, state } of running) {
    if (state === 'frozen') continue;
    db.update(schema.membershipPauses)
      .set({ state: 'completed', daysUsed: pause.days, endedAt: now(), updatedAt: now() })
      .where(and(eq(schema.membershipPauses.id, pause.id), eq(schema.membershipPauses.state, 'active')))
      .run();
    completed += 1;
  }
  return completed;
}
