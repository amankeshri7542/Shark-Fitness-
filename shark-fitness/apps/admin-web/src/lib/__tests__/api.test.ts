import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, csrf, onModuleNotLicensed } from '../api';
function reply(status: number, body: unknown): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as Response;
}
const envelope = (code: string, message: string) => ({ error: { code, message, requestId: 'req_test' } });
describe('admin API client activation', () => {
  const fetchMock = vi.fn();
  beforeEach(() => { sessionStorage.clear(); fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); });
  afterEach(() => { vi.unstubAllGlobals(); });
  it('redeems activation without an existing session or CSRF preflight', async () => {
    const result = { viewer: { userId: 'new-account' }, csrfToken: 'new-session-csrf' };
    fetchMock.mockImplementation(async (url: string) => String(url).endsWith('/auth/csrf')
      ? reply(401, envelope('UNAUTHENTICATED', 'Sign in again.'))
      : reply(200, result));
    const body = { activationId: 'invitation', token: 'synthetic-token', password: 'synthetic-password' };
    await expect(api('/auth/activation/redeem', { method: 'POST', body })).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/v1/auth/activation/redeem');
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', credentials: 'include', body: JSON.stringify(body) });
    expect(csrf.get()).toBe('new-session-csrf');
  });
  it('redeems recovery without trying to refresh an expired session first', async () => {
    fetchMock.mockImplementation(async (url: string) => String(url).endsWith('/auth/csrf')
      ? reply(401, envelope('UNAUTHENTICATED', 'Sign in again.')) : reply(200, { recovered: true }));
    const body = { recoveryId: 'recovery', token: 'synthetic-token', password: 'synthetic-password' };
    await expect(api('/auth/recovery/redeem', { method: 'POST', body })).resolves.toEqual({ recovered: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/v1/auth/recovery/redeem');
  });
});
describe('admin API client licence refusals (S03)', () => {
  const fetchMock = vi.fn();
  beforeEach(() => { sessionStorage.clear(); fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); });
  afterEach(() => { vi.unstubAllGlobals(); onModuleNotLicensed(null); });
  it('reports a module refusal once and does not retry it as a stale CSRF token', async () => {
    const refused = vi.fn();
    onModuleNotLicensed(refused);
    csrf.set('session-csrf');
    fetchMock.mockResolvedValue(reply(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not in plan.', requestId: 'req_test', details: { module: 'billing' } } }));
    await expect(api('/admin/billing/invoices', { method: 'POST', body: {} })).rejects.toMatchObject({ status: 403, code: 'MODULE_NOT_LICENSED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refused).toHaveBeenCalledExactlyOnceWith('billing');
    expect(csrf.get()).toBe('session-csrf');
  });
  it('still retries an ordinary 403 once with a fresh CSRF token, and reports no refusal', async () => {
    const refused = vi.fn();
    onModuleNotLicensed(refused);
    csrf.set('stale-csrf');
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith('/auth/csrf')) return reply(200, { csrfToken: 'fresh-csrf' });
      return fetchMock.mock.calls.length === 1 ? reply(403, envelope('FORBIDDEN', 'Bad token.')) : reply(200, { ok: true });
    });
    await expect(api('/admin/members', { method: 'POST', body: {} })).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(refused).not.toHaveBeenCalled();
  });
});
