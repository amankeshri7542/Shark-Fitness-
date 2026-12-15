import { describe, expect, it } from 'vitest';
import {
  addMonths,
  assertReportTable,
  busiestSlot,
  churnedAfter,
  cohortCurve,
  coversDay,
  emptyHeatmap,
  joinKindOf,
  lastDayOfMonth,
  marginBp,
  monthSpan,
  monthsInRange,
  tableToCsv,
  weekdayOfDay,
  type CoverageTerm,
  type ReportTable,
} from '../index.js';

const term = (over: Partial<CoverageTerm> = {}): CoverageTerm => ({
  state: 'active',
  startedOn: '2026-01-10',
  endsOn: '2026-02-09',
  cancelEffectiveOn: null,
  ...over,
});

describe('coversDay', () => {
  it('covers from the start day to the end day inclusive', () => {
    expect(coversDay(term(), '2026-01-09')).toBe(false);
    expect(coversDay(term(), '2026-01-10')).toBe(true);
    expect(coversDay(term(), '2026-02-09')).toBe(true);
    expect(coversDay(term(), '2026-02-10')).toBe(false);
  });
  it('an open-ended term covers every later day', () => {
    expect(coversDay(term({ endsOn: null }), '2030-12-31')).toBe(true);
  });
  it('stops covering on the day a cancellation takes effect', () => {
    const t = term({ state: 'cancelled', cancelEffectiveOn: '2026-01-20' });
    expect(coversDay(t, '2026-01-19')).toBe(true);
    expect(coversDay(t, '2026-01-20')).toBe(false);
  });
  it('a paused term still covers; an unsold one never does', () => {
    expect(coversDay(term({ state: 'frozen' }), '2026-01-15')).toBe(true);
    expect(coversDay(term({ state: 'draft' }), '2026-01-15')).toBe(false);
    expect(coversDay(term({ state: 'pending_payment' }), '2026-01-15')).toBe(false);
  });
  it('an expired term covers the past days it was paid for', () => {
    expect(coversDay(term({ state: 'expired' }), '2026-01-31')).toBe(true);
  });
});

describe('joinKindOf', () => {
  it('names renewals, first terms and returns', () => {
    expect(joinKindOf({ previousMembershipId: 'msh_1' }, true)).toBe('renewed');
    expect(joinKindOf({ previousMembershipId: null }, false)).toBe('new');
    expect(joinKindOf({ previousMembershipId: null }, true)).toBe('won_back');
  });
});

describe('churnedAfter', () => {
  it('churned when nothing else covers past the end', () => {
    expect(churnedAfter('2026-02-09', '2026-02-28', [])).toBe(true);
  });
  it('not churned when a renewal starts the next day', () => {
    expect(churnedAfter('2026-02-09', '2026-02-28', [term({ startedOn: '2026-02-10', endsOn: '2026-03-11' })])).toBe(false);
  });
  it('not churned when a renewal bought early overlaps the old term', () => {
    expect(churnedAfter('2026-02-09', '2026-02-28', [term({ startedOn: '2026-02-01', endsOn: '2026-03-02' })])).toBe(false);
  });
  it('a later return after the period does not undo churn in it', () => {
    expect(churnedAfter('2026-02-09', '2026-02-28', [term({ startedOn: '2026-03-05', endsOn: '2026-04-04' })])).toBe(true);
  });
  it('an earlier term that ended before does not count, nor does an unsold one', () => {
    expect(churnedAfter('2026-02-09', '2026-02-28', [term({ startedOn: '2025-12-01', endsOn: '2025-12-31' })])).toBe(true);
    expect(churnedAfter('2026-02-09', '2026-02-28', [term({ state: 'pending_payment', startedOn: '2026-02-10', endsOn: null })])).toBe(true);
  });
  it('a cancelled overlap that stopped by the end day does not keep them', () => {
    expect(churnedAfter('2026-02-09', '2026-02-28', [term({ startedOn: '2026-02-01', endsOn: '2026-03-01', cancelEffectiveOn: '2026-02-10' })])).toBe(true);
    expect(churnedAfter('2026-02-09', '2026-02-28', [term({ startedOn: '2026-02-01', endsOn: '2026-03-01', cancelEffectiveOn: '2026-02-11' })])).toBe(false);
  });
});

describe('months', () => {
  it('adds months across years and counts spans', () => {
    expect(addMonths('2026-11', 3)).toBe('2027-02');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(monthSpan('2026-11', '2027-02')).toBe(3);
    expect(monthsInRange('2026-11', '2027-01')).toEqual(['2026-11', '2026-12', '2027-01']);
  });
  it('knows month ends, leap years included', () => {
    expect(lastDayOfMonth('2028-02')).toBe('2028-02-29');
    expect(lastDayOfMonth('2026-02')).toBe('2026-02-28');
    expect(lastDayOfMonth('2026-12')).toBe('2026-12-31');
  });
});

describe('cohortCurve', () => {
  it('reads coverage on each month end and on today for the current month', () => {
    const members = [
      [term({ startedOn: '2026-01-05', endsOn: '2026-02-04' })],
      [term({ startedOn: '2026-01-20', endsOn: '2026-02-19' }), term({ startedOn: '2026-02-20', endsOn: '2026-03-21' })],
      [term({ startedOn: '2026-01-25', endsOn: null })],
      [term({ startedOn: '2026-01-28', endsOn: '2026-01-29' })],
    ];
    const curve = cohortCurve('2026-01', members, '2026-03-10');
    expect(curve.joined).toBe(4);
    expect(curve.points.map((p) => [p.month, p.measuredOn, p.retained, p.retainedBp])).toEqual([
      ['2026-01', '2026-01-31', 3, 7500],
      ['2026-02', '2026-02-28', 2, 5000],
      ['2026-03', '2026-03-10', 2, 5000],
    ]);
  });
  it('has no rate for an empty cohort', () => {
    expect(cohortCurve('2026-01', [], '2026-01-31').points[0]!.retainedBp).toBeNull();
  });
});

describe('heatmap', () => {
  it('finds the busiest slot, earliest on a tie, and none when empty', () => {
    const map = emptyHeatmap();
    expect(busiestSlot(map)).toBeNull();
    map[2]![18] = 5;
    map[4]![7] = 5;
    map[0]![6] = 1;
    expect(busiestSlot(map)).toEqual({ weekday: 2, hour: 18, visits: 5 });
  });
  it('weekdays start on Monday', () => {
    expect(weekdayOfDay('2026-12-14')).toBe(0);
    expect(weekdayOfDay('2026-12-20')).toBe(6);
  });
});

describe('marginBp', () => {
  it('is null without a sale and may be negative', () => {
    expect(marginBp(0, 0)).toBeNull();
    expect(marginBp(10_000, 6_000)).toBe(4000);
    expect(marginBp(10_000, 12_500)).toBe(-2500);
  });
});

describe('report table', () => {
  const table: ReportTable = {
    title: 'Revenue by branch',
    currency: 'INR',
    notes: [],
    columns: [
      { key: 'branch', label: 'Branch', kind: 'text' },
      { key: 'billed_minor', label: 'Billed', kind: 'money_minor' },
      { key: 'rate_bp', label: 'Rate', kind: 'basis_points' },
      { key: 'on', label: 'Date', kind: 'date' },
    ],
    rows: [
      ['=HYPERLINK("x")', 118000, null, '2026-12-01'],
      ['Rao, Priya', -500, 2500, null],
    ],
  };
  it('serialises through the safe CSV writer', () => {
    expect(tableToCsv(table)).toBe('branch,billed_minor,rate_bp,on\n"\'=HYPERLINK(""x"")",118000,,2026-12-01\n"Rao, Priya",-500,2500,\n');
  });
  it('refuses rows that do not fit their columns', () => {
    expect(() => assertReportTable({ ...table, rows: [['x', 1, 2]] })).toThrow(/3 cells for 4 columns/);
    expect(() => assertReportTable({ ...table, rows: [['x', 1.5, 2, null]] })).toThrow(/whole number/);
    expect(() => assertReportTable({ ...table, rows: [['x', 1, 2, '1 Dec']] })).toThrow(/expected a date/);
    expect(() => assertReportTable({ ...table, currency: null })).toThrow(/no currency/);
    expect(() => assertReportTable({ ...table, columns: [...table.columns.slice(0, 3), { key: 'Bad Key', label: 'x', kind: 'date' }] })).toThrow(/snake_case/);
  });
});
