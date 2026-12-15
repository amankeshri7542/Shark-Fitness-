import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { app } from '../app.js';
import { log } from '../lib/observability.js';
import { pathShape } from '../lib/log-context.js';
import { call, signIn, type TestSession } from './helpers/session.js';

/**
 * S11: the API's log lines are JSON, every line written while a request runs
 * carries that request's id (and its tenant and actor once known), the request
 * gets a start and an end line, and no line carries a password, a session
 * cookie, a CSRF token, a phone number, an email address, a name or a body.
 */

type Line = Record<string, unknown>;
const captured: string[] = [];
const spies: Array<{ mockRestore: () => void }> = [];

function lines(): Line[] {
  return captured.map((raw) => JSON.parse(raw) as Line);
}

const SECRET_NAME = 'Zqxlog Sensitivename';
const SECRET_PHONE = `+91 98${String(Date.now()).slice(-8)}`;
let owner: TestSession;

beforeAll(async () => {
  for (const method of ['log', 'warn', 'error'] as const) {
    spies.push(vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      captured.push(String(args[0]));
    }));
  }
  owner = await signIn('owner@sharkfitness.in', 'shark', true);
});

afterAll(() => {
  for (const spy of spies) spy.mockRestore();
});

describe('S11 structured request logs', () => {
  it('every line is JSON and every line of a request carries its id, start to end', async () => {
    captured.length = 0;
    const res = await call(owner, 'POST', '/v1/admin/leads', { name: SECRET_NAME, phone: SECRET_PHONE, source: 'walk_in', branchId: 'br_kor' }, { 'x-request-id': 'req-s11-logs-1' });
    expect(res.status).toBe(201);
    const all = lines();
    expect(all.length).toBeGreaterThanOrEqual(2);
    for (const line of all) {
      expect(line.requestId).toBe('req-s11-logs-1');
      expect(typeof line.timestamp).toBe('string');
      expect(typeof line.event).toBe('string');
    }
    const start = all.find((line) => line.event === 'http_request_start');
    const end = all.find((line) => line.event === 'http_request');
    expect(start).toMatchObject({ method: 'POST', path: '/v1/admin/leads' });
    expect(end).toMatchObject({ method: 'POST', route: '/v1/admin/leads', status: 201, tenantId: 'ten_shark' });
    expect(typeof end?.actorId).toBe('string');
    expect(typeof end?.durationMs).toBe('number');
    expect(all.indexOf(start!)).toBeLessThan(all.indexOf(end!));
  });

  it('a line a service writes mid-request inherits the request id, tenant and actor', async () => {
    captured.length = 0;
    // The two-step sign-in writes `mfa_challenge_passed` from the auth service.
    await signIn('owner@sharkfitness.in', 'shark', true);
    const passed = lines().find((line) => line.event === 'mfa_challenge_passed');
    expect(passed, 'the MFA service logs its outcome').toBeTruthy();
    expect(String(passed?.requestId)).toMatch(/^req_/);
    expect(passed?.tenantId).toBe('ten_shark');
  });

  it('no line carries a password, an email, a phone, a name, a cookie, a CSRF token or a body', async () => {
    captured.length = 0;
    const fresh = await signIn('owner@sharkfitness.in', 'shark', true);
    await call(fresh, 'POST', '/v1/admin/leads', { name: SECRET_NAME, phone: SECRET_PHONE, source: 'walk_in', branchId: 'br_kor' });
    await call(fresh, 'POST', '/v1/admin/leads', { name: '', phone: 12 });
    await app.request('/v1/auth/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
      body: JSON.stringify({ tenantSlug: 'shark', email: 'owner@sharkfitness.in', password: 'definitely-wrong-password' }),
    });
    const text = captured.join('\n');
    const sessionToken = fresh.cookie.match(/shark_session=([^;]+)/)?.[1] ?? '';
    for (const secret of ['shark1234', 'definitely-wrong-password', 'owner@sharkfitness.in', SECRET_NAME, SECRET_PHONE, SECRET_PHONE.replace(/\D/g, ''), sessionToken, fresh.csrfToken]) {
      expect(secret.length).toBeGreaterThan(4);
      expect(text, `a log line carried ${secret.slice(0, 3)}…`).not.toContain(secret);
    }
    expect(text).not.toContain('walk_in');
  });

  it('a refused password is logged with the account it named, by id, and the reason (ASVS 7.2.1)', async () => {
    captured.length = 0;
    const refuse = (email: string) => app.request('/v1/auth/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' },
      body: JSON.stringify({ tenantSlug: 'shark', email, password: 'definitely-wrong-password' }),
    });
    expect((await refuse('owner@sharkfitness.in')).status).toBe(401);
    expect((await refuse('nobody-s11@sharkfitness.in')).status).toBe(401);
    const refused = lines().filter((line) => line.event === 'auth_password_refused');
    expect(refused).toHaveLength(2);
    expect(refused[0]).toMatchObject({ level: 'warn', tenantId: 'ten_shark', reason: 'wrong_password' });
    expect(String(refused[0]?.userId)).toMatch(/^usr_/);
    expect(refused[1]).toMatchObject({ tenantId: 'ten_shark', userId: null, reason: 'unknown_account' });
    for (const line of refused) expect(String(line.requestId)).toMatch(/^req_/);
    const text = captured.join('\n');
    expect(text).not.toContain('owner@sharkfitness.in');
    expect(text).not.toContain('nobody-s11@sharkfitness.in');
    expect(text).not.toContain('definitely-wrong-password');
  });

  it('the start line masks any path segment that could be an id, a token or an address', () => {
    expect(pathShape('/v1/admin/members/mem_0abc12/notes')).toBe('/v1/admin/members/:x/notes');
    expect(pathShape('/v1/public/shark/leads')).toBe('/v1/public/shark/leads');
    expect(pathShape('/v1/x/someone@example.com')).toBe('/v1/x/:x');
    expect(pathShape('/v1/x/abcdefghijklmnopqrstuvwxyzabcdefghij')).toBe('/v1/x/:x');
  });

  it('keys that name personal data or secrets are redacted wherever they appear', () => {
    captured.length = 0;
    log('info', 's11_redaction_probe', {
      body: { anything: 'raw body' },
      apiKey: 'sfk_live_value',
      idempotencyKey: 'idem-value',
      fullName: 'A Person',
      address: '12 Some Road',
      dateOfBirth: '1990-01-01',
      aadhaar: '1234 5678 9012',
      nested: { email: 'x@example.com', phoneNumber: '9876543210', note: 'call 9876543210 or mail x@example.com' },
      memberId: 'mem_keep',
    });
    const [line] = lines();
    expect(line).toMatchObject({
      body: '[redacted]', apiKey: '[redacted]', idempotencyKey: '[redacted]', fullName: '[redacted]', address: '[redacted]',
      dateOfBirth: '[redacted]', aadhaar: '[redacted]', memberId: 'mem_keep',
    });
    const raw = captured.join('');
    for (const leaked of ['raw body', 'sfk_live_value', 'A Person', '12 Some Road', '1990-01-01', '1234 5678 9012', 'x@example.com', '9876543210']) {
      expect(raw).not.toContain(leaked);
    }
    // Outside a request there is no request id to add, and none is invented.
    expect(line?.requestId).toBeUndefined();
  });
});
