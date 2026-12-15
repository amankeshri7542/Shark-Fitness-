import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestContext } from './context.js';

/**
 * Per-request facts every log line carries (S11): the request id always, and
 * the tenant and actor once something has authenticated the request. The
 * context is read lazily through `context()` because it is only known after
 * the authenticating middleware has run, and several different middlewares
 * set it (session, kiosk, public API key, client-error reporter).
 *
 * Only identifiers go here. Never a name, phone, email, token or body.
 */
interface LogScope {
  requestId: string;
  context: () => RequestContext | undefined;
}

const storage = new AsyncLocalStorage<LogScope>();

export function runWithLogScope<T>(scope: LogScope, fn: () => T): T {
  return storage.run(scope, fn);
}

/** The identifiers of the request this code runs for, if any. */
export function currentLogFields(): { requestId?: string; tenantId?: string; actorId?: string } {
  const scope = storage.getStore();
  if (!scope) return {};
  let ctx: RequestContext | undefined;
  try {
    ctx = scope.context();
  } catch {
    ctx = undefined;
  }
  return {
    requestId: scope.requestId,
    ...(ctx?.tenantId ? { tenantId: ctx.tenantId } : {}),
    ...(ctx ? { actorId: ctx.impersonatorId ?? ctx.userId } : {}),
  };
}

/**
 * A request path with anything that could identify a person or carry a secret
 * replaced: any segment with a digit (other than the `v1` version prefix), an
 * `@`, a `%`, or longer than 32 characters becomes `:x`. Used on the start line, before the router has
 * matched a route template.
 */
export function pathShape(path: string): string {
  return path
    .slice(0, 256)
    .split('/')
    .map((segment) => (!/^v\d{1,2}$/.test(segment) && (/[\d@%]/.test(segment) || segment.length > 32) ? ':x' : segment))
    .join('/');
}
