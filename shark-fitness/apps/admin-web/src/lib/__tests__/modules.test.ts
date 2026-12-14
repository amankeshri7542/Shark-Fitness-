import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_NAV, NAV_MODULES } from '@shark/domain';
import { ApiError, api, apiDownload, csrf, onModuleNotLicensed } from '../api';
import { apiErrorText } from '../api-errors';
import { moduleLabel, translatorFor } from '../i18n';
import {
  clearLicenceRefusal,
  licensedNav,
  limitReachedOf,
  moduleForConsoleRoute,
  navLicensed,
  recordLicenceRefusal,
  refusalApplies,
  routeLicensed,
  useLicenceRefusal,
} from '../modules';

/** A gym with members and billing, and nothing else sold. */
const BILLING_ONLY = ['core', 'billing'];

describe('which rail items a gym has', () => {
  it('keeps core items and the licensed areas, and drops the rest', () => {
    expect(navLicensed(BILLING_ONLY, 'members')).toBe(true);
    expect(navLicensed(BILLING_ONLY, 'settings')).toBe(true);
    expect(navLicensed(BILLING_ONLY, 'billing')).toBe(true);
    expect(navLicensed(BILLING_ONLY, 'memberships')).toBe(true);
    expect(navLicensed(BILLING_ONLY, 'leads')).toBe(false);
    expect(navLicensed(BILLING_ONLY, 'inbox')).toBe(false);
    expect(navLicensed(BILLING_ONLY, 'support')).toBe(false);
  });

  it('shows everything when the server did not send modules', () => {
    expect(licensedNav(ADMIN_NAV, undefined)).toEqual(ADMIN_NAV);
  });

  it('filters a nav list by the gym’s modules, keeping order', () => {
    const keys = licensedNav(ADMIN_NAV, BILLING_ONLY).map((item) => item.key);
    expect(keys).toEqual(ADMIN_NAV.filter((item) => !NAV_MODULES[item.key] || NAV_MODULES[item.key] === 'billing').map((item) => item.key));
    expect(keys).toContain('home');
    expect(keys).not.toContain('reports');
  });
});

describe('which module a console route belongs to', () => {
  it('maps a route and its children to the rail item above them', () => {
    expect(moduleForConsoleRoute('/leads')).toBe('crm');
    expect(moduleForConsoleRoute('/leads/ld_1')).toBe('crm');
    expect(moduleForConsoleRoute('/plans')).toBe('billing');
    expect(moduleForConsoleRoute('/floor')).toBe('access');
    expect(moduleForConsoleRoute('/training/prg_1')).toBe('training');
    expect(moduleForConsoleRoute('/coaching')).toBe('training');
    expect(moduleForConsoleRoute('/equipment')).toBe('facility');
  });

  it('treats home, core areas and unknown routes as core', () => {
    expect(moduleForConsoleRoute('/')).toBe('core');
    expect(moduleForConsoleRoute('/members/mbr_1')).toBe('core');
    expect(moduleForConsoleRoute('/settings')).toBe('core');
    expect(moduleForConsoleRoute('/account')).toBe('core');
    // A prefix is a path segment, not a string prefix.
    expect(moduleForConsoleRoute('/leadsboard')).toBe('core');
  });

  it('licenses a route by its module, and every route when modules are absent', () => {
    expect(routeLicensed(BILLING_ONLY, '/billing')).toBe(true);
    expect(routeLicensed(BILLING_ONLY, '/members')).toBe(true);
    expect(routeLicensed(BILLING_ONLY, '/leads/ld_1')).toBe(false);
    expect(routeLicensed(undefined, '/leads/ld_1')).toBe(true);
  });
});

describe('a refusal from the server', () => {
  beforeEach(() => {
    clearLicenceRefusal();
    useLicenceRefusal.setState({ path: '/' });
  });

  it('belongs to the screen on display and only replaces a screen of that module', () => {
    useLicenceRefusal.setState({ path: '/reports' });
    recordLicenceRefusal('reports');
    const refusal = useLicenceRefusal.getState().refusal;
    expect(refusal).toEqual({ path: '/reports', module: 'reports' });
    expect(refusalApplies(refusal, '/reports')).toBe(true);
    // Another screen, or a refused panel on a core screen, keeps its own content.
    expect(refusalApplies(refusal, '/billing')).toBe(false);
    expect(refusalApplies({ path: '/members', module: 'billing' }, '/members')).toBe(false);
    expect(refusalApplies({ path: '/leads', module: 'billing' }, '/leads')).toBe(false);
  });
});

describe('plan limits', () => {
  const t = translatorFor('en');
  const limit = (details: Record<string, unknown>) =>
    new ApiError(409, { error: { code: 'LIMIT_REACHED', message: 'This gym’s plan allows 5 staff accounts and 5 are in use.', requestId: 'req_l', details } });

  it('reads the facts of a LIMIT_REACHED answer and nothing else', () => {
    expect(limitReachedOf(limit({ limit: 'staffSeats', used: 5, max: 5 }))).toEqual({ limit: 'staffSeats', used: 5, max: 5 });
    expect(limitReachedOf(limit({ limit: 'somethingNew', used: 5, max: 5 }))).toBeNull();
    expect(limitReachedOf(new ApiError(409, { error: { code: 'CONFLICT', message: 'Taken.', requestId: 'r' } }))).toBeNull();
    expect(limitReachedOf(new Error('offline'))).toBeNull();
  });

  it('says the limit in plain words, to the owner and to everyone else', () => {
    expect(apiErrorText(t, limit({ limit: 'staffSeats', used: 5, max: 5 }), 'Not added.', true)).toBe(
      'Your plan allows 5 staff seats and you have 5. Ask Shark support to raise the limit.',
    );
    expect(apiErrorText(t, limit({ limit: 'branches', used: 1, max: 1 }), 'Not added.', false)).toBe(
      'Your plan allows 1 branch and you have 1. Ask the gym owner to have it raised.',
    );
    expect(apiErrorText(t, limit({ limit: 'activeMembers', used: 200, max: 200 }), 'Not added.', true)).toBe(
      'Your plan allows 200 active members and you have 200. Ask Shark support to raise the limit.',
    );
  });

  it('keeps the server’s message for other refusals, and the fallback for anything else', () => {
    // An unknown limit still reads, from the server's own words.
    expect(apiErrorText(t, limit({ limit: 'somethingNew', used: 1, max: 1 }), 'Not added.', true)).toBe('This gym’s plan allows 5 staff accounts and 5 are in use.');
    expect(apiErrorText(t, new Error('boom'), 'Not added.', true)).toBe('Not added.');
  });

  it('names a module in the console’s language, with an unknown one left as it is', () => {
    expect(moduleLabel(t, 'crm')).toBe('CRM');
    expect(moduleLabel(t, 'member_app')).toBe('Member app');
    expect(moduleLabel(t, 'unheard_of')).toBe('unheard_of');
  });
});

describe('the API client and MODULE_NOT_LICENSED', () => {
  const fetchMock = vi.fn();
  const handler = vi.fn();
  const reply = (status: number, body: unknown) =>
    ({ status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body), headers: new Headers() }) as Response;
  const notLicensed = reply(403, {
    error: { code: 'MODULE_NOT_LICENSED', message: 'Reports is not included in this gym’s plan.', requestId: 'req_m', details: { module: 'reports' } },
  });

  beforeEach(() => {
    sessionStorage.clear();
    fetchMock.mockReset();
    handler.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    onModuleNotLicensed(handler);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    onModuleNotLicensed(null);
  });

  it('reports the module and does not retry a write with a fresh CSRF token', async () => {
    csrf.set('token-held');
    fetchMock.mockResolvedValue(notLicensed);
    const error = await api('/admin/reports/exports', { method: 'POST', body: {} }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('MODULE_NOT_LICENSED');
    expect(handler).toHaveBeenCalledWith('reports');
    // One request: no /auth/csrf refresh, no second attempt.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(csrf.get()).toBe('token-held');
  });

  it('still retries an ordinary 403 once with a fresh token', async () => {
    csrf.set('stale');
    fetchMock
      .mockResolvedValueOnce(reply(403, { error: { code: 'FORBIDDEN', message: 'Bad token.', requestId: 'r1' } }))
      .mockResolvedValueOnce(reply(200, { csrfToken: 'fresh' }))
      .mockResolvedValueOnce(reply(200, { ok: true }));
    await expect(api('/admin/members/mbr_1/notes', { method: 'POST', body: {} })).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(handler).not.toHaveBeenCalled();
  });

  it('does the same for a file download', async () => {
    csrf.set('token-held');
    fetchMock.mockResolvedValue(notLicensed);
    const error = await apiDownload('/admin/reports/export', { body: {} }).catch((e: unknown) => e);
    expect((error as ApiError).code).toBe('MODULE_NOT_LICENSED');
    expect(handler).toHaveBeenCalledWith('reports');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
