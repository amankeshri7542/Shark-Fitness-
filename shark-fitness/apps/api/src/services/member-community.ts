import { and, desc, eq, gte, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import {
  LEADERBOARD_CONSENT_PURPOSE,
  normalisePollOptions,
  pollPercentages,
  pollResultsVisible,
  pollState,
  privateRank,
  rankBoard,
  type BoardCandidate,
  type LeaderboardMetric,
} from '@shark/domain';
import type {
  AnnouncementInput,
  LeaderboardView,
  MemberAnnouncementList,
  PollInput,
  PollView,
  PrBoardView,
  StaffAnnouncement,
} from '@shark/contracts';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchScope, requireBranch, requirePermission, type RequestContext } from '../lib/context.js';
import { AppError, conflict, forbidden, invalid, notFound } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { DAY, isoDate, now, startOfLocalDay } from '../lib/time.js';
import { branchTimeZone } from '../lib/branch-time.js';
import { memberIsMinor } from './messaging.js';

/* ============================================================================
   S08 member community (builder B): announcements with read tracking, polls,
   the opt-in leaderboards and the PR board.

   Privacy first throughout: a member appears by name on a board only with
   their own `community_visibility` consent (off until they say yes), never
   when under 18, and never to someone they blocked or who blocked them. Names
   are "First L.", never a phone number, email or member number.
   ========================================================================= */

type Member = typeof schema.members.$inferSelect;

/** How long a closed poll stays on the member's board. */
const CLOSED_POLL_DAYS = 30;
const BOARD_LIMIT = 20;
const PR_BOARD_DAYS = 90;
const PR_BOARD_LIMIT = 30;

function memberOf(ctx: RequestContext): Member {
  if (!ctx.memberId) throw forbidden('This is for members.');
  const member = db
    .select()
    .from(schema.members)
    .where(and(eq(schema.members.id, ctx.memberId), eq(schema.members.tenantId, ctx.tenantId)))
    .get();
  if (!member) throw notFound('Your membership');
  return member;
}

/** The branch a member is looking at: the one they chose, else their home branch. */
function memberBranch(ctx: RequestContext, member: Member): string {
  const branchId = ctx.activeBranchId && ctx.branchIds.includes(ctx.activeBranchId) ? ctx.activeBranchId : member.homeBranchId;
  requireBranch(ctx, branchId);
  return branchId;
}

/** Staff may address the whole gym only when they hold every branch of it. */
function assertAudience(ctx: RequestContext, branchId: string | null): void {
  if (branchId) {
    requireBranch(ctx, branchId);
    return;
  }
  const all = db.select({ id: schema.branches.id }).from(schema.branches).where(eq(schema.branches.tenantId, ctx.tenantId)).all();
  if (all.some((b) => !ctx.branchIds.includes(b.id))) {
    throw forbidden('Only someone who covers every branch can post to the whole gym. Choose your branch instead.');
  }
}

/** Members a staff member's audience covers: active, with an account, not deleted. */
function audienceSize(tenantId: string, branchId: string | null): number {
  const row = db
    .select({ n: sql<number>`count(*)` })
    .from(schema.members)
    .where(
      and(
        eq(schema.members.tenantId, tenantId),
        isNull(schema.members.deletedAt),
        ne(schema.members.lifecycle, 'deleted'),
        sql`${schema.members.userId} is not null`,
        branchId ? eq(schema.members.homeBranchId, branchId) : undefined,
      ),
    )
    .get();
  return row?.n ?? 0;
}

/** Mutual blocking hides people in both directions (as the feed does). */
function hiddenFor(ctx: RequestContext): Set<string> {
  const rows = db
    .select()
    .from(schema.blocks)
    .where(
      and(
        eq(schema.blocks.tenantId, ctx.tenantId),
        or(eq(schema.blocks.memberId, ctx.memberId!), eq(schema.blocks.blockedMemberId, ctx.memberId!)),
      ),
    )
    .all();
  return new Set(rows.map((r) => (r.memberId === ctx.memberId ? r.blockedMemberId : r.memberId)));
}

/* ——— Announcements ———————————————————————————————————————— */

function visibleAnnouncementsFilter(ctx: RequestContext) {
  return and(
    eq(schema.posts.tenantId, ctx.tenantId),
    eq(schema.posts.authorKind, 'gym'),
    eq(schema.posts.state, 'visible'),
    isNull(schema.posts.deletedAt),
    or(isNull(schema.posts.branchId), inArray(schema.posts.branchId, ctx.branchIds.length ? ctx.branchIds : ['-'])),
  );
}

export function memberAnnouncements(ctx: RequestContext): MemberAnnouncementList {
  const member = memberOf(ctx);
  const rows = db
    .select()
    .from(schema.posts)
    .where(visibleAnnouncementsFilter(ctx))
    .orderBy(desc(schema.posts.createdAt))
    .limit(50)
    .all();
  const read = new Set(
    rows.length
      ? db
          .select({ postId: schema.announcementReads.postId })
          .from(schema.announcementReads)
          .where(
            and(
              eq(schema.announcementReads.tenantId, ctx.tenantId),
              eq(schema.announcementReads.memberId, member.id),
              inArray(
                schema.announcementReads.postId,
                rows.map((r) => r.id),
              ),
            ),
          )
          .all()
          .map((r) => r.postId)
      : [],
  );
  const items = rows.map((p) => ({
    id: p.id,
    body: p.body,
    branchId: p.branchId,
    createdAt: new Date(p.createdAt).toISOString(),
    read: read.has(p.id),
  }));
  return { items, unread: items.filter((i) => !i.read).length };
}

/** Marks one announcement read. Idempotent: a second call changes nothing. */
export function markAnnouncementRead(ctx: RequestContext, postId: string): { read: true; unread: number } {
  const member = memberOf(ctx);
  const post = db
    .select({ id: schema.posts.id })
    .from(schema.posts)
    .where(and(eq(schema.posts.id, postId), visibleAnnouncementsFilter(ctx)))
    .get();
  if (!post) throw notFound('That announcement');
  db.insert(schema.announcementReads)
    .values({ id: id('anr'), tenantId: ctx.tenantId, postId: post.id, memberId: member.id, readAt: now() })
    .onConflictDoNothing()
    .run();
  return { read: true, unread: memberAnnouncements(ctx).unread };
}

export function staffAnnouncements(ctx: RequestContext): { items: StaffAnnouncement[] } {
  requirePermission(ctx, 'community.announce');
  const scope = branchScope(ctx);
  const rows = db
    .select()
    .from(schema.posts)
    .where(
      and(
        eq(schema.posts.tenantId, ctx.tenantId),
        eq(schema.posts.authorKind, 'gym'),
        isNull(schema.posts.deletedAt),
        or(isNull(schema.posts.branchId), inArray(schema.posts.branchId, scope.length ? scope : ['-'])),
      ),
    )
    .orderBy(desc(schema.posts.createdAt))
    .limit(50)
    .all();
  const counts = new Map(
    rows.length
      ? db
          .select({ postId: schema.announcementReads.postId, n: sql<number>`count(*)` })
          .from(schema.announcementReads)
          .where(
            and(
              eq(schema.announcementReads.tenantId, ctx.tenantId),
              inArray(
                schema.announcementReads.postId,
                rows.map((r) => r.id),
              ),
            ),
          )
          .groupBy(schema.announcementReads.postId)
          .all()
          .map((r) => [r.postId, r.n] as const)
      : [],
  );
  return {
    items: rows.map((p) => ({
      id: p.id,
      body: p.body,
      branchId: p.branchId,
      createdAt: new Date(p.createdAt).toISOString(),
      reads: counts.get(p.id) ?? 0,
      audience: audienceSize(ctx.tenantId, p.branchId),
    })),
  };
}

export function postAnnouncement(ctx: RequestContext, input: AnnouncementInput): StaffAnnouncement {
  requirePermission(ctx, 'community.announce');
  assertAudience(ctx, input.branchId);
  const postId = id('pst');
  const at = now();
  transact(() => {
    db.insert(schema.posts)
      .values({
        id: postId,
        tenantId: ctx.tenantId,
        branchId: input.branchId,
        memberId: null,
        staffId: ctx.staffId,
        authorKind: 'gym',
        kind: 'announcement',
        body: input.body,
        badge: null,
        refType: null,
        refId: null,
        visibility: input.branchId ? 'branch' : 'gym',
        state: 'visible',
        kudosCount: 0,
        commentCount: 0,
        createdAt: at,
        deletedAt: null,
      })
      .run();
    audit(ctx, {
      action: 'community.announcement_posted',
      entityType: 'post',
      entityId: postId,
      entityLabel: input.body.slice(0, 60),
      branchId: input.branchId,
      after: { branchId: input.branchId },
    });
  });
  return {
    id: postId,
    body: input.body,
    branchId: input.branchId,
    createdAt: new Date(at).toISOString(),
    reads: 0,
    audience: audienceSize(ctx.tenantId, input.branchId),
  };
}

/* ——— Polls ———————————————————————————————————————————————— */

type PollRow = typeof schema.polls.$inferSelect;

function pollView(ctx: RequestContext, poll: PollRow, viewer: { memberId: string | null; staff: boolean }, atMs: number): PollView {
  const options = db
    .select()
    .from(schema.pollOptions)
    .where(and(eq(schema.pollOptions.tenantId, ctx.tenantId), eq(schema.pollOptions.pollId, poll.id)))
    .orderBy(schema.pollOptions.position)
    .all();
  const tally = new Map(
    db
      .select({ optionId: schema.pollVotes.optionId, n: sql<number>`count(*)` })
      .from(schema.pollVotes)
      .where(and(eq(schema.pollVotes.tenantId, ctx.tenantId), eq(schema.pollVotes.pollId, poll.id)))
      .groupBy(schema.pollVotes.optionId)
      .all()
      .map((r) => [r.optionId, r.n] as const),
  );
  const mine = viewer.memberId
    ? db
        .select({ optionId: schema.pollVotes.optionId })
        .from(schema.pollVotes)
        .where(and(eq(schema.pollVotes.tenantId, ctx.tenantId), eq(schema.pollVotes.pollId, poll.id), eq(schema.pollVotes.memberId, viewer.memberId)))
        .get()
    : undefined;
  const state = pollState(poll, atMs);
  const visible = pollResultsVisible({ state, hasVoted: Boolean(mine), staff: viewer.staff });
  const counts = options.map((o) => tally.get(o.id) ?? 0);
  const percents = pollPercentages(counts);
  return {
    id: poll.id,
    question: poll.question,
    branchId: poll.branchId,
    closesAt: new Date(poll.closesAt).toISOString(),
    state,
    withdrawn: poll.withdrawnAt !== null,
    options: options.map((o, index) => ({
      id: o.id,
      label: o.label,
      votes: visible ? counts[index]! : null,
      percent: visible ? percents[index]! : null,
    })),
    myOptionId: mine?.optionId ?? null,
    resultsVisible: visible,
    totalVotes: visible ? counts.reduce((sum, n) => sum + n, 0) : null,
  };
}

function memberPollFilter(ctx: RequestContext) {
  return and(
    eq(schema.polls.tenantId, ctx.tenantId),
    or(isNull(schema.polls.branchId), inArray(schema.polls.branchId, ctx.branchIds.length ? ctx.branchIds : ['-'])),
  );
}

export function memberPolls(ctx: RequestContext): { items: PollView[] } {
  const member = memberOf(ctx);
  const atMs = now();
  const rows = db
    .select()
    .from(schema.polls)
    .where(and(memberPollFilter(ctx), gte(schema.polls.closesAt, atMs - CLOSED_POLL_DAYS * DAY)))
    .orderBy(desc(schema.polls.createdAt))
    .limit(30)
    .all();
  return { items: rows.map((p) => pollView(ctx, p, { memberId: member.id, staff: false }, atMs)) };
}

/**
 * Vote, or change a vote, while the poll is open. One row per member and poll
 * (unique index); two taps at once are one vote. The option is checked to be
 * one of this poll's inside the same transaction as the write.
 */
export function votePoll(ctx: RequestContext, pollId: string, optionId: string): PollView {
  const member = memberOf(ctx);
  const atMs = now();
  return transact(() => {
    const poll = db.select().from(schema.polls).where(and(eq(schema.polls.id, pollId), memberPollFilter(ctx))).get();
    if (!poll) throw notFound('That poll');
    if (pollState(poll, atMs) === 'closed') {
      throw new AppError('CONFLICT', 'This poll has closed. Your answer was not recorded.', { details: { code: 'POLL_CLOSED' } });
    }
    const option = db
      .select({ id: schema.pollOptions.id })
      .from(schema.pollOptions)
      .where(and(eq(schema.pollOptions.id, optionId), eq(schema.pollOptions.pollId, poll.id), eq(schema.pollOptions.tenantId, ctx.tenantId)))
      .get();
    if (!option) throw invalid('Choose one of the poll’s answers.');
    const before = db
      .select({ id: schema.pollVotes.id, optionId: schema.pollVotes.optionId })
      .from(schema.pollVotes)
      .where(and(eq(schema.pollVotes.tenantId, ctx.tenantId), eq(schema.pollVotes.pollId, poll.id), eq(schema.pollVotes.memberId, member.id)))
      .get();
    // Read and write inside one transaction on SQLite's single writer, so two
    // taps at once are serialised; the unique index is the backstop.
    if (before) {
      db.update(schema.pollVotes)
        .set({ optionId: option.id, updatedAt: atMs })
        .where(and(eq(schema.pollVotes.id, before.id), eq(schema.pollVotes.tenantId, ctx.tenantId)))
        .run();
    } else {
      db.insert(schema.pollVotes)
        .values({ id: id('pvt'), tenantId: ctx.tenantId, pollId: poll.id, optionId: option.id, memberId: member.id, createdAt: atMs, updatedAt: atMs })
        .run();
    }
    // The member's own choice; recorded without the content of other votes.
    audit(ctx, {
      action: before ? 'community.poll_vote_changed' : 'community.poll_voted',
      entityType: 'poll',
      entityId: poll.id,
      entityLabel: poll.question.slice(0, 60),
      branchId: poll.branchId,
      before: before ? { optionId: before.optionId } : null,
      after: { optionId: option.id },
    });
    return pollView(ctx, poll, { memberId: member.id, staff: false }, atMs);
  });
}

function staffPollFilter(ctx: RequestContext) {
  const scope = branchScope(ctx);
  return and(eq(schema.polls.tenantId, ctx.tenantId), or(isNull(schema.polls.branchId), inArray(schema.polls.branchId, scope.length ? scope : ['-'])));
}

export function staffPolls(ctx: RequestContext): { items: Array<PollView & { audience: number }> } {
  requirePermission(ctx, 'community.announce');
  const atMs = now();
  const rows = db.select().from(schema.polls).where(staffPollFilter(ctx)).orderBy(desc(schema.polls.createdAt)).limit(50).all();
  return {
    items: rows.map((p) => ({ ...pollView(ctx, p, { memberId: null, staff: true }, atMs), audience: audienceSize(ctx.tenantId, p.branchId) })),
  };
}

export function createPoll(ctx: RequestContext, input: PollInput): PollView {
  requirePermission(ctx, 'community.announce');
  assertAudience(ctx, input.branchId);
  const atMs = now();
  const closesAt = Date.parse(input.closesAt);
  if (!Number.isFinite(closesAt) || closesAt <= atMs) throw invalid('Choose a closing time in the future.');
  if (closesAt > atMs + 90 * DAY) throw invalid('A poll can stay open for up to 90 days.');
  const { options, duplicate } = normalisePollOptions(input.options);
  if (duplicate) throw invalid('Two answers say the same thing. Make each answer different.');
  const pollId = id('pol');
  transact(() => {
    db.insert(schema.polls)
      .values({
        id: pollId,
        tenantId: ctx.tenantId,
        branchId: input.branchId,
        question: input.question,
        closesAt,
        createdByUserId: ctx.userId,
        createdAt: atMs,
        withdrawnAt: null,
        withdrawnByUserId: null,
      })
      .run();
    options.forEach((label, position) => {
      db.insert(schema.pollOptions).values({ id: id('pop'), tenantId: ctx.tenantId, pollId, position, label }).run();
    });
    audit(ctx, {
      action: 'community.poll_created',
      entityType: 'poll',
      entityId: pollId,
      entityLabel: input.question.slice(0, 60),
      branchId: input.branchId,
      after: { options: options.length, closesAt: new Date(closesAt).toISOString(), branchId: input.branchId },
    });
  });
  const poll = db.select().from(schema.polls).where(eq(schema.polls.id, pollId)).get()!;
  return pollView(ctx, poll, { memberId: null, staff: true }, atMs);
}

/** Closes a poll early. Votes are kept and shown as the result. */
export function withdrawPoll(ctx: RequestContext, pollId: string, reason: string): PollView {
  requirePermission(ctx, 'community.announce');
  const poll = db.select().from(schema.polls).where(and(eq(schema.polls.id, pollId), staffPollFilter(ctx))).get();
  if (!poll) throw notFound('That poll');
  if (poll.branchId === null) assertAudience(ctx, null);
  const atMs = now();
  if (pollState(poll, atMs) === 'closed') throw conflict('That poll has already closed.');
  transact(() => {
    db.update(schema.polls).set({ withdrawnAt: atMs, withdrawnByUserId: ctx.userId }).where(eq(schema.polls.id, poll.id)).run();
    audit(ctx, {
      action: 'community.poll_withdrawn',
      entityType: 'poll',
      entityId: poll.id,
      entityLabel: poll.question.slice(0, 60),
      reason,
      branchId: poll.branchId,
      before: { state: 'open' },
      after: { state: 'closed' },
    });
  });
  return pollView(ctx, { ...poll, withdrawnAt: atMs, withdrawnByUserId: ctx.userId }, { memberId: null, staff: true }, atMs);
}

/* ——— Leaderboards ————————————————————————————————————————— */

interface BoardPerson {
  member: Pick<Member, 'id' | 'userId' | 'firstName' | 'lastName' | 'initials' | 'dob' | 'tenantId' | 'homeBranchId'>;
  optedIn: boolean;
  minor: boolean;
}

function boardPeople(ctx: RequestContext, branchId: string | null): BoardPerson[] {
  const members = db
    .select({
      id: schema.members.id,
      userId: schema.members.userId,
      firstName: schema.members.firstName,
      lastName: schema.members.lastName,
      initials: schema.members.initials,
      dob: schema.members.dob,
      tenantId: schema.members.tenantId,
      homeBranchId: schema.members.homeBranchId,
    })
    .from(schema.members)
    .where(
      and(
        eq(schema.members.tenantId, ctx.tenantId),
        isNull(schema.members.deletedAt),
        ne(schema.members.lifecycle, 'deleted'),
        branchId ? eq(schema.members.homeBranchId, branchId) : undefined,
      ),
    )
    .all();
  const consenting = new Set(
    db
      .select({ userId: schema.consents.userId })
      .from(schema.consents)
      .where(
        and(
          eq(schema.consents.tenantId, ctx.tenantId),
          eq(schema.consents.purpose, LEADERBOARD_CONSENT_PURPOSE),
          eq(schema.consents.granted, true),
        ),
      )
      .all()
      .map((r) => r.userId),
  );
  return members.map((m) => ({ member: m, optedIn: m.userId !== null && consenting.has(m.userId), minor: memberIsMinor(m) }));
}

function displayName(m: BoardPerson['member']): { name: string; initials: string } {
  return { name: `${m.firstName} ${m.lastName.slice(0, 1)}.`.trim(), initials: m.initials };
}

/** Offset of a zone from UTC at an instant, in ms (the boards group days in SQL). */
function zoneOffsetMs(timeZone: string, atMs: number): number {
  const local = Date.parse(`${isoDate(atMs, timeZone)}T00:00:00Z`);
  return local - startOfLocalDay(isoDate(atMs, timeZone), timeZone);
}

function monthScores(ctx: RequestContext, metric: LeaderboardMetric, memberIds: string[], fromMs: number, offsetMs: number): Map<string, number> {
  if (memberIds.length === 0) return new Map();
  if (metric === 'visits') {
    // A visit day is a local day with at least one admitted check-in.
    const rows = db
      .select({
        memberId: schema.checkIns.memberId,
        n: sql<number>`count(distinct (${schema.checkIns.enteredAt} + ${offsetMs}) / ${DAY})`,
      })
      .from(schema.checkIns)
      .where(
        and(
          eq(schema.checkIns.tenantId, ctx.tenantId),
          eq(schema.checkIns.decision, 'granted'),
          gte(schema.checkIns.enteredAt, fromMs),
          inArray(schema.checkIns.memberId, memberIds),
        ),
      )
      .groupBy(schema.checkIns.memberId)
      .all();
    return new Map(rows.map((r) => [r.memberId!, r.n]));
  }
  const rows = db
    .select({ memberId: schema.workouts.memberId, n: sql<number>`count(*)` })
    .from(schema.workouts)
    .where(
      and(
        eq(schema.workouts.tenantId, ctx.tenantId),
        eq(schema.workouts.state, 'completed'),
        gte(schema.workouts.finishedAt, fromMs),
        inArray(schema.workouts.memberId, memberIds),
      ),
    )
    .groupBy(schema.workouts.memberId)
    .all();
  return new Map(rows.map((r) => [r.memberId, r.n]));
}

const FAIRNESS_NOTE = 'Counts days you came in and workouts you finished this month. Weight lifted and body measurements are never ranked.';

export function leaderboard(ctx: RequestContext, metric: LeaderboardMetric, scope: 'branch' | 'gym'): LeaderboardView {
  const member = memberOf(ctx);
  const branchId = memberBranch(ctx, member);
  const tz = branchTimeZone(ctx.tenantId, branchId);
  const atMs = now();
  const today = isoDate(atMs, tz);
  const month = today.slice(0, 7);
  const fromMs = startOfLocalDay(`${month}-01`, tz);
  const hidden = hiddenFor(ctx);
  const people = boardPeople(ctx, scope === 'branch' ? branchId : null).filter((p) => !hidden.has(p.member.id));
  if (!people.some((p) => p.member.id === member.id)) {
    people.push({ member, optedIn: false, minor: memberIsMinor(member) });
  }
  // Only those who may be shown are counted; the member's own score is counted for their eyes.
  const counted = people.filter((p) => (p.optedIn && !p.minor) || p.member.id === member.id).map((p) => p.member.id);
  const scores = monthScores(ctx, metric, counted, fromMs, zoneOffsetMs(tz, atMs));
  const candidates: BoardCandidate[] = people.map((p) => ({
    memberId: p.member.id,
    score: scores.get(p.member.id) ?? 0,
    optedIn: p.optedIn,
    minor: p.minor,
  }));
  const ranked = rankBoard(candidates, BOARD_LIMIT);
  const byId = new Map(people.map((p) => [p.member.id, p]));
  const me = byId.get(member.id)!;
  const myRow = rankBoard(candidates, Number.MAX_SAFE_INTEGER).find((row) => row.memberId === member.id);
  return {
    metric,
    scope,
    month,
    entries: ranked.map((row) => ({ rank: row.rank, ...displayName(byId.get(row.memberId)!.member), score: row.score, me: row.memberId === member.id })),
    me: {
      optedIn: me.optedIn,
      minor: me.minor,
      score: scores.get(member.id) ?? 0,
      rank: myRow?.rank ?? (me.minor ? null : privateRank(candidates, member.id)),
    },
    fairnessNote: FAIRNESS_NOTE,
  };
}

/* ——— PR board ———————————————————————————————————————————— */

/**
 * Recent personal records of members who chose to be seen, newest first. A
 * celebration wall, not a ranking: records are shown by date, never sorted by
 * weight, so nobody is ranked on how much they lift (PF-GAME-004).
 */
export function prBoard(ctx: RequestContext, scope: 'branch' | 'gym', exerciseId: string | null): PrBoardView {
  const member = memberOf(ctx);
  const branchId = memberBranch(ctx, member);
  const hidden = hiddenFor(ctx);
  const people = boardPeople(ctx, scope === 'branch' ? branchId : null).filter((p) => p.optedIn && !p.minor && !hidden.has(p.member.id));
  const meOptedIn = boardPeople(ctx, null).find((p) => p.member.id === member.id)?.optedIn ?? false;
  const byId = new Map(people.map((p) => [p.member.id, p]));
  const since = now() - PR_BOARD_DAYS * DAY;
  const records = byId.size
    ? db
        .select({
          id: schema.personalRecords.id,
          memberId: schema.personalRecords.memberId,
          exerciseId: schema.personalRecords.exerciseId,
          display: schema.personalRecords.display,
          previousDisplay: schema.personalRecords.previousDisplay,
          achievedAt: schema.personalRecords.achievedAt,
          exerciseName: schema.exercises.name,
        })
        .from(schema.personalRecords)
        .innerJoin(schema.exercises, eq(schema.exercises.id, schema.personalRecords.exerciseId))
        .where(
          and(
            eq(schema.personalRecords.tenantId, ctx.tenantId),
            isNull(schema.personalRecords.retiredAt),
            gte(schema.personalRecords.achievedAt, since),
            inArray(schema.personalRecords.memberId, [...byId.keys()]),
          ),
        )
        .orderBy(desc(schema.personalRecords.achievedAt))
        .limit(500)
        .all()
    : [];
  const exercises = [...new Map(records.map((r) => [r.exerciseId, { id: r.exerciseId, name: r.exerciseName }])).values()].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const chosen = exerciseId && exercises.some((e) => e.id === exerciseId) ? exerciseId : null;
  const shown = records.filter((r) => !chosen || r.exerciseId === chosen).slice(0, PR_BOARD_LIMIT);
  const ids = shown.map((r) => r.id);
  const fives = ids.length
    ? db
        .select({ recordId: schema.prHighFives.recordId, memberId: schema.prHighFives.memberId })
        .from(schema.prHighFives)
        .where(and(eq(schema.prHighFives.tenantId, ctx.tenantId), inArray(schema.prHighFives.recordId, ids)))
        .all()
    : [];
  return {
    exercises,
    exerciseId: chosen,
    entries: shown.map((r) => ({
      recordId: r.id,
      ...displayName(byId.get(r.memberId)!.member),
      exerciseId: r.exerciseId,
      exerciseName: r.exerciseName,
      display: r.display,
      previousDisplay: r.previousDisplay,
      achievedAt: new Date(r.achievedAt).toISOString(),
      highFives: fives.filter((f) => f.recordId === r.id).length,
      highFivedByMe: fives.some((f) => f.recordId === r.id && f.memberId === member.id),
      me: r.memberId === member.id,
    })),
    me: { optedIn: meOptedIn, minor: memberIsMinor(member) },
  };
}

/** A record a member may high-five: on a board they can see, and not their own. */
function boardRecord(ctx: RequestContext, recordId: string, member: Member) {
  const record = db
    .select()
    .from(schema.personalRecords)
    .where(and(eq(schema.personalRecords.id, recordId), eq(schema.personalRecords.tenantId, ctx.tenantId), isNull(schema.personalRecords.retiredAt)))
    .get();
  if (!record) throw notFound('That record');
  const owner = boardPeople(ctx, null).find((p) => p.member.id === record.memberId);
  if (!owner || !owner.optedIn || owner.minor || hiddenFor(ctx).has(record.memberId)) throw notFound('That record');
  if (!ctx.branchIds.includes(owner.member.homeBranchId)) throw notFound('That record');
  if (record.memberId === member.id) throw conflict('You cannot high-five your own record.');
  return record;
}

export function highFive(ctx: RequestContext, recordId: string, on: boolean): { highFives: number; highFivedByMe: boolean } {
  const member = memberOf(ctx);
  const record = boardRecord(ctx, recordId, member);
  if (on) {
    db.insert(schema.prHighFives)
      .values({ id: id('phf'), tenantId: ctx.tenantId, recordId: record.id, memberId: member.id, at: now() })
      .onConflictDoNothing()
      .run();
  } else {
    db.delete(schema.prHighFives)
      .where(and(eq(schema.prHighFives.tenantId, ctx.tenantId), eq(schema.prHighFives.recordId, record.id), eq(schema.prHighFives.memberId, member.id)))
      .run();
  }
  const count = db
    .select({ n: sql<number>`count(*)` })
    .from(schema.prHighFives)
    .where(and(eq(schema.prHighFives.tenantId, ctx.tenantId), eq(schema.prHighFives.recordId, record.id)))
    .get();
  return { highFives: count?.n ?? 0, highFivedByMe: on };
}
