import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import type { Viewer } from '@shark/contracts';
import { app } from '../app.js';
import { db, schema } from '../db/client.js';
import { now } from '../lib/time.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { ORIGIN, createMember, get, send, signIn, signInMember, type FixtureMember, type Session } from './support/fixtures.js';

/* ============================================================================
   S08 (builder A): the member's saved language. `PATCH /v1/me/preferences`
   takes `locale` ('en' | 'hi' | null) and `GET /v1/me` reads it back, so the
   app can follow the member from phone to phone. Adversarial: unknown codes,
   look-alike codes, mass assignment through the same body, one member's
   choice leaking to another (same gym and another gym), no session, no CSRF
   token, and a value stored by hand that the route would never have accepted.
   ========================================================================= */

let ana: FixtureMember;
let ben: FixtureMember;
let reef: FixtureMember;
let anaSession: Session;
let benSession: Session;
let reefSession: Session;

beforeAll(async () => {
  ana = createMember({ withLogin: true, firstName: 'Ana' });
  ben = createMember({ withLogin: true, firstName: 'Ben' });
  reef = createMember({ withLogin: true, firstName: 'Reef', tenantId: 'ten_reef', branchId: 'brn_reef_main' });
  anaSession = await signInMember(ana);
  benSession = await signInMember(ben);
  reefSession = await signIn(reef.email!, 'shark1234', 'reef');
});

beforeEach(() => resetRateLimitsForTest());

afterAll(() => {
  const ids = [ana, ben, reef].map((member) => member.memberId);
  db.update(schema.members).set({ deletedAt: now() }).where(inArray(schema.members.id, ids)).run();
});

async function viewer(session: Session): Promise<Viewer> {
  const response = await get(session, '/v1/me');
  expect(response.status).toBe(200);
  return ((await response.json()) as { viewer: Viewer }).viewer;
}

const patch = (session: Session, body: unknown) => send(session, 'PATCH', '/v1/me/preferences', body);

function stored(userId: string | null): Record<string, unknown> {
  return db.select({ preferences: schema.users.preferences }).from(schema.users).where(eq(schema.users.id, userId!)).get()!.preferences;
}

describe('S08 saved language', () => {
  it('reads as null until the member chooses', async () => {
    expect((await viewer(anaSession)).preferences.locale).toBeNull();
  });

  it('saves Hindi, keeps every other preference, and reads it back on the next visit', async () => {
    const before = (await viewer(anaSession)).preferences;
    const response = await patch(anaSession, { locale: 'hi' });
    expect(response.status).toBe(200);
    const answered = ((await response.json()) as { viewer: Viewer }).viewer;
    expect(answered.preferences).toEqual({ ...before, locale: 'hi' });
    expect((await viewer(anaSession)).preferences.locale).toBe('hi');
    expect(stored(ana.userId).locale).toBe('hi');
  });

  it('switches back to English and clears with null', async () => {
    expect((await patch(anaSession, { locale: 'en' })).status).toBe(200);
    expect((await viewer(anaSession)).preferences.locale).toBe('en');
    expect((await patch(anaSession, { locale: null })).status).toBe(200);
    expect((await viewer(anaSession)).preferences.locale).toBeNull();
  });

  it.each([['fr'], ['HI'], ['hi-IN'], ['en_IN'], [''], [' hi'], [7], [true], [['hi']], [{ code: 'hi' }]])('refuses %j and changes nothing', async (value) => {
    expect((await patch(anaSession, { locale: 'hi' })).status).toBe(200);
    const response = await patch(anaSession, { locale: value });
    expect(response.status).toBe(422);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(stored(ana.userId).locale).toBe('hi');
  });

  it('drops fields the body does not own (mass assignment)', async () => {
    const response = await patch(anaSession, {
      locale: 'en',
      role: 'owner',
      tenantId: 'ten_reef',
      permissions: ['*'],
      accountState: 'active',
      passwordHash: 'x',
    });
    expect(response.status).toBe(200);
    const prefs = stored(ana.userId);
    for (const key of ['role', 'tenantId', 'permissions', 'accountState', 'passwordHash']) expect(prefs).not.toHaveProperty(key);
    const user = db.select().from(schema.users).where(eq(schema.users.id, ana.userId!)).get()!;
    expect(user.role).toBe('member');
    expect(user.tenantId).toBe('ten_shark');
    expect((await viewer(anaSession)).preferences.locale).toBe('en');
  });

  it('one member’s choice never reaches another member, in this gym or another', async () => {
    expect((await patch(anaSession, { locale: 'hi' })).status).toBe(200);
    expect((await viewer(benSession)).preferences.locale).toBeNull();
    expect((await viewer(reefSession)).preferences.locale).toBeNull();
    expect((await patch(reefSession, { locale: 'en' })).status).toBe(200);
    expect((await viewer(anaSession)).preferences.locale).toBe('hi');
    expect(stored(ben.userId).locale).toBeUndefined();
  });

  it('needs a session and, for the write, the CSRF token', async () => {
    const anonymous = await app.request('/v1/me/preferences', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ locale: 'hi' }),
    });
    expect(anonymous.status).toBe(401);
    const noCsrf = await app.request('/v1/me/preferences', {
      method: 'PATCH',
      headers: { cookie: benSession.cookie, origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ locale: 'hi' }),
    });
    expect(noCsrf.status).toBe(403);
    expect((await viewer(benSession)).preferences.locale).toBeNull();
  });

  it('a value stored by hand that the route would refuse reads as never chosen', async () => {
    db.update(schema.users).set({ preferences: { ...stored(ben.userId), locale: 'xx' } }).where(eq(schema.users.id, ben.userId!)).run();
    expect((await viewer(benSession)).preferences.locale).toBeNull();
  });
});
