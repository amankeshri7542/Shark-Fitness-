import type { ErrorEnvelope } from '@shark/contracts';

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly fields: Array<{ path: string; message: string }>;
  readonly requestId: string;
  readonly retryAfterSec?: number;
  /** Extra facts the server attached, e.g. `{ module }` on MODULE_NOT_LICENSED. */
  readonly details: Record<string, unknown>;

  constructor(status: number, envelope: ErrorEnvelope) {
    super(envelope.error.message);
    this.name = 'ApiError';
    this.status = status;
    this.code = envelope.error.code;
    this.fields = envelope.error.fields ?? [];
    this.requestId = envelope.error.requestId;
    this.details = envelope.error.details ?? {};
    if (envelope.error.retryAfterSec !== undefined) this.retryAfterSec = envelope.error.retryAfterSec;
  }
}

export class OfflineError extends Error {
  constructor() {
    super('No connection');
    this.name = 'OfflineError';
  }
}

export const API_ORIGIN = (import.meta.env.VITE_API_ORIGIN ?? '').replace(/\/$/, '');
const CSRF_KEY = 'shark.member.csrf';

export const csrf = {
  get: (): string | null => {
    try {
      return sessionStorage.getItem(CSRF_KEY);
    } catch {
      return null;
    }
  },
  set: (value: string): void => {
    try {
      sessionStorage.setItem(CSRF_KEY, value);
    } catch {
      /* in-memory cookie session still works until reload */
    }
  },
  clear: (): void => {
    try {
      sessionStorage.removeItem(CSRF_KEY);
    } catch {
      /* nothing to clear */
    }
  },
};

/** Compatibility shim while callers migrate from bearer tokens. Authentication now lives only in the HttpOnly cookie. */
export const auth = {
  get: (): string => 'cookie-session',
  set: (_unused: string): void => undefined,
  clear: (): void => csrf.clear(),
};

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  branchId?: string;
  idempotencyKey?: string;
  signal?: AbortSignal;
  /** Multipart upload (P05 photos). Sent as-is; the browser sets the boundary. */
  form?: FormData;
  /**
   * A read started before the session is proven (lib/opening-data.ts): a 401
   * is left to the caller instead of ending the session, because the boot
   * check (/me) decides that and says why.
   */
  beforeSession?: boolean;
}

/**
 * Called when a signed-in request comes back 401: the session ended on the
 * server (expired, revoked from another device, account locked). Sign-in and
 * session-probe paths are excluded; they report 401 to their own caller.
 */
let sessionExpiredHandler: (() => void) | null = null;
export function onSessionExpired(handler: (() => void) | null): void {
  sessionExpiredHandler = handler;
}
const SESSION_PROBES = new Set(['/me', '/auth/sign-out', '/auth/csrf']);
function reportExpiry(path: string): void {
  if (path.startsWith('/auth/') || SESSION_PROBES.has(path)) return;
  sessionExpiredHandler?.();
}

/**
 * Called when the server refuses a request because the gym is not licensed
 * for that module (S03): 403 MODULE_NOT_LICENSED with `details.module`.
 * lib/modules.ts turns it into the "not included in your gym's plan" state.
 */
let notLicensedHandler: ((module: string) => void) | null = null;
export function onModuleNotLicensed(handler: ((module: string) => void) | null): void {
  notLicensedHandler = handler;
}
function reportNotLicensed(status: number, payload: unknown): void {
  const error = (payload as Partial<ErrorEnvelope> | null)?.error;
  if (status !== 403 || error?.code !== 'MODULE_NOT_LICENSED') return;
  const module = error.details?.module;
  notLicensedHandler?.(typeof module === 'string' ? module : 'member_app');
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const CSRF_EXEMPT = new Set(['/auth/password', '/auth/otp/start', '/auth/otp/verify', '/auth/activation/redeem', '/auth/recovery/redeem']);

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const guarded = !SAFE_METHODS.has(method) && !CSRF_EXEMPT.has(path);
  if (guarded && !csrf.get()) {
    await refreshCsrf();
  }

  try {
    return await send<T>(path, options, method);
  } catch (error) {
    // A refused CSRF token is recoverable, and this one is easy to end up
    // holding: the token lives in per-tab sessionStorage while the cookie it
    // has to match is shared, so signing in anywhere else reissues the cookie
    // and leaves every other tab carrying a token the server will refuse.
    // Nothing clears it, so that tab's every write fails until it is closed.
    // Take a fresh token and run the write once more instead. Retrying is safe
    // because a CSRF refusal happens in middleware, before any handler runs.
    // A module the gym is not licensed for is also a 403, but no fresh token
    // changes that answer.
    if (guarded && error instanceof ApiError && error.status === 403 && error.code !== 'MODULE_NOT_LICENSED' && csrf.get()) {
      csrf.clear();
      await refreshCsrf();
      return await send<T>(path, options, method);
    }
    throw error;
  }
}

async function send<T>(path: string, options: RequestOptions, method: string): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.body !== undefined && !options.form) headers['content-type'] = 'application/json';
  if (options.branchId) headers['x-branch-id'] = options.branchId;
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
  const csrfToken = csrf.get();
  if (!SAFE_METHODS.has(method) && csrfToken) headers['x-csrf-token'] = csrfToken;

  let response: Response;
  try {
    response = await fetch(`${API_ORIGIN}/v1${path}`, {
      method,
      headers,
      credentials: 'include',
      ...(options.form ? { body: options.form } : options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch {
    throw new OfflineError();
  }

  if (response.status === 204) return undefined as T;
  const text = await response.text();
  const payload = text ? (JSON.parse(text) as unknown) : null;

  if (!response.ok) {
    if (response.status === 401) {
      csrf.clear();
      if (!options.beforeSession) reportExpiry(path);
    }
    reportNotLicensed(response.status, payload);
    throw new ApiError(response.status, payload as ErrorEnvelope);
  }

  if (payload && typeof payload === 'object' && 'csrfToken' in payload && typeof payload.csrfToken === 'string') {
    csrf.set(payload.csrfToken);
  }
  return payload as T;
}

async function refreshCsrf(): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${API_ORIGIN}/v1/auth/csrf`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      credentials: 'include',
    });
  } catch {
    throw new OfflineError();
  }
  const text = await response.text();
  const payload = text ? (JSON.parse(text) as { csrfToken?: string } | ErrorEnvelope) : null;
  if (!response.ok) {
    if (response.status === 401) csrf.clear();
    throw new ApiError(response.status, payload as ErrorEnvelope);
  }
  if (payload && 'csrfToken' in payload && payload.csrfToken) csrf.set(payload.csrfToken);
}

export function idempotencyKey(scope: string, ...parts: (string | number)[]): string {
  return `${scope}:${parts.join(':')}:${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * Multipart upload of one file as field `file` (message attachments). Online
 * only: a photo of an injury is not something to queue silently for later.
 */
export async function uploadFile<T>(path: string, file: File): Promise<T> {
  if (!csrf.get()) await refreshCsrf();
  const form = new FormData();
  form.append('file', file);
  let response: Response;
  try {
    response = await fetch(`${API_ORIGIN}/v1${path}`, {
      method: 'POST',
      headers: { accept: 'application/json', 'x-csrf-token': csrf.get() ?? '' },
      credentials: 'include',
      body: form,
    });
  } catch {
    throw new OfflineError();
  }
  const text = await response.text();
  const payload = text ? (JSON.parse(text) as unknown) : null;
  if (!response.ok) {
    reportNotLicensed(response.status, payload);
    throw new ApiError(response.status, payload as ErrorEnvelope);
  }
  return payload as T;
}

/** A signed `/v1/...` media path as a URL the browser can load. */
export const mediaUrl = (signedPath: string): string => `${API_ORIGIN}${signedPath}`;
