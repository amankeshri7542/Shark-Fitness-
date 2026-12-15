import { z } from 'zod';

/**
 * Class booking rules, spots and the calendar feed (S07). The rules are the
 * gym owner's (`tenants.policy.classRules`); every default is off or null.
 */

export const NoShowRule = z.object({
  strikes: z.number().int().min(1).max(20),
  withinDays: z.number().int().min(1).max(365),
  blockDays: z.number().int().min(1).max(90),
});
export type NoShowRule = z.infer<typeof NoShowRule>;

export const ClassRulesBody = z
  .object({
    planBookingWindow: z.boolean(),
    waitlistByPlanTier: z.boolean(),
    invoiceLateCancelFees: z.boolean(),
    noShow: NoShowRule.nullable(),
  })
  .strict();
export type ClassRulesBody = z.infer<typeof ClassRulesBody>;

export const ClassRulesView = ClassRulesBody.extend({
  source: z.enum(['tenant', 'default']),
  canEdit: z.boolean(),
});
export type ClassRulesView = z.infer<typeof ClassRulesView>;

export const SpotLayoutInput = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('grid'),
      rows: z.number().int().min(1).max(26),
      cols: z.number().int().min(1).max(30),
      missing: z.array(z.string().max(12)).max(200).default([]),
    })
    .strict(),
  z.object({ kind: z.literal('named'), names: z.array(z.string().max(40)).min(1).max(200) }).strict(),
]);
export type SpotLayoutInput = z.infer<typeof SpotLayoutInput>;

export const Spot = z.object({ id: z.string(), label: z.string(), row: z.number().int(), col: z.number().int() });
export const SpotLayout = z.object({ rows: z.number().int(), cols: z.number().int(), spots: z.array(Spot) });
export type SpotLayout = z.infer<typeof SpotLayout>;

/** A room's layout (null: none), or a session's: its own copy, from the room or set for it alone. */
export const RoomSpotLayoutBody = z.object({ layout: SpotLayoutInput.nullable() }).strict();
export const SessionSpotLayoutBody = z
  .object({ source: z.enum(['room', 'custom', 'none']), layout: SpotLayoutInput.optional() })
  .strict();
export type SessionSpotLayoutBody = z.infer<typeof SessionSpotLayoutBody>;

export const ClassFeeRow = z.object({
  id: z.string(),
  kind: z.enum(['late_cancel']),
  state: z.enum(['invoiced', 'waived']),
  amountMinor: z.number().int(),
  memberId: z.string(),
  memberName: z.string(),
  branchId: z.string(),
  sessionId: z.string(),
  className: z.string(),
  startsAt: z.string(),
  invoiceId: z.string().nullable(),
  invoiceNumber: z.string().nullable(),
  createdAt: z.string(),
  waivedAt: z.string().nullable(),
  waivedReason: z.string().nullable(),
});
export type ClassFeeRow = z.infer<typeof ClassFeeRow>;

export const BookingBlockRow = z.object({
  id: z.string(),
  memberId: z.string(),
  memberName: z.string(),
  branchId: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  strikes: z.number().int(),
  active: z.boolean(),
  clearedAt: z.string().nullable(),
  clearedReason: z.string().nullable(),
});
export type BookingBlockRow = z.infer<typeof BookingBlockRow>;

export const ReasonBody = z.object({ reason: z.string().trim().min(4).max(280) }).strict();

/** The member's calendar feed. `path` (relative to the API origin) is present only in the answer that made the link: it is stored hashed. */
export const CalendarFeedView = z.object({
  active: z.boolean(),
  createdAt: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
  path: z.string().optional(),
});
export type CalendarFeedView = z.infer<typeof CalendarFeedView>;
