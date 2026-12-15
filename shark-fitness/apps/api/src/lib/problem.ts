import type { Context } from 'hono';
import { HTTP_STATUS_FOR, PROBLEM_CONTENT_TYPE, problemTitle, problemTypeUri, type ErrorCode, type FieldError } from '@shark/contracts';

/**
 * Every error the API answers, as `application/problem+json` (RFC 9457, S11,
 * ADR 0009). The RFC members (`type`, `title`, `status`, `detail`, `instance`)
 * come first, then this API's extensions (`code`, `requestId`, `errors`,
 * `retryAfterSec`, `details`), then the pre-S11 `error` envelope with the same
 * facts, kept for one transition window so a client that reads `error.code`
 * keeps working (K-130). Both are built here from one set of facts, so they
 * cannot disagree.
 */
export interface ProblemFacts {
  code: ErrorCode;
  /** Safe to show a member: never a stack, SQL or why a security check failed. */
  message: string;
  status?: number;
  fields?: FieldError[] | undefined;
  retryAfterSec?: number | undefined;
  details?: Record<string, unknown> | undefined;
}

/** `members.0.email` → `/members/0/email` (RFC 6901 escaping). */
export function jsonPointer(path: string): string {
  if (!path) return '';
  return `/${path
    .split('.')
    .map((part) => part.replaceAll('~', '~0').replaceAll('/', '~1'))
    .join('/')}`;
}

export function problemBody(facts: ProblemFacts, requestId: string, instance: string) {
  const status = facts.status ?? HTTP_STATUS_FOR[facts.code];
  return {
    type: problemTypeUri(facts.code),
    title: problemTitle(facts.code),
    status,
    detail: facts.message,
    instance,
    code: facts.code,
    requestId,
    ...(facts.fields
      ? { errors: facts.fields.map((field) => ({ pointer: jsonPointer(field.path), detail: field.message, code: field.code })) }
      : {}),
    ...(facts.retryAfterSec !== undefined ? { retryAfterSec: facts.retryAfterSec } : {}),
    ...(facts.details ? { details: facts.details } : {}),
    error: {
      code: facts.code,
      message: facts.message,
      ...(facts.fields ? { fields: facts.fields } : {}),
      ...(facts.retryAfterSec !== undefined ? { retryAfterSec: facts.retryAfterSec } : {}),
      ...(facts.details ? { details: facts.details } : {}),
      requestId,
    },
  };
}

/**
 * `instance` names this occurrence by its request id, not by the path. Echoing
 * the path would put whatever the caller wrote in the URL (another gym's row
 * id, a token in a link) back into the body and into every log and collector
 * that keeps refusals; the request id is ours and already in `x-request-id`.
 */
export function instanceFor(requestId: string): string {
  return `urn:shark:request:${requestId}`;
}

export function problem(c: Context, facts: ProblemFacts): Response {
  const status = facts.status ?? HTTP_STATUS_FOR[facts.code];
  const requestId = c.get('requestId') ?? 'unknown';
  const body = problemBody(facts, requestId, instanceFor(requestId));
  if (facts.retryAfterSec !== undefined) c.header('retry-after', String(facts.retryAfterSec));
  return c.body(JSON.stringify(body), status as 400, { 'content-type': PROBLEM_CONTENT_TYPE });
}
