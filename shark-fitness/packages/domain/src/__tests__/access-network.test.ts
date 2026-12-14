import { describe, expect, it } from 'vitest';
import { decideAccess, type AccessInput } from '../access.js';
import {
  HOME_ONLY_NETWORK,
  countsAsVisitElsewhere,
  localDayStartMs,
  localPeriod,
  networkRulesOf,
  networkVerdict,
  unlimitedBasis,
  weeklyLimitReached,
  type NetworkMember,
  type NetworkRules,
} from '../access-network.js';

/* Network access by plan (S04). Home, listed, all, staff grants, N visits
   elsewhere per week or month, and the weekly cap, plus the local-calendar
   periods those counts run over. */

const member: NetworkMember = { homeBranchId: 'br_home', grantedBranchIds: ['br_granted'] };
const listed: NetworkRules = { mode: 'listed', branchIds: ['br_listed'], visitsElsewhere: null };
const all: NetworkRules = { mode: 'all', branchIds: [], visitsElsewhere: null };
const fourAMonth: NetworkRules = { mode: 'home', branchIds: [], visitsElsewhere: { visits: 4, period: 'month' } };

const base: AccessInput = {
  membershipState: 'active',
  permittedBranchIds: ['br_home'],
  branchId: 'br_home',
  branchTrading: true,
  nowMinutes: 10 * 60,
  opensMinutes: 5 * 60,
  closesMinutes: 23 * 60,
  windowStartMin: null,
  windowEndMin: null,
  outstandingMinor: 0,
  graceAllowsEntry: false,
  occupancy: 0,
  capacity: 100,
  tokenValid: true,
  tokenReplayed: false,
  secondsSinceLastCheckIn: null,
  antiPassbackSeconds: 90,
  alreadyInside: false,
};

const at = (branchId: string, rules: NetworkRules, used = 0): AccessInput => ({
  ...base,
  branchId,
  network: { member, rules, visitsElsewhereUsed: used },
});

describe('which branches a plan opens', () => {
  it('a plan without network rules is home branch only, as before S04', () => {
    expect(networkRulesOf({})).toEqual(HOME_ONLY_NETWORK);
    expect(networkRulesOf(null)).toEqual(HOME_ONLY_NETWORK);
    expect(decideAccess(at('br_home', networkRulesOf({})))).toMatchObject({ granted: true, basis: 'home_branch' });
    expect(decideAccess(at('br_other', networkRulesOf({})))).toMatchObject({
      decision: 'denied_branch_not_permitted',
      overridable: true,
    });
  });

  it('home only still honours a branch staff granted the member', () => {
    expect(decideAccess(at('br_granted', HOME_ONLY_NETWORK))).toMatchObject({ granted: true, basis: 'granted_branch' });
  });

  it('listed branches open those branches and no others', () => {
    expect(decideAccess(at('br_listed', listed))).toMatchObject({ granted: true, basis: 'listed_branch' });
    expect(decideAccess(at('br_home', listed))).toMatchObject({ granted: true, basis: 'home_branch' });
    expect(decideAccess(at('br_other', listed)).decision).toBe('denied_branch_not_permitted');
  });

  it('all branches opens every branch of the gym', () => {
    expect(decideAccess(at('br_anywhere', all))).toMatchObject({ granted: true, basis: 'all_branches' });
  });

  it('names the most specific reason: home beats a listing, a grant beats all-branches', () => {
    expect(unlimitedBasis(member, { ...listed, branchIds: ['br_home'] }, 'br_home')).toBe('home_branch');
    expect(unlimitedBasis(member, all, 'br_granted')).toBe('granted_branch');
  });

  it('a closed branch is still refused first, whatever the plan opens', () => {
    expect(decideAccess({ ...at('br_anywhere', all), branchTrading: false }).decision).toBe('denied_branch_closed');
  });

  it('an inactive membership is refused before the branch is considered', () => {
    expect(decideAccess({ ...at('br_other', fourAMonth), membershipState: 'expired' }).decision).toBe(
      'denied_membership_inactive',
    );
  });
});

describe('N visits elsewhere per period', () => {
  it('allows visits 1 to N at another branch and refuses the N+1th with its own reason', () => {
    for (let used = 0; used < 4; used += 1) {
      expect(decideAccess(at('br_other', fourAMonth, used))).toMatchObject({ granted: true, basis: 'network_visit' });
    }
    expect(decideAccess(at('br_other', fourAMonth, 4))).toEqual({
      decision: 'denied_network_visits_used',
      granted: false,
      overridable: true,
    });
  });

  it('never counts the home branch, a listed branch or a granted branch', () => {
    const rules: NetworkRules = { ...fourAMonth, mode: 'listed', branchIds: ['br_listed'] };
    expect(countsAsVisitElsewhere(member, rules, 'br_home')).toBe(false);
    expect(countsAsVisitElsewhere(member, rules, 'br_listed')).toBe(false);
    expect(countsAsVisitElsewhere(member, rules, 'br_granted')).toBe(false);
    expect(countsAsVisitElsewhere(member, rules, 'br_other')).toBe(true);
    // Used up elsewhere, still welcome at home.
    expect(decideAccess(at('br_home', rules, 99))).toMatchObject({ granted: true, basis: 'home_branch' });
  });

  it('a plan with no visits elsewhere refuses another branch as not permitted, not as used up', () => {
    expect(networkVerdict(member, HOME_ONLY_NETWORK, 'br_other', 0)).toEqual({
      allowed: false,
      reason: 'denied_branch_not_permitted',
    });
  });
});

describe('weekly visit cap (visitsPerWeek)', () => {
  it('null is no cap', () => {
    expect(weeklyLimitReached(null, 500)).toBe(false);
    expect(decideAccess({ ...base, weeklyVisits: { limit: null, used: 500 } }).granted).toBe(true);
  });

  it('allows visits up to the cap and refuses the next one', () => {
    expect(decideAccess({ ...base, weeklyVisits: { limit: 3, used: 2 } }).granted).toBe(true);
    expect(decideAccess({ ...base, weeklyVisits: { limit: 3, used: 3 } })).toEqual({
      decision: 'denied_weekly_visit_limit',
      granted: false,
      overridable: true,
    });
  });

  it('outside the plan hours is said first: it is the reason that tells the member when to come', () => {
    expect(decideAccess({ ...base, nowMinutes: 2 * 60, weeklyVisits: { limit: 1, used: 1 } }).decision).toBe(
      'denied_outside_hours',
    );
  });
});

describe('periods on the local calendar', () => {
  const IST = 'Asia/Kolkata';
  const NY = 'America/New_York';

  it('a week runs Monday 00:00 to the next Monday 00:00, branch-local (IST)', () => {
    // Sunday 30 Nov 2026, 23:59 IST.
    const sundayNight = Date.parse('2026-11-30T23:59:00+05:30') - 24 * 3_600_000;
    const week = localPeriod(sundayNight, IST, 'week');
    expect(week.fromDay).toBe('2026-11-23');
    expect(week.toDay).toBe('2026-11-30');
    expect(week.toMs).toBe(Date.parse('2026-11-30T00:00:00+05:30'));
    // One minute later is Monday: a new week.
    expect(localPeriod(sundayNight + 60_000, IST, 'week').fromDay).toBe('2026-11-30');
  });

  it('IST midnight is 18:30 UTC the day before: a UTC boundary would put the visit in the wrong period', () => {
    const early = Date.parse('2026-12-01T00:10:00+05:30'); // 30 Nov 18:40 UTC
    expect(localPeriod(early, IST, 'month')).toMatchObject({ fromDay: '2026-12-01', toDay: '2027-01-01' });
    expect(localPeriod(early, 'UTC', 'month').fromDay).toBe('2026-11-01');
  });

  it('a month runs from the 1st to the 1st, including February in a leap year', () => {
    const leap = localPeriod(Date.parse('2028-02-29T21:00:00+05:30'), IST, 'month');
    expect(leap).toMatchObject({ fromDay: '2028-02-01', toDay: '2028-03-01' });
    expect(leap.fromMs).toBe(Date.parse('2028-02-01T00:00:00+05:30'));
    expect(leap.toMs).toBe(Date.parse('2028-03-01T00:00:00+05:30'));
    const december = localPeriod(Date.parse('2026-12-31T23:59:00+05:30'), IST, 'month');
    expect(december.toDay).toBe('2027-01-01');
  });

  it('a non-IST branch uses its own midnight, across a daylight-saving change', () => {
    // New York leaves DST on Sunday 1 Nov 2026; the week of 26 Oct is 169 hours long.
    const week = localPeriod(Date.parse('2026-10-28T12:00:00-04:00'), NY, 'week');
    expect(week).toMatchObject({ fromDay: '2026-10-26', toDay: '2026-11-02' });
    expect(week.fromMs).toBe(Date.parse('2026-10-26T00:00:00-04:00'));
    expect(week.toMs).toBe(Date.parse('2026-11-02T00:00:00-05:00'));
    expect((week.toMs - week.fromMs) / 3_600_000).toBe(169);
    // 23:30 on 31 Oct in New York is still October there, though November in UTC.
    expect(localPeriod(Date.parse('2026-10-31T23:30:00-04:00'), NY, 'month').fromDay).toBe('2026-10-01');
  });

  it('localDayStartMs finds local midnight in both zones', () => {
    expect(localDayStartMs('2026-12-14', IST)).toBe(Date.parse('2026-12-14T00:00:00+05:30'));
    expect(localDayStartMs('2026-07-01', NY)).toBe(Date.parse('2026-07-01T00:00:00-04:00'));
  });
});
