import { eq } from 'drizzle-orm';
import type { LeadSlaHoursBody, LeadSlaPolicyView, ReferralPolicyBody, ReferralPolicyView } from '@shark/contracts';
import {
  DEFAULT_LEAD_STALE_HOURS,
  LEAD_SLA_MAX_HOURS,
  LEAD_SLA_MIN_HOURS,
  OPEN_LEAD_STAGES,
  referralPolicyOf,
  referralRewardConfigured,
  slaHoursOf,
  validateReferralPolicy,
  validateSlaHours,
  type ReferralPolicy,
} from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { requirePermission, type RequestContext } from '../lib/context.js';
import { invalid, notFound } from '../lib/errors.js';
import { now } from '../lib/time.js';

/**
 * The gym's CRM rules (S06), in `tenants.policy`:
 *
 * - `crm.slaHoursByStage`: hours a lead may sit untouched in each open stage
 *   before its follow-up is overdue. Null (the default) keeps the rule the
 *   product shipped with: an overdue next action, or three days untouched.
 * - `referrals`: whether a converted referral earns the referrer a reward,
 *   what it is (class or PT credits on the existing ledger), how many, for how
 *   long, and whether each reward waits for a manager's approval. Off, with
 *   no reward, until the owner sets it.
 *
 * Both are business numbers, so both are the owner's: read with `lead.view`,
 * changed only with `settings.manage`, audited with before and after.
 */

function tenantPolicy(tenantId: string): Record<string, unknown> {
  const tenant = db.select({ policy: schema.tenants.policy }).from(schema.tenants).where(eq(schema.tenants.id, tenantId)).get();
  if (!tenant) throw notFound('That gym');
  return (tenant.policy ?? {}) as Record<string, unknown>;
}

function crmOf(policy: Record<string, unknown>): Record<string, unknown> {
  const crm = policy.crm;
  return crm && typeof crm === 'object' && !Array.isArray(crm) ? (crm as Record<string, unknown>) : {};
}

/* — Follow-up SLA ————————————————————————————————————————————————————— */

export function slaPolicyView(ctx: RequestContext): LeadSlaPolicyView {
  requirePermission(ctx, 'lead.view');
  const hours = slaHoursOf(crmOf(tenantPolicy(ctx.tenantId)).slaHoursByStage);
  return {
    slaHoursByStage: hours,
    source: hours ? 'tenant' : 'default',
    defaultStaleHours: DEFAULT_LEAD_STALE_HOURS,
    minHours: LEAD_SLA_MIN_HOURS,
    maxHours: LEAD_SLA_MAX_HOURS,
    stages: [...OPEN_LEAD_STAGES],
  };
}

export function updateSlaPolicy(ctx: RequestContext, body: LeadSlaHoursBody): LeadSlaPolicyView {
  requirePermission(ctx, 'settings.manage');
  const checked = validateSlaHours(body.slaHoursByStage);
  if (!checked.ok) throw invalid(checked.message);
  const policy = tenantPolicy(ctx.tenantId);
  const crm = crmOf(policy);
  const before = slaHoursOf(crm.slaHoursByStage);
  const atMs = now();
  transact(() => {
    db.update(schema.tenants)
      .set({ policy: { ...policy, crm: { ...crm, slaHoursByStage: checked.hours } } as never, updatedAt: atMs })
      .where(eq(schema.tenants.id, ctx.tenantId))
      .run();
    audit(ctx, {
      action: 'tenant.crm_sla_updated',
      entityType: 'tenant',
      entityId: ctx.tenantId,
      entityLabel: 'Lead follow-up hours',
      before: { slaHoursByStage: before },
      after: { slaHoursByStage: checked.hours },
    });
  });
  return slaPolicyView(ctx);
}

/* — Referral rule ————————————————————————————————————————————————————— */

export function referralPolicy(tenantId: string): ReferralPolicy {
  return referralPolicyOf(tenantPolicy(tenantId).referrals);
}

function referralView(tenantId: string): ReferralPolicyView {
  const raw = tenantPolicy(tenantId).referrals;
  const policy = referralPolicyOf(raw);
  return { ...policy, source: raw && typeof raw === 'object' ? 'tenant' : 'default', configured: referralRewardConfigured(policy) };
}

export function referralPolicyView(ctx: RequestContext): ReferralPolicyView {
  requirePermission(ctx, 'lead.view');
  return referralView(ctx.tenantId);
}

export function updateReferralPolicy(ctx: RequestContext, body: ReferralPolicyBody): ReferralPolicyView {
  requirePermission(ctx, 'settings.manage');
  const next: ReferralPolicy = {
    enabled: body.enabled,
    rewardKind: body.rewardKind,
    rewardUnits: body.rewardUnits,
    rewardValidDays: body.rewardValidDays,
    requiresApproval: body.requiresApproval,
  };
  const checked = validateReferralPolicy(next);
  if (!checked.ok) throw invalid(checked.message);
  const policy = tenantPolicy(ctx.tenantId);
  const before = referralPolicyOf(policy.referrals);
  const atMs = now();
  transact(() => {
    db.update(schema.tenants)
      .set({ policy: { ...policy, referrals: next } as never, updatedAt: atMs })
      .where(eq(schema.tenants.id, ctx.tenantId))
      .run();
    audit(ctx, {
      action: 'tenant.referral_policy_updated',
      entityType: 'tenant',
      entityId: ctx.tenantId,
      entityLabel: 'Referral rule',
      before: { ...before },
      after: { ...next },
    });
  });
  return referralView(ctx.tenantId);
}
