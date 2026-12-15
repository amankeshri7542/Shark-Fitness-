import { and, desc, eq, isNull, or } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import {
  API_KEY_PATTERN,
  API_KEY_PREFIX_LENGTH,
  API_KEY_ROTATION_OVERLAP_MS,
  API_KEY_SCOPES,
  type ApiKey,
  type ApiKeyCreateInput,
  type ApiKeyRotateInput,
  type ApiKeyScope,
  type ApiKeySecret,
} from '@shark/contracts/api-keys';
import { TENANT_STATUSES, type TenantStatus } from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { asSystem, bindRequestTenant } from '../db/tenant-scope.js';
import { audit } from '../lib/audit.js';
import { runtimeConfig } from '../lib/config.js';
import { requireBranch, requirePermission, type RequestContext } from '../lib/context.js';
import { hashToken } from '../lib/crypto.js';
import { AppError, invalid, notFound, precondition } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { MINUTE, now } from '../lib/time.js';

/* ============================================================================
   API keys for the public REST API (S09). docs/api/README.md is the consumer's
   description; docs/phases/S09/PHASE-NOTES.md says why it is built this way.

   - A key is shown once: in the answer that made it and in the answer that
     rotated it. Only `sha256(key)` is stored. There is no "reveal".
   - The presented key is hashed and looked up by that hash (a unique index),
     so the comparison is an equality on a digest: nothing about the secret
     can be learnt from how long a refusal takes.
   - The hash names its gym, so the lookup runs above the tenant scope
     (`asSystem`, allow-listed in eslint.config.js) and the request is then
     bound to that gym like any other.
   - Unknown, revoked, expired and wrongly formed keys get one answer.
   - `last_used_at` is written at most once every five minutes per key.
   ========================================================================= */

type KeyRow = typeof schema.apiKeys.$inferSelect;

/** How often a key's last use is written down. */
export const LAST_USED_RESOLUTION_MS = 5 * MINUTE;
const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const SECRET_LENGTH = 40;

/** One answer for every refused key, so a refusal says nothing about which keys exist. */
export const KEY_REFUSED_MESSAGE = 'The API key is missing, wrong, revoked or expired. Send it as `Authorization: Bearer shk_…`.';

/** 40 letters and digits, uniformly (rejection sampling keeps base62 unbiased). */
function randomBase62(length: number): string {
  let out = '';
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < 248) out += BASE62[byte % 62];
      if (out.length === length) break;
    }
  }
  return out;
}

export function newApiKeySecret(): string {
  return `shk_${runtimeConfig.isProduction ? 'live' : 'test'}_${randomBase62(SECRET_LENGTH)}`;
}

function iso(ms: number | null | undefined): string | null {
  return ms ? new Date(ms).toISOString() : null;
}

function stateOf(row: KeyRow, at: number): ApiKey['state'] {
  if (row.revokedAt !== null) return 'revoked';
  if (row.expiresAt !== null && row.expiresAt <= at) return 'expired';
  return 'active';
}

function toApiKey(row: KeyRow, createdByName: string, at = now()): ApiKey {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: row.scopes.filter((scope): scope is ApiKeyScope => (API_KEY_SCOPES as readonly string[]).includes(scope)),
    branchId: row.branchId,
    state: stateOf(row, at),
    createdAt: iso(row.createdAt)!,
    createdByName,
    expiresAt: iso(row.expiresAt),
    revokedAt: iso(row.revokedAt),
    lastUsedAt: iso(row.lastUsedAt),
    lastUsedIp: row.lastUsedIp,
    previousKeyValidUntil:
      row.revokedAt === null && row.previousSecretHash && row.previousExpiresAt && row.previousExpiresAt > at ? iso(row.previousExpiresAt) : null,
  };
}

function nameOf(tenantId: string, userId: string): string {
  return (
    db
      .select({ name: schema.users.name })
      .from(schema.users)
      .where(and(eq(schema.users.id, userId), eq(schema.users.tenantId, tenantId)))
      .get()?.name ?? '—'
  );
}

function loadKeyInScope(ctx: RequestContext, keyId: string): KeyRow {
  const row = db
    .select()
    .from(schema.apiKeys)
    .where(and(eq(schema.apiKeys.id, keyId), eq(schema.apiKeys.tenantId, ctx.tenantId)))
    .get();
  if (!row) throw notFound('That API key');
  return row;
}

function view(ctx: RequestContext, keyId: string): ApiKey {
  const row = loadKeyInScope(ctx, keyId);
  return toApiKey(row, nameOf(ctx.tenantId, row.createdByUserId));
}

/* — The console's side ————————————————————————————————————————————— */

export function listApiKeys(ctx: RequestContext): ApiKey[] {
  requirePermission(ctx, 'integrations.manage');
  const rows = db.select().from(schema.apiKeys).where(eq(schema.apiKeys.tenantId, ctx.tenantId)).orderBy(desc(schema.apiKeys.createdAt)).all();
  const names = new Map<string, string>();
  const at = now();
  return rows.map((row) => {
    if (!names.has(row.createdByUserId)) names.set(row.createdByUserId, nameOf(ctx.tenantId, row.createdByUserId));
    return toApiKey(row, names.get(row.createdByUserId)!, at);
  });
}

export function createApiKey(ctx: RequestContext, input: ApiKeyCreateInput): ApiKeySecret {
  requirePermission(ctx, 'integrations.manage');
  const at = now();
  if (input.branchId) {
    requireBranch(ctx, input.branchId);
    const branch = db
      .select({ id: schema.branches.id })
      .from(schema.branches)
      .where(and(eq(schema.branches.id, input.branchId), eq(schema.branches.tenantId, ctx.tenantId)))
      .get();
    if (!branch) throw notFound('That branch');
  }
  const expiresAt = input.expiresAt ? Date.parse(input.expiresAt) : null;
  if (expiresAt !== null && expiresAt <= at) {
    throw invalid('The end date has to be in the future.', [{ path: 'expiresAt', code: 'in_past', message: 'The end date has to be in the future.' }]);
  }
  const scopes = API_KEY_SCOPES.filter((scope) => input.scopes.includes(scope));
  const secret = newApiKeySecret();
  const keyId = id('apk');
  transact(() => {
    db.insert(schema.apiKeys)
      .values({
        id: keyId,
        tenantId: ctx.tenantId,
        name: input.name,
        prefix: secret.slice(0, API_KEY_PREFIX_LENGTH),
        secretHash: hashToken(secret),
        previousSecretHash: null,
        previousExpiresAt: null,
        scopes,
        branchId: input.branchId,
        createdByUserId: ctx.userId,
        createdAt: at,
        updatedAt: at,
        lastUsedAt: null,
        lastUsedIp: null,
        expiresAt,
        revokedAt: null,
        revokedByUserId: null,
      })
      .run();
    audit(ctx, {
      action: 'api_key.created',
      entityType: 'api_key',
      entityId: keyId,
      entityLabel: `${input.name} (${secret.slice(0, API_KEY_PREFIX_LENGTH)}…)`,
      branchId: input.branchId,
      after: { name: input.name, scopes: scopes.join(', '), branchId: input.branchId ?? 'all branches', expiresAt: iso(expiresAt) ?? 'never' },
    });
  });
  return { key: view(ctx, keyId), secret };
}

/**
 * A new secret now. The old one keeps working for an hour (`one_hour`, the
 * default, so a deployment can switch over) or stops at once (`none`, for a
 * key that has leaked). A second rotation inside the hour ends the first old
 * secret: only one previous secret is ever honoured.
 */
export function rotateApiKey(ctx: RequestContext, keyId: string, input: ApiKeyRotateInput): ApiKeySecret {
  requirePermission(ctx, 'integrations.manage');
  const row = loadKeyInScope(ctx, keyId);
  const at = now();
  if (stateOf(row, at) !== 'active') throw precondition('Only an active key can be rotated. Make a new key instead.');
  const overlap = API_KEY_ROTATION_OVERLAP_MS[input.previousKeyValidFor];
  const secret = newApiKeySecret();
  transact(() => {
    db.update(schema.apiKeys)
      .set({
        prefix: secret.slice(0, API_KEY_PREFIX_LENGTH),
        secretHash: hashToken(secret),
        previousSecretHash: overlap > 0 ? row.secretHash : null,
        previousExpiresAt: overlap > 0 ? at + overlap : null,
        updatedAt: at,
      })
      .where(and(eq(schema.apiKeys.id, keyId), eq(schema.apiKeys.tenantId, ctx.tenantId)))
      .run();
    audit(ctx, {
      action: 'api_key.rotated',
      entityType: 'api_key',
      entityId: keyId,
      entityLabel: `${row.name} (${secret.slice(0, API_KEY_PREFIX_LENGTH)}…)`,
      branchId: row.branchId,
      before: { prefix: row.prefix },
      after: { prefix: secret.slice(0, API_KEY_PREFIX_LENGTH), previousKeyValidUntil: overlap > 0 ? iso(at + overlap) : 'ended now' },
    });
  });
  return { key: view(ctx, keyId), secret };
}

/** Ends the key and any old secret still in its overlap, at once. */
export function revokeApiKey(ctx: RequestContext, keyId: string): ApiKey {
  requirePermission(ctx, 'integrations.manage');
  const row = loadKeyInScope(ctx, keyId);
  if (row.revokedAt !== null) return view(ctx, keyId);
  const at = now();
  transact(() => {
    db.update(schema.apiKeys)
      .set({ revokedAt: at, revokedByUserId: ctx.userId, previousSecretHash: null, previousExpiresAt: null, updatedAt: at })
      .where(and(eq(schema.apiKeys.id, keyId), eq(schema.apiKeys.tenantId, ctx.tenantId)))
      .run();
    audit(ctx, {
      action: 'api_key.revoked',
      entityType: 'api_key',
      entityId: keyId,
      entityLabel: `${row.name} (${row.prefix}…)`,
      branchId: row.branchId,
      before: { state: 'active' },
      after: { state: 'revoked' },
    });
  });
  return view(ctx, keyId);
}

/* — The public API's side ——————————————————————————————————————————— */

export interface ApiKeyPrincipal {
  ctx: RequestContext;
  keyId: string;
  name: string;
  prefix: string;
  scopes: ApiKeyScope[];
  /** Null: every branch of the gym. */
  branchId: string | null;
  expiresAt: number | null;
  tenantSlug: string;
}

function refused(): AppError {
  return new AppError('UNAUTHENTICATED', KEY_REFUSED_MESSAGE);
}

/**
 * Who a presented key is, or `UNAUTHENTICATED`. Binds the request to the
 * key's gym. A wrongly formed key is refused before anything is looked up.
 */
export function resolveApiKey(raw: string | undefined, request: { requestId: string; ip: string; userAgent: string }): ApiKeyPrincipal {
  if (!raw || !API_KEY_PATTERN.test(raw)) throw refused();
  const hash = hashToken(raw);
  const at = now();
  const row = asSystem('public API: find the key by its hash', () =>
    db
      .select()
      .from(schema.apiKeys)
      .where(or(eq(schema.apiKeys.secretHash, hash), eq(schema.apiKeys.previousSecretHash, hash)))
      .get(),
  );
  if (!row || stateOf(row, at) !== 'active') throw refused();
  // The old secret of a rotation, past its hour (or ended), is refused like any other.
  if (row.secretHash !== hash && !(row.previousExpiresAt !== null && row.previousExpiresAt > at)) throw refused();

  bindRequestTenant(row.tenantId);
  const tenant = db
    .select({ slug: schema.tenants.slug, status: schema.tenants.status, kind: schema.tenants.kind })
    .from(schema.tenants)
    .where(eq(schema.tenants.id, row.tenantId))
    .get();
  if (!tenant || tenant.kind !== 'customer' || !TENANT_STATUSES[tenant.status as TenantStatus]?.operational) throw refused();
  const creator = db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(and(eq(schema.users.id, row.createdByUserId), eq(schema.users.tenantId, row.tenantId)))
    .get();
  if (!creator) throw refused();

  const branchIds = row.branchId
    ? [row.branchId]
    : db
        .select({ id: schema.branches.id })
        .from(schema.branches)
        .where(eq(schema.branches.tenantId, row.tenantId))
        .all()
        .map((branch) => branch.id);

  if (row.lastUsedAt === null || at - row.lastUsedAt >= LAST_USED_RESOLUTION_MS || row.lastUsedIp !== request.ip) {
    db.update(schema.apiKeys)
      .set({ lastUsedAt: at, lastUsedIp: request.ip.slice(0, 64) })
      .where(and(eq(schema.apiKeys.id, row.id), eq(schema.apiKeys.tenantId, row.tenantId), isNull(schema.apiKeys.revokedAt)))
      .run();
  }

  const ctx: RequestContext = {
    requestId: request.requestId,
    sessionId: `apikey:${row.id}`,
    authMethod: 'api_key',
    tenantId: row.tenantId,
    // The key acts for the gym under the owner who made it: audit rows and
    // lead activity name that person's account, with the key as the actor's name.
    userId: row.createdByUserId,
    memberId: null,
    staffId: null,
    role: 'owner',
    name: `API key ${row.name} (${row.prefix}…)`,
    branchIds,
    activeBranchId: row.branchId,
    // Empty on purpose: the public API checks scopes, never role permissions.
    permissions: [],
    ip: request.ip,
    userAgent: request.userAgent.slice(0, 200),
    impersonatorId: null,
  };
  return {
    ctx,
    keyId: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: row.scopes.filter((scope): scope is ApiKeyScope => (API_KEY_SCOPES as readonly string[]).includes(scope)),
    branchId: row.branchId,
    expiresAt: row.expiresAt,
    tenantSlug: tenant.slug,
  };
}
