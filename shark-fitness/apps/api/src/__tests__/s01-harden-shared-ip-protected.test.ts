import { afterEach, describe, expect, it, vi } from 'vitest';
import { app, PROTECTED_API_IP_MAX } from '../app.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { createMember, headers, signIn, signInMember } from './support/fixtures.js';

/**
 * S01 hardening, second round: the shared-address lockout fixed on sign-out
 * and the CSRF boot (s01-harden-shared-ip-limits) also sat in front of every
 * protected route. app.ts ran `protectedApiIpLimit` (2,000 a minute per
 * address) before `authenticate`, so requests with no session from the gym
 * Wi-Fi, or simply a busy floor's own traffic, refused every signed-in member
 * and desk behind that address for the rest of the minute.
 */
const GYM_WIFI = '10.63.0.9';

afterEach(() => {
  vi.restoreAllMocks();
  resetRateLimitsForTest();
});

describe('session-less junk from the gym Wi-Fi cannot lock signed-in people out of the app', () => {
  it('after the address budget is spent by requests with no session, a signed-in member and the desk behind it still get through, and the junk is still refused', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const member = await signInMember(createMember({ withLogin: true, firstName: 'Wifi' }));
    const desk = await signIn('reception@sharkfitness.in');
    resetRateLimitsForTest();

    for (let i = 0; i < PROTECTED_API_IP_MAX; i += 1) {
      const junk = await app.request('/v1/me', { headers: { authorization: `Bearer junk-${i}`, 'x-forwarded-for': GYM_WIFI } });
      expect(junk.status).toBe(401);
    }

    // The address's budget for requests without a live session is spent…
    const more = await app.request('/v1/member/home', { headers: { 'x-forwarded-for': GYM_WIFI } });
    expect(more.status).toBe(429);
    expect(more.headers.get('retry-after')).toMatch(/^\d+$/);

    // …but people with a live session are counted as themselves, not as the address.
    expect((await app.request('/v1/me/notifications', { headers: headers(member, { 'x-forwarded-for': GYM_WIFI }) })).status).toBe(200);
    expect((await app.request('/v1/admin/members', { headers: headers(desk, { 'x-forwarded-for': GYM_WIFI }) })).status).toBe(200);
  });
});
