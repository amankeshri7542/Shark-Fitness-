import type { ErrorEnvelope } from '@shark/contracts';

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly fields: Array<{ path: string; message: string }>;
  readonly requestId: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, envelope: ErrorEnvelope) {
    super(envelope.error.message);
    this.name = 'ApiError';
    this.status = status;
    this.code = envelope.error.code;
    this.fields = envelope.error.fields ?? [];
    this.requestId = envelope.error.requestId;
    if (envelope.error.details) this.details = envelope.error.details;
  }
}

export class OfflineError extends Error {
  constructor() {
    super('No connection');
    this.name = 'OfflineError';
  }
}

export const API_ORIGIN = (import.meta.env.VITE_API_ORIGIN ?? '').replace(/\/$/, '');
const CSRF_KEY = 'shark.admin.csrf';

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
      /* cookie session remains valid */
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

/** Compatibility shim. There is no bearer credential in localStorage anymore. */
export const auth = {
  get: (): string => 'cookie-session',
  set: (_unused: string): void => undefined,
  clear: (): void => csrf.clear(),
};

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  branchId?: string | null;
  idempotencyKey?: string;
  signal?: AbortSignal;
  /** The step-up and MFA calls themselves: never re-enter the session handlers. */
  skipSessionHandlers?: boolean;
}

/* — Session handlers ————————————————————————————————————————————

   Three server answers are about the session, not about the request, and one
   place in the console deals with each (ui/SessionGuard.tsx):

   - `STEP_UP_REQUIRED`: a high-risk action needs a fresh password (and TOTP)
     check. The handler opens the re-check dialog and resolves once it
     succeeds; the original request is then sent again *unchanged* — same
     body, same Idempotency-Key — so a refund cannot be recorded twice.
   - `UNAUTHENTICATED` on a signed-in console: the session ended (idle,
     expired, revoked). The handler shows "Session expired" and keeps the URL.
   - `MFA_REQUIRED`: the session still owes a code or an enrolment. */

export interface StepUpChallenge {
  mfa: boolean;
  action: string;
}

export interface SessionHandlers {
  stepUp?: (challenge: StepUpChallenge) => Promise<void>;
  sessionEnded?: (reason: string | null, message: string) => void;
  mfaRequired?: (state: 'challenge' | 'enrol') => void;
}

let handlers: SessionHandlers = {};

export function setSessionHandlers(next: SessionHandlers): () => void {
  handlers = next;
  return () => {
    if (handlers === next) handlers = {};
  };
}

/** Paths whose 401 is part of signing in, not a session that ended. */
function isAuthPath(path: string): boolean {
  return path.startsWith('/auth/');
}

/** Runs `attempt`; on a step-up answer, asks for the re-check and runs it once more. */
async function withSessionHandling<T>(path: string, options: { skipSessionHandlers?: boolean }, attempt: () => Promise<T>): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!(error instanceof ApiError) || options.skipSessionHandlers) throw error;
    if (error.code === 'STEP_UP_REQUIRED' && handlers.stepUp) {
      const details = (error.details ?? {}) as Partial<StepUpChallenge>;
      try {
        await handlers.stepUp({ mfa: details.mfa === true, action: String(details.action ?? '') });
      } catch {
        // Dismissed: the action did not happen, and the screen says so.
        throw error;
      }
      return attempt();
    }
    if (error.code === 'MFA_REQUIRED' && handlers.mfaRequired) {
      handlers.mfaRequired((error.details as { state?: 'challenge' | 'enrol' } | undefined)?.state ?? 'challenge');
    } else if (error.status === 401 && error.code === 'UNAUTHENTICATED' && !isAuthPath(path) && handlers.sessionEnded) {
      handlers.sessionEnded(((error.details as { reason?: string } | undefined)?.reason) ?? null, error.message);
    }
    throw error;
  }
}

/**
 * Called when the server refuses a request because the gym is not licensed
 * for that module (S03): 403 MODULE_NOT_LICENSED with `details.module`.
 * ui/NotLicensed turns it into the "not included in your plan" state.
 */
let notLicensedHandler: ((module: string) => void) | null = null;
export function onModuleNotLicensed(handler: ((module: string) => void) | null): void {
  notLicensedHandler = handler;
}

function isNotLicensed(status: number, envelope: ErrorEnvelope | null): boolean {
  return status === 403 && envelope?.error?.code === 'MODULE_NOT_LICENSED';
}

function reportNotLicensed(status: number, envelope: ErrorEnvelope | null): void {
  if (!isNotLicensed(status, envelope)) return;
  const module = envelope?.error.details?.module;
  notLicensedHandler?.(typeof module === 'string' ? module : 'core');
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const CSRF_EXEMPT = new Set(['/auth/password', '/auth/otp/start', '/auth/otp/verify', '/auth/activation/redeem', '/auth/recovery/redeem']);

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return withSessionHandling(path, options, () => request<T>(path, options));
}

async function request<T>(path: string, options: RequestOptions): Promise<T> {
  const method = options.method ?? 'GET';
  const guarded = !SAFE_METHODS.has(method) && !CSRF_EXEMPT.has(path);
  if (guarded && !csrf.get()) await refreshCsrf();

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
  if (options.body !== undefined) headers['content-type'] = 'application/json';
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
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch {
    throw new OfflineError();
  }

  if (response.status === 204) return undefined as T;
  const text = await response.text();
  const payload = text ? (JSON.parse(text) as unknown) : null;

  if (!response.ok) {
    // A step-up or MFA answer leaves the session (and its token) in place.
    if (response.status === 401 && (payload as ErrorEnvelope | null)?.error?.code === 'UNAUTHENTICATED') csrf.clear();
    reportNotLicensed(response.status, payload as ErrorEnvelope | null);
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
 * A POST that answers with a file (a CSV export) rather than JSON. Same CSRF
 * handling as `api`, including the one retry on a stale token; an error body
 * is still the JSON envelope, so failures surface as an ApiError.
 */
export async function apiDownload(
  path: string,
  options: { body: unknown; branchId?: string | null },
): Promise<{ blob: Blob; filename: string | null }> {
  return withSessionHandling(path, {}, () => download(path, options));
}

async function download(
  path: string,
  options: { body: unknown; branchId?: string | null },
): Promise<{ blob: Blob; filename: string | null }> {
  if (!csrf.get()) await refreshCsrf();

  const attempt = async (): Promise<Response> => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (options.branchId) headers['x-branch-id'] = options.branchId;
    const token = csrf.get();
    if (token) headers['x-csrf-token'] = token;
    try {
      return await fetch(`${API_ORIGIN}/v1${path}`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify(options.body),
      });
    } catch {
      throw new OfflineError();
    }
  };

  const envelopeOf = async (refused: Response): Promise<ErrorEnvelope | null> => {
    const text = await refused.text();
    return (text ? JSON.parse(text) : null) as ErrorEnvelope | null;
  };

  // Same reasoning as `api`: a CSRF refusal looks like any other 403, and
  // retrying once is safe because it happens before a handler. A module the
  // gym is not licensed for is the one 403 a fresh token cannot change.
  let response = await attempt();
  let envelope: ErrorEnvelope | null = null;
  if (response.status === 403) {
    envelope = await envelopeOf(response);
    if (!isNotLicensed(403, envelope)) {
      csrf.clear();
      await refreshCsrf();
      response = await attempt();
      envelope = null;
    }
  }

  if (!response.ok) {
    envelope ??= await envelopeOf(response);
    if (response.status === 401 && envelope?.error?.code === 'UNAUTHENTICATED') csrf.clear();
    reportNotLicensed(response.status, envelope);
    throw new ApiError(response.status, envelope as ErrorEnvelope);
  }

  const disposition = response.headers.get('content-disposition') ?? '';
  const filename = disposition.match(/filename="([^"]+)"/)?.[1] ?? null;
  return { blob: await response.blob(), filename };
}

/** Hands a blob to the browser as a download. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
