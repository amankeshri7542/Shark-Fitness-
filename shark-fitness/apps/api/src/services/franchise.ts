import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import type {
  BranchOwnershipView,
  CategoryRatesBp,
  EndRoyaltyRuleInput,
  RoyaltyRuleInput,
  RoyaltyRuleView,
  SetBranchOwnershipInput,
  WithdrawRoyaltyRuleInput,
} from '@shark/contracts/franchise';
import {
  dayBefore,
  parseGstin,
  REVENUE_CATEGORIES,
  royaltyRulesOverlap,
  royaltyTermsProblem,
  type RevenueCategory,
  type RoyaltyBasis,
  type RoyaltyRuleVersion,
} from '@shark/domain';
import { db, schema, transact } from '../db/client.js';
import { audit } from '../lib/audit.js';
import { branchTimeZone } from '../lib/branch-time.js';
import type { RequestContext } from '../lib/context.js';
import { requireBranch, requirePermission } from '../lib/context.js';
import { conflict, invalid, notFound } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { requireFreshAuth } from '../lib/step-up.js';
import { iso, isoDate, now } from '../lib/time.js';

/* ============================================================================
   Branch ownership, franchisee details and royalty rules (S10).

   **Nothing has a default value.** A branch is company-owned until the owner
   says otherwise; a franchised branch owes nothing until the owner writes a
   rule, and the statement then says "no royalty rule set", not zero. Every
   rate, fee and minimum is typed by the owner (PRD-v3 §13).

   **A rule's terms never change.** The history is the record of what the
   franchisee owed and when, so a new rate is a new rule: it ends the
   open-ended rule before it the day before it starts. Two live rules of one
   branch never share a day; the service refuses it and the database
   (0039 triggers) refuses it again. A rule that has not started yet may be
   withdrawn, which reopens the rule it ended.

   Every change is owner-only (`franchise.manage`), needs a fresh sign-in and
   is audited with the before and after.
   ========================================================================= */

const STEP_UP_ACTION = 'franchise.manage';

type RuleRow = typeof schema.royaltyRules.$inferSelect;

/** The branch, looked up in this gym first: another gym's branch is missing (404), one of this gym's outside the caller's branches is refused (403). */
function branchRow(ctx: RequestContext, branchId: string) {
  const row = db
    .select({ id: schema.branches.id, name: schema.branches.name, timezone: schema.branches.timezone, ownershipType: schema.branches.ownershipType })
    .from(schema.branches)
    .where(and(eq(schema.branches.tenantId, ctx.tenantId), eq(schema.branches.id, branchId)))
    .get();
  if (!row) throw notFound('That branch');
  requireBranch(ctx, branchId);
  return row;
}

/** Today in the branch's own zone: a rule "in force" is in force by the branch's calendar. */
export function branchToday(tenantId: string, branchId: string): string {
  return isoDate(now(), branchTimeZone(tenantId, branchId));
}

export function ruleStatus(rule: Pick<RuleRow, 'effectiveFrom' | 'effectiveTo' | 'withdrawnAt'>, today: string): RoyaltyRuleView['status'] {
  if (rule.withdrawnAt !== null) return 'withdrawn';
  if (rule.effectiveFrom > today) return 'scheduled';
  if (rule.effectiveTo !== null && rule.effectiveTo < today) return 'ended';
  return 'in_force';
}

export function ruleView(rule: RuleRow, today: string): RoyaltyRuleView {
  return {
    id: rule.id,
    branchId: rule.branchId,
    effectiveFrom: rule.effectiveFrom,
    effectiveTo: rule.effectiveTo,
    basis: rule.basis as RoyaltyBasis | null,
    categoryRatesBp: rule.categoryRatesBp as CategoryRatesBp,
    flatFeeMinor: rule.flatFeeMinor,
    minimumMinor: rule.minimumMinor,
    gstRateBp: rule.gstRateBp,
    note: rule.note,
    status: ruleStatus(rule, today),
    createdAt: iso(rule.createdAt),
    withdrawnAt: rule.withdrawnAt === null ? null : iso(rule.withdrawnAt),
  };
}

export function ruleVersion(rule: RuleRow): RoyaltyRuleVersion {
  return {
    id: rule.id,
    effectiveFrom: rule.effectiveFrom,
    effectiveTo: rule.effectiveTo,
    basis: rule.basis as RoyaltyBasis | null,
    categoryRatesBp: rule.categoryRatesBp as Partial<Record<RevenueCategory, number>>,
    flatFeeMinor: rule.flatFeeMinor,
    minimumMinor: rule.minimumMinor,
    gstRateBp: rule.gstRateBp,
  };
}

/** Every rule of the branches, withdrawn ones included, newest first. */
export function rulesOf(tenantId: string, branchIds: string[]): RuleRow[] {
  if (branchIds.length === 0) return [];
  return db
    .select()
    .from(schema.royaltyRules)
    .where(and(eq(schema.royaltyRules.tenantId, tenantId), inArray(schema.royaltyRules.branchId, branchIds)))
    .orderBy(desc(schema.royaltyRules.effectiveFrom), desc(schema.royaltyRules.createdAt))
    .all();
}

const live = (rule: RuleRow) => rule.withdrawnAt === null;

/** A rule in force today or starting later. While one exists the branch stays franchised. */
function hasOpenRule(rules: RuleRow[], today: string): boolean {
  return rules.some((rule) => live(rule) && (rule.effectiveTo === null || rule.effectiveTo >= today));
}

/* — Ownership ———————————————————————————————————————————————— */

export function listBranchOwnership(ctx: RequestContext): BranchOwnershipView[] {
  requirePermission(ctx, 'franchise.manage');
  if (ctx.branchIds.length === 0) return [];
  const branches = db
    .select({ id: schema.branches.id, name: schema.branches.name, timezone: schema.branches.timezone, ownershipType: schema.branches.ownershipType })
    .from(schema.branches)
    .where(and(eq(schema.branches.tenantId, ctx.tenantId), inArray(schema.branches.id, ctx.branchIds)))
    .orderBy(asc(schema.branches.name))
    .all();
  const franchisees = new Map(
    db
      .select()
      .from(schema.branchFranchisees)
      .where(eq(schema.branchFranchisees.tenantId, ctx.tenantId))
      .all()
      .map((row) => [row.branchId, row]),
  );
  const rules = rulesOf(ctx.tenantId, branches.map((b) => b.id));
  return branches.map((branch) => {
    const today = branchToday(ctx.tenantId, branch.id);
    const own = rules.filter((rule) => rule.branchId === branch.id);
    const current = own.find((rule) => ruleStatus(rule, today) === 'in_force') ?? null;
    const franchisee = franchisees.get(branch.id);
    return {
      branchId: branch.id,
      branchName: branch.name,
      timeZone: branch.timezone,
      ownershipType: branch.ownershipType as BranchOwnershipView['ownershipType'],
      franchisee: franchisee
        ? {
            legalName: franchisee.legalName,
            gstin: franchisee.gstin,
            contactName: franchisee.contactName,
            contactPhone: franchisee.contactPhone ?? '',
            contactEmail: franchisee.contactEmail,
            updatedAt: iso(franchisee.updatedAt),
          }
        : null,
      currentRuleId: current?.id ?? null,
      hasOpenRule: hasOpenRule(own, today),
    };
  });
}

/**
 * Mark a branch company-owned or franchised. Going back to company-owned
 * removes the franchisee's details (the audit row keeps them) and is refused
 * while a royalty rule is in force or scheduled: end or withdraw it first, so
 * a franchisee's obligation never disappears as a side effect.
 */
export function setBranchOwnership(ctx: RequestContext, branchId: string, input: SetBranchOwnershipInput): BranchOwnershipView {
  requirePermission(ctx, 'franchise.manage');
  const branch = branchRow(ctx, branchId);
  requireFreshAuth(ctx, STEP_UP_ACTION);

  let gstin: string | null = null;
  if (input.ownershipType === 'franchise' && input.franchisee.gstin) {
    const parsed = parseGstin(input.franchisee.gstin);
    if (!parsed.valid) throw invalid(parsed.reason, [{ path: 'franchisee.gstin', code: 'invalid_gstin', message: parsed.reason }]);
    gstin = parsed.gstin;
  }

  const existing = db
    .select()
    .from(schema.branchFranchisees)
    .where(and(eq(schema.branchFranchisees.tenantId, ctx.tenantId), eq(schema.branchFranchisees.branchId, branchId)))
    .get();
  const before = {
    ownershipType: branch.ownershipType,
    franchisee: existing
      ? { legalName: existing.legalName, gstin: existing.gstin, contactName: existing.contactName, contactPhone: existing.contactPhone, contactEmail: existing.contactEmail }
      : null,
  };
  const at = now();

  transact(() => {
    if (input.ownershipType === 'company_owned') {
      const today = branchToday(ctx.tenantId, branchId);
      if (hasOpenRule(rulesOf(ctx.tenantId, [branchId]), today)) {
        throw conflict('This branch has a royalty rule in force or scheduled. End or withdraw it before marking the branch company-owned.', {
          reason: 'ROYALTY_RULE_OPEN',
        });
      }
      if (existing) {
        db.delete(schema.branchFranchisees).where(and(eq(schema.branchFranchisees.tenantId, ctx.tenantId), eq(schema.branchFranchisees.id, existing.id))).run();
      }
    } else {
      const details = {
        legalName: input.franchisee.legalName,
        gstin,
        contactName: input.franchisee.contactName,
        contactPhone: input.franchisee.contactPhone,
        contactEmail: input.franchisee.contactEmail ?? null,
        updatedByUserId: ctx.userId,
        updatedAt: at,
      };
      if (existing) {
        db.update(schema.branchFranchisees)
          .set(details)
          .where(and(eq(schema.branchFranchisees.tenantId, ctx.tenantId), eq(schema.branchFranchisees.id, existing.id)))
          .run();
      } else {
        db.insert(schema.branchFranchisees)
          .values({ id: id('frn'), tenantId: ctx.tenantId, branchId, createdByUserId: ctx.userId, createdAt: at, ...details })
          .run();
      }
    }
    db.update(schema.branches)
      .set({ ownershipType: input.ownershipType })
      .where(and(eq(schema.branches.tenantId, ctx.tenantId), eq(schema.branches.id, branchId)))
      .run();
    audit(ctx, {
      action: 'branch.ownership.update',
      entityType: 'branch',
      entityId: branchId,
      entityLabel: branch.name,
      branchId,
      before,
      after: {
        ownershipType: input.ownershipType,
        franchisee:
          input.ownershipType === 'franchise'
            ? {
                legalName: input.franchisee.legalName,
                gstin,
                contactName: input.franchisee.contactName,
                contactPhone: input.franchisee.contactPhone,
                contactEmail: input.franchisee.contactEmail ?? null,
              }
            : null,
      },
    });
  });

  return listBranchOwnership(ctx).find((row) => row.branchId === branchId)!;
}

/* — Royalty rules ———————————————————————————————————————————— */

/** The owner and the accountant (`royalty.view`). A branch manager reads the rules on their own statement instead. */
export function listRoyaltyRules(ctx: RequestContext, branchId: string): { branchId: string; noRuleSet: boolean; items: RoyaltyRuleView[] } {
  requirePermission(ctx, 'royalty.view');
  branchRow(ctx, branchId);
  const today = branchToday(ctx.tenantId, branchId);
  const rules = rulesOf(ctx.tenantId, [branchId]);
  return { branchId, noRuleSet: !rules.some(live), items: rules.map((rule) => ruleView(rule, today)) };
}

function ruleRow(ctx: RequestContext, ruleId: string): RuleRow {
  const rule = db
    .select()
    .from(schema.royaltyRules)
    .where(and(eq(schema.royaltyRules.tenantId, ctx.tenantId), eq(schema.royaltyRules.id, ruleId)))
    .get();
  // A rule of a branch outside the caller's reach reads as missing, not forbidden.
  if (!rule || !ctx.branchIds.includes(rule.branchId)) throw notFound('That royalty rule');
  return rule;
}

function cleanRates(rates: CategoryRatesBp): Partial<Record<RevenueCategory, number>> {
  const out: Partial<Record<RevenueCategory, number>> = {};
  for (const category of REVENUE_CATEGORIES) {
    const value = rates[category];
    if (value !== undefined) out[category] = value;
  }
  return out;
}

/**
 * Add a rule. If it starts after an open-ended rule, that rule ends the day
 * before; every other overlap is refused with 409 ROYALTY_RULE_OVERLAP.
 * Backdating is allowed: statements are worked out from the rules when they
 * are read, so a corrected rate shows on every month it covers (K-121).
 */
export function createRoyaltyRule(ctx: RequestContext, branchId: string, input: RoyaltyRuleInput): RoyaltyRuleView {
  requirePermission(ctx, 'franchise.manage');
  const branch = branchRow(ctx, branchId);
  requireFreshAuth(ctx, STEP_UP_ACTION);
  if (branch.ownershipType !== 'franchise') {
    throw conflict('Royalty rules are for franchised branches. Mark the branch franchised first.', { reason: 'NOT_FRANCHISED' });
  }

  const rates = cleanRates(input.categoryRatesBp);
  const terms = {
    basis: input.basis,
    categoryRatesBp: rates,
    flatFeeMinor: input.flatFeeMinor,
    minimumMinor: input.minimumMinor,
    gstRateBp: input.gstRateBp,
  };
  const problem = royaltyTermsProblem(terms);
  if (problem) throw invalid(problem);
  const effectiveTo = input.effectiveTo ?? null;
  if (effectiveTo !== null && effectiveTo < input.effectiveFrom) throw invalid('A rule cannot end before it starts.');

  const ruleId = id('rr');
  const at = now();
  let closedRuleId: string | null = null;

  transact(() => {
    const others = rulesOf(ctx.tenantId, [branchId]).filter(live);
    const candidate = { effectiveFrom: input.effectiveFrom, effectiveTo };
    // The open-ended rule this one follows, if any: it ends the day before.
    const predecessor = others.find((rule) => rule.effectiveTo === null && rule.effectiveFrom < input.effectiveFrom) ?? null;
    const clashes = others.filter(
      (rule) =>
        rule.id !== predecessor?.id &&
        royaltyRulesOverlap(candidate, { effectiveFrom: rule.effectiveFrom, effectiveTo: rule.effectiveTo }),
    );
    if (clashes.length > 0) {
      throw conflict('This rule would cover days another rule of this branch already covers. End or withdraw that rule first.', {
        reason: 'ROYALTY_RULE_OVERLAP',
        ruleIds: clashes.map((rule) => rule.id),
      });
    }
    if (predecessor) {
      closedRuleId = predecessor.id;
      db.update(schema.royaltyRules)
        .set({ effectiveTo: dayBefore(input.effectiveFrom), updatedAt: at })
        .where(and(eq(schema.royaltyRules.tenantId, ctx.tenantId), eq(schema.royaltyRules.id, predecessor.id)))
        .run();
    }
    db.insert(schema.royaltyRules)
      .values({
        id: ruleId,
        tenantId: ctx.tenantId,
        branchId,
        effectiveFrom: input.effectiveFrom,
        effectiveTo,
        basis: input.basis,
        categoryRatesBp: rates,
        flatFeeMinor: input.flatFeeMinor,
        minimumMinor: input.minimumMinor,
        gstRateBp: input.gstRateBp,
        note: input.note ?? null,
        closedByRuleId: null,
        withdrawnAt: null,
        withdrawnByUserId: null,
        createdByUserId: ctx.userId,
        createdAt: at,
        updatedAt: at,
      })
      .run();
    if (predecessor) {
      db.update(schema.royaltyRules)
        .set({ closedByRuleId: ruleId })
        .where(and(eq(schema.royaltyRules.tenantId, ctx.tenantId), eq(schema.royaltyRules.id, predecessor.id)))
        .run();
    }
    audit(ctx, {
      action: 'royalty_rule.create',
      entityType: 'royalty_rule',
      entityId: ruleId,
      entityLabel: branch.name,
      branchId,
      before: null,
      after: { effectiveFrom: input.effectiveFrom, effectiveTo, ...terms, note: input.note ?? null, endedRuleId: closedRuleId },
    });
  });

  return ruleView(ruleRow(ctx, ruleId), branchToday(ctx.tenantId, branchId));
}

/** End an open-ended rule on a day (inclusive). The end date is set once. */
export function endRoyaltyRule(ctx: RequestContext, ruleId: string, input: EndRoyaltyRuleInput): RoyaltyRuleView {
  requirePermission(ctx, 'franchise.manage');
  const rule = ruleRow(ctx, ruleId);
  const branch = branchRow(ctx, rule.branchId);
  requireFreshAuth(ctx, STEP_UP_ACTION);
  if (rule.withdrawnAt !== null) throw conflict('That rule was withdrawn.', { reason: 'ROYALTY_RULE_WITHDRAWN' });
  if (rule.effectiveTo !== null) throw conflict('That rule already has an end date; add a new rule instead.', { reason: 'ROYALTY_RULE_ENDED' });
  if (input.effectiveTo < rule.effectiveFrom) throw invalid('A rule cannot end before it starts.');

  transact(() => {
    db.update(schema.royaltyRules)
      .set({ effectiveTo: input.effectiveTo, updatedAt: now() })
      .where(and(eq(schema.royaltyRules.tenantId, ctx.tenantId), eq(schema.royaltyRules.id, ruleId), isNull(schema.royaltyRules.effectiveTo)))
      .run();
    audit(ctx, {
      action: 'royalty_rule.end',
      entityType: 'royalty_rule',
      entityId: ruleId,
      entityLabel: branch.name,
      branchId: rule.branchId,
      before: { effectiveTo: null },
      after: { effectiveTo: input.effectiveTo },
    });
  });
  return ruleView(ruleRow(ctx, ruleId), branchToday(ctx.tenantId, rule.branchId));
}

/**
 * Withdraw a rule that has not started yet (a mistake caught in time). The
 * rule stays on record, marked withdrawn, and the open-ended rule it ended is
 * reopened. A rule already in force is ended instead, never withdrawn.
 */
export function withdrawRoyaltyRule(ctx: RequestContext, ruleId: string, input: WithdrawRoyaltyRuleInput): RoyaltyRuleView {
  requirePermission(ctx, 'franchise.manage');
  const rule = ruleRow(ctx, ruleId);
  const branch = branchRow(ctx, rule.branchId);
  requireFreshAuth(ctx, STEP_UP_ACTION);
  const today = branchToday(ctx.tenantId, rule.branchId);
  if (rule.withdrawnAt !== null) throw conflict('That rule was already withdrawn.', { reason: 'ROYALTY_RULE_WITHDRAWN' });
  if (rule.effectiveFrom <= today) {
    throw conflict('That rule has already started. End it instead; a rule that applied stays on record.', { reason: 'ROYALTY_RULE_STARTED' });
  }
  const at = now();

  transact(() => {
    const others = rulesOf(ctx.tenantId, [rule.branchId]).filter((other) => live(other) && other.id !== ruleId);
    const predecessor = others.find((other) => other.closedByRuleId === ruleId) ?? null;
    if (predecessor && others.some((other) => other.effectiveFrom > rule.effectiveFrom)) {
      throw conflict('A later rule follows this one. Withdraw the later rule first.', { reason: 'ROYALTY_RULE_FOLLOWED' });
    }
    db.update(schema.royaltyRules)
      .set({ withdrawnAt: at, withdrawnByUserId: ctx.userId, updatedAt: at })
      .where(and(eq(schema.royaltyRules.tenantId, ctx.tenantId), eq(schema.royaltyRules.id, ruleId)))
      .run();
    if (predecessor) {
      db.update(schema.royaltyRules)
        .set({ effectiveTo: null, closedByRuleId: null, updatedAt: at })
        .where(and(eq(schema.royaltyRules.tenantId, ctx.tenantId), eq(schema.royaltyRules.id, predecessor.id)))
        .run();
    }
    audit(ctx, {
      action: 'royalty_rule.withdraw',
      entityType: 'royalty_rule',
      entityId: ruleId,
      entityLabel: branch.name,
      branchId: rule.branchId,
      reason: input.reason ?? null,
      before: { withdrawnAt: null },
      after: { withdrawnAt: iso(at), reopenedRuleId: predecessor?.id ?? null },
    });
  });
  return ruleView(ruleRow(ctx, ruleId), today);
}
