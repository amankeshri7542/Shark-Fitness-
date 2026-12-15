/* ============================================================================
   Wearable imports (S08): from parsed samples to one figure per day (pure).

   The API's file adapters (Health Connect, Apple Health) turn an export into
   samples; this turns samples into the steps and sleep a day holds. Two rules
   keep a phone and a watch from counting the same walk twice:

   - **Steps** are summed per source per local day, and the day keeps the
     largest source's total, not the sum of sources. A phone and a watch both
     record the same steps; the bigger count is the one that saw more of them.
   - **Sleep** keeps asleep time only (time in bed awake is not sleep). Each
     source's intervals are merged where they overlap, so an overlapping
     duplicate is counted once, and the day keeps the largest source's total.
     A night's sleep belongs to the day it ended (the morning you woke).

   The day is the sample's own local day, from the offset the export recorded,
   because that is the day the member lived it.
   ========================================================================= */

export type WearableSource = 'health_connect' | 'apple_health';

export type SampleKind = 'steps' | 'sleep';

export interface WearableSample {
  kind: SampleKind;
  /** The app or device that recorded it, as the export names it. */
  origin: string;
  startMs: number;
  endMs: number;
  /** Minutes east of UTC where it was recorded (IST is 330). */
  offsetMinutes: number;
  /** Steps for `steps`; ignored for `sleep` (the interval is the value). */
  value: number;
  /** The instant whose local date the sample belongs to, when it is not the
   *  usual one (a sleep stage belongs to the night its session ended). */
  dayMs?: number;
}

export interface DayFigures {
  date: string;
  steps: number | null;
  sleepMin: number | null;
}

/** Bounds a day must fit to be believed (the manual metrics form uses the same). */
export const MAX_DAY_STEPS = 200_000;
export const MAX_DAY_SLEEP_MIN = 1_440;

/** Local calendar date of an instant at a fixed offset. */
export function localDate(ms: number, offsetMinutes: number): string {
  return new Date(ms + offsetMinutes * 60_000).toISOString().slice(0, 10);
}

function mergedMinutes(intervals: Array<[number, number]>): number {
  const sorted = intervals.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let current: [number, number] | null = null;
  for (const [start, end] of sorted) {
    if (!current || start > current[1]) {
      if (current) total += current[1] - current[0];
      current = [start, end];
    } else if (end > current[1]) {
      current[1] = end;
    }
  }
  if (current) total += current[1] - current[0];
  return Math.round(total / 60_000);
}

/**
 * One row per day that has steps or sleep. A day whose figure is outside the
 * believable bounds is reported in `rejected` and left out, rather than
 * clamped into a number nobody recorded.
 */
export function aggregateDays(samples: readonly WearableSample[]): { days: DayFigures[]; rejected: string[] } {
  const steps = new Map<string, Map<string, number>>();
  const sleep = new Map<string, Map<string, Array<[number, number]>>>();

  for (const sample of samples) {
    if (!Number.isFinite(sample.startMs) || !Number.isFinite(sample.endMs) || sample.endMs < sample.startMs) continue;
    if (sample.kind === 'steps') {
      if (!Number.isFinite(sample.value) || sample.value < 0) continue;
      const date = localDate(sample.dayMs ?? sample.startMs, sample.offsetMinutes);
      const perSource = steps.get(date) ?? new Map<string, number>();
      perSource.set(sample.origin, (perSource.get(sample.origin) ?? 0) + Math.round(sample.value));
      steps.set(date, perSource);
    } else {
      const date = localDate(sample.dayMs ?? sample.endMs, sample.offsetMinutes);
      const perSource = sleep.get(date) ?? new Map<string, Array<[number, number]>>();
      const list = perSource.get(sample.origin) ?? [];
      list.push([sample.startMs, sample.endMs]);
      perSource.set(sample.origin, list);
      sleep.set(date, perSource);
    }
  }

  const dates = [...new Set([...steps.keys(), ...sleep.keys()])].sort();
  const days: DayFigures[] = [];
  const rejected: string[] = [];
  for (const date of dates) {
    const stepTotals = [...(steps.get(date)?.values() ?? [])];
    const sleepTotals = [...(sleep.get(date)?.values() ?? [])].map(mergedMinutes);
    const daySteps = stepTotals.length ? Math.max(...stepTotals) : null;
    const daySleep = sleepTotals.length ? Math.max(...sleepTotals) : null;
    if ((daySteps !== null && daySteps > MAX_DAY_STEPS) || (daySleep !== null && daySleep > MAX_DAY_SLEEP_MIN)) {
      rejected.push(date);
      continue;
    }
    if ((daySteps ?? 0) === 0 && (daySleep ?? 0) === 0) continue;
    days.push({ date, steps: daySteps, sleepMin: daySleep });
  }
  return { days, rejected };
}

export type DayWriteOutcome = 'created' | 'updated' | 'unchanged' | 'kept';

/**
 * What importing a day does to what is already stored, field by field.
 *
 * - No row: create it.
 * - A row this same source wrote last: its figures are replaced (a re-import of
 *   a newer export corrects a day; the same export changes nothing).
 * - A row the member typed, or another source wrote: only empty fields are
 *   filled. What the member typed is never overwritten by a file, and two
 *   sources claiming a day are flagged (`duplicateSource`), as the manual
 *   metrics route already does.
 */
export function planDayWrite(
  existing: { steps: number | null; sleepMin: number | null; lastSource: string | null } | null,
  incoming: DayFigures,
  source: WearableSource,
): { outcome: DayWriteOutcome; steps: number | null; sleepMin: number | null; collision: boolean } {
  if (!existing) return { outcome: 'created', steps: incoming.steps, sleepMin: incoming.sleepMin, collision: false };
  if (existing.lastSource === source) {
    const steps = incoming.steps ?? existing.steps;
    const sleepMin = incoming.sleepMin ?? existing.sleepMin;
    const same = steps === existing.steps && sleepMin === existing.sleepMin;
    return { outcome: same ? 'unchanged' : 'updated', steps, sleepMin, collision: false };
  }
  const steps = existing.steps ?? incoming.steps;
  const sleepMin = existing.sleepMin ?? incoming.sleepMin;
  const filled = steps !== existing.steps || sleepMin !== existing.sleepMin;
  const matches =
    (incoming.steps === null || incoming.steps === existing.steps) && (incoming.sleepMin === null || incoming.sleepMin === existing.sleepMin);
  const otherSource = existing.lastSource !== null && existing.lastSource !== 'manual';
  return { outcome: filled ? 'updated' : matches ? 'unchanged' : 'kept', steps, sleepMin, collision: otherSource && !matches };
}
