import type { Context, MiddlewareHandler, Next } from 'hono';
import { getCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import { getConnInfo } from '@hono/node-server/conninfo';
import { isIP } from 'node:net';
import { ZodError } from 'zod';
import { can } from '@shark/domain';
import { AppError } from '../lib/errors.js';
import { runtimeConfig } from '../lib/config.js';
import { id } from '../lib/ids.js';
import { SESSION_COOKIE, setSessionCookie } from '../lib/security.js';
import { MEMBER_SESSION_TTL, markActivity, resolveSessionToken } from '../services/auth.js';
import { log, reportException } from '../lib/observability.js';
import { recordHttpRequest } from '../lib/metrics.js';
import type { RequestContext } from '../lib/context.js';
import { bodyLimitRefusal } from './body-limit.js';
import { asSystem, bindRequestTenant, runInRequestScope } from '../db/tenant-scope.js';

declare module 'hono' {
  interface ContextVariableMap {
    ctx: RequestContext;
    requestId: string;
  }
}

export function ctxOf(c: Context): RequestContext {
  return c.get('ctx');
}

/**
 * Opens the request's tenant scope (ADR 0006). It starts unbound: until
 * something binds the request to a tenant (a session, a door reader's key, a
 * public site's slug), any query on a tenant-owned table is refused rather than
 * run across every gym. Must be the first middleware.
 */
export const tenantScope: MiddlewareHandler = (c, next) =>
  runInRequestScope(`${c.req.method} ${c.req.path.slice(0, 120)}`, () => next());

export const requestId: MiddlewareHandler = async (c, next) => {
  const supplied = c.req.header('x-request-id');
  const rid = supplied && /^[A-Za-z0-9._:-]{1,128}$/.test(supplied) ? supplied : id('req');
  c.set('requestId', rid);
  c.header('x-request-id', rid);
  await next();
};

export const logger: MiddlewareHandler = async (c, next) => {
  const started = performance.now();
  try {
    await next();
  } finally {
    const elapsedMs = performance.now() - started;
    const durationMs = Math.round(elapsedMs);
    const status = c.res.status;
    const requestContext = c.get('ctx') as RequestContext | undefined;
    // The route *template*, never the path: ids must not become label values.
    recordHttpRequest(c.req.method, c.req.routePath || 'unmatched', status, elapsedMs / 1_000);
    log(status >= 500 ? 'error' : durationMs > 400 ? 'warn' : 'info', 'http_request', {
      requestId: c.get('requestId') ?? 'unknown',
      method: c.req.method,
      route: c.req.routePath || 'unmatched',
      status,
      durationMs,
      ...(requestContext
        ? {
            tenantId: requestContext.tenantId,
            branchScope: requestContext.activeBranchId ? [requestContext.activeBranchId] : requestContext.branchIds,
            actorId: requestContext.impersonatorId ?? requestContext.userId,
          }
        : {}),
    });
  }
};

export const errorHandler = (thrown: unknown, c: Context): Response => {
  const requestIdValue = c.get('requestId') ?? 'unknown';
  // A body over a streamed cap fails whatever reads it, and the reader may
  // turn that into another error: the JSON validator calls it malformed JSON,
  // a handler's `c.req.text()` an unknown 500. The cap's 413 is the answer.
  const err = bodyLimitRefusal(c) ?? thrown;

  if (err instanceof AppError) {
    if (err.retryAfterSec !== undefined) c.header('retry-after', String(err.retryAfterSec));
    return c.json(
      {
        error: {
          code: err.code,
          message: err.message,
          ...(err.fields ? { fields: err.fields } : {}),
          ...(err.retryAfterSec !== undefined ? { retryAfterSec: err.retryAfterSec } : {}),
          ...(err.details ? { details: err.details } : {}),
          requestId: requestIdValue,
        },
      },
      err.status as 400,
    );
  }

  if (err instanceof ZodError) {
    return c.json(
      {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Some of those details need another look.',
          fields: err.errors.map((e) => ({ path: e.path.join('.'), code: e.code, message: e.message })),
          requestId: requestIdValue,
        },
      },
      422,
    );
  }

  // Hono's validator refuses a body it cannot parse as JSON with a 400
  // HTTPException. That is the caller's mistake, but it fell through to the
  // 500 below and reported an exception to the team on every typo.
  if (err instanceof HTTPException && err.status === 400) {
    return c.json(
      { error: { code: 'VALIDATION_FAILED', message: 'The request body is not valid JSON.', requestId: requestIdValue } },
      422,
    );
  }

  const message = err instanceof Error ? err.message : String(err);
  // A write that named another gym's row (ADR 0006). The database refused it;
  // to the caller that row does not exist, which is the answer a read gives
  // too. A service let a foreign id through, so the team still hears of it.
  if (message.includes('TENANT_MISMATCH')) {
    reportException(err, { requestId: requestIdValue, route: c.req.routePath || 'unmatched', kind: 'tenant_reference_refused' });
    return c.json({ error: { code: 'NOT_FOUND', message: 'That record was not found.', requestId: requestIdValue } }, 404);
  }
  if (message.includes('CAPACITY_EXHAUSTED')) {
    return c.json(
      { error: { code: 'CAPACITY_EXHAUSTED', message: 'That class filled up while you were deciding.', requestId: requestIdValue } },
      409,
    );
  }
  if (message.includes('UNIQUE constraint failed')) {
    return c.json(
      { error: { code: 'CONFLICT', message: 'That already exists.', requestId: requestIdValue } },
      409,
    );
  }

  const requestContext = c.get('ctx') as RequestContext | undefined;
  reportException(err, {
    requestId: requestIdValue,
    route: c.req.routePath || 'unmatched',
    ...(requestContext
      ? {
          tenantId: requestContext.tenantId,
          branchScope: requestContext.activeBranchId ? [requestContext.activeBranchId] : requestContext.branchIds,
          actorId: requestContext.impersonatorId ?? requestContext.userId,
        }
      : {}),
  });
  return c.json(
    { error: { code: 'INTERNAL', message: 'Something went wrong on our side. The team has been notified.', requestId: requestIdValue } },
    500,
  );
};

/**
 * Writes that a person did not cause. They keep a session alive no more than a
 * background read does, so a console left open on a desk still times out.
 */
const BACKGROUND_WRITES = new Set(['/v1/me/realtime-ticket', '/v1/auth/session/activity']);

const SESSION_ENDED_MESSAGE: Record<string, string> = {
  idle: 'You were signed out after a period of inactivity. Sign in again to continue.',
  expired: 'Your session has ended. Sign in again.',
  revoked: 'This session was signed out. Sign in again to continue.',
};

function sessionFrom(c: Context, allowPartial: boolean): RequestContext {
  const bearer = c.req.header('authorization')?.replace(/^Bearer\s+/i, '');
  // A public API key (S09) is a credential for /v1/api only. Named here so
  // that a key sent to the console's or the app's routes is refused for what
  // it is, not looked up as a session token.
  if (bearer?.startsWith('shk_')) {
    throw new AppError('UNAUTHENTICATED', 'API keys work only on the public API under /v1/api.');
  }
  if (bearer && runtimeConfig.isProduction && !runtimeConfig.allowBearerAuth) {
    throw new AppError('UNAUTHENTICATED', 'Use the secure browser session to continue.');
  }

  const cookie = getCookie(c, SESSION_COOKIE);
  const raw = bearer ?? cookie;
  if (!raw) throw new AppError('UNAUTHENTICATED', 'Sign in to continue.');

  const resolution = resolveSessionToken(raw);
  if (resolution.status === 'ended') {
    throw new AppError('UNAUTHENTICATED', SESSION_ENDED_MESSAGE[resolution.reason] ?? 'Your session has ended. Sign in again.', {
      details: { reason: resolution.reason },
    });
  }
  if (resolution.status === 'unknown') throw new AppError('UNAUTHENTICATED', 'Your session has ended. Sign in again.');
  if (resolution.status === 'partial' && !allowPartial) {
    throw new AppError(
      'MFA_REQUIRED',
      resolution.ctx.mfaState === 'enrol'
        ? 'Set up two-step sign-in to continue.'
        : 'Enter the code from your authenticator app to continue.',
      { details: { state: resolution.ctx.mfaState } },
    );
  }
  const ctx = resolution.ctx;
  // From here on the request speaks for this session's gym, and only it
  // (ADR 0006): every query later in the request is compiled for this tenant.
  bindRequestTenant(ctx.tenantId);
  ctx.authMethod = bearer ? 'bearer' : 'cookie';
  // Members are on a 30-day *sliding* session: when the server extends it,
  // the cookie's own lifetime has to move too, or the browser drops it 30
  // days after sign-in however often the app is used.
  if (resolution.status === 'active' && resolution.renewedUntil !== undefined && !bearer) {
    setSessionCookie(c, raw, MEMBER_SESSION_TTL);
  }
  if (resolution.status === 'active' && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && !BACKGROUND_WRITES.has(c.req.path)) {
    markActivity(ctx.sessionId, ctx.lastActiveAt);
  }
  return ctx;
}

/**
 * Only the MFA routes and sign-out use this: it also accepts a session that
 * has proved a password but still owes a TOTP code or an enrolment.
 */
export const authenticatePartial: MiddlewareHandler = async (c, next) => {
  const ctx = sessionFrom(c, true);
  ctx.requestId = c.get('requestId') ?? ctx.requestId;
  c.set('ctx', ctx);
  await next();
};

export const authenticate: MiddlewareHandler = async (c, next) => {
  const ctx = sessionFrom(c, false);

  // The branch switcher, and the only thing that narrows a request.
  //
  // Absent or empty means *no selection* — the request covers every branch the
  // caller may see. It must not fall back to a default branch: the console
  // says "All branches" precisely by sending nothing, and a server-side
  // default turns that label into a lie.
  //
  // Present but outside the caller's entitlement is refused here rather than
  // ignored. Ignoring it was the tempting reading and it is worse than an
  // error: the client asked about one branch and would be handed another
  // branch's figures under the first one's heading. A branch id the caller
  // does not hold is refused identically whether or not it exists, so this
  // leaks nothing about the tenant's shape.
  const requested = c.req.header('x-branch-id')?.trim();
  if (requested) {
    if (!ctx.branchIds.includes(requested)) {
      throw new AppError('FORBIDDEN', 'You do not have access to this branch.');
    }
    ctx.activeBranchId = requested;
  }

  ctx.requestId = c.get('requestId') ?? ctx.requestId;
  c.set('ctx', ctx);
  await next();
};

/** Why a request carrying no live session was refused, held until the
 *  address limiter after `sessionIfAny` has counted it. Keyed on the
 *  request's own context. */
const heldRefusals = new WeakMap<Context, unknown>();

/**
 * `auth` (authenticate or authenticatePartial), except that a request with no
 * live session goes on with its refusal held, so the limiters after it can
 * count it by address while a signed-in request is counted as its person.
 * End the chain with `requireHeldSession`, which refuses it with the same
 * error. Resolving first is what keeps session-less junk from a shared
 * address (gym Wi-Fi) from refusing the signed-in people behind it (S01).
 */
export function sessionIfAny(auth: MiddlewareHandler): MiddlewareHandler {
  return async (c, next) => {
    try {
      await auth(c, async () => {});
    } catch (refusal) {
      heldRefusals.set(c, refusal);
    }
    await next();
  };
}

/** Refuses what `sessionIfAny` held, with the same status and reason. */
export const requireHeldSession: MiddlewareHandler = async (c, next) => {
  if (heldRefusals.has(c)) throw heldRefusals.get(c);
  await next();
};

export const staffOnly: MiddlewareHandler = async (c, next) => {
  const ctx = ctxOf(c);
  if (ctx.role === 'member') throw new AppError('FORBIDDEN', 'This area is for gym staff.');
  await next();
};

/**
 * The gate on every platform route (PF-PLAT-004, PF-PLAT-006).
 *
 * Three refusals, and the order matters.
 *
 * **An impersonated session is refused outright**, whoever it is impersonating.
 * Support borrows a gym owner's view to answer a ticket; it must not be able to
 * use that borrowed session to re-enter the tooling their own role withholds,
 * and asking "but is the *impersonated* role allowed?" is the question that
 * gets this wrong the day support enters another operator's account. The
 * session's permissions are stripped as well (`resolveSession`) — this is the
 * door, that is the lock.
 *
 * **A tenant role is refused** however senior. An owner is the most powerful
 * person inside one gym and has no standing over anybody else's.
 *
 * **Then, and only then, the permission is checked.**
 *
 * Cross-tenant reads exist nowhere else in this product. Every other service
 * filters on `ctx.tenantId`; the platform service is the single place allowed
 * to look past it, and this middleware is what makes that safe to say.
 */
export function platformOnly(permission: 'platform.admin' | 'platform.impersonate'): MiddlewareHandler {
  return async (c, next) => {
    const ctx = ctxOf(c);

    if (ctx.impersonatorId) {
      throw new AppError('FORBIDDEN', 'Platform tools are not available inside a support session. End it first.');
    }
    if (ctx.role !== 'platform_admin' && ctx.role !== 'platform_support') {
      // Deliberately the same answer a wrong permission gets: whether this
      // deployment has a platform console at all is not a tenant's business.
      throw new AppError('FORBIDDEN', 'Your role does not include this action.');
    }
    if (!can(ctx.role, permission)) {
      throw new AppError('FORBIDDEN', 'Your role does not include this action.');
    }
    // The platform console is the one place allowed to look past a tenant, so
    // it is the one place that runs as the system (ADR 0006) — and only after
    // the three refusals above. Writes into a gym re-enter that gym's scope
    // (services/platform.ts).
    await asSystem(`platform console (${permission})`, () => next());
  };
}

export const memberOnly: MiddlewareHandler = async (c, next) => {
  const ctx = ctxOf(c);
  if (!ctx.memberId) throw new AppError('FORBIDDEN', 'This area is for members.');
  await next();
};

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

interface RateLimitStore {
  buckets: Map<string, RateLimitBucket>;
  overflow: RateLimitBucket | null;
  requestsSinceCleanup: number;
}

export interface RateLimitOptions {
  /** IP for public boundaries; actor/tenant require `authenticate` first.
   *  `tenant-if-signed-in` is for public routes that may carry a session: the
   *  signed-in tenant's budget, or one shared `anonymous` budget. A function
   *  names the identity itself — the public website keys on the tenant it
   *  resolved from the URL, which no session carries. */
  identity?: 'ip' | 'actor' | 'tenant' | 'tenant-if-signed-in' | ((c: Context) => string);
  /** A stable bucket joins paths into one budget and avoids id-based bypasses. */
  bucket?: string;
  /** Which requests this budget counts, on a route that resolved an optional
   *  session (`ctx`) before it. `anonymous` lets a request that carries a
   *  live session through uncounted; `signed-in` lets one without a session
   *  through. Pair the two so every request is counted by exactly one: then a
   *  shared address's budget is spent only by requests with no session, and
   *  junk from gym Wi-Fi cannot refuse a signed-in person behind it. */
  appliesTo?: 'anonymous' | 'signed-in';
  /** `refusals` counts only requests the rest of the chain refuses as
   *  UNAUTHENTICATED, and refuses every request (right or wrong) once the
   *  budget is spent: a brute-force budget for a credential check that wraps
   *  it, so a guess that would have been right after the limit is refused too
   *  (S09 public API). */
  counts?: 'requests' | 'refusals';
  /** Override only for isolated middleware tests; runtime uses boot config. */
  trustedProxyHops?: number;
}

/** One hostile header stream cannot grow a limiter Map without bound. */
export const RATE_LIMIT_MAX_IDENTITIES = 2_048;
const RATE_LIMIT_CLEANUP_INTERVAL = 128;
const rateLimitStores = new Set<RateLimitStore>();

function clearExpiredBuckets(store: RateLimitStore, atMs: number): void {
  for (const [key, bucket] of store.buckets) {
    if (bucket.resetAt <= atMs) store.buckets.delete(key);
  }
  if (store.overflow && store.overflow.resetAt <= atMs) store.overflow = null;
}

export function clientIpFromAddresses(
  directAddress: string | undefined,
  forwardedFor: string | undefined,
  trustedProxyHops: number,
): string {
  const direct = directAddress && isIP(directAddress) ? directAddress : 'local';
  if (trustedProxyHops === 0 || !forwardedFor) return direct;

  const forwarded = forwardedFor.split(',').map((value) => value.trim()).filter(Boolean);
  const candidate = forwarded[forwarded.length - trustedProxyHops];
  return candidate && isIP(candidate) ? candidate : direct;
}

export function clientIp(c: Context, trustedProxyHops = runtimeConfig.trustedProxyHops): string {
  let directAddress: string | undefined;
  try {
    directAddress = getConnInfo(c)?.remote.address;
  } catch {
    // `app.request()` has no Node socket. Production requests do; tests and
    // non-Node adapters safely collapse to the local fallback.
  }
  return clientIpFromAddresses(directAddress, c.req.header('x-forwarded-for'), trustedProxyHops);
}

function identityFor(c: Context, identity: NonNullable<RateLimitOptions['identity']>, trustedProxyHops: number): string {
  if (typeof identity === 'function') return identity(c);
  if (identity === 'tenant-if-signed-in') {
    return (c.get('ctx') as RequestContext | undefined)?.tenantId ?? 'anonymous';
  }
  if (identity === 'actor' || identity === 'tenant') {
    const ctx = c.get('ctx') as RequestContext | undefined;
    if (!ctx) throw new Error('Authenticated rate limiting must run after authentication.');
    return identity === 'tenant' ? ctx.tenantId : `${ctx.tenantId}:${ctx.impersonatorId ?? ctx.userId}`;
  }
  return clientIp(c, trustedProxyHops);
}

/** Every handler `rateLimit()` has built, so a test can walk a route's
 *  middleware chain and prove an unauthenticated route is limited. */
const rateLimiters = new WeakSet<MiddlewareHandler>();

export function isRateLimiter(handler: unknown): boolean {
  return typeof handler === 'function' && rateLimiters.has(handler as MiddlewareHandler);
}

export function rateLimit(max: number, windowMs: number, options: RateLimitOptions = {}): MiddlewareHandler {
  if (!Number.isInteger(max) || max < 1) throw new RangeError('Rate-limit max must be a positive integer.');
  if (!Number.isFinite(windowMs) || windowMs < 1) throw new RangeError('Rate-limit window must be positive.');
  const trustedProxyHops = options.trustedProxyHops ?? runtimeConfig.trustedProxyHops;
  if (!Number.isInteger(trustedProxyHops) || trustedProxyHops < 0 || trustedProxyHops > 5) {
    throw new RangeError('trustedProxyHops must be an integer from 0 to 5.');
  }
  const store: RateLimitStore = { buckets: new Map(), overflow: null, requestsSinceCleanup: 0 };
  rateLimitStores.add(store);

  const limiter: MiddlewareHandler = async (c: Context, next: Next) => {
    const signedIn = (c.get('ctx') as RequestContext | undefined) !== undefined;
    if (options.appliesTo && signedIn !== (options.appliesTo === 'signed-in')) {
      await next();
      return;
    }
    const nowMs = Date.now();
    store.requestsSinceCleanup += 1;
    if (store.requestsSinceCleanup >= RATE_LIMIT_CLEANUP_INTERVAL) {
      clearExpiredBuckets(store, nowMs);
      store.requestsSinceCleanup = 0;
    }

    const identity = identityFor(c, options.identity ?? 'ip', trustedProxyHops);
    const key = `${options.bucket ?? c.req.path}:${identity}`;
    let bucket = store.buckets.get(key);
    if (bucket && bucket.resetAt <= nowMs) {
      store.buckets.delete(key);
      bucket = undefined;
    }

    if (!bucket) {
      if (store.buckets.size >= RATE_LIMIT_MAX_IDENTITIES) clearExpiredBuckets(store, nowMs);
      if (store.buckets.size < RATE_LIMIT_MAX_IDENTITIES) {
        bucket = { count: 0, resetAt: nowMs + windowMs };
        store.buckets.set(key, bucket);
      } else {
        // Fail boundedly under high-cardinality input. New identities share a
        // single fixed bucket instead of allocating attacker-controlled keys.
        if (!store.overflow || store.overflow.resetAt <= nowMs) {
          store.overflow = { count: 0, resetAt: nowMs + windowMs };
        }
        bucket = store.overflow;
      }
    }

    if (bucket && bucket.count >= max) {
      throw new AppError('RATE_LIMITED', 'Too many attempts. Try again shortly.', {
        retryAfterSec: Math.ceil((bucket.resetAt - nowMs) / 1000),
      });
    }
    if (options.counts === 'refusals') {
      // Hono hands a later handler's error to onError before `next()` returns,
      // so the refusal is read from `c.error`; a rethrow is caught too.
      const refused = (error: unknown) => error instanceof AppError && error.code === 'UNAUTHENTICATED';
      try {
        await next();
      } catch (error) {
        if (bucket && refused(error)) bucket.count += 1;
        throw error;
      }
      if (bucket && refused(c.error)) bucket.count += 1;
      return;
    }
    if (bucket) {
      bucket.count += 1;
    }
    await next();
  };
  rateLimiters.add(limiter);
  return limiter;
}

/** Reset/introspection for deterministic integration tests only. */
export function resetRateLimitsForTest(): void {
  for (const store of rateLimitStores) {
    store.buckets.clear();
    store.overflow = null;
    store.requestsSinceCleanup = 0;
  }
}

export function rateLimitBucketCountForTest(): number {
  let count = 0;
  for (const store of rateLimitStores) count += store.buckets.size;
  return count;
}
