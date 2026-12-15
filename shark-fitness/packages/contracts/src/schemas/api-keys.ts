import { z } from 'zod';
import { Id, IsoDateTime } from './identity.js';

/* ============================================================================
   API keys for the public REST API (S09). The console's side: make, list,
   rotate and revoke. The API's own resources are in public-api.ts.

   A key is `shk_live_` (or `shk_test_` outside production) and 40 random
   letters and digits. Only its SHA-256 is stored; the whole key is shown once,
   in the answer that made it (or rotated it). The first 16 characters are kept
   as `prefix` so staff can tell keys apart in a list and in the audit log.
   ========================================================================= */

/**
 * What a key may read or write. A key holds only the scopes it was made with;
 * they cannot be widened later (make a new key instead).
 *
 * `contacts:read` is separate on purpose: without it a member or lead comes
 * back with no email or phone, so a key for attendance analytics never
 * carries anyone's contact details.
 */
export const API_KEY_SCOPES = [
  'members:read',
  'contacts:read',
  'memberships:read',
  'attendance:read',
  'classes:read',
  'billing:read',
  'leads:read',
  'leads:write',
] as const;
export const ApiKeyScope = z.enum(API_KEY_SCOPES);
export type ApiKeyScope = z.infer<typeof ApiKeyScope>;

/** `shk_live_` or `shk_test_`, then 40 letters and digits. */
export const API_KEY_PATTERN = /^shk_(live|test)_[A-Za-z0-9]{40}$/;
/** What the console shows of a key: `shk_live_` and its first 7 characters. */
export const API_KEY_PREFIX_LENGTH = 16;

export const ApiKeyState = z.enum(['active', 'expired', 'revoked']);
export type ApiKeyState = z.infer<typeof ApiKeyState>;

export const ApiKey = z.object({
  id: Id,
  name: z.string(),
  /** The first 16 characters, e.g. `shk_live_Ab3dEf7`. Never the secret part. */
  prefix: z.string(),
  scopes: z.array(ApiKeyScope),
  /** Limited to one branch's data, or null for every branch of the gym. */
  branchId: z.string().nullable(),
  state: ApiKeyState,
  createdAt: z.string(),
  createdByName: z.string(),
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  /** Recorded at most once every five minutes. */
  lastUsedAt: z.string().nullable(),
  lastUsedIp: z.string().nullable(),
  /** After a rotation with an overlap: the old key keeps working until then. */
  previousKeyValidUntil: z.string().nullable(),
});
export type ApiKey = z.infer<typeof ApiKey>;

export const ApiKeyList = z.object({
  items: z.array(ApiKey),
  scopes: z.array(ApiKeyScope),
});
export type ApiKeyList = z.infer<typeof ApiKeyList>;

export const ApiKeyCreateInput = z
  .object({
    name: z.string().trim().min(1, 'Give the key a name.').max(80),
    scopes: z.array(ApiKeyScope).min(1, 'Choose at least one scope.').max(API_KEY_SCOPES.length),
    branchId: Id.nullable().default(null),
    /** Optional end date. None by default: a key lasts until it is revoked. */
    expiresAt: IsoDateTime.nullable().default(null),
  })
  .strict();
export type ApiKeyCreateInput = z.infer<typeof ApiKeyCreateInput>;
export type ApiKeyCreateRequest = z.input<typeof ApiKeyCreateInput>;

/**
 * How long the old key keeps working after a rotation. `one_hour` (the
 * default) gives a deployment time to switch; `none` ends it at once, for a
 * key that has leaked.
 */
export const API_KEY_ROTATION_OVERLAP_MS = { none: 0, one_hour: 60 * 60 * 1000 } as const;
export const ApiKeyRotateInput = z
  .object({ previousKeyValidFor: z.enum(['none', 'one_hour']).default('one_hour') })
  .strict();
export type ApiKeyRotateInput = z.infer<typeof ApiKeyRotateInput>;

/** The only answer that ever carries the whole key. */
export const ApiKeySecret = z.object({ key: ApiKey, secret: z.string() });
export type ApiKeySecret = z.infer<typeof ApiKeySecret>;
