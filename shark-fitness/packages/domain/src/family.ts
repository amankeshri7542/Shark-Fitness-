import type { FamilyRules, MembershipState } from '@shark/contracts';
import { daysBetween } from './membership.js';
import { zonedDay } from './membership-changes.js';

/**
 * Family and couple plans (S04 round 2, PRD-v3 §5).
 *
 * One membership is bought and paid for by the payer: the **primary**. Staff
 * link other members of the same gym to it; each gets a **linked membership**
 * of their own (a separate pass) whose dates are the primary's. The rules:
 *
 * - How many people one plan covers is the owner's (`products.family`, frozen
 *   in the purchase snapshot). The default covers the payer alone.
 * - A dependent must already be a member of the gym and must not have a
 *   current membership of their own (nor be linked to another family).
 * - **Dependents follow the primary's dates.** A pause, an extension, grace,
 *   expiry or cancellation of the primary reaches every linked membership.
 *   A dependent cannot pause, transfer or change plan on their own.
 * - The family's calendar is the payer's home branch: a dependent homed in
 *   another time zone gains and loses access on the payer's local dates.
 * - Removing a dependent ends their linked membership on the removal day,
 *   with no refund (linking charged nothing).
 */

export const NO_FAMILY: FamilyRules = { allowed: false, maxMembers: 1 };

/** The plan's family rule, or "the payer alone" for terms bought before it existed. */
export function familyRulesOf(terms: { family?: Partial<FamilyRules> | null } | null | undefined): FamilyRules {
  const merged = { ...NO_FAMILY, ...(terms?.family ?? {}) };
  const maxMembers = Number.isInteger(merged.maxMembers) && merged.maxMembers >= 1 ? merged.maxMembers : 1;
  return { allowed: merged.allowed === true && maxMembers > 1, maxMembers };
}

export function familySeats(rules: FamilyRules, dependents: number): { seatsUsed: number; seatsLeft: number } {
  const seatsUsed = 1 + Math.max(0, dependents);
  const capacity = rules.allowed ? rules.maxMembers : 1;
  return { seatsUsed, seatsLeft: Math.max(0, capacity - seatsUsed) };
}

/** The family's "today": the payer's home-branch calendar day. */
export function familyDay(atMs: number, payerTimeZone: string): string {
  return zonedDay(atMs, payerTimeZone);
}

export type FamilyRefusalCode =
  | 'FAMILY_NOT_ALLOWED'
  | 'FAMILY_FULL'
  | 'FAMILY_SELF'
  | 'FAMILY_PRIMARY_STATE'
  | 'FAMILY_PRIMARY_IS_DEPENDENT'
  | 'FAMILY_TERM_ENDED'
  | 'FAMILY_HAS_MEMBERSHIP';

export type FamilyCheck = { ok: true } | { ok: false; code: FamilyRefusalCode; message: string };

/** States in which a primary can take on a dependent. */
const LINKABLE_PRIMARY_STATES: readonly MembershipState[] = ['active', 'frozen'];

export function checkAddDependent(input: {
  rules: FamilyRules;
  dependents: number;
  primaryState: string;
  primaryIsLinked: boolean;
  primaryEndsOn: string | null;
  today: string;
  sameMember: boolean;
  candidateHasCurrentMembership: boolean;
}): FamilyCheck {
  if (input.sameMember) return { ok: false, code: 'FAMILY_SELF', message: 'The payer is already on this plan.' };
  if (input.primaryIsLinked) {
    return { ok: false, code: 'FAMILY_PRIMARY_IS_DEPENDENT', message: 'This member is on someone else\'s plan. Add people to the payer\'s membership.' };
  }
  if (!input.rules.allowed) {
    return { ok: false, code: 'FAMILY_NOT_ALLOWED', message: 'This plan covers one person. The owner can allow family members on the plan.' };
  }
  if (!(LINKABLE_PRIMARY_STATES as readonly string[]).includes(input.primaryState)) {
    return { ok: false, code: 'FAMILY_PRIMARY_STATE', message: `Only a current membership can take on family members. This one is ${input.primaryState.replace('_', ' ')}.` };
  }
  if (input.primaryEndsOn !== null && input.primaryEndsOn < input.today) {
    return { ok: false, code: 'FAMILY_TERM_ENDED', message: 'This term has ended. Renew it before adding family members.' };
  }
  if (familySeats(input.rules, input.dependents).seatsLeft === 0) {
    return { ok: false, code: 'FAMILY_FULL', message: `This plan covers ${input.rules.maxMembers} people and has no place left.` };
  }
  if (input.candidateHasCurrentMembership) {
    return { ok: false, code: 'FAMILY_HAS_MEMBERSHIP', message: 'That member already has a current membership. It must end before they can join a family plan.' };
  }
  return { ok: true };
}

/** The date-bearing fields a linked membership copies from its primary. */
export interface SharedTerm {
  state: string;
  endsOn: string | null;
  freezeStartedOn: string | null;
  freezeEndsOn: string | null;
  graceEndsOn: string | null;
  cancelEffectiveOn: string | null;
}

/** A new linked membership: the primary's term, starting on the day it is linked. */
export function linkedTermFor(primary: SharedTerm & { startedOn: string }, linkedOn: string): SharedTerm & { startedOn: string } {
  return { ...sharedTermOf(primary), startedOn: primary.startedOn > linkedOn ? primary.startedOn : linkedOn };
}

export function sharedTermOf(primary: SharedTerm): SharedTerm {
  return {
    state: primary.state,
    endsOn: primary.endsOn,
    freezeStartedOn: primary.freezeStartedOn,
    freezeEndsOn: primary.freezeEndsOn,
    graceEndsOn: primary.graceEndsOn,
    cancelEffectiveOn: primary.cancelEffectiveOn,
  };
}

/** What has to change on a linked membership to match its primary again; null when nothing. */
export function linkedTermDrift(linked: SharedTerm, primary: SharedTerm): Partial<SharedTerm> | null {
  const target = sharedTermOf(primary);
  const drift: Partial<SharedTerm> = {};
  for (const key of Object.keys(target) as Array<keyof SharedTerm>) {
    if (linked[key] !== target[key]) (drift as Record<string, unknown>)[key] = target[key];
  }
  return Object.keys(drift).length > 0 ? drift : null;
}

/** Removing a dependent: the linked term ends on the removal day, never later than it would have. */
export function removalTermFor(linked: { startedOn: string; endsOn: string | null }, today: string): {
  state: 'cancelled';
  endsOn: string;
  cancelEffectiveOn: string;
} {
  let endsOn = linked.endsOn !== null && linked.endsOn < today ? linked.endsOn : today;
  if (endsOn < linked.startedOn) endsOn = linked.startedOn;
  return { state: 'cancelled', endsOn, cancelEffectiveOn: today };
}

/** How many days a dependent linked on `linkedOn` shares (inclusive), or null for an open-ended plan. */
export function sharedDays(linkedOn: string, endsOn: string | null): number | null {
  if (endsOn === null) return null;
  return Math.max(0, daysBetween(linkedOn, endsOn) + 1);
}
