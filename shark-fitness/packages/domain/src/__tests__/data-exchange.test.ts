import { describe, expect, it } from 'vitest';
import { minorToDecimal, planSync, resolveConflictFields, tallyDate } from '../data-exchange.js';

const FIELDS = ['firstName', 'email'] as const;

describe('planSync: the conflict rules', () => {
  const base = { firstName: 'Priya', email: 'priya@example.test' };

  it('does nothing when neither side changed', () => {
    expect(planSync(FIELDS, base, base, base, { twoWay: true })).toEqual({ kind: 'in_sync', pull: {}, push: {}, base });
  });

  it('takes theirs when only they changed', () => {
    const plan = planSync(FIELDS, base, base, { ...base, firstName: 'Priyanka' }, { twoWay: true });
    expect(plan).toEqual({ kind: 'apply', pull: { firstName: 'Priyanka' }, push: {}, base: { ...base, firstName: 'Priyanka' } });
  });

  it('sends ours when only we changed, on a two-way entity', () => {
    const plan = planSync(FIELDS, base, { ...base, email: 'p@example.test' }, base, { twoWay: true });
    expect(plan).toEqual({ kind: 'apply', pull: {}, push: { email: 'p@example.test' }, base: { ...base, email: 'p@example.test' } });
  });

  it('keeps ours without sending it on a one-way entity, and keeps the old agreed value', () => {
    const plan = planSync(FIELDS, base, { ...base, email: 'p@example.test' }, base, { twoWay: false });
    expect(plan).toEqual({ kind: 'in_sync', pull: {}, push: {}, base });
  });

  it('agrees when both changed to the same value', () => {
    const changed = { ...base, firstName: 'Priyanka' };
    expect(planSync(FIELDS, base, changed, changed, { twoWay: true })).toEqual({ kind: 'in_sync', pull: {}, push: {}, base: changed });
  });

  it('is a conflict when both changed differently, and holds the whole record', () => {
    const plan = planSync(FIELDS, base, { firstName: 'Pri', email: 'new@example.test' }, { firstName: 'Priyanka', email: base.email }, { twoWay: true });
    expect(plan).toEqual({
      kind: 'conflict',
      reason: 'both_changed',
      conflicts: [{ field: 'firstName', base: 'Priya', ours: 'Pri', theirs: 'Priyanka' }],
    });
  });

  it('treats a null on one side as a value like any other', () => {
    const plan = planSync(FIELDS, base, { ...base, email: null }, { ...base, email: 'other@example.test' }, { twoWay: true });
    expect(plan.kind).toBe('conflict');
  });

  it('on a first link, any difference is a conflict', () => {
    const plan = planSync(FIELDS, null, { firstName: 'Priya', email: null }, { firstName: 'Priya', email: 'p@example.test' }, { twoWay: true });
    expect(plan).toEqual({ kind: 'conflict', reason: 'first_link', conflicts: [{ field: 'email', base: null, ours: null, theirs: 'p@example.test' }] });
  });

  it('on a first link with no difference, records the agreed values', () => {
    expect(planSync(FIELDS, null, base, base, { twoWay: true })).toEqual({ kind: 'in_sync', pull: {}, push: {}, base });
  });
});

describe('resolveConflictFields', () => {
  const conflicts = [
    { field: 'firstName', base: 'Priya', ours: 'Pri', theirs: 'Priyanka' },
    { field: 'email', base: 'a@example.test', ours: 'b@example.test', theirs: 'c@example.test' },
  ];

  it('merges field by field', () => {
    expect(resolveConflictFields(conflicts, { firstName: 'theirs', email: 'ours' })).toEqual({
      pull: { firstName: 'Priyanka' },
      push: { email: 'b@example.test' },
      base: { firstName: 'Priyanka', email: 'b@example.test' },
    });
  });

  it('refuses a partial answer or an unknown field', () => {
    expect(() => resolveConflictFields(conflicts, { firstName: 'theirs' })).toThrow(/email/);
    expect(() => resolveConflictFields(conflicts, { firstName: 'theirs', email: 'ours', tenantId: 'ours' })).toThrow(/tenantId/);
  });
});

describe('accounting amounts', () => {
  it('writes paise as exact decimals', () => {
    expect(minorToDecimal(123456)).toBe('1234.56');
    expect(minorToDecimal(5)).toBe('0.05');
    expect(minorToDecimal(-5)).toBe('-0.05');
    expect(minorToDecimal(0)).toBe('0.00');
    expect(() => minorToDecimal(1.5)).toThrow();
  });

  it('writes Tally dates as DD-MM-YYYY', () => {
    expect(tallyDate('2026-04-01')).toBe('01-04-2026');
  });
});
