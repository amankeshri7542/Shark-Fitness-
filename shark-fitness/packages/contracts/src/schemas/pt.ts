import { z } from 'zod';
import { Id, IsoDate, IsoDateTime } from './identity.js';

/* ============================================================================
   Personal training and the trainer app (S07, PRD-v3 §8).

   Trainer availability (weekly windows and dated exceptions), PT bookings made
   ahead against it, the session log, coach diet plans, private notes and
   trainer-entered measurements. Business numbers (the late-cancel window, the
   minimum notice) are the owner's, in `tenants.policy.pt`, and default to
   null: a cancellation always gives the credit back.
   ========================================================================= */

const Minute = z.number().int().min(0).max(24 * 60);

export const PtAvailabilityWindowBody = z
  .object({
    /** Staff only; a trainer may name only themselves. Defaults to the caller. */
    trainerId: Id.optional(),
    branchId: Id,
    /** 0 = Monday … 6 = Sunday. */
    weekday: z.number().int().min(0).max(6),
    startMinute: Minute,
    endMinute: Minute,
    slotMinutes: z.number().int().min(15).max(240),
  })
  .strict();
export type PtAvailabilityWindowBody = z.infer<typeof PtAvailabilityWindowBody>;

export const PtAvailabilityExceptionBody = z
  .object({
    trainerId: Id.optional(),
    branchId: Id,
    onDate: IsoDate,
    kind: z.enum(['off', 'extra']),
    startMinute: Minute.nullable().default(null),
    endMinute: Minute.nullable().default(null),
    slotMinutes: z.number().int().min(15).max(240).nullable().default(null),
    reason: z.string().trim().max(200).nullable().default(null),
  })
  .strict();
export type PtAvailabilityExceptionBody = z.infer<typeof PtAvailabilityExceptionBody>;

export const PtStaffBookingBody = z
  .object({
    memberId: Id,
    trainerId: Id,
    branchId: Id,
    startsAt: IsoDateTime,
    note: z.string().trim().max(500).nullable().default(null),
  })
  .strict();
export type PtStaffBookingBody = z.infer<typeof PtStaffBookingBody>;

export const PtMemberBookingBody = PtStaffBookingBody.omit({ memberId: true }).strict();
export type PtMemberBookingBody = z.infer<typeof PtMemberBookingBody>;

export const PtCancelBody = z.object({ reason: z.string().trim().max(300).nullable().default(null) }).strict();
export type PtCancelBody = z.infer<typeof PtCancelBody>;

export const PtCompleteBody = z
  .object({
    outcome: z.enum(['attended', 'no_show']),
    notes: z.string().trim().max(2000).nullable().default(null),
  })
  .strict();
export type PtCompleteBody = z.infer<typeof PtCompleteBody>;

export const PtPolicyBody = z
  .object({
    lateCancelWindowHours: z.number().int().min(0).max(168).nullable(),
    minNoticeHours: z.number().int().min(0).max(168).nullable(),
  })
  .strict();
export type PtPolicyBody = z.infer<typeof PtPolicyBody>;

export interface PtPolicyView {
  lateCancelWindowHours: number | null;
  minNoticeHours: number | null;
  maxHours: number;
}

export type PtBookingState = 'booked' | 'attended' | 'no_show' | 'cancelled' | 'late_cancelled';
export type PtCreditState = 'reserved' | 'spent' | 'refunded' | 'forfeited';

export interface PtBookingView {
  id: string;
  source: 'booking' | 'log';
  memberId: string;
  memberName: string;
  memberNo: string;
  trainerId: string;
  trainerName: string;
  branchId: string;
  startsAt: string;
  endsAt: string;
  state: PtBookingState | string;
  creditState: PtCreditState | null;
  creditsUsed: number;
  bookedBy: 'member' | 'staff' | null;
  bookingNote: string | null;
  /** The session log, written on completion. */
  notes: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  completedAt: string | null;
}

export interface PtAvailabilityWindowView {
  id: string;
  trainerId: string;
  branchId: string;
  weekday: number;
  startMinute: number;
  endMinute: number;
  slotMinutes: number;
}

export interface PtAvailabilityExceptionView {
  id: string;
  trainerId: string;
  branchId: string;
  onDate: string;
  kind: 'off' | 'extra';
  startMinute: number | null;
  endMinute: number | null;
  slotMinutes: number | null;
  reason: string | null;
}

export interface PtAvailabilityView {
  trainerId: string;
  trainerName: string;
  branchId: string;
  timeZone: string;
  windows: PtAvailabilityWindowView[];
  exceptions: PtAvailabilityExceptionView[];
  canEdit: boolean;
}

/** Free slots one trainer offers at one branch, day by day (branch-local). */
export interface PtOpenSlots {
  trainerId: string;
  trainerName: string;
  branchId: string;
  timeZone: string;
  days: Array<{ date: string; slots: Array<{ startsAt: string; endsAt: string }> }>;
}

/* — Diet plans, private notes, trainer measurements ———————————————— */

export const DietPlanBody = z
  .object({
    kcal: z.number().int().min(800).max(6000).nullable().default(null),
    proteinG: z.number().int().min(0).max(500).nullable().default(null),
    carbsG: z.number().int().min(0).max(1000).nullable().default(null),
    fatG: z.number().int().min(0).max(400).nullable().default(null),
    waterMl: z.number().int().min(0).max(10_000).nullable().default(null),
    meals: z
      .array(z.object({ name: z.string().trim().min(1).max(60), note: z.string().trim().max(500) }).strict())
      .max(10)
      .default([]),
    notes: z.string().trim().max(2000).default(''),
  })
  .strict();
export type DietPlanBody = z.infer<typeof DietPlanBody>;

export interface DietPlanView {
  id: string;
  memberId: string;
  trainerId: string;
  trainerName: string;
  version: number;
  kcal: number | null;
  proteinG: number | null;
  carbsG: number | null;
  fatG: number | null;
  waterMl: number | null;
  meals: Array<{ name: string; note: string }>;
  notes: string;
  state: 'active' | 'superseded' | 'withdrawn' | string;
  createdAt: string;
}

export const TrainerNoteBody = z.object({ body: z.string().trim().min(1).max(4000) }).strict();
export type TrainerNoteBody = z.infer<typeof TrainerNoteBody>;

export interface TrainerNoteView {
  id: string;
  memberId: string;
  authorStaffId: string;
  authorName: string;
  body: string;
  createdAt: string;
}

const optionalReading = (min: number, max: number) => z.number().min(min).max(max).nullable().default(null);

export const TrainerMeasurementBody = z
  .object({
    takenOn: IsoDate,
    weightKg: optionalReading(20, 400),
    bodyFatPct: optionalReading(1, 70),
    chestCm: optionalReading(30, 250),
    waistCm: optionalReading(30, 250),
    hipsCm: optionalReading(30, 250),
    armCm: optionalReading(10, 100),
    thighCm: optionalReading(20, 150),
  })
  .strict();
export type TrainerMeasurementBody = z.infer<typeof TrainerMeasurementBody>;

export interface MeasurementView {
  id: string;
  takenOn: string;
  weightKg: number | null;
  bodyFatPct: number | null;
  chestCm: number | null;
  waistCm: number | null;
  hipsCm: number | null;
  armCm: number | null;
  thighCm: number | null;
  source: string;
  /** Who entered it: the member themselves, or a named trainer. */
  enteredBy: 'member' | 'trainer';
  recordedByName: string | null;
}

/* — The trainer's console ———————————————————————————————————————— */

export interface TrainerTodayView {
  date: string;
  timeZone: string;
  branchId: string | null;
  classes: Array<{
    id: string;
    name: string;
    branchId: string;
    startsAt: string;
    endsAt: string;
    booked: number;
    capacity: number;
    state: string;
    substitute: boolean;
  }>;
  /** Null when the gym does not hold the PT licence. */
  ptSessions: PtBookingView[] | null;
  classesLicensed: boolean;
  ptLicensed: boolean;
}

export interface TrainerClientRow {
  memberId: string;
  memberNo: string;
  name: string;
  homeBranchId: string;
  /** Why this member is on the list: assigned to you, or PT with you. */
  via: Array<'assigned' | 'pt'>;
  activeProgram: string | null;
  nextPtAt: string | null;
}

export interface TrainerClientsView {
  items: TrainerClientRow[];
  ptLicensed: boolean;
}

export interface TrainerClientDetail {
  member: { id: string; memberNo: string; name: string; homeBranchId: string; trainerId: string | null };
  via: Array<'assigned' | 'pt'>;
  /** False for a PT-only client: assigning a program needs you to be their assigned trainer. */
  canAssignProgram: boolean;
  canReadNotes: boolean;
  assignments: Array<{ id: string; programName: string; programVersion: number; state: string; startsOn: string }>;
  dietPlan: DietPlanView | null;
  /** S11: null when the caller may not read this member's health data (only the owner and their trainer may). */
  measurements: MeasurementView[] | null;
  ptSessions: PtBookingView[] | null;
  ptLicensed: boolean;
}

export interface MyCommissionView {
  periodStart: string;
  periodEnd: string;
  currency: 'INR';
  staffId: string;
  pendingMinor: number;
  approvedMinor: number;
  paidMinor: number;
  totalMinor: number;
  lines: Array<{
    id: string;
    kind: string;
    basisMinor: number;
    ratePct: number;
    amountMinor: number;
    state: string;
    refType: string | null;
    createdAt: string;
  }>;
  note: string;
}
