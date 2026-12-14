import { DUNNING_OFFSETS_DAYS } from './money.js';

/* ============================================================================
   Dues ageing and the owner's dunning schedule (S04).
   ========================================================================= */

/* ——— Ageing ———————————————————————————————————————————————— */

export type AgeingBucket = 'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus';

/**
 * Bucket edges in days overdue, inclusive. The usual accounts-receivable
 * convention; a constant because no PRD line makes them the gym's choice
 * (PRD-v3 §5 and §9 name "dues ageing" only).
 */
export const AGEING_BUCKETS: ReadonlyArray<{ key: AgeingBucket; fromDays: number | null; toDays: number | null }> = [
  { key: 'current', fromDays: null, toDays: 0 },
  { key: 'd1_30', fromDays: 1, toDays: 30 },
  { key: 'd31_60', fromDays: 31, toDays: 60 },
  { key: 'd61_90', fromDays: 61, toDays: 90 },
  { key: 'd90_plus', fromDays: 91, toDays: null },
];

/** Whole days from `dueOn` to `today`, both local calendar dates. Negative: not yet due. */
export function daysOverdue(dueOn: string, today: string): number {
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueOn}T00:00:00Z`)) / 86_400_000);
}

/** The bucket for an invoice due on `dueOn`, read on the branch's `today`.
 *  Due today is current: it is not overdue until the day after. */
export function ageingBucket(dueOn: string, today: string): AgeingBucket {
  const days = daysOverdue(dueOn, today);
  if (days <= 0) return 'current';
  if (days <= 30) return 'd1_30';
  if (days <= 60) return 'd31_60';
  if (days <= 90) return 'd61_90';
  return 'd90_plus';
}

/* ——— Dunning schedule ——————————————————————————————————————— */

export const DEFAULT_DUNNING_OFFSETS_DAYS: readonly number[] = DUNNING_OFFSETS_DAYS;
export const DUNNING_SCHEDULE_MAX_STEPS = 6;
export const DUNNING_SCHEDULE_MAX_OFFSET_DAYS = 60;

/** Validate an owner's schedule: 1 to 6 steps, whole days 0 to 60, strictly ascending. */
export function validateDunningOffsets(offsets: unknown): { ok: true; offsets: number[] } | { ok: false; message: string } {
  if (!Array.isArray(offsets) || offsets.length === 0) return { ok: false, message: 'Add at least one reminder.' };
  if (offsets.length > DUNNING_SCHEDULE_MAX_STEPS) {
    return { ok: false, message: `A schedule has at most ${DUNNING_SCHEDULE_MAX_STEPS} reminders.` };
  }
  for (const value of offsets) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > DUNNING_SCHEDULE_MAX_OFFSET_DAYS) {
      return { ok: false, message: `Each reminder is a whole number of days from 0 to ${DUNNING_SCHEDULE_MAX_OFFSET_DAYS}.` };
    }
  }
  for (let i = 1; i < offsets.length; i += 1) {
    if ((offsets[i] as number) <= (offsets[i - 1] as number)) {
      return { ok: false, message: 'Each reminder must come on a later day than the one before it.' };
    }
  }
  return { ok: true, offsets: [...(offsets as number[])] };
}

/**
 * One saved version of the schedule. `from` is the instant it took effect;
 * the first entry of a history starts at 0 and holds whatever was in force
 * before the owner's first change (the default, for most gyms).
 */
export interface DunningScheduleVersion {
  offsetsDays: number[];
  from: number;
}

/**
 * The schedule a dunning case follows: the version in force when the case
 * opened. A change applies to cases opened after it; a case already running
 * keeps the steps it started with, so a member three reminders in is never
 * moved onto a different timetable mid-way.
 */
export function dunningScheduleAt(history: readonly DunningScheduleVersion[] | null | undefined, caseOpenedAt: number): number[] {
  let chosen: number[] | null = null;
  for (const version of history ?? []) {
    const valid = validateDunningOffsets(version.offsetsDays);
    if (version.from <= caseOpenedAt && valid.ok) chosen = valid.offsets;
  }
  return chosen ?? [...DEFAULT_DUNNING_OFFSETS_DAYS];
}

/** The schedule in force now: the latest valid version, or the default. */
export function currentDunningSchedule(history: readonly DunningScheduleVersion[] | null | undefined): number[] {
  return dunningScheduleAt(history, Number.MAX_SAFE_INTEGER);
}

/**
 * Record a new schedule. The history keeps only the versions some still-open
 * case started under, plus the new one, so it cannot grow without bound.
 */
export function recordDunningSchedule(
  history: readonly DunningScheduleVersion[] | null | undefined,
  offsetsDays: number[],
  atMs: number,
  openCaseStarts: readonly number[],
): DunningScheduleVersion[] {
  const versions: DunningScheduleVersion[] =
    history && history.length > 0
      ? [...history].sort((a, b) => a.from - b.from)
      : [{ offsetsDays: [...DEFAULT_DUNNING_OFFSETS_DAYS], from: 0 }];
  const kept = versions.filter((version, i) => {
    const until = versions[i + 1]?.from ?? Number.MAX_SAFE_INTEGER;
    return openCaseStarts.some((start) => start >= version.from && start < until);
  });
  return [...kept, { offsetsDays: [...offsetsDays], from: atMs }];
}
