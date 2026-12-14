import { describe, expect, it } from 'vitest';
import {
  PT_POLICY_DEFAULT,
  minuteLabel,
  packCoversTrainer,
  ptBookable,
  ptCancelOutcome,
  ptPolicyOf,
  slotsForDay,
  validatePtPolicy,
  windowProblem,
} from '../pt.js';

const HOUR = 3_600_000;

describe('PT availability windows', () => {
  it('accepts a window that holds at least one session', () => {
    expect(windowProblem({ startMinute: 360, endMinute: 480, slotMinutes: 60 })).toBeNull();
  });

  it('refuses windows outside a day, backwards, too short, or with an odd slot', () => {
    expect(windowProblem({ startMinute: -1, endMinute: 60, slotMinutes: 60 })).toMatch(/inside one day/);
    expect(windowProblem({ startMinute: 1380, endMinute: 1500, slotMinutes: 60 })).toMatch(/inside one day/);
    expect(windowProblem({ startMinute: 600, endMinute: 600, slotMinutes: 60 })).toMatch(/end after/);
    expect(windowProblem({ startMinute: 600, endMinute: 630, slotMinutes: 60 })).toMatch(/shorter than one session/);
    expect(windowProblem({ startMinute: 600, endMinute: 700, slotMinutes: 10 })).toMatch(/15 to 240/);
    expect(windowProblem({ startMinute: 600, endMinute: 1200, slotMinutes: 241 })).toMatch(/15 to 240/);
    expect(windowProblem({ startMinute: 600.5, endMinute: 700, slotMinutes: 60 })).toMatch(/whole minutes/);
  });
});

describe('slotsForDay', () => {
  const morning = { startMinute: 360, endMinute: 540, slotMinutes: 60 };

  it('cuts a window into whole sessions and drops a short remainder', () => {
    expect(slotsForDay([{ startMinute: 360, endMinute: 510, slotMinutes: 60 }], [])).toEqual([
      { startMinute: 360, endMinute: 420 },
      { startMinute: 420, endMinute: 480 },
    ]);
  });

  it('a whole-day off leaves nothing, extra windows included', () => {
    expect(slotsForDay([morning], [{ kind: 'off', startMinute: null, endMinute: null }, { kind: 'extra', startMinute: 600, endMinute: 660, slotMinutes: 60 }])).toEqual([]);
  });

  it('a partial off removes only the sessions it touches', () => {
    expect(slotsForDay([morning], [{ kind: 'off', startMinute: 430, endMinute: 440 }])).toEqual([
      { startMinute: 360, endMinute: 420 },
      { startMinute: 480, endMinute: 540 },
    ]);
  });

  it('adds an extra window in time order and lists a duplicate slot once', () => {
    expect(
      slotsForDay([morning, { startMinute: 360, endMinute: 420, slotMinutes: 60 }], [{ kind: 'extra', startMinute: 300, endMinute: 345, slotMinutes: 45 }]),
    ).toEqual([
      { startMinute: 300, endMinute: 345 },
      { startMinute: 360, endMinute: 420 },
      { startMinute: 420, endMinute: 480 },
      { startMinute: 480, endMinute: 540 },
    ]);
  });

  it('ignores a malformed stored window rather than inventing slots', () => {
    expect(slotsForDay([{ startMinute: 600, endMinute: 500, slotMinutes: 60 }], [])).toEqual([]);
  });
});

describe('PT policy', () => {
  it('defaults to null: always refund, any future slot', () => {
    expect(ptPolicyOf(undefined)).toEqual(PT_POLICY_DEFAULT);
    expect(ptPolicyOf({ lateCancelWindowHours: 'twelve', minNoticeHours: -1 })).toEqual(PT_POLICY_DEFAULT);
    expect(ptPolicyOf({ lateCancelWindowHours: 12, minNoticeHours: 2 })).toEqual({ lateCancelWindowHours: 12, minNoticeHours: 2 });
  });

  it('validates hours as whole numbers from 0 to 168 or empty', () => {
    expect(validatePtPolicy({ lateCancelWindowHours: null, minNoticeHours: null }).ok).toBe(true);
    expect(validatePtPolicy({ lateCancelWindowHours: 169, minNoticeHours: null }).ok).toBe(false);
    expect(validatePtPolicy({ lateCancelWindowHours: 1.5, minNoticeHours: null }).ok).toBe(false);
  });

  it('a cancellation always refunds without a window, and forfeits only inside one', () => {
    const at = 1_000 * HOUR;
    expect(ptCancelOutcome(PT_POLICY_DEFAULT, at + HOUR, at)).toBe('refund');
    expect(ptCancelOutcome(PT_POLICY_DEFAULT, at - HOUR, at)).toBe('refund');
    const policy = { lateCancelWindowHours: 12, minNoticeHours: null };
    expect(ptCancelOutcome(policy, at + 12 * HOUR, at)).toBe('refund');
    expect(ptCancelOutcome(policy, at + 12 * HOUR - 1, at)).toBe('forfeit');
  });

  it('a slot must be in the future and meet any minimum notice', () => {
    const at = 1_000 * HOUR;
    expect(ptBookable(PT_POLICY_DEFAULT, at, at)).toBe(false);
    expect(ptBookable(PT_POLICY_DEFAULT, at + 1, at)).toBe(true);
    expect(ptBookable({ lateCancelWindowHours: null, minNoticeHours: 2 }, at + 2 * HOUR - 1, at)).toBe(false);
    expect(ptBookable({ lateCancelWindowHours: null, minNoticeHours: 2 }, at + 2 * HOUR, at)).toBe(true);
  });

  it('a bound pack covers only its trainer', () => {
    expect(packCoversTrainer(null, 'stf_a')).toBe(true);
    expect(packCoversTrainer('stf_a', 'stf_a')).toBe(true);
    expect(packCoversTrainer('stf_a', 'stf_b')).toBe(false);
  });

  it('labels minutes as a 24-hour clock', () => {
    expect(minuteLabel(0)).toBe('00:00');
    expect(minuteLabel(390)).toBe('06:30');
  });
});
