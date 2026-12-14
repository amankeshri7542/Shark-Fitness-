import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { db, schema, sqlite, transact } from './client.js';
import { asSystem, withTenant } from './tenant-scope.js';
import { hashPassword } from '../lib/crypto.js';
import { id, initialsOf, normalizeEmail } from '../lib/ids.js';
import { isValidTimeZone, isoDate } from '../lib/time.js';
import { LICENCE_STATUSES, LIMIT_KEYS, SELLABLE_MODULES, missingDependencies, type ModuleKey } from '@shark/domain';

const Name = z.string().trim().min(1).max(160);
const Slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80);
const BootstrapInput = z.object({
  slug: Slug,
  legalName: Name,
  displayName: Name,
  timezone: z.string().refine(isValidTimeZone, 'Use an IANA timezone.'),
  owner: z.object({ name: Name, email: z.string().trim().email(), password: z.string().min(12).max(128) }).strict(),
  branch: z.object({
    name: Name, slug: Slug, addressLine: Name, city: Name,
    capacity: z.number().int().min(1).max(100_000),
    opensMinutes: z.number().int().min(0).max(1439),
    closesMinutes: z.number().int().min(1).max(1440),
  }).strict().refine((value) => value.closesMinutes > value.opensMinutes, 'Closing time must follow opening time.'),
  // S03: which modules the gym gets. Left out, the gym gets every module,
  // active and open-ended, which is what every gym had before licences existed.
  // Picking a plan or trial length is the operator's decision, not a default.
  modules: z.array(z.object({
    module: z.enum(SELLABLE_MODULES as [ModuleKey, ...ModuleKey[]]),
    status: z.enum(LICENCE_STATUSES),
    trialEndsAt: z.number().int().positive().nullable().default(null),
    expiresAt: z.number().int().positive().nullable().default(null),
  }).strict()).optional(),
  limits: z.object(Object.fromEntries(LIMIT_KEYS.map((key) => [key, z.number().int().min(0).max(1_000_000).optional()]))).strict().optional(),
}).strict().superRefine((value, ctx) => {
  if (!value.modules) return;
  const seen = new Set<string>();
  for (const licence of value.modules) {
    if (seen.has(licence.module)) ctx.addIssue({ code: 'custom', path: ['modules'], message: `${licence.module} is listed twice.` });
    seen.add(licence.module);
    if (licence.status === 'trial' && licence.trialEndsAt === null) ctx.addIssue({ code: 'custom', path: ['modules'], message: `${licence.module} is on trial, so it needs a trial end.` });
  }
  const missing = missingDependencies([...seen] as ModuleKey[]);
  if (missing.length) ctx.addIssue({ code: 'custom', path: ['modules'], message: `Missing modules these depend on: ${missing.join(', ')}.` });
});

export interface GymLicence { module: ModuleKey; status: 'active' | 'trial' | 'suspended'; trialEndsAt: number | null; expiresAt: number | null }

export interface NewGym {
  slug: string; legalName: string; displayName: string; timezone: string;
  status?: 'active' | 'trial';
  owner: { name: string; email: string; passwordHash: string | null };
  branch: { name: string; slug: string; addressLine: string; city: string; capacity: number; opensMinutes: number; closesMinutes: number };
  licences: GymLicence[];
  limits: Record<string, number>;
  /** Who did it, for the gym's own audit log. */
  audit: { actorId: string | null; actorName: string; actorRole: string; reason: string };
}

/**
 * Writes a new gym: tenant, first branch, owner (with a password, or invited
 * to set one), licences and plan limits. Shared by the operator CLI below and
 * the platform console's "new gym" (S03). Runs in its own transaction.
 */
export function insertGym(values: NewGym) {
  const now = Date.now();
  const tenantId = id('ten');
  const branchId = id('br');
  const userId = id('usr');
  // Creating a tenant is above every tenant (system scope); everything the new
  // gym owns is then written inside its own scope, as a request would.
  return asSystem('operator bootstrap creates a tenant', () => transact(() => {
    db.insert(schema.tenants).values({
      id: tenantId, slug: values.slug, legalName: values.legalName, displayName: values.displayName,
      timezone: values.timezone, status: values.status ?? 'active', featureFlags: { classes: true, pos: true }, quotas: values.limits,
      branding: {}, policy: { allowNegativeStock: false }, createdAt: now, updatedAt: now,
    }).run();
    return withTenant(tenantId, () => {
      db.insert(schema.branches).values({
        ...values.branch, id: branchId, tenantId, timezone: values.timezone,
        amenities: [], holidays: [], createdAt: now, updatedAt: now,
      }).run();
      db.insert(schema.users).values({
        id: userId, tenantId, email: normalizeEmail(values.owner.email), name: values.owner.name,
        initials: initialsOf(values.owner.name), role: 'owner', passwordHash: values.owner.passwordHash,
        accountState: values.owner.passwordHash ? 'active' : 'invited',
        preferences: {}, createdAt: now, updatedAt: now,
      }).run();
      db.insert(schema.staff).values({
        id: id('stf'), tenantId, userId, branchIds: [branchId], specialties: [],
        certifications: [], commissionRules: [], joinedOn: isoDate(now, values.timezone),
        createdAt: now, updatedAt: now,
      }).run();
      for (const licence of values.licences) {
        db.insert(schema.tenantModuleLicences).values({
          id: `lic_${tenantId}_${licence.module}`, tenantId, ...licence, createdAt: now, updatedAt: now,
        }).run();
      }
      db.insert(schema.auditLog).values({
        id: id('aud'), tenantId, branchId, actorId: values.audit.actorId, actorName: values.audit.actorName,
        actorRole: values.audit.actorRole, action: 'tenant.provisioned', entityType: 'tenant', entityId: tenantId,
        entityLabel: values.displayName, reason: values.audit.reason, at: now,
        changes: [
          { field: 'licences', from: '', to: values.licences.map((l) => `${l.module}:${l.status}`).join(', ') },
          { field: 'limits', from: '', to: JSON.stringify(values.limits) },
        ],
      }).run();
      return { tenantId, tenantSlug: values.slug, branchId, ownerId: userId };
    }, 'operator bootstrap');
  }));
}

/** Operator-only provisioning: no demo records, no existing tenant mutations. */
export function bootstrapGym(input: unknown) {
  const values = BootstrapInput.parse(input);
  const licences = values.modules ?? SELLABLE_MODULES.map((module) => ({ module, status: 'active' as const, trialEndsAt: null, expiresAt: null }));
  return insertGym({
    ...values,
    owner: { name: values.owner.name, email: values.owner.email, passwordHash: hashPassword(values.owner.password) },
    licences,
    limits: Object.fromEntries(Object.entries(values.limits ?? {}).filter((entry): entry is [string, number] => entry[1] !== undefined)),
    audit: { actorId: null, actorName: 'Operator bootstrap', actorRole: 'platform_admin', reason: 'Operator bootstrap' },
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    console.log(JSON.stringify(bootstrapGym(JSON.parse(readFileSync(0, 'utf8')))));
  } finally {
    sqlite.close();
  }
}
