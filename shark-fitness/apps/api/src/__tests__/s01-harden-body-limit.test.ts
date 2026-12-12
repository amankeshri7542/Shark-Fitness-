import { afterEach, describe, expect, it, vi } from 'vitest';
import { app } from '../app.js';
import { DEFAULT_BODY_LIMIT_BYTES } from '../app.js';
import { resetRateLimitsForTest } from '../middleware/index.js';

/**
 * S01 attack: the request-body cap added in app.ts (P09-SEC-02) and the
 * webhook's own streaming cap. A chunked body (no Content-Length) larger than
 * the cap must be refused as 413 PAYLOAD_TOO_LARGE, and an over-size body a
 * stranger can send must not be reported to the team as a server exception.
 */
const ORIGIN = 'http://localhost:5173';

/** A body with no Content-Length, streamed in 64 KiB chunks. */
function chunked(totalBytes: number, fill = 'a'): ReadableStream<Uint8Array> {
  const chunk = new TextEncoder().encode(fill.repeat(64 * 1024));
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      controller.enqueue(chunk);
      sent += chunk.length;
    },
  });
}

function jsonChunked(totalBytes: number): ReadableStream<Uint8Array> {
  // `{"email":"aaaa…` — valid JSON prefix, so only the size can fail it.
  const head = new TextEncoder().encode('{"tenantSlug":"shark","email":"');
  const rest = chunked(totalBytes);
  let headSent = false;
  const reader = rest.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!headSent) {
        headSent = true;
        controller.enqueue(head);
        return;
      }
      const { done, value } = await reader.read();
      if (done) {
        controller.enqueue(new TextEncoder().encode('","password":"x"}'));
        controller.close();
        return;
      }
      controller.enqueue(value);
    },
  });
}

function exceptionLines(spy: ReturnType<typeof vi.spyOn>): string[] {
  return spy.mock.calls.map((call: unknown[]) => String(call[0])).filter((line: string) => line.includes('"event":"exception"'));
}

afterEach(() => {
  vi.restoreAllMocks();
  resetRateLimitsForTest();
});

describe('S01 body cap: an over-size chunked body is a 413, not something else', () => {
  it('a chunked over-size body to a validated public route (POST /v1/auth/password) is 413 PAYLOAD_TOO_LARGE', async () => {
    const response = await app.request('/v1/auth/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': '10.77.0.1' },
      body: jsonChunked(DEFAULT_BODY_LIMIT_BYTES + 256 * 1024),
      duplex: 'half',
    });
    const body = (await response.json()) as { error: { code: string; message: string } };
    // Today: 422 VALIDATION_FAILED "The request body is not valid JSON." — the
    // validator swallows the BodyLimitError, so the client is told its JSON is
    // malformed and the cap's own 413 never reaches it.
    expect({ status: response.status, code: body.error.code }).toEqual({ status: 413, code: 'PAYLOAD_TOO_LARGE' });
  });

  it('a chunked over-size webhook body is 413 and is not reported to the team as an exception', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await app.request('/v1/webhooks/razorpay', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-razorpay-signature': 'deadbeef', 'x-forwarded-for': '10.77.0.2' },
      body: chunked(512 * 1024),
      duplex: 'half',
    });
    expect(response.status).toBe(413);
    // Anyone on the internet can send this; each one must not page the team.
    expect(exceptionLines(errors)).toEqual([]);
  });

  it('a chunked over-size body to an unauthenticated JSON route (client-errors) is not reported as an exception', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await app.request('/v1/client-errors', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': '10.77.0.3' },
      body: chunked(DEFAULT_BODY_LIMIT_BYTES + 256 * 1024),
      duplex: 'half',
    });
    expect(response.status).toBe(413);
    expect(exceptionLines(errors)).toEqual([]);
  });
});
