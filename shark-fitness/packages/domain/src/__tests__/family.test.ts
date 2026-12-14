import { describe, expect, it } from 'vitest';
import {
  NO_FAMILY,
  checkAddDependent,
  familyDay,
  familyRulesOf,
  familySeats,
  linkedTermDrift,
  linkedTermFor,
  removalTermFor,
  sharedDays,
  sharedTermOf,
  type SharedTerm,
} from '../family.js';
import { pauseStartOutcome } from '../membership-changes.js';

const COUPLE = { allowed: true, maxMembers: 2 };

const base = {
  rules: COUPLE,
  dependents: 0,
  primaryState: 'active',
  primaryIsLinked: false,
  primaryEndsOn: '2026-12-31',
  today: '2026-12-14',
  sameMember: false,
  candidateHasCurrentMembership: false,
};

function term(overrides: Partial<SharedTerm & { startedOn: string }> = {}): SharedTerm & { startedOn: string } {
  return {
    state: 'active', startedOn: '2026-12-01', endsOn: '2026-12-31', freezeStartedOn: null, freezeEndsOn: null,
    graceEndsOn: null, cancelEffectiveOn: null, ...overrides,
  };
}

describe('family rules', () => {
  it('defaults to the payer alone, also for terms bought before the rule existed', () => {
    expect(familyRulesOf({})).toEqual(NO_FAMILY);
    expect(familyRulesOf(null)).toEqual(NO_FAMILY);
    expect(familyRulesOf({ family: null })).toEqual(NO_FAMILY);
  });

  it('reads an allowed plan of one person as not a family plan', () => {
    expect(familyRulesOf({ family: { allowed: true, maxMembers: 1 } })).toEqual({ allowed: false, maxMembers: 1 });
    expect(familyRulesOf({ family: { allowed: true, maxMembers: 0 } })).toEqual({ allowed: false, maxMembers: 1 });
  });

  it('counts the payer as a seat', () => {
    expect(familySeats(COUPLE, 0)).toEqual({ seatsUsed: 1, seatsLeft: 1 });
    expect(familySeats(COUPLE, 1)).toEqual({ seatsUsed: 2, seatsLeft: 0 });
    expect(familySeats(NO_FAMILY, 0)).toEqual({ seatsUsed: 1, seatsLeft: 0 });
  });
});

describe('adding a dependent', () => {
  it('allows a free seat on a current family term', () => {
    expect(checkAddDependent(base)).toEqual({ ok: true });
  });

  it.each([
    [{ rules: NO_FAMILY }, 'FAMILY_NOT_ALLOWED'],
    [{ dependents: 1 }, 'FAMILY_FULL'],
    [{ sameMember: true }, 'FAMILY_SELF'],
    [{ primaryState: 'grace' }, 'FAMILY_PRIMARY_STATE'],
    [{ primaryState: 'pending_payment' }, 'FAMILY_PRIMARY_STATE'],
    [{ primaryIsLinked: true }, 'FAMILY_PRIMARY_IS_DEPENDENT'],
    [{ primaryEndsOn: '2026-12-13' }, 'FAMILY_TERM_ENDED'],
    [{ candidateHasCurrentMembership: true }, 'FAMILY_HAS_MEMBERSHIP'],
  ] as const)('refuses %o with %s', (overrides, code) => {
    const outcome = checkAddDependent({ ...base, ...overrides });
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? null : outcome.code).toBe(code);
  });

  it('allows the last day of the term and a paused primary', () => {
    expect(checkAddDependent({ ...base, primaryEndsOn: '2026-12-14' })).toEqual({ ok: true });
    expect(checkAddDependent({ ...base, primaryState: 'frozen' })).toEqual({ ok: true });
    expect(checkAddDependent({ ...base, primaryEndsOn: null })).toEqual({ ok: true });
  });
});

describe('family dates', () => {
  it('starts a linked term on the day it is linked and ends it with the primary', () => {
    expect(linkedTermFor(term(), '2026-12-14')).toMatchObject({ startedOn: '2026-12-14', endsOn: '2026-12-31', state: 'active' });
    // Linked before the primary's term begins: it starts with the primary.
    expect(linkedTermFor(term({ startedOn: '2026-12-20' }), '2026-12-14').startedOn).toBe('2026-12-20');
  });

  it('reads "today" on the payer\'s calendar at IST midnight', () => {
    // 18:29:59 UTC is 23:59:59 IST on the 14th; one second later it is the 15th in IST.
    expect(familyDay(Date.parse('2026-12-14T18:29:59Z'), 'Asia/Kolkata')).toBe('2026-12-14');
    expect(familyDay(Date.parse('2026-12-14T18:30:00Z'), 'Asia/Kolkata')).toBe('2026-12-15');
  });

  it('uses the payer\'s zone, not the dependent\'s, for a payer homed outside IST', () => {
    // 20:00 UTC on the 14th: already the 15th in Kolkata, still the 14th in Dubai (UTC+4) and New York.
    const at = Date.parse('2026-12-14T20:00:00Z');
    expect(familyDay(at, 'Asia/Dubai')).toBe('2026-12-15');
    expect(familyDay(at, 'America/New_York')).toBe('2026-12-14');
    expect(linkedTermFor(term(), familyDay(at, 'America/New_York')).startedOn).toBe('2026-12-14');
  });

  it('shares a month-end term into a 30-day month and February', () => {
    // Linked on the 31st of January to a term ending on the last day of February.
    expect(sharedDays('2027-01-31', '2027-02-28')).toBe(29);
    expect(linkedTermFor(term({ startedOn: '2027-01-01', endsOn: '2027-02-28' }), '2027-01-31').endsOn).toBe('2027-02-28');
    // A term ending on 31 March, linked on 30 April's eve: a 30-day month follows.
    expect(sharedDays('2027-03-31', '2027-04-30')).toBe(31);
    expect(sharedDays('2027-05-01', null)).toBeNull();
  });

  it('carries the leap day: a primary pause that extends to 29 Feb 2028 reaches the dependent', () => {
    const primary = term({ startedOn: '2027-12-01', endsOn: '2028-02-25' });
    const linked = sharedTermOf(linkedTermFor(primary, '2027-12-10'));
    const extended = pauseStartOutcome({ endsOn: primary.endsOn, days: 4, extendsExpiry: true });
    expect(extended.endsOn).toBe('2028-02-29');
    const paused = { ...primary, state: 'frozen', endsOn: extended.endsOn, freezeStartedOn: '2028-01-10', freezeEndsOn: '2028-01-14' };
    expect(linkedTermDrift(linked, paused)).toEqual({
      state: 'frozen', endsOn: '2028-02-29', freezeStartedOn: '2028-01-10', freezeEndsOn: '2028-01-14',
    });
    expect(sharedDays('2027-12-10', '2028-02-29')).toBe(82);
  });

  it('reports no drift when the linked term already matches', () => {
    expect(linkedTermDrift(sharedTermOf(term()), term())).toBeNull();
    expect(linkedTermDrift(sharedTermOf(term()), term({ state: 'grace', graceEndsOn: '2027-01-07' }))).toEqual({
      state: 'grace', graceEndsOn: '2027-01-07',
    });
  });

  it('ends a removed dependent\'s term on the removal day, never later or before it began', () => {
    expect(removalTermFor({ startedOn: '2026-12-01', endsOn: '2026-12-31' }, '2026-12-14')).toEqual({
      state: 'cancelled', endsOn: '2026-12-14', cancelEffectiveOn: '2026-12-14',
    });
    expect(removalTermFor({ startedOn: '2026-12-01', endsOn: '2026-12-10' }, '2026-12-14').endsOn).toBe('2026-12-10');
    expect(removalTermFor({ startedOn: '2026-12-20', endsOn: '2026-12-31' }, '2026-12-14').endsOn).toBe('2026-12-20');
    expect(removalTermFor({ startedOn: '2026-12-01', endsOn: null }, '2026-12-14').endsOn).toBe('2026-12-14');
  });
});
