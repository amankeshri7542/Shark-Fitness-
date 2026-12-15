import { z } from 'zod';
import { AccountState, BranchState, Role, Unit } from '../enums.js';

export const Id = z.string().min(1);
export const IsoDateTime = z.string().datetime({ offset: true });
export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
export const Phone = z.string().regex(/^\+?[0-9 ()-]{7,20}$/, 'enter a valid phone number');
export const Money = z.number().int();

export const Tenant = z.object({
  id: Id,
  slug: z.string(),
  legalName: z.string(),
  displayName: z.string(),
  plan: z.enum(['starter', 'growth', 'scale', 'enterprise']),
  locale: z.string(),
  currency: z.string().length(3),
  timezone: z.string(),
  status: z.enum(['active', 'trial', 'suspended', 'archived']),
  featureFlags: z.record(z.boolean()),
  quotas: z.record(z.number()),
  unitSystem: Unit,
});
export type Tenant = z.infer<typeof Tenant>;

export const Branch = z.object({
  id: Id,
  tenantId: Id,
  name: z.string(),
  slug: z.string(),
  addressLine: z.string(),
  city: z.string(),
  timezone: z.string(),
  capacity: z.number().int(),
  opensAt: z.string(),
  closesAt: z.string(),
  state: BranchState,
  amenities: z.array(z.string()),
  phone: z.string().nullable(),
});
export type Branch = z.infer<typeof Branch>;

/**
 * The languages a person may save as their own (S08). Mirrors
 * `@shark/i18n` LOCALES (apps/member-pwa/src/lib/__tests__/locale-preference.test.ts
 * fails if the two drift). Hindi is still a draft translation; saving it is an
 * explicit choice by the person, never inferred.
 */
export const SavedLocale = z.enum(['en', 'hi']);
export type SavedLocale = z.infer<typeof SavedLocale>;

export const Viewer = z.object({
  userId: Id,
  tenantId: Id,
  memberId: Id.nullable(),
  staffId: Id.nullable(),
  name: z.string(),
  initials: z.string(),
  email: z.string().email().nullable(),
  role: Role,
  accountState: AccountState,
  homeBranchId: Id.nullable(),
  permittedBranchIds: z.array(Id),
  permissions: z.array(z.string()),
  /**
   * The modules this gym is licensed for now, core included (S03). The server
   * enforces licences on every route; screens use this only to hide what would
   * be refused. Optional for clients built before S03: absent means "not told",
   * and a screen that cannot tell shows the area and lets the server answer.
   */
  modules: z.array(z.string()).optional(),
  preferences: z.object({
    register: z.enum(['predator', 'plain']),
    unitSystem: Unit,
    theme: z.enum(['dark', 'light', 'system']),
    haptics: z.boolean(),
    reducedMotion: z.boolean(),
    /**
     * The language this person chose in the app (S08). Null: never chosen, so
     * the device's own choice or the browser's languages decide. Optional for
     * clients and fixtures built before S08.
     */
    locale: SavedLocale.nullable().optional(),
  }),
});
export type Viewer = z.infer<typeof Viewer>;

/* — Auth ————————————————————————————————————————————————— */

export const StartOtpInput = z.object({
  identifier: z.string().min(3),
  tenantSlug: z.string().optional(),
});
export type StartOtpInput = z.infer<typeof StartOtpInput>;

export const StartOtpResult = z.discriminatedUnion('delivery', [
  z.object({
    delivery: z.literal('submitted'),
    challengeId: Id,
    destination: z.string(),
    expiresInSec: z.number().int(),
  }),
  z.object({
    delivery: z.literal('development_echo'),
    challengeId: Id,
    destination: z.string(),
    expiresInSec: z.number().int(),
    devCode: z.string().length(6),
  }),
]);
export type StartOtpResult = z.infer<typeof StartOtpResult>;

export const VerifyOtpInput = z.object({
  challengeId: Id,
  code: z.string().length(6),
});
export type VerifyOtpInput = z.infer<typeof VerifyOtpInput>;

export const PasswordSignInInput = z.object({
  tenantSlug: z.string().min(1).max(80),
  email: z.string().email(),
  password: z.string().min(8),
});
export type PasswordSignInInput = z.infer<typeof PasswordSignInInput>;

export const SessionInfo = z.object({
  id: Id,
  createdAt: IsoDateTime,
  lastSeenAt: IsoDateTime,
  userAgent: z.string(),
  ip: z.string(),
  current: z.boolean(),
});
export type SessionInfo = z.infer<typeof SessionInfo>;

export const ConsentRecord = z.object({
  purpose: z.enum([
    'terms',
    'privacy',
    'marketing_email',
    'marketing_sms',
    'marketing_whatsapp',
    'progress_photos',
    'health_data',
    'community_visibility',
  ]),
  granted: z.boolean(),
  version: z.string(),
  updatedAt: IsoDateTime,
  required: z.boolean(),
  description: z.string(),
});
export type ConsentRecord = z.infer<typeof ConsentRecord>;
