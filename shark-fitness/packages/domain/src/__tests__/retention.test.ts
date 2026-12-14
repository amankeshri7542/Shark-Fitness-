import { describe, expect, it } from 'vitest';
import { canSendAutomatedOutreach, retentionRisk, type OutreachGuardInput, type RiskInput } from '../retention.js';

/* ============================================================================
   Churn risk — PF-SUP-003, and the outreach guard — PF-SUP-005.

   These pin the rule as it ships; the numbers are not changed here. Each
   reason code is driven on its own from a member with nothing wrong, every
   threshold is tested on both sides, and the score is checked to be exactly
   the sum of the reasons it shows, so staff can always see why.
   ========================================================================= */

/** A settled member, every week at their norm, paid up, nothing open: no reasons. */
const steady: RiskInput = {
  weeklySessions: [3, 3, 3, 3],
  baselineWeekly: 3,
  daysSinceLastVisit: 2,
  hasFailedPayment: false,
  daysUntilExpiry: 120,
  autoRenew: false,
  unansweredCoachMessages: 0,
  openComplaints: 0,
  branchClosedWeeks: 0,
  daysSinceJoined: 400,
};

const risk = (overrides: Partial<RiskInput>) => retentionRisk({ ...steady, ...overrides });
const codes = (overrides: Partial<RiskInput>) => risk(overrides).reasons.map((r) => r.code);

describe('retentionRisk: a member with nothing wrong', () => {
  it('scores zero, low, with no reasons and nothing to do', () => {
    expect(retentionRisk(steady)).toEqual({ score: 0, band: 'low', reasons: [], recommendedAction: 'No action needed.', suppressed: null });
  });
});

describe('retentionRisk: each reason code', () => {
  it('attendance_collapse at a 70% drop on their own norm, 34 points', () => {
    // 3 a week normally; 0.9 a week observed is a 70% drop.
    const result = risk({ weeklySessions: [1, 1, 1, 0.6] as RiskInput['weeklySessions'] });
    expect(result.reasons).toEqual([{ code: 'attendance_collapse', label: 'Attendance down 70% on their own norm', points: 34 }]);
  });

  it('attendance_drop from a 40% drop up to just under 70%, 20 points', () => {
    expect(risk({ weeklySessions: [2, 2, 2, 1.2] as RiskInput['weeklySessions'] }).reasons).toEqual([
      { code: 'attendance_drop', label: 'Attendance down 40% on their own norm', points: 20 },
    ]);
    expect(codes({ weeklySessions: [1, 1, 1, 0.7] as RiskInput['weeklySessions'] })).toEqual(['attendance_drop']);
  });

  it('no attendance reason under a 40% drop, or when the member has no norm to drop from', () => {
    expect(codes({ weeklySessions: [2, 2, 2, 1.3] as RiskInput['weeklySessions'] })).toEqual([]);
    expect(codes({ weeklySessions: [0, 0, 0, 0], baselineWeekly: 0.9 })).toEqual([]);
    expect(codes({ weeklySessions: [0, 0, 0, 0], baselineWeekly: 1 })).toEqual(['attendance_collapse']);
  });

  it('absent_10 from 10 days, absent_21 from 21, nothing at 9 or with no visit on record', () => {
    expect(codes({ daysSinceLastVisit: 9 })).toEqual([]);
    expect(risk({ daysSinceLastVisit: 10 }).reasons).toEqual([{ code: 'absent_10', label: 'Not seen for 10 days', points: 14 }]);
    expect(codes({ daysSinceLastVisit: 20 })).toEqual(['absent_10']);
    expect(risk({ daysSinceLastVisit: 21 }).reasons).toEqual([{ code: 'absent_21', label: 'Not seen for 21 days', points: 26 }]);
    expect(codes({ daysSinceLastVisit: null })).toEqual([]);
  });

  it('payment_failed, 18 points', () => {
    expect(risk({ hasFailedPayment: true }).reasons).toEqual([{ code: 'payment_failed', label: 'A payment failed and is unresolved', points: 18 }]);
  });

  it('expiring_no_renew: 10 points inside 30 days, 16 inside 14, none past 30 or with auto-renew on', () => {
    expect(codes({ daysUntilExpiry: 31 })).toEqual([]);
    expect(risk({ daysUntilExpiry: 30 }).reasons).toEqual([{ code: 'expiring_no_renew', label: 'Expires in 30 days with auto-renew off', points: 10 }]);
    expect(risk({ daysUntilExpiry: 15 }).reasons[0]?.points).toBe(10);
    expect(risk({ daysUntilExpiry: 14 }).reasons[0]?.points).toBe(16);
    expect(risk({ daysUntilExpiry: 1 }).reasons[0]?.label).toBe('Expires in 1 day with auto-renew off');
    expect(codes({ daysUntilExpiry: 5, autoRenew: true })).toEqual([]);
    expect(codes({ daysUntilExpiry: null })).toEqual([]);
  });

  it('expiring_no_renew reads as the past once the membership has lapsed', () => {
    expect(risk({ daysUntilExpiry: 0 }).reasons[0]).toEqual({ code: 'expiring_no_renew', label: 'Expired 0 days ago with auto-renew off', points: 16 });
    expect(risk({ daysUntilExpiry: -1 }).reasons[0]?.label).toBe('Expired 1 day ago with auto-renew off');
    expect(risk({ daysUntilExpiry: -5 }).reasons[0]?.label).toBe('Expired 5 days ago with auto-renew off');
  });

  it('coach_silence, 8 points, from one unanswered message', () => {
    expect(risk({ unansweredCoachMessages: 1 }).reasons).toEqual([{ code: 'coach_silence', label: '1 coach message(s) unanswered', points: 8 }]);
    expect(risk({ unansweredCoachMessages: 4 }).reasons[0]?.points).toBe(8);
  });

  it('open_complaint, 12 points, from one open complaint', () => {
    expect(risk({ openComplaints: 2 }).reasons).toEqual([{ code: 'open_complaint', label: '2 open complaint(s)', points: 12 }]);
  });
});

describe('retentionRisk: bands and the score', () => {
  it('is low under 28, watch from 28, high from 55', () => {
    // 14 + 12 = 26.
    expect(risk({ daysSinceLastVisit: 10, openComplaints: 1 })).toMatchObject({ score: 26, band: 'low' });
    // 18 + 10 = 28.
    expect(risk({ hasFailedPayment: true, daysUntilExpiry: 20 })).toMatchObject({ score: 28, band: 'watch' });
    // 26 + 20 + 8 = 54.
    expect(
      risk({ daysSinceLastVisit: 21, weeklySessions: [2, 2, 2, 1.2] as RiskInput['weeklySessions'], unansweredCoachMessages: 1 }),
    ).toMatchObject({ score: 54, band: 'watch' });
    // 34 + 26 = 60.
    expect(risk({ weeklySessions: [0, 0, 0, 0], daysSinceLastVisit: 30 })).toMatchObject({ score: 60, band: 'high' });
  });

  it('is exactly the sum of the reasons it shows, in a fixed order', () => {
    const result = risk({
      weeklySessions: [0, 0, 0, 0],
      daysSinceLastVisit: 25,
      hasFailedPayment: true,
      daysUntilExpiry: 3,
      unansweredCoachMessages: 2,
      openComplaints: 1,
    });
    expect(result.reasons.map((r) => r.code)).toEqual([
      'attendance_collapse',
      'absent_21',
      'payment_failed',
      'expiring_no_renew',
      'coach_silence',
      'open_complaint',
    ]);
    // 34 + 26 + 18 + 16 + 8 + 12 = 114, capped at 100.
    expect(result.reasons.reduce((sum, r) => sum + r.points, 0)).toBe(114);
    expect(result.score).toBe(100);
    expect(result.band).toBe('high');
  });

  it('gives every reason a label staff can read, never a bare code', () => {
    const result = risk({ weeklySessions: [0, 0, 0, 0], daysSinceLastVisit: 25, hasFailedPayment: true, daysUntilExpiry: 3, unansweredCoachMessages: 2, openComplaints: 1 });
    for (const reason of result.reasons) {
      expect(reason.label.length).toBeGreaterThan(10);
      expect(reason.label).not.toContain(reason.code);
      expect(reason.points).toBeGreaterThan(0);
    }
  });
});

describe('retentionRisk: what it will not score', () => {
  it('holds back on a member in their first three weeks', () => {
    const result = risk({ daysSinceJoined: 20, weeklySessions: [0, 0, 0, 0], daysSinceLastVisit: 20 });
    expect(result).toMatchObject({ score: 0, band: 'low', reasons: [], suppressed: 'Joined less than three weeks ago — too early to read a trend.' });
    expect(risk({ daysSinceJoined: 21, weeklySessions: [0, 0, 0, 0] }).suppressed).toBeNull();
  });

  it('holds back when the branch was shut for three of the four weeks', () => {
    expect(risk({ branchClosedWeeks: 3, weeklySessions: [0, 0, 0, 0] })).toMatchObject({
      score: 0,
      reasons: [],
      suppressed: 'The branch was closed for most of the last four weeks.',
    });
  });

  it('leaves weeks the branch was shut out of the drop', () => {
    // Two open weeks at their norm, then two shut weeks at zero: no drop.
    expect(codes({ branchClosedWeeks: 2, weeklySessions: [3, 3, 0, 0] })).toEqual([]);
    // The same weeks with the branch open the whole time are a 50% drop.
    expect(codes({ branchClosedWeeks: 0, weeklySessions: [3, 3, 0, 0] })).toEqual(['attendance_drop']);
  });
});

describe('retentionRisk: the recommended action', () => {
  it('puts a failed payment first, then an open complaint, then the band', () => {
    expect(risk({ hasFailedPayment: true, openComplaints: 1 }).recommendedAction).toMatch(/^Sort the failed payment first/);
    expect(risk({ openComplaints: 1, weeklySessions: [0, 0, 0, 0], daysSinceLastVisit: 30 }).recommendedAction).toBe(
      'Close the open complaint before any renewal conversation.',
    );
    expect(risk({ weeklySessions: [0, 0, 0, 0], daysSinceLastVisit: 30 }).recommendedAction).toBe(
      'A personal call from someone they know, this week. Not an automated message.',
    );
    expect(risk({ weeklySessions: [0, 0, 0, 0] }).recommendedAction).toBe('Have their coach check in. Ask what changed rather than pitching anything.');
    expect(risk({ unansweredCoachMessages: 1 }).recommendedAction).toBe('No action needed.');
  });
});

describe('canSendAutomatedOutreach', () => {
  const clear: OutreachGuardInput = { optedOut: false, insideQuietHours: false, messagesSentLast7d: 0, hasOpenComplaint: false, isVulnerabilityFlagged: false };
  const guard = (overrides: Partial<OutreachGuardInput>) => canSendAutomatedOutreach({ ...clear, ...overrides });

  it('allows a message when nothing stands in the way', () => {
    expect(guard({})).toEqual({ allowed: true, reason: null });
    expect(guard({ messagesSentLast7d: 2 })).toEqual({ allowed: true, reason: null });
  });

  it('refuses each case on its own, with a reason', () => {
    expect(guard({ optedOut: true })).toEqual({ allowed: false, reason: 'Member opted out of this channel' });
    expect(guard({ isVulnerabilityFlagged: true })).toEqual({ allowed: false, reason: 'Vulnerability flag — human contact only' });
    expect(guard({ hasOpenComplaint: true })).toEqual({ allowed: false, reason: 'Open complaint — automation paused' });
    expect(guard({ insideQuietHours: true })).toEqual({ allowed: false, reason: 'Inside quiet hours' });
    expect(guard({ messagesSentLast7d: 3 })).toEqual({ allowed: false, reason: 'Weekly contact limit reached' });
  });

  it('names the strongest reason when several apply', () => {
    expect(guard({ optedOut: true, isVulnerabilityFlagged: true, hasOpenComplaint: true, insideQuietHours: true, messagesSentLast7d: 9 }).reason).toBe(
      'Member opted out of this channel',
    );
    expect(guard({ isVulnerabilityFlagged: true, hasOpenComplaint: true }).reason).toBe('Vulnerability flag — human contact only');
    expect(guard({ hasOpenComplaint: true, insideQuietHours: true }).reason).toBe('Open complaint — automation paused');
    expect(guard({ insideQuietHours: true, messagesSentLast7d: 5 }).reason).toBe('Inside quiet hours');
  });
});
