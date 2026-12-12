import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { inArray } from 'drizzle-orm';
import { app } from '../app.js';
import { db, schema } from '../db/client.js';
import { resetRateLimitsForTest } from '../middleware/index.js';
import { call, headers, signIn, type TestSession } from './helpers/session.js';

/**
 * S01 hardening, second round: the routes with their own, tighter body cap
 * (the roster import at 300 KB, the two 10 MB upload routes). The API-wide cap
 * answers an over-size body with 413 however the body is read
 * (middleware/body-limit.ts); these caps used `hono/body-limit` directly, so
 * the same body got a 500 reported to the team (roster import, Hono's default
 * error) or a 422 telling the member their file was the wrong kind (an
 * attachment whose read failed part-way).
 */

/** A body with no Content-Length, streamed in 64 KiB chunks. */
function chunked(totalBytes: number, head = ''): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const chunk = encoder.encode('a'.repeat(64 * 1024));
  let sent = -1;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent < 0) {
        sent = 0;
        if (head) {
          controller.enqueue(encoder.encode(head));
          return;
        }
      }
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      controller.enqueue(chunk);
      sent += chunk.length;
    },
  });
}

const MULTIPART = 'multipart/form-data; boundary=s01cap';
const MULTIPART_HEAD = '--s01cap\r\nContent-Disposition: form-data; name="file"; filename="big.jpg"\r\nContent-Type: image/jpeg\r\n\r\n';

function exceptionLines(spy: ReturnType<typeof vi.spyOn>): string[] {
  return spy.mock.calls.map((call: unknown[]) => String(call[0])).filter((line: string) => line.includes('"event":"exception"'));
}

async function errorOf(response: Response): Promise<{ status: number; code: string | undefined }> {
  const body = (await response.json().catch(() => null)) as { error?: { code?: string } } | null;
  return { status: response.status, code: body?.error?.code };
}

let desk: TestSession;
let member: TestSession;
const conversations: string[] = [];

beforeAll(async () => {
  [desk, member] = await Promise.all([signIn('reception@sharkfitness.in'), signIn('aman@sharkfitness.in')]);
});

afterEach(() => {
  vi.restoreAllMocks();
  resetRateLimitsForTest();
});

afterAll(() => {
  if (conversations.length === 0) return;
  db.delete(schema.messages).where(inArray(schema.messages.conversationId, conversations)).run();
  db.delete(schema.notificationDeliveries).where(inArray(schema.notificationDeliveries.sourceId, conversations)).run();
  db.delete(schema.conversations).where(inArray(schema.conversations.id, conversations)).run();
});

describe('S01 body caps on single routes: an over-size body is a 413, never a reported 500 or a 422', () => {
  it('roster import: a 400 KB body with its Content-Length is 413, not a 500 reported as an exception', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const body = JSON.stringify({ rows: [{ firstName: 'SAMPLE', note: 'a'.repeat(400 * 1024) }] });
    const response = await app.request('/v1/admin/members/imports/preview', {
      method: 'POST',
      headers: headers(desk, { 'content-length': String(Buffer.byteLength(body)) }),
      body,
    });
    expect(await errorOf(response)).toEqual({ status: 413, code: 'PAYLOAD_TOO_LARGE' });
    expect(exceptionLines(errors)).toEqual([]);
  });

  it('roster import: a chunked 400 KB body is 413, not 422 "not valid JSON"', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await app.request('/v1/admin/members/imports/preview', {
      method: 'POST',
      headers: headers(desk),
      body: chunked(400 * 1024, '{"rows":[{"firstName":"SAMPLE","note":"'),
      duplex: 'half',
    } as RequestInit);
    expect(await errorOf(response)).toEqual({ status: 413, code: 'PAYLOAD_TOO_LARGE' });
    expect(exceptionLines(errors)).toEqual([]);
  });

  it('message attachment: a chunked body over 10 MB is 413, not 422 "Choose a photo or PDF"', async () => {
    const started = await call(member, 'POST', '/v1/member/messages/start', { to: 'desk', topic: 'other', body: 'SAMPLE: body cap test', clientId: `cid-cap-${Date.now()}` });
    expect(started.status).toBe(201);
    const { conversationId } = (await started.json()) as { conversationId: string };
    conversations.push(conversationId);

    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await app.request(`/v1/member/messages/${conversationId}/attachments`, {
      method: 'POST',
      headers: headers(member, { 'content-type': MULTIPART }),
      body: chunked(10 * 1024 * 1024 + 256 * 1024, MULTIPART_HEAD),
      duplex: 'half',
    } as RequestInit);
    expect(await errorOf(response)).toEqual({ status: 413, code: 'PAYLOAD_TOO_LARGE' });
    expect(exceptionLines(errors)).toEqual([]);
  });

  it('progress photo upload: a chunked body over 10 MB is 413 and is not reported as an exception', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await app.request('/v1/member/media/uploads', {
      method: 'POST',
      headers: headers(member, { 'content-type': MULTIPART }),
      body: chunked(10 * 1024 * 1024 + 256 * 1024, MULTIPART_HEAD),
      duplex: 'half',
    } as RequestInit);
    expect(await errorOf(response)).toEqual({ status: 413, code: 'PAYLOAD_TOO_LARGE' });
    expect(exceptionLines(errors)).toEqual([]);
  });
});
