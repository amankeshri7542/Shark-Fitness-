import { describe, expect, it } from 'vitest';
import {
  AGEING_BUCKETS,
  DEFAULT_DUNNING_OFFSETS_DAYS,
  ageingBucket,
  currentDunningSchedule,
  daysOverdue,
  dunningScheduleAt,
  recordDunningSchedule,
  validateDunningOffsets,
} from '../dues.js';
import { dunningPlan } from '../money.js';

describe('dues ageing buckets', () => {
  it('due today and not yet due are current', () => {
    expect(ageingBucket('2026-12-14', '2026-12-14')).toBe('current');
    expect(ageingBucket('2026-12-20', '2026-12-14')).toBe('current');
  });

  it('puts each edge in the right bucket', () => {
    const today = '2026-12-14';
    const dueDaysAgo = (n: number): string => {
      const d = new Date(`${today}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - n);
      return d.toISOString().slice(0, 10);
    };
    expect(ageingBucket(dueDaysAgo(1), today)).toBe('d1_30');
    expect(ageingBucket(dueDaysAgo(30), today)).toBe('d1_30');
    expect(ageingBucket(dueDaysAgo(31), today)).toBe('d31_60');
    expect(ageingBucket(dueDaysAgo(60), today)).toBe('d31_60');
    expect(ageingBucket(dueDaysAgo(61), today)).toBe('d61_90');
    expect(ageingBucket(dueDaysAgo(90), today)).toBe('d61_90');
    expect(ageingBucket(dueDaysAgo(91), today)).toBe('d90_plus');
    expect(ageingBucket(dueDaysAgo(400), today)).toBe('d90_plus');
  });

  it('counts calendar days across a month end and a leap day', () => {
    expect(daysOverdue('2028-02-28', '2028-03-01')).toBe(2);
    expect(daysOverdue('2026-11-30', '2026-12-01')).toBe(1);
  });

  it('declares five contiguous buckets', () => {
    expect(AGEING_BUCKETS.map((b) => b.key)).toEqual(['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus']);
    for (let i = 1; i < AGEING_BUCKETS.length; i += 1) {
      expect(AGEING_BUCKETS[i]!.fromDays).toBe((AGEING_BUCKETS[i - 1]!.toDays ?? 0) + 1);
    }
  });
});

describe('dunning schedule validation', () => {
  it('accepts the shipped default', () => {
    expect(validateDunningOffsets([...DEFAULT_DUNNING_OFFSETS_DAYS])).toEqual({ ok: true, offsets: [0, 3, 7, 14] });
  });

  it.each([
    [[], 'at least one'],
    [[0, 1, 2, 3, 4, 5, 6], 'at most 6'],
    [[0, 61], 'from 0 to 60'],
    [[-1, 3], 'from 0 to 60'],
    [[0, 2.5], 'from 0 to 60'],
    [[0, 3, 3], 'later day'],
    [[7, 3], 'later day'],
  ])('refuses %j', (offsets, message) => {
    const result = validateDunningOffsets(offsets);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain(message);
  });

  it('accepts six steps up to day 60', () => {
    expect(validateDunningOffsets([0, 5, 10, 20, 40, 60]).ok).toBe(true);
  });
});

describe('a schedule change applies to new cases only', () => {
  const T1 = 1_000_000;
  const T2 = 2_000_000;

  it('with no history every case follows the default', () => {
    expect(dunningScheduleAt(null, T1)).toEqual([0, 3, 7, 14]);
    expect(currentDunningSchedule([])).toEqual([0, 3, 7, 14]);
  });

  it('a case opened before the change keeps the old schedule; one opened after follows the new', () => {
    const history = recordDunningSchedule(null, [1, 5, 10], T2, [T1]);
    expect(dunningScheduleAt(history, T1)).toEqual([0, 3, 7, 14]);
    expect(dunningScheduleAt(history, T2 + 1)).toEqual([1, 5, 10]);
    expect(currentDunningSchedule(history)).toEqual([1, 5, 10]);
  });

  it('drops versions no open case uses, so the history stays short', () => {
    const first = recordDunningSchedule(null, [1, 5], T1, []);
    expect(first).toEqual([{ offsetsDays: [1, 5], from: T1 }]);
    const second = recordDunningSchedule(first, [2, 9], T2, [T1 + 10]);
    expect(second).toEqual([
      { offsetsDays: [1, 5], from: T1 },
      { offsetsDays: [2, 9], from: T2 },
    ]);
    expect(dunningScheduleAt(second, T1 + 10)).toEqual([1, 5]);
  });

  it('ignores a stored version that is not a valid schedule', () => {
    expect(dunningScheduleAt([{ offsetsDays: [5, 1], from: 0 }], T1)).toEqual([0, 3, 7, 14]);
  });

  it('builds the plan from the case schedule, escalating on its last step', () => {
    const plan = dunningPlan(['in_app'], [2, 9]);
    expect(plan.map((s) => [s.attempt, s.offsetDays, s.createsStaffTask])).toEqual([
      [1, 2, false],
      [2, 9, true],
    ]);
    expect(dunningPlan(['in_app']).length).toBe(4);
  });
});
