import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { DAY, now } from '../lib/time.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { createMember } from './support/fixtures.js';
import { call, setConsent, signIn, type TestSession } from './helpers/session.js';

/* ============================================================================
   S08 community board: announcements with read tracking, polls, opt-in
   leaderboards and the PR board with high-fives.

   Adversarial: a member of another branch, another gym, a member reading or
   voting on something not addressed to them, a double vote fired at once, a
   vote after close or withdrawal, an option of another poll, staff without
   `community.announce`, staff addressing the whole gym from one branch, body
   fields the server owns, and a minor or a member who never opted in showing
   up on a board.

   Everything made here is removed in afterAll.
   ========================================================================= */

const SHARK = 'ten_shark';

type ErrorBody = { error: { code: string; message: string; details?: Record<string, unknown> } };
interface Announcement { id: string; read: boolean }
interface PollOption { id: string; label: string; votes: number | null; percent: number | null }
interface Poll { id: string; state: string; withdrawn: boolean; options: PollOption[]; myOptionId: string | null; resultsVisible: boolean; totalVotes: number | null }
interface Board { entries: Array<{ name: string; initials: string; score: number; me: boolean }>; me: { optedIn: boolean; minor: boolean; score: number; rank: number | null } }
interface PrBoard { entries: Array<{ recordId: string; name: string; highFives: number; highFivedByMe: boolean; me: boolean }>; me: { optedIn: boolean } }

let owner: TestSession;
let manager: TestSession;
let reception: TestSession;
let reefOwner: TestSession;

const posts: string[] = [];
const polls: string[] = [];
const memberIds: string[] = [];
const userIds: string[] = [];
const records: string[] = [];
const checkIns: string[] = [];
let keySeq = 0;
const key = () => `s08cb-${Date.now()}-${++keySeq}`;

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}
async function refusal(response: Response) {
  const body = await json<ErrorBody>(response);
  return { status: response.status, code: body.error.code, reason: body.error.details?.code };
}

async function memberWithLogin(name: string, branchId = 'br_kor', opts: { dob?: string } = {}) {
  const member = createMember({ withLogin: true, firstName: name, branchId });
  memberIds.push(member.memberId);
  userIds.push(member.userId!);
  if (opts.dob) db.update(schema.members).set({ dob: opts.dob }).where(eq(schema.members.id, member.memberId)).run();
  resetRateLimitsForTest();
  return { ...member, session: await signIn(member.email!, 'shark', true) };
}

const inAWeek = () => new Date(now() + 7 * DAY).toISOString();

async function createPoll(session: TestSession, body: Record<string, unknown>) {
  const response = await call(session, 'POST', '/v1/admin/community/polls', body, { 'idempotency-key': key() });
  if (response.status === 201) polls.push((await json<Poll>(response.clone())).id);
  return response;
}

async function postAnnouncement(session: TestSession, body: Record<string, unknown>) {
  const response = await call(session, 'POST', '/v1/admin/community/announcements', body, { 'idempotency-key': key() });
  if (response.status === 201) posts.push((await json<{ id: string }>(response.clone())).id);
  return response;
}

function checkIn(memberId: string, enteredAt: number) {
  const checkInId = id('chk');
  db.insert(schema.checkIns)
    .values({ id: checkInId, tenantId: SHARK, branchId: 'br_kor', memberId, method: 'manual', decision: 'granted', enteredAt, visitNumber: 1 })
    .run();
  checkIns.push(checkInId);
}

function personalRecord(memberId: string): string {
  const exercise = db
    .select({ id: schema.exercises.id })
    .from(schema.exercises)
    .where(or(eq(schema.exercises.tenantId, SHARK), isNull(schema.exercises.tenantId)))
    .get()!;
  const recordId = id('prs');
  db.insert(schema.personalRecords)
    .values({ id: recordId, tenantId: SHARK, memberId, exerciseId: exercise.id, kind: 'weight', value: 100, display: '100 kg', achievedAt: now() - DAY })
    .run();
  records.push(recordId);
  return recordId;
}

beforeAll(async () => {
  resetRateLimitsForTest();
  owner = await signIn('owner@sharkfitness.in', 'shark', true);
  manager = await signIn('manager@sharkfitness.in', 'shark', true);
  reception = await signIn('reception@sharkfitness.in', 'shark', true);
  reefOwner = await signIn('owner@reefathletic.in', 'reef', true);
});

afterAll(() => {
  if (records.length) {
    db.delete(schema.prHighFives).where(inArray(schema.prHighFives.recordId, records)).run();
    db.delete(schema.personalRecords).where(inArray(schema.personalRecords.id, records)).run();
  }
  if (checkIns.length) db.delete(schema.checkIns).where(inArray(schema.checkIns.id, checkIns)).run();
  if (polls.length) {
    db.delete(schema.pollVotes).where(inArray(schema.pollVotes.pollId, polls)).run();
    db.delete(schema.pollOptions).where(inArray(schema.pollOptions.pollId, polls)).run();
    db.delete(schema.polls).where(inArray(schema.polls.id, polls)).run();
  }
  if (memberIds.length) {
    db.delete(schema.pollVotes).where(inArray(schema.pollVotes.memberId, memberIds)).run();
    db.delete(schema.announcementReads).where(inArray(schema.announcementReads.memberId, memberIds)).run();
  }
  if (posts.length) {
    db.delete(schema.announcementReads).where(inArray(schema.announcementReads.postId, posts)).run();
    db.delete(schema.posts).where(inArray(schema.posts.id, posts)).run();
  }
  if (userIds.length) db.delete(schema.consents).where(inArray(schema.consents.userId, userIds)).run();
});

describe('announcements: posted by managers, read by members', () => {
  it('a branch manager posts to their branch and sees who has read it', async () => {
    const posted = await postAnnouncement(manager, { body: 'S08 test: the sauna is closed on Friday.', branchId: 'br_kor' });
    expect(posted.status, await posted.clone().text()).toBe(201);
    const announcement = await json<{ id: string; reads: number; audience: number }>(posted);
    expect(announcement.reads).toBe(0);
    expect(announcement.audience).toBeGreaterThan(0);

    const reader = await memberWithLogin('Reader');
    const list = await json<{ items: Announcement[]; unread: number }>(await call(reader.session, 'GET', '/v1/member/engagement/announcements'));
    const mine = list.items.find((item) => item.id === announcement.id);
    expect(mine?.read).toBe(false);
    // The SAMPLE gym-wide announcement from the seed reaches every branch.
    expect(list.items.some((item) => item.id === 'pst_sample_s08_announcement')).toBe(true);

    const read = await call(reader.session, 'POST', `/v1/member/engagement/announcements/${announcement.id}/read`);
    expect(read.status).toBe(200);
    expect((await json<{ unread: number }>(read)).unread).toBe(list.unread - 1);
    // Reading twice is still one read.
    expect((await call(reader.session, 'POST', `/v1/member/engagement/announcements/${announcement.id}/read`)).status).toBe(200);

    const staffView = await json<{ items: Array<{ id: string; reads: number }> }>(await call(manager, 'GET', '/v1/admin/community/announcements'));
    expect(staffView.items.find((item) => item.id === announcement.id)?.reads).toBe(1);
  });

  it('a member of another branch can neither see nor mark it', async () => {
    const posted = await json<{ id: string }>(await postAnnouncement(owner, { body: 'S08 test: Koramangala only.', branchId: 'br_kor' }));
    const elsewhere = await memberWithLogin('Elsewhere', 'br_ind');
    const list = await json<{ items: Announcement[] }>(await call(elsewhere.session, 'GET', '/v1/member/engagement/announcements'));
    expect(list.items.some((item) => item.id === posted.id)).toBe(false);
    expect((await call(elsewhere.session, 'POST', `/v1/member/engagement/announcements/${posted.id}/read`)).status).toBe(404);
  });

  it('a member post is not an announcement and cannot be marked read', async () => {
    const reader = await memberWithLogin('NotAnnouncement');
    const memberPost = db.select({ id: schema.posts.id }).from(schema.posts).where(and(eq(schema.posts.tenantId, SHARK), eq(schema.posts.authorKind, 'member'))).get();
    if (memberPost) expect((await call(reader.session, 'POST', `/v1/member/engagement/announcements/${memberPost.id}/read`)).status).toBe(404);
    expect((await call(reader.session, 'POST', '/v1/member/engagement/announcements/pst_does_not_exist/read')).status).toBe(404);
  });

  it('refuses staff without community.announce, the whole gym from one branch, and server-owned fields', async () => {
    expect((await postAnnouncement(reception, { body: 'S08 test: reception post', branchId: 'br_kor' })).status).toBe(403);
    expect((await postAnnouncement(manager, { body: 'S08 test: whole gym', branchId: null })).status).toBe(403);
    expect((await postAnnouncement(manager, { body: 'S08 test: other branch', branchId: 'br_ind' })).status).toBe(403);
    for (const extra of [{ tenantId: 'ten_reef' }, { authorKind: 'member' }, { createdAt: 1 }, { state: 'hidden' }]) {
      expect((await postAnnouncement(owner, { body: 'S08 test: mass assignment', branchId: 'br_kor', ...extra })).status).toBe(422);
    }
    expect((await postAnnouncement(owner, { body: 'x', branchId: 'br_kor' })).status).toBe(422);
    expect((await call(reception, 'GET', '/v1/admin/community/announcements')).status).toBe(403);
  });

  it('another gym sees none of it and cannot post to this gym’s branch', async () => {
    const reef = await json<{ items: Array<{ id: string }> }>(await call(reefOwner, 'GET', '/v1/admin/community/announcements'));
    expect(reef.items.some((item) => posts.includes(item.id))).toBe(false);
    expect([403, 404]).toContain((await postAnnouncement(reefOwner, { body: 'S08 test: cross-tenant', branchId: 'br_kor' })).status);
  });

  it('is for members and staff only on their own side', async () => {
    expect((await call(owner, 'GET', '/v1/member/engagement/announcements')).status).toBe(403);
    const member = await memberWithLogin('SideCheck');
    expect((await call(member.session, 'GET', '/v1/admin/community/announcements')).status).toBe(403);
  });
});

describe('polls: one vote each, changeable until close', () => {
  it('validates the question, the options and the close time', async () => {
    const base = { question: 'S08 test: which day?', options: ['Mon', 'Tue'], closesAt: inAWeek(), branchId: 'br_kor' };
    expect((await createPoll(owner, { ...base, options: ['Only one'] })).status).toBe(422);
    expect((await createPoll(owner, { ...base, options: ['1', '2', '3', '4', '5', '6', '7'] })).status).toBe(422);
    expect((await createPoll(owner, { ...base, options: ['Same', 'same'] })).status).toBe(422);
    expect((await createPoll(owner, { ...base, closesAt: new Date(now() - 60_000).toISOString() })).status).toBe(422);
    expect((await createPoll(owner, { ...base, closesAt: new Date(now() + 120 * DAY).toISOString() })).status).toBe(422);
    expect((await createPoll(owner, { ...base, closesAt: 'tomorrow' })).status).toBe(422);
    expect((await createPoll(owner, { ...base, createdByUserId: 'usr_x' })).status).toBe(422);
    expect((await createPoll(owner, { ...base, tenantId: 'ten_reef' })).status).toBe(422);
    expect((await createPoll(reception, base)).status).toBe(403);
    expect((await createPoll(manager, { ...base, branchId: 'br_ind' })).status).toBe(403);
    expect((await createPoll(manager, { ...base, branchId: null })).status).toBe(403);
  });

  it('hides results until the member votes, then counts one vote they can change', async () => {
    const created = await createPoll(owner, { question: 'S08 test: best class time?', options: ['Morning', 'Evening', 'Night'], closesAt: inAWeek(), branchId: 'br_kor' });
    expect(created.status, await created.clone().text()).toBe(201);
    const poll = await json<Poll>(created);
    const voter = await memberWithLogin('Voter');

    const before = (await json<{ items: Poll[] }>(await call(voter.session, 'GET', '/v1/member/engagement/polls'))).items.find((p) => p.id === poll.id)!;
    expect(before.resultsVisible).toBe(false);
    expect(before.options.every((option) => option.votes === null)).toBe(true);

    const voted = await call(voter.session, 'POST', `/v1/member/engagement/polls/${poll.id}/vote`, { optionId: poll.options[0]!.id });
    expect(voted.status, await voted.clone().text()).toBe(200);
    const after = await json<Poll>(voted);
    expect(after.resultsVisible).toBe(true);
    expect(after.myOptionId).toBe(poll.options[0]!.id);
    expect(after.totalVotes).toBe(1);

    const changed = await json<Poll>(await call(voter.session, 'POST', `/v1/member/engagement/polls/${poll.id}/vote`, { optionId: poll.options[1]!.id }));
    expect(changed.myOptionId).toBe(poll.options[1]!.id);
    expect(changed.totalVotes).toBe(1);
    expect(changed.options[0]!.votes).toBe(0);
    expect(changed.options[1]!.votes).toBe(1);
  });

  it('a double vote fired at once is still one vote', async () => {
    const poll = await json<Poll>(await createPoll(owner, { question: 'S08 test: race?', options: ['A', 'B'], closesAt: inAWeek(), branchId: 'br_kor' }));
    const racer = await memberWithLogin('Racer');
    const responses = await Promise.all(
      [0, 1, 0, 1, 0, 1].map((index) => call(racer.session, 'POST', `/v1/member/engagement/polls/${poll.id}/vote`, { optionId: poll.options[index]!.id })),
    );
    for (const response of responses) expect(response.status).toBe(200);
    const rows = db.select().from(schema.pollVotes).where(and(eq(schema.pollVotes.pollId, poll.id), eq(schema.pollVotes.memberId, racer.memberId))).all();
    expect(rows).toHaveLength(1);
  });

  it('refuses an option of another poll', async () => {
    const first = await json<Poll>(await createPoll(owner, { question: 'S08 test: first', options: ['A', 'B'], closesAt: inAWeek(), branchId: 'br_kor' }));
    const second = await json<Poll>(await createPoll(owner, { question: 'S08 test: second', options: ['C', 'D'], closesAt: inAWeek(), branchId: 'br_kor' }));
    const voter = await memberWithLogin('Crossed');
    expect((await call(voter.session, 'POST', `/v1/member/engagement/polls/${first.id}/vote`, { optionId: second.options[0]!.id })).status).toBe(422);
    expect(db.select().from(schema.pollVotes).where(eq(schema.pollVotes.memberId, voter.memberId)).all()).toHaveLength(0);
  });

  it('refuses a vote after close or withdrawal, and shows the results then', async () => {
    const poll = await json<Poll>(await createPoll(owner, { question: 'S08 test: closing', options: ['A', 'B'], closesAt: inAWeek(), branchId: 'br_kor' }));
    const late = await memberWithLogin('Late');
    db.update(schema.polls).set({ closesAt: now() - 1_000 }).where(eq(schema.polls.id, poll.id)).run();
    const refused = await refusal(await call(late.session, 'POST', `/v1/member/engagement/polls/${poll.id}/vote`, { optionId: poll.options[0]!.id }));
    expect(refused).toMatchObject({ status: 409, reason: 'POLL_CLOSED' });
    const closed = (await json<{ items: Poll[] }>(await call(late.session, 'GET', '/v1/member/engagement/polls'))).items.find((p) => p.id === poll.id)!;
    expect(closed.state).toBe('closed');
    expect(closed.resultsVisible).toBe(true);

    const open = await json<Poll>(await createPoll(owner, { question: 'S08 test: withdrawn', options: ['A', 'B'], closesAt: inAWeek(), branchId: 'br_kor' }));
    expect((await call(reception, 'POST', `/v1/admin/community/polls/${open.id}/withdraw`, { reason: 'mistake' })).status).toBe(403);
    expect((await call(reefOwner, 'POST', `/v1/admin/community/polls/${open.id}/withdraw`, { reason: 'mistake' })).status).toBe(404);
    const withdrawn = await call(owner, 'POST', `/v1/admin/community/polls/${open.id}/withdraw`, { reason: 'Posted by mistake' });
    expect(withdrawn.status).toBe(200);
    expect((await json<Poll>(withdrawn)).withdrawn).toBe(true);
    expect((await refusal(await call(late.session, 'POST', `/v1/member/engagement/polls/${open.id}/vote`, { optionId: open.options[0]!.id }))).status).toBe(409);
    expect((await call(owner, 'POST', `/v1/admin/community/polls/${open.id}/withdraw`, { reason: 'again' })).status).toBe(409);
  });

  it('another branch, another gym, staff and bad bodies cannot vote', async () => {
    const poll = await json<Poll>(await createPoll(owner, { question: 'S08 test: branch only', options: ['A', 'B'], closesAt: inAWeek(), branchId: 'br_kor' }));
    const elsewhere = await memberWithLogin('OtherBranch', 'br_ind');
    expect((await call(elsewhere.session, 'POST', `/v1/member/engagement/polls/${poll.id}/vote`, { optionId: poll.options[0]!.id })).status).toBe(404);
    expect((await json<{ items: Poll[] }>(await call(elsewhere.session, 'GET', '/v1/member/engagement/polls'))).items.some((p) => p.id === poll.id)).toBe(false);
    expect((await call(owner, 'POST', `/v1/member/engagement/polls/${poll.id}/vote`, { optionId: poll.options[0]!.id })).status).toBe(403);
    const voter = await memberWithLogin('BadBody');
    expect((await call(voter.session, 'POST', `/v1/member/engagement/polls/${poll.id}/vote`, { optionId: poll.options[0]!.id, memberId: elsewhere.memberId })).status).toBe(422);
    expect((await call(voter.session, 'POST', `/v1/member/engagement/polls/${poll.id}/vote`, {})).status).toBe(422);
    const reefPolls = await json<{ items: Poll[] }>(await call(reefOwner, 'GET', '/v1/admin/community/polls'));
    expect(reefPolls.items.some((p) => polls.includes(p.id))).toBe(false);
  });
});

describe('leaderboards: opt-in, adults only, visits and workouts', () => {
  it('lists only members who opted in, by display name, and never contact details', async () => {
    const shown = await memberWithLogin('Shown');
    const hidden = await memberWithLogin('Hidden');
    const minor = await memberWithLogin('Young', 'br_kor', { dob: '2015-01-01' });
    setConsent(shown.userId!, 'community_visibility', true);
    setConsent(minor.userId!, 'community_visibility', true);
    for (const member of [shown, hidden, minor]) checkIn(member.memberId, now() - 60_000);

    const response = await call(hidden.session, 'GET', '/v1/member/engagement/leaderboards?metric=visits&scope=branch');
    expect(response.status, await response.clone().text()).toBe(200);
    const text = await response.clone().text();
    const board = await json<Board>(response);
    expect(board.entries.some((entry) => entry.name === 'Shown M.')).toBe(true);
    expect(board.entries.some((entry) => entry.name.startsWith('Hidden'))).toBe(false);
    expect(board.entries.some((entry) => entry.name.startsWith('Young'))).toBe(false);
    expect(text).not.toContain('@p05.test');
    expect(text).not.toContain(shown.memberId);
    // Not opted in: their own score and a private rank, for their eyes only.
    expect(board.me).toMatchObject({ optedIn: false, minor: false });
    expect(board.me.score).toBeGreaterThanOrEqual(1);

    const young = await json<Board>(await call(minor.session, 'GET', '/v1/member/engagement/leaderboards'));
    expect(young.me).toMatchObject({ minor: true, rank: null });
  });

  it('refuses metrics that are not offered (lifted volume is never ranked)', async () => {
    const member = await memberWithLogin('Metric');
    expect((await call(member.session, 'GET', '/v1/member/engagement/leaderboards?metric=volume')).status).toBe(422);
    expect((await call(member.session, 'GET', '/v1/member/engagement/leaderboards?scope=everyone')).status).toBe(422);
  });
});

describe('PR board and high-fives', () => {
  it('shows opted-in records and takes one high-five per member', async () => {
    const lifter = await memberWithLogin('Lifter');
    const fan = await memberWithLogin('Fan');
    setConsent(lifter.userId!, 'community_visibility', true);
    const recordId = personalRecord(lifter.memberId);

    const board = await json<PrBoard>(await call(fan.session, 'GET', '/v1/member/engagement/pr-board?scope=branch'));
    expect(board.entries.some((entry) => entry.recordId === recordId && entry.name === 'Lifter M.')).toBe(true);

    for (let i = 0; i < 2; i++) {
      const five = await call(fan.session, 'POST', `/v1/member/engagement/pr-board/${recordId}/high-five`);
      expect(five.status).toBe(200);
      expect(await json<{ highFives: number; highFivedByMe: boolean }>(five)).toEqual({ highFives: 1, highFivedByMe: true });
    }
    expect((await refusal(await call(lifter.session, 'POST', `/v1/member/engagement/pr-board/${recordId}/high-five`))).status).toBe(409);
    const undone = await json<{ highFives: number }>(await call(fan.session, 'DELETE', `/v1/member/engagement/pr-board/${recordId}/high-five`));
    expect(undone.highFives).toBe(0);
  });

  it('a record of someone who did not opt in, or of another branch, cannot be found', async () => {
    const quiet = await memberWithLogin('Quiet');
    const fan = await memberWithLogin('Fan2');
    const quietRecord = personalRecord(quiet.memberId);
    expect((await call(fan.session, 'POST', `/v1/member/engagement/pr-board/${quietRecord}/high-five`)).status).toBe(404);
    const board = await json<PrBoard>(await call(fan.session, 'GET', '/v1/member/engagement/pr-board?scope=gym'));
    expect(board.entries.some((entry) => entry.recordId === quietRecord)).toBe(false);

    const far = await memberWithLogin('Far', 'br_ind');
    setConsent(far.userId!, 'community_visibility', true);
    const farRecord = personalRecord(far.memberId);
    expect((await call(fan.session, 'POST', `/v1/member/engagement/pr-board/${farRecord}/high-five`)).status).toBe(404);
    expect((await call(fan.session, 'POST', '/v1/member/engagement/pr-board/prs_missing/high-five')).status).toBe(404);
  });
});
