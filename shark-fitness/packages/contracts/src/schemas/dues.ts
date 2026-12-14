import { z } from 'zod';
import { Id, IsoDate } from './identity.js';

/* ============================================================================
   Dues ageing and the dunning schedule (S04).
   ========================================================================= */

/** Ageing buckets by days overdue on the branch's local date. */
export const AgeingBucketKey = z.enum(['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus']);
export type AgeingBucketKey = z.infer<typeof AgeingBucketKey>;

export const AgeingCell = z.object({
  count: z.number().int(),
  amountMinor: z.number().int(),
});
export type AgeingCell = z.infer<typeof AgeingCell>;

export const AgeingRow = z.object({
  branchId: Id,
  branchName: z.string(),
  /** The branch's local date the ages were counted from. */
  asOf: IsoDate,
  buckets: z.record(AgeingBucketKey, AgeingCell),
  total: AgeingCell,
});
export type AgeingRow = z.infer<typeof AgeingRow>;

export const DuesAgeingReport = z.object({
  currency: z.string().length(3),
  /** Bucket edges, inclusive, in days overdue. `toDays` null: no upper edge. */
  buckets: z.array(
    z.object({ key: AgeingBucketKey, fromDays: z.number().int().nullable(), toDays: z.number().int().nullable() }),
  ),
  branches: z.array(AgeingRow),
  total: z.object({ buckets: z.record(AgeingBucketKey, AgeingCell), total: AgeingCell }),
});
export type DuesAgeingReport = z.infer<typeof DuesAgeingReport>;

/** Owner's dunning schedule: days after the first failed collection. */
export const DUNNING_MAX_STEPS = 6;
export const DUNNING_MAX_OFFSET_DAYS = 60;

export const DunningScheduleInput = z
  .object({
    offsetsDays: z
      .array(z.number().int().min(0).max(DUNNING_MAX_OFFSET_DAYS))
      .min(1)
      .max(DUNNING_MAX_STEPS),
  })
  .strict()
  .superRefine((value, ctx) => {
    for (let i = 1; i < value.offsetsDays.length; i += 1) {
      if (value.offsetsDays[i]! <= value.offsetsDays[i - 1]!) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['offsetsDays', i],
          message: 'Each reminder must come on a later day than the one before it.',
        });
      }
    }
  });
export type DunningScheduleInput = z.infer<typeof DunningScheduleInput>;

export const DunningSchedule = z.object({
  offsetsDays: z.array(z.number().int()),
  /** `default` until the owner saves a schedule. */
  source: z.enum(['default', 'tenant']),
  defaultOffsetsDays: z.array(z.number().int()),
  maxSteps: z.number().int(),
  maxOffsetDays: z.number().int(),
  /** Reminder cases still running, which keep the schedule they started with. */
  openCases: z.number().int(),
});
export type DunningSchedule = z.infer<typeof DunningSchedule>;
