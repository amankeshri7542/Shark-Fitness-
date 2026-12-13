import { and, eq } from 'drizzle-orm';
import { db, schema, transact } from '../db/client.js';
import type { RequestContext } from './context.js';
import { conflict } from './errors.js';
import { requestHash } from './crypto.js';

/**
 * Store and replay successful responses for retryable writes.
 *
 * Keys are per gym (`PRIMARY KEY (tenant_id, key)`, S02): the same key sent by
 * two gyms is two unrelated requests, and one gym can neither block nor learn
 * about another's.
 */
export function runIdempotently<T>(
  ctx: RequestContext,
  route: string,
  key: string | undefined,
  requestBody: unknown,
  operation: () => T,
): T {
  if (!key) return operation();

  const hash = requestHash(requestBody);
  const existing = findKey(ctx.tenantId, key);
  if (existing) {
    if (existing.route !== route || existing.requestHash !== hash) {
      throw conflict('This idempotency key was already used for a different request.');
    }
    return existing.responseBody as T;
  }

  return transact(() => {
    const raced = findKey(ctx.tenantId, key);
    if (raced) {
      if (raced.route !== route || raced.requestHash !== hash) {
        throw conflict('This idempotency key was already used for a different request.');
      }
      return raced.responseBody as T;
    }

    const body = operation();
    db.insert(schema.idempotencyKeys)
      .values({ key, tenantId: ctx.tenantId, route, requestHash: hash, responseBody: body, statusCode: 200, createdAt: Date.now() })
      .run();
    return body;
  });
}

function findKey(tenantId: string, key: string) {
  return db
    .select()
    .from(schema.idempotencyKeys)
    .where(and(eq(schema.idempotencyKeys.tenantId, tenantId), eq(schema.idempotencyKeys.key, key)))
    .get();
}
