import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onSessionExpired } from '../api';
import { forgetOpeningData, openingData, prefetchOpeningData } from '../opening-data';

function reply(status: number, body: unknown): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as Response;
}

describe('opening screen data read at boot (S12)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    forgetOpeningData();
    fetchMock = vi.fn(async () => reply(200, { ok: 1 }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    onSessionExpired(null);
    vi.unstubAllGlobals();
  });

  it('starts the read for Home, Pass, Book and Workout and nothing else', () => {
    for (const path of ['/app/', '/app/pass', '/app/book', '/app/workout', '/app/profile', '/app/train']) prefetchOpeningData(path);
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls).toEqual(['/v1/member/home', '/v1/member/pass', '/v1/member/schedule', '/v1/member/training/plan'].map((p) => expect.stringContaining(p)));
    expect(urls).toHaveLength(4);
  });

  it('the screen takes the early answer once instead of asking again', async () => {
    prefetchOpeningData('/app/');
    await expect(openingData('/member/home')).resolves.toEqual({ ok: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // A later read (a refetch) goes to the server.
    await openingData('/member/home');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('an early 401 does not end the session, and the screen asks again the normal way', async () => {
    const expired = vi.fn();
    onSessionExpired(expired);
    fetchMock.mockResolvedValueOnce(reply(401, { error: { code: 'UNAUTHENTICATED', message: 'x', requestId: 'r' } }));
    prefetchOpeningData('/app/workout');
    await Promise.resolve();
    expect(expired).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(reply(401, { error: { code: 'UNAUTHENTICATED', message: 'x', requestId: 'r' } }));
    await expect(openingData('/member/training/plan')).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it('an early answer older than 30 seconds is not used', async () => {
    prefetchOpeningData('/app/book', 0);
    await openingData('/member/schedule', 31_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a screen with no early read asks the server', async () => {
    await openingData('/member/pass?branchId=br_2');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
