import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { and, eq } from 'drizzle-orm';
import { channels } from '@shark/contracts';
import { app } from '../app.js';
import { db, schema } from '../db/client.js';
import { asSystem, setUnscopedPolicy, unscopedPolicyMode } from '../db/tenant-scope.js';
import { runtimeConfig } from '../lib/config.js';
import { issuePassBatch } from '../lib/pass-token.js';
import { issueRealtimeTicket } from '../lib/realtime-ticket.js';
import { resetOtpLimits } from '../lib/otp-limits.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { SCHEDULED_JOB_NAMES, jobsForTest } from '../jobs/scheduler.js';
import { attachRealtime } from '../realtime/hub.js';
import { resolveSession, revokeSession, createSession } from '../services/auth.js';
import { setOtpSenders, type OtpMessage, type OtpSender } from '../services/otp-delivery.js';

/**
 * Every way into the API works under the server's own policy (ADR 0006).
 *
 * The rest of the suite runs fixture code with the unscoped policy `system`
 * (helpers/tenant-scope-setup.ts). The server runs with `deny`: a query outside
 * a scope throws. So each entry point is exercised here under `deny`, and none
 * may answer 500 or report a TENANT_SCOPE error: a request (session, public
 * slug, door reader, webhook, sign-in, OTP), every scheduled job, and a
 * realtime socket. Fixture reads in this file name their scope explicitly.
 */

const ORIGIN = 'http://localhost:5173';
const fixture = <T>(fn: () => T): T => asSystem('test fixture', fn);

const sent: OtpMessage[] = [];
const recorder: OtpSender = {
  name: 'test-recorder',
  send: (message) => {
    sent.push(message);
    return Promise.resolve();
  },
};

beforeAll(() => {
  setUnscopedPolicy('deny');
  setOtpSenders({ sms: recorder, email: recorder });
});

afterAll(() => {
  setOtpSenders(null);
  setUnscopedPolicy('system', 'test fixtures');
});

async function json(path: string, init: RequestInit = {}): Promise<{ status: number; text: string }> {
  resetRateLimitsForTest();
  const response = await app.request(path, init);
  const text = await response.text();
  expect(text, path).not.toContain('TENANT_SCOPE');
  expect(response.status, `${path}: ${text.slice(0, 300)}`).toBeLessThan(500);
  return { status: response.status, text };
}

function cookieOf(response: Response): { cookie: string } | null {
  const token = (response.headers.get('set-cookie') ?? '').match(/shark_session=([^;,]+)/)?.[1];
  return token ? { cookie: `shark_session=${token}` } : null;
}

describe('requests under the server policy (deny)', () => {
  it('the policy really is deny, and a stray query outside a scope is refused', () => {
    expect(unscopedPolicyMode()).toBe('deny');
    expect(() => db.select().from(schema.members).limit(1).all()).toThrow(/TENANT_SCOPE/);
  });

  it('health and readiness answer, and no public gym list exists (K-02)', async () => {
    expect((await json('/health')).status).toBe(200);
    expect((await json('/ready')).status).toBe(200);
    expect((await json('/v1/auth/tenants')).status).toBe(404);
  });

  it('a member signs in with a password and reads their own data', async () => {
    resetRateLimitsForTest();
    const signIn = await app.request('/v1/auth/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ tenantSlug: 'shark', email: 'aman@sharkfitness.in', password: 'shark1234' }),
    });
    expect(signIn.status, await signIn.clone().text()).toBe(200);
    const session = cookieOf(signIn)!;
    for (const path of ['/v1/me', '/v1/member/home', '/v1/member/pass', '/v1/member/schedule', '/v1/member/billing']) {
      const { status } = await json(path, { headers: { cookie: session.cookie, origin: ORIGIN } });
      expect(status, path).toBe(200);
    }
  });

  it('a member of staff with a session reads the console', async () => {
    const staff = fixture(() =>
      db
        .select({ id: schema.users.id, tenantId: schema.users.tenantId })
        .from(schema.users)
        .where(and(eq(schema.users.tenantId, 'ten_shark'), eq(schema.users.email, 'reception@sharkfitness.in')))
        .get(),
    )!;
    const created = fixture(() => createSession(staff.id, staff.tenantId, '127.0.0.1', 'entrypoints', undefined, 'verified'));
    try {
      for (const path of ['/v1/admin/members', '/v1/admin/attendance', '/v1/admin/schedule']) {
        const { status } = await json(path, { headers: { cookie: `shark_session=${created.token}`, origin: ORIGIN } });
        expect(status, path).toBe(200);
      }
    } finally {
      fixture(() => revokeSession(created.sessionId));
    }
  });

  it('an OTP is started and verified by a code sent to the address on file', async () => {
    resetOtpLimits();
    sent.length = 0;
    const started = await json('/v1/auth/otp/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ tenantSlug: 'shark', identifier: 'aman@sharkfitness.in' }),
    });
    expect(started.status).toBe(200);
    const { challengeId } = JSON.parse(started.text) as { challengeId: string };
    const code = sent.at(-1)?.code;
    expect(code).toMatch(/^\d{6}$/);
    const verified = await json('/v1/auth/otp/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ challengeId, code }),
    });
    expect(verified.status).toBe(200);
  });

  it('the public website reads and takes an enquiry for the gym its URL names', async () => {
    expect((await json('/v1/public/shark/site')).status).toBe(200);
    expect((await json('/v1/public/shark/classes?branchId=br_kor')).status).toBe(200);
    const enquiry = await json('/v1/public/shark/leads', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        name: 'SAMPLE Entrypoint Visitor',
        phone: '+91 98450 77001',
        email: 'entrypoint@sample.invalid',
        branchSlug: null,
        message: 'SAMPLE',
        consent: true,
      }),
    });
    expect([201, 422]).toContain(enquiry.status);
    expect((await json('/v1/public/no-such-gym/site')).status).toBe(404);
  });

  it('a door reader scans a member’s pass', async () => {
    const member = fixture(() =>
      db
        .select({ id: schema.members.id, branchId: schema.members.homeBranchId })
        .from(schema.members)
        .innerJoin(schema.users, eq(schema.users.id, schema.members.userId))
        .where(eq(schema.users.email, 'aman@sharkfitness.in'))
        .get(),
    )!;
    const pass = issuePassBatch('ten_shark', member.id, Math.floor(Date.now() / 1000), 1)[0]!.token;
    const scanned = await json('/v1/door/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-reader-id': 'demo-reader', 'x-reader-key': runtimeConfig.demoReaderKey },
      body: JSON.stringify({ token: pass, branchId: member.branchId }),
    });
    expect(scanned.status).toBe(200);
    expect(JSON.parse(scanned.text)).toHaveProperty('decision');
  });

  it('a payment-provider webhook is answered without a scope error', async () => {
    const response = await json('/v1/webhooks/razorpay', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-razorpay-signature': 'not-a-signature' },
      body: JSON.stringify({ event: 'payment.captured', payload: {} }),
    });
    // No provider configured in tests (412) or a refused signature (4xx): never a scope failure.
    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});

describe('scheduled jobs under the server policy (deny)', () => {
  it.each(SCHEDULED_JOB_NAMES.map((name) => [name]))('%s runs to completion', async (name) => {
    await jobsForTest.execute(name);
    const last = fixture(() =>
      db
        .select({ status: schema.jobRuns.status, error: schema.jobRuns.error, summary: schema.jobRuns.summary })
        .from(schema.jobRuns)
        .where(eq(schema.jobRuns.job, name))
        .orderBy(schema.jobRuns.startedAt)
        .all()
        .at(-1),
    );
    expect(last?.error ?? '').not.toContain('TENANT_SCOPE');
    expect(last?.status).toBe('succeeded');
    // S11 (K-12): a per-gym job reports a gym that failed instead of failing
    // the run, so a scope error in one gym would hide behind `succeeded`.
    expect(Number((last?.summary as Record<string, unknown> | undefined)?.gymsFailed ?? 0)).toBe(0);
    // A job sweeps every gym's due rows; on the full suite's database a few
    // take longer than vitest's 5 s default on a loaded box.
  }, 60_000);
});

describe('a realtime socket under the server policy (deny)', () => {
  const server = createServer();
  let port = 0;

  beforeAll(async () => {
    attachRealtime(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    port = (server.address() as { port: number }).port;
  });

  afterAll(async () => {
    server.close();
  });

  it('connects with a ticket, subscribes and replays its own gym’s channel', async () => {
    const staff = fixture(() =>
      db
        .select({ id: schema.users.id, tenantId: schema.users.tenantId })
        .from(schema.users)
        .where(and(eq(schema.users.tenantId, 'ten_shark'), eq(schema.users.email, 'reception@sharkfitness.in')))
        .get(),
    )!;
    const created = fixture(() => createSession(staff.id, staff.tenantId, '127.0.0.1', 'entrypoints-socket', undefined, 'verified'));
    const ctx = resolveSession(created.token)!;
    expect(ctx).not.toBeNull();
    const { ticket } = issueRealtimeTicket(ctx);
    const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/realtime?ticket=${ticket}`);
    try {
      const [ready] = await once(socket, 'message');
      expect(JSON.parse(String(ready)).type).toBe('ready');
      socket.send(JSON.stringify({ type: 'subscribe', channels: [channels.tenant(ctx.tenantId)], since: 0 }));
      const types: string[] = [];
      await new Promise<void>((resolve) => {
        socket.on('message', (raw) => {
          const message = JSON.parse(String(raw)) as { type: string };
          types.push(message.type);
          if (message.type === 'subscribed') resolve();
        });
      });
      expect(types).toContain('subscribed');
    } finally {
      socket.close();
      await once(socket, 'close');
      fixture(() => revokeSession(created.sessionId));
    }
  });
});
