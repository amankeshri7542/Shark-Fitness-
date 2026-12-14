import { afterEach, describe, expect, it } from 'vitest';
import { app } from '../app.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { createMember, get, headers, ORIGIN, signInMember } from './support/fixtures.js';

/**
 * S01 attack on the per-IP limiters P09 put in front of the session routes
 * (routes/auth.ts signOutLimit / sessionBootLimit). They run *before*
 * authenticatePartial, so requests with no session at all spend the budget of
 * everyone behind the same address — and the routes' own comment says gym
 * Wi-Fi puts a whole floor behind one address.
 */
const GYM_WIFI = '10.63.0.7';

afterEach(() => resetRateLimitsForTest());

describe('a stranger on the gym Wi-Fi cannot stop someone else signing out', () => {
  it('BREAK: 120 session-less POST /v1/auth/sign-out from the shared address make a real sign-out 429, leaving the session live and its cookie in the browser', async () => {
    const member = createMember({ withLogin: true, firstName: 'Desk' });
    const victim = await signInMember(member);
    resetRateLimitsForTest();

    // Attacker: no cookie, any allowed Origin header (curl sets whatever it likes).
    for (let i = 0; i < 120; i += 1) {
      const r = await app.request('/v1/auth/sign-out', { method: 'POST', headers: { origin: ORIGIN, 'x-forwarded-for': GYM_WIFI } });
      expect(r.status).toBe(401);
    }

    const signOut = await app.request('/v1/auth/sign-out', { method: 'POST', headers: headers(victim, { 'x-forwarded-for': GYM_WIFI }) });
    // Both apps swallow a failed sign-out and show "signed out" (admin-web
    // lib/store.ts signOut, member-pwa lib/store.ts signOut), but only the
    // server can clear the HttpOnly session cookie.
    expect(signOut.status).toBe(200);
    expect((await get(victim, '/v1/me/notifications')).status).toBe(401);
  });

  it('BREAK (availability, minor): 600 session-less GET /v1/auth/csrf from the shared address block every app boot behind it for the rest of the minute', async () => {
    const member = createMember({ withLogin: true, firstName: 'Boot' });
    const session = await signInMember(member); // the fixture resets the limiters; flood after it
    resetRateLimitsForTest();
    for (let i = 0; i < 600; i += 1) await app.request('/v1/auth/csrf', { headers: { 'x-forwarded-for': GYM_WIFI } });
    const boot = await app.request('/v1/auth/csrf', { headers: headers(session, { 'x-forwarded-for': GYM_WIFI }) });
    expect(boot.status).not.toBe(429);
  });
});
