import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { DAY, addDays, isoDate, now } from '../lib/time.js';
import { createMember, signIn as signInFixture, type FixtureMember } from './support/fixtures.js';
import { call, signIn, type TestSession } from './helpers/session.js';

/* ============================================================================
   Member engagement and messaging routes: taking kudos back, deleting one's
   own comment, declining a private challenge invitation, the referral card,
   and marking a conversation read or muted. Fixture members throughout.
   ========================================================================= */

const TENANT = 'ten_shark';

let alice: FixtureMember;
let bob: FixtureMember;
let aliceSession: TestSession;
let bobSession: TestSession;
const postIds: string[] = [];
const challengeIds: string[] = [];
const conversationIds: string[] = [];

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function insertPost(input: { authorId: string; branchId?: string; kudos?: number; comments?: number }): string {
  const postId = id('pst');
  postIds.push(postId);
  db.insert(schema.posts)
    .values({
      id: postId,
      tenantId: TENANT,
      branchId: input.branchId ?? 'br_kor',
      memberId: input.authorId,
      staffId: null,
      authorKind: 'member',
      kind: 'text',
      body: 'P08 fixture post',
      badge: null,
      refType: null,
      refId: null,
      visibility: 'branch',
      state: 'visible',
      kudosCount: input.kudos ?? 0,
      commentCount: input.comments ?? 0,
      createdAt: now(),
      deletedAt: null,
    })
    .run();
  return postId;
}

function insertComment(postId: string, memberId: string): string {
  const commentId = id('cmt');
  db.insert(schema.comments).values({ id: commentId, tenantId: TENANT, postId, memberId, body: 'Nice one', state: 'visible', createdAt: now(), deletedAt: null }).run();
  return commentId;
}

function invite(memberId: string, state = 'pending', expiresAt: number | null = null): string {
  const challengeId = id('chl');
  challengeIds.push(challengeId);
  const today = isoDate(now(), 'Asia/Kolkata');
  db.insert(schema.challenges)
    .values({
      id: challengeId,
      tenantId: TENANT,
      branchId: 'br_kor',
      name: `P08 private challenge ${challengeId.slice(-5)}`,
      description: 'Invite only',
      metric: 'sessions',
      metricLabel: 'Sessions',
      startsOn: today,
      endsOn: addDays(today, 30),
      visibility: 'private',
      teamMode: false,
      teamTarget: null,
      rules: [],
      rewardLabel: null,
      createdAt: now(),
    })
    .run();
  db.insert(schema.challengeInvitations)
    .values({ id: id('cin'), tenantId: TENANT, challengeId, memberId, invitedByUserId: null, state, expiresAt, respondedAt: null, createdAt: now(), updatedAt: now() })
    .run();
  return challengeId;
}

beforeAll(async () => {
  alice = createMember({ withLogin: true, firstName: 'Referrer' });
  bob = createMember({ withLogin: true, firstName: 'Bob' });
  aliceSession = await signInFixture(alice.email!);
  bobSession = await signInFixture(bob.email!);
});

afterAll(() => {
  const members = [alice.memberId, bob.memberId];
  if (postIds.length) {
    db.delete(schema.reactions).where(inArray(schema.reactions.postId, postIds)).run();
    db.delete(schema.comments).where(inArray(schema.comments.postId, postIds)).run();
    db.delete(schema.posts).where(inArray(schema.posts.id, postIds)).run();
  }
  if (challengeIds.length) {
    db.delete(schema.challengeInvitations).where(inArray(schema.challengeInvitations.challengeId, challengeIds)).run();
    db.delete(schema.challenges).where(inArray(schema.challenges.id, challengeIds)).run();
  }
  db.delete(schema.referrals).where(inArray(schema.referrals.memberId, members)).run();
  if (conversationIds.length) {
    db.delete(schema.messages).where(inArray(schema.messages.conversationId, conversationIds)).run();
    db.delete(schema.conversations).where(inArray(schema.conversations.id, conversationIds)).run();
  }
});

describe('DELETE /v1/member/engagement/feed/:id/kudos', () => {
  it('takes back the member’s own kudos once, never below zero, and leaves other members’ kudos alone', async () => {
    const postId = insertPost({ authorId: bob.memberId });
    const given = await call(aliceSession, 'POST', `/v1/member/engagement/feed/${postId}/kudos`);
    expect(await json(given)).toMatchObject({ kudos: 1, kudosByMe: true });
    expect((await call(bobSession, 'POST', `/v1/member/engagement/feed/${postId}/kudos`)).status).toBe(200);

    const taken = await call(aliceSession, 'DELETE', `/v1/member/engagement/feed/${postId}/kudos`);
    expect(taken.status).toBe(200);
    expect(await json(taken)).toEqual({ ok: true, kudos: 1, kudosByMe: false });
    const reactions = db.select().from(schema.reactions).where(eq(schema.reactions.postId, postId)).all();
    expect(reactions.map((r) => r.memberId)).toEqual([bob.memberId]);

    // Taking back kudos that are not there changes nothing.
    const again = await call(aliceSession, 'DELETE', `/v1/member/engagement/feed/${postId}/kudos`);
    expect(await json(again)).toEqual({ ok: true, kudos: 1, kudosByMe: false });
    expect(db.select().from(schema.posts).where(eq(schema.posts.id, postId)).get()?.kudosCount).toBe(1);
  });

  it('answers 404 for a post the member cannot see', async () => {
    const elsewhere = insertPost({ authorId: bob.memberId, branchId: 'br_ind', kudos: 3 });
    const response = await call(aliceSession, 'DELETE', `/v1/member/engagement/feed/${elsewhere}/kudos`);
    expect(response.status).toBe(404);
    expect((await call(aliceSession, 'DELETE', '/v1/member/engagement/feed/pst_missing/kudos')).status).toBe(404);
    expect(db.select().from(schema.posts).where(eq(schema.posts.id, elsewhere)).get()?.kudosCount).toBe(3);
  });
});

describe('DELETE /v1/member/engagement/feed/:id/comments/:commentId', () => {
  it('soft-deletes the member’s own comment and decrements the count; only once', async () => {
    const postId = insertPost({ authorId: bob.memberId, comments: 2 });
    const mine = insertComment(postId, alice.memberId);
    const theirs = insertComment(postId, bob.memberId);

    const response = await call(aliceSession, 'DELETE', `/v1/member/engagement/feed/${postId}/comments/${mine}`);
    expect(response.status).toBe(200);
    expect(await json(response)).toMatchObject({ ok: true });
    expect(db.select().from(schema.comments).where(eq(schema.comments.id, mine)).get()?.deletedAt).toEqual(expect.any(Number));
    expect(db.select().from(schema.posts).where(eq(schema.posts.id, postId)).get()?.commentCount).toBe(1);

    expect((await call(aliceSession, 'DELETE', `/v1/member/engagement/feed/${postId}/comments/${mine}`)).status).toBe(404);
    expect(db.select().from(schema.posts).where(eq(schema.posts.id, postId)).get()?.commentCount).toBe(1);

    // Someone else's comment, even on a post the member can see, is not theirs to delete.
    expect((await call(aliceSession, 'DELETE', `/v1/member/engagement/feed/${postId}/comments/${theirs}`)).status).toBe(404);
    expect(db.select().from(schema.comments).where(eq(schema.comments.id, theirs)).get()?.deletedAt).toBeNull();
  });

  it('answers 404 when the comment belongs to a different post', async () => {
    const first = insertPost({ authorId: bob.memberId, comments: 1 });
    const second = insertPost({ authorId: bob.memberId });
    const comment = insertComment(first, alice.memberId);
    expect((await call(aliceSession, 'DELETE', `/v1/member/engagement/feed/${second}/comments/${comment}`)).status).toBe(404);
    expect(db.select().from(schema.comments).where(eq(schema.comments.id, comment)).get()?.deletedAt).toBeNull();
  });
});

describe('POST /v1/member/engagement/challenge/:id/invitation/decline', () => {
  it('moves a pending invitation to declined, audits it, and drops it from the member’s list', async () => {
    const challengeId = invite(alice.memberId);
    const listed = await json<{ invitations: Array<{ challengeId: string }> }>(await call(aliceSession, 'GET', '/v1/member/engagement/invitations'));
    expect(listed.invitations.map((i) => i.challengeId)).toContain(challengeId);

    const response = await call(aliceSession, 'POST', `/v1/member/engagement/challenge/${challengeId}/invitation/decline`);
    expect(response.status).toBe(200);
    expect(await json(response)).toMatchObject({ ok: true });

    const row = db.select().from(schema.challengeInvitations).where(eq(schema.challengeInvitations.challengeId, challengeId)).get()!;
    expect(row.state).toBe('declined');
    expect(row.respondedAt).toEqual(expect.any(Number));
    expect(db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, 'challenge.invitation_declined'), eq(schema.auditLog.entityId, row.id))).get()).toBeTruthy();

    const after = await json<{ invitations: Array<{ challengeId: string }> }>(await call(aliceSession, 'GET', '/v1/member/engagement/invitations'));
    expect(after.invitations.map((i) => i.challengeId)).not.toContain(challengeId);
    // Declining twice: there is no live invitation any more.
    expect((await call(aliceSession, 'POST', `/v1/member/engagement/challenge/${challengeId}/invitation/decline`)).status).toBe(404);
  });

  it('refuses someone else’s invitation, an expired one, and one already accepted', async () => {
    const forAlice = invite(alice.memberId);
    expect((await call(bobSession, 'POST', `/v1/member/engagement/challenge/${forAlice}/invitation/decline`)).status).toBe(404);
    expect(db.select().from(schema.challengeInvitations).where(eq(schema.challengeInvitations.challengeId, forAlice)).get()?.state).toBe('pending');

    const expired = invite(alice.memberId, 'pending', now() - DAY);
    expect((await call(aliceSession, 'POST', `/v1/member/engagement/challenge/${expired}/invitation/decline`)).status).toBe(404);

    const accepted = invite(alice.memberId, 'accepted');
    expect((await call(aliceSession, 'POST', `/v1/member/engagement/challenge/${accepted}/invitation/decline`)).status).toBe(409);
    expect(db.select().from(schema.challengeInvitations).where(eq(schema.challengeInvitations.challengeId, accepted)).get()?.state).toBe('accepted');
  });
});

describe('GET /v1/member/engagement/referrals', () => {
  it('derives a code for a member who has not referred anyone yet', async () => {
    const response = await call(bobSession, 'GET', '/v1/member/engagement/referrals');
    expect(response.status).toBe(200);
    const body = await json<{ code: string; invited: number; joined: number; progressPct: number | null; expiresOn: string | null; expiryNote: string; invitees: unknown[]; branch: { id: string } }>(response);
    expect(body).toMatchObject({ code: 'BOB-0000', invited: 0, joined: 0, progressPct: null, expiresOn: null, expiryNote: 'Your code does not expire.', invitees: [], branch: { id: 'br_kor' } });
  });

  it('totals paid, pending and expired referrals from the member’s own rows only', async () => {
    const today = isoDate(now(), 'Asia/Kolkata');
    const base = { tenantId: TENANT, memberId: alice.memberId, code: 'REFER-7Q2X', deviceFingerprint: null, suspiciousReason: null };
    db.insert(schema.referrals)
      .values([
        { ...base, id: id('ref'), inviteeName: 'Paid Pal', inviteeContact: 'paid@p08.test', state: 'joined', rewardMinor: 50_000, rewardPaidAt: now() - DAY, expiresOn: null, createdAt: now() - 20 * DAY },
        { ...base, id: id('ref'), inviteeName: 'Pending Pal', inviteeContact: 'pending@p08.test', state: 'joined', rewardMinor: 40_000, rewardPaidAt: null, expiresOn: null, createdAt: now() - 10 * DAY },
        { ...base, id: id('ref'), inviteeName: 'Late Pal', inviteeContact: 'late@p08.test', state: 'invited', rewardMinor: 0, rewardPaidAt: null, expiresOn: addDays(today, -1), createdAt: now() - 5 * DAY },
      ])
      .run();

    const body = await json<{
      code: string;
      target: number | null;
      invited: number;
      joined: number;
      pendingRewardMinor: number;
      earnedRewardMinor: number;
      heldRewardMinor: number;
      progressPct: number | null;
      expiresOn: string | null;
      expiryNote: string;
      invitees: Array<{ name: string; state: string; rewardPaid: boolean; contactHint: string | null }>;
      shareMessage: string;
    }>(await call(aliceSession, 'GET', '/v1/member/engagement/referrals'));
    expect(body).toMatchObject({ code: 'REFER-7Q2X', invited: 3, joined: 2, pendingRewardMinor: 40_000, earnedRewardMinor: 50_000, heldRewardMinor: 0 });
    // No gym sets a referral target, so none is shown (K-56).
    expect(body.target).toBeNull();
    expect(body.progressPct).toBeNull();
    expect(body.invitees.map((i) => [i.name, i.state, i.rewardPaid])).toEqual([
      ['Paid Pal', 'joined', true],
      ['Pending Pal', 'joined', false],
      ['Late Pal', 'expired', false],
    ]);
    expect(body.invitees.every((i) => i.contactHint !== null && !i.contactHint.includes('paid@p08.test'))).toBe(true);
    expect(body.expiryNote).toBe(`Your code works until ${addDays(today, -1)}.`);
    expect(body.shareMessage).toContain('REFER-7Q2X');

    // Bob still sees only his own (empty) card.
    expect(await json(await call(bobSession, 'GET', '/v1/member/engagement/referrals'))).toMatchObject({ invited: 0, code: 'BOB-0000' });
  });

  it('is a member-only area', async () => {
    const owner = await signIn('owner@sharkfitness.in');
    expect((await call(owner, 'GET', '/v1/member/engagement/referrals')).status).toBe(403);
  });
});

/* K-56: the referral card says only what the gym's own rule gives. */
describe('the referral card follows the gym referral rule', () => {
  type Card = {
    target: number | null;
    reward: { kind: string; units: number; validDays: number | null; requiresApproval: boolean } | null;
    shareMessage: string;
    rewardNote: string;
    gymName: string;
  };
  const policyBefore = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, TENANT)).get()!.policy;
  const setReferrals = (referrals: unknown): void => {
    const policy = { ...policyBefore } as Record<string, unknown>;
    if (referrals === undefined) delete policy.referrals;
    else policy.referrals = referrals;
    db.update(schema.tenants).set({ policy: policy as never }).where(eq(schema.tenants.id, TENANT)).run();
  };
  afterAll(() => {
    db.update(schema.tenants).set({ policy: policyBefore as never }).where(eq(schema.tenants.id, TENANT)).run();
  });

  async function cards(): Promise<Card[]> {
    const card = await json<Card>(await call(bobSession, 'GET', '/v1/member/engagement/referrals'));
    const pack = await json<{ referral: Card }>(await call(bobSession, 'GET', '/v1/member/engagement'));
    return [card, pack.referral];
  }

  it('promises nothing and sets no target when the gym has no rule, or has it switched off', async () => {
    for (const rule of [undefined, { enabled: false, rewardKind: 'class', rewardUnits: 2, rewardValidDays: null, requiresApproval: true }]) {
      setReferrals(rule);
      for (const card of await cards()) {
        expect(card.target).toBeNull();
        expect(card.reward).toBeNull();
        expect(card.gymName).toBe('Shark Fitness');
        expect(card.shareMessage).toBe('Train with me at Shark Fitness Koramangala Depot. Use my code BOB-0000 when you join.');
        expect(card.shareMessage).not.toMatch(/credit|reward|both/i);
        expect(card.rewardNote).toMatch(/not offering a referral reward/);
        expect(card.rewardNote).not.toMatch(/credit lands|payment clears/i);
      }
    }
  });

  it('treats a rule switched on with no reward as off', async () => {
    setReferrals({ enabled: true, rewardKind: null, rewardUnits: null, rewardValidDays: null, requiresApproval: true });
    for (const card of await cards()) expect(card.reward).toBeNull();
  });

  it('describes the reward the rule gives, to the referrer only, with approval and expiry', async () => {
    setReferrals({ enabled: true, rewardKind: 'class', rewardUnits: 2, rewardValidDays: 90, requiresApproval: true });
    for (const card of await cards()) {
      expect(card.target).toBeNull();
      expect(card.reward).toEqual({ kind: 'class', units: 2, validDays: 90, requiresApproval: true });
      expect(card.shareMessage).not.toMatch(/credit|reward|both/i);
      expect(card.rewardNote).toContain('You get 2 class credits for each friend who joins with your code');
      expect(card.rewardNote).toContain('the gym approves the reward');
      expect(card.rewardNote).toContain('your friend does not get one');
      expect(card.rewardNote).toContain('Credits can be used for 90 days.');
    }

    setReferrals({ enabled: true, rewardKind: 'pt', rewardUnits: 1, rewardValidDays: null, requiresApproval: false });
    for (const card of await cards()) {
      expect(card.reward).toEqual({ kind: 'pt', units: 1, validDays: null, requiresApproval: false });
      expect(card.rewardNote).toContain('You get 1 PT session credit for each friend who joins with your code, once your friend becomes a member.');
      expect(card.rewardNote).not.toContain('approves');
      expect(card.rewardNote).toContain('Credits do not expire.');
    }
  });
});

describe('POST /v1/member/messages/:conversationId/read and /mute', () => {
  let conversationId = '';

  beforeAll(async () => {
    const started = await call(aliceSession, 'POST', '/v1/member/messages/start', { to: 'desk', topic: 'other', body: 'Is the steam room open?', clientId: `p08-msg-${now()}` });
    expect(started.status).toBe(201);
    conversationId = (await json<{ conversationId: string }>(started)).conversationId;
    conversationIds.push(conversationId);
    const desk = await signIn('reception@sharkfitness.in');
    for (const body of ['Yes, until 9pm.', 'Towels are at the desk.']) {
      const reply = await call(desk, 'POST', `/v1/admin/inbox/${conversationId}/reply`, { body, clientId: `p08-reply-${Math.random().toString(36).slice(2, 12)}` });
      expect(reply.status).toBe(201);
    }
  });

  it('marks the staff replies read without touching the member’s own message', async () => {
    const aliceUserId = alice.userId!;
    const messages = () => db.select().from(schema.messages).where(eq(schema.messages.conversationId, conversationId)).all();
    // The desk's reply already marked Alice's message read (services/inbox.ts
    // replyInInbox: "the member sees read on their own messages"). Her own
    // read receipt must leave that row exactly as the desk left it.
    const ownBefore = messages().find((m) => m.senderUserId === aliceUserId)!;
    expect(ownBefore.readAt).not.toBeNull();
    expect(messages().filter((m) => m.senderUserId !== aliceUserId).every((m) => m.readAt === null)).toBe(true);

    const response = await call(aliceSession, 'POST', `/v1/member/messages/${conversationId}/read`);
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ ok: true, marked: 2, unread: 0 });

    const rows = messages();
    expect(rows.filter((m) => m.senderUserId !== aliceUserId).every((m) => m.readAt !== null && m.state === 'read')).toBe(true);
    expect(rows.find((m) => m.senderUserId === aliceUserId)).toEqual(ownBefore);

    expect(await json(await call(aliceSession, 'POST', `/v1/member/messages/${conversationId}/read`))).toMatchObject({ marked: 0 });
  });

  it('mutes and unmutes the thread', async () => {
    const muted = await call(aliceSession, 'POST', `/v1/member/messages/${conversationId}/mute`, { muted: true });
    expect(muted.status).toBe(200);
    expect(await json(muted)).toMatchObject({ ok: true, muted: true });
    expect(db.select().from(schema.conversations).where(eq(schema.conversations.id, conversationId)).get()?.muted).toBe(true);

    const unmuted = await call(aliceSession, 'POST', `/v1/member/messages/${conversationId}/mute`, { muted: false });
    expect(await json(unmuted)).toMatchObject({ muted: false });
    expect(db.select().from(schema.conversations).where(eq(schema.conversations.id, conversationId)).get()?.muted).toBe(false);

    expect((await call(aliceSession, 'POST', `/v1/member/messages/${conversationId}/mute`, { muted: 'yes' })).status).toBe(422);
  });

  it('answers 404 to another member for both', async () => {
    const unreadBefore = db.select().from(schema.messages).where(eq(schema.messages.conversationId, conversationId)).all();
    expect((await call(bobSession, 'POST', `/v1/member/messages/${conversationId}/read`)).status).toBe(404);
    expect((await call(bobSession, 'POST', `/v1/member/messages/${conversationId}/mute`, { muted: true })).status).toBe(404);
    expect(db.select().from(schema.conversations).where(eq(schema.conversations.id, conversationId)).get()?.muted).toBe(false);
    expect(db.select().from(schema.messages).where(eq(schema.messages.conversationId, conversationId)).all()).toEqual(unreadBefore);
  });
});
