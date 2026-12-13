import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { app } from '../app.js';
import { db, schema } from '../db/client.js';
import { resetOtpLimits } from '../lib/otp-limits.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { setOtpSenders, type OtpMessage, type OtpSender } from '../services/otp-delivery.js';
import { createMember, get, post, signIn, signInMember, ORIGIN } from './support/fixtures.js';

/**
 * S01 attack on the account-takeover fixes merged from P09: desk-issued
 * activation links (routes/auth.ts, P09-SEC-01) and the staff gate on raising
 * a privacy request for someone else (routes/admin/privacy.ts, P08). These
 * are attacks that HELD; each test is the proof.
 */
let sent: OtpMessage[] = [];
const recorder: OtpSender = { name: 'recorder', async send(m) { sent.push(m); } };

beforeEach(() => {
  sent = [];
  resetOtpLimits();
  resetRateLimitsForTest();
  setOtpSenders({ sms: recorder, email: recorder });
});
afterEach(() => setOtpSenders(null));

function asInvited(userId: string) {
  db.update(schema.users).set({ accountState: 'invited', passwordHash: null }).where(eq(schema.users.id, userId)).run();
}

const redeem = (body: unknown) =>
  app.request('/v1/auth/activation/redeem', { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify(body) });

describe('held: desk-issued activation cannot take over an account in use', () => {
  it('reception cannot issue a link for an active member who signs in by code (no password)', async () => {
    const member = createMember({ withLogin: true, firstName: 'Otp' });
    db.update(schema.users).set({ passwordHash: null }).where(eq(schema.users.id, member.userId!)).run();
    const reception = await signIn('reception@sharkfitness.in');
    const issued = await post(reception, '/v1/auth/activation/issue', { memberId: member.memberId });
    expect(issued.status).toBe(422);
  });

  it('a link issued while invited is dead once the member signs in by code first', async () => {
    const member = createMember({ withLogin: true, firstName: 'Race' });
    asInvited(member.userId!);
    const reception = await signIn('reception@sharkfitness.in');
    const issued = await post(reception, '/v1/auth/activation/issue', { memberId: member.memberId });
    expect(issued.status).toBe(200);
    const link = (await issued.json()) as { activationId: string; token: string };

    // The member signs in by one-time code: invited becomes active.
    const start = await app.request('/v1/auth/otp/start', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': '10.62.0.1' },
      body: JSON.stringify({ tenantSlug: 'shark', identifier: member.email }),
    });
    const { challengeId } = (await start.json()) as { challengeId: string };
    const verified = await app.request('/v1/auth/otp/verify', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ challengeId, code: sent[0]!.code }),
    });
    expect(verified.status).toBe(200);
    expect(db.select().from(schema.users).where(eq(schema.users.id, member.userId!)).get()!.accountState).toBe('active');

    // Whoever kept the desk link can no longer set this person's password.
    expect((await redeem({ ...link, password: 'desk-chosen-password-123' })).status).toBe(422);
    expect(db.select().from(schema.users).where(eq(schema.users.id, member.userId!)).get()!.passwordHash).toBeNull();
  });

  it('two redeems of one link (double submit) set one password; the second is refused', async () => {
    const member = createMember({ withLogin: true, firstName: 'Twice' });
    asInvited(member.userId!);
    const owner = await signIn('owner@sharkfitness.in');
    const link = (await (await post(owner, '/v1/auth/activation/issue', { memberId: member.memberId })).json()) as { activationId: string; token: string };
    const [a, b] = await Promise.all([redeem({ ...link, password: 'first-password-1234' }), redeem({ ...link, password: 'second-password-1234' })]);
    expect([a.status, b.status].sort()).toEqual([200, 422]);
  });

  it('a redeemed link ends every other session the account had', async () => {
    const member = createMember({ withLogin: true, firstName: 'Sess' });
    const session = await signInMember(member);
    asInvited(member.userId!);
    const owner = await signIn('owner@sharkfitness.in');
    const link = (await (await post(owner, '/v1/auth/activation/issue', { memberId: member.memberId })).json()) as { activationId: string; token: string };
    expect((await redeem({ ...link, password: 'fresh-password-12345' })).status).toBe(200);
    const live = db.select().from(schema.sessions).where(and(eq(schema.sessions.userId, member.userId!), isNull(schema.sessions.revokedAt))).all();
    expect(live).toHaveLength(1); // only the one the redeem just created
    expect((await get(session, '/v1/me/notifications')).status).toBe(401);
  });

  it('a ten_reef owner cannot issue a link for a ten_shark member (404, nothing issued)', async () => {
    const member = createMember({ withLogin: true, firstName: 'Cross' });
    asInvited(member.userId!);
    const reef = await signIn('owner@reefathletic.in', 'shark1234', 'reef');
    expect((await post(reef, '/v1/auth/activation/issue', { memberId: member.memberId })).status).toBe(404);
  });
});

describe('held: only the owner raises a privacy request for someone else', () => {
  for (const email of ['reception@sharkfitness.in', 'manager@sharkfitness.in', 'rehan@sharkfitness.in']) {
    it(`${email} gets 403 and nothing is recorded`, async () => {
      const member = createMember({ withLogin: true, firstName: 'Priv' });
      const response = await post(await signIn(email), '/v1/admin/privacy/requests', { subjectUserId: member.userId, kind: 'deletion', reason: null });
      expect(response.status).toBe(403);
      expect(db.select().from(schema.privacyRequests).where(eq(schema.privacyRequests.subjectUserId, member.userId!)).all()).toEqual([]);
    });
  }

  it('the owner can, but not for a person in another gym (404)', async () => {
    const owner = await signIn('owner@sharkfitness.in');
    const reefUser = db.select().from(schema.users).where(eq(schema.users.tenantId, 'ten_reef')).get()!;
    expect((await post(owner, '/v1/admin/privacy/requests', { subjectUserId: reefUser.id, kind: 'export', reason: null })).status).toBe(404);
    const member = createMember({ withLogin: true, firstName: 'Priv' });
    expect((await post(owner, '/v1/admin/privacy/requests', { subjectUserId: member.userId, kind: 'export', reason: 'SAMPLE phoned in' })).status).toBe(201);
  });
});
