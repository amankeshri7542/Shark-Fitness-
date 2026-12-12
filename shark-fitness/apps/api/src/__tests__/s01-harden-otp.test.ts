import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { app } from '../app.js';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { resetOtpLimits } from '../lib/otp-limits.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { setOtpSenders, type OtpMessage, type OtpSender } from '../services/otp-delivery.js';
import { createMember, TENANT } from './support/fixtures.js';

/**
 * S01 attack on OTP sign-in (services/auth.ts startOtp/verifyOtp, P09-SEC-05)
 * and the code path a stranger reaches with no session at all.
 */
const ORIGIN = 'http://localhost:5173';
let sent: OtpMessage[] = [];
const recorder: OtpSender = { name: 'recorder', async send(m) { sent.push(m); } };

let ip = 0;
function startOtp(identifier: string) {
  // A fresh client address each time: the per-IP limits are not what is under test.
  ip += 1;
  return app.request('/v1/auth/otp/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': `10.61.${Math.floor(ip / 250)}.${ip % 250}` },
    body: JSON.stringify({ tenantSlug: 'shark', identifier }),
  });
}

const createdUsers: string[] = [];
function phoneUser(phone: string): string {
  const userId = id('usr');
  createdUsers.push(userId);
  const at = Date.now();
  db.insert(schema.users).values({
    id: userId, tenantId: TENANT, email: null, phone, name: 'SAMPLE Phone Member', initials: 'SP', role: 'member', accountState: 'active',
    passwordHash: null, preferences: { register: 'predator', theme: 'dark', unitSystem: 'metric', haptics: true }, lastSeenAt: null, createdAt: at, updatedAt: at,
  }).run();
  return userId;
}

beforeEach(() => {
  sent = [];
  resetOtpLimits();
  resetRateLimitsForTest();
  setOtpSenders({ sms: recorder, email: recorder });
});
afterEach(() => {
  setOtpSenders(null);
  // Other suites look people up by phone in the same database.
  if (createdUsers.length) db.delete(schema.users).where(inArray(schema.users.id, createdUsers.splice(0))).run();
});

describe('OTP start never confirms who is a member', () => {
  it('BREAK: a second request inside the resend cooldown answers a member and a stranger differently', async () => {
    const member = createMember({ withLogin: true, firstName: 'Enum' });
    const stranger = `nobody-${id('x')}@example.com`;

    const known = [(await startOtp(member.email!)).status, (await startOtp(member.email!)).status];
    const unknown = [(await startOtp(stranger)).status, (await startOtp(stranger)).status];

    // services/auth.ts promises "the response never confirms who is a member",
    // but takeDestinationSend only runs when a destination exists, so only a
    // real member's second request is refused with 429.
    expect(known).toEqual(unknown);
  });

  it('BREAK: the same oracle works on phone numbers (who in this gym owns +91 98xxxxxxxx)', async () => {
    phoneUser('+91 98450 77123');
    const known = [(await startOtp('9845077123')).status, (await startOtp('98450 77123')).status];
    const unknown = [(await startOtp('9845077999')).status, (await startOtp('98450 77999')).status];
    expect(known).toEqual(unknown);
  });
});

describe('held: P09-SEC-05 one meaning per identifier', () => {
  it('a short digit string or a digit-bearing email never texts a member whose phone ends in those digits', async () => {
    phoneUser('+91 99001 23456');
    expect((await startOtp('23456')).status).toBe(200);
    expect((await startOtp('9900123456x@example.com')).status).toBe(200);
    expect(sent.filter((m) => m.channel === 'sms')).toEqual([]);
  });

  it('a full number typed with +91, spaces or a leading 0 still reaches the phone on file', async () => {
    phoneUser('+91 99001 65432');
    expect((await startOtp('+91 99001 65432')).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('+919900165432');
  });

  it('per-destination cooldown holds when the same phone is typed five different ways', async () => {
    phoneUser('+91 99001 11222');
    const statuses: number[] = [];
    for (const typed of ['9900111222', '+919900111222', '99001 11222', '099001-11222', '+91 (99001) 11222']) statuses.push((await startOtp(typed)).status);
    expect(sent).toHaveLength(1);
    expect(statuses.filter((s) => s === 429)).toHaveLength(4);
  });

  it('a ten_reef address asked for under the shark gym gets no code (tenant-scoped lookup)', async () => {
    const reefUser = db.select().from(schema.users).where(eq(schema.users.tenantId, 'ten_reef')).all().find((u) => u.email);
    expect(reefUser).toBeTruthy();
    const start = await startOtp(reefUser!.email!); // tenantSlug shark: no such person there
    expect(start.status).toBe(200);
    expect(sent).toEqual([]);
  });
});
