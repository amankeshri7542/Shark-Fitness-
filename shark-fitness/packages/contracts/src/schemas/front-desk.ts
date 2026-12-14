import { z } from 'zod';
import { Id, IsoDate, IsoDateTime } from './identity.js';

/* ============================================================================
   Front desk (S05, PRD-v3 §6): door and biometric devices behind an adapter,
   guest passes, and staff clock-in/out.

   Every business rule here is the gym owner's (PRD-v3 §13): how many guests a
   plan brings (`access.guestPassesPerMonth` on the plan, 0 unless the owner
   sets it), whether a guest's waiver or ID must be recorded, when a member of
   staff counts as late, and which real device vendor to support (open
   decision 6). Defaults allow nothing and require nothing.
   ========================================================================= */

/* — Devices ————————————————————————————————————————————————————————————— */

/** Only mock vendors exist. A real vendor is the owner's decision (ADR 0008). */
export const DeviceVendor = z.enum(['mock_essl', 'mock_zkteco']);
export type DeviceVendor = z.infer<typeof DeviceVendor>;

export const DeviceState = z.enum(['active', 'disabled']);
export type DeviceState = z.infer<typeof DeviceState>;

export const DeviceSyncSummary = z.object({
  at: IsoDateTime,
  pushed: z.number().int(),
  removed: z.number().int(),
  unchanged: z.number().int(),
  failed: z.number().int(),
  /** Set when the adapter could not be reached; nothing was changed on the device. */
  error: z.string().nullable(),
});
export type DeviceSyncSummary = z.infer<typeof DeviceSyncSummary>;

export const DeviceView = z.object({
  id: Id,
  branchId: Id,
  branchName: z.string(),
  vendor: DeviceVendor,
  name: z.string(),
  state: DeviceState,
  /** The last four characters of the intake key; the key itself is never shown again. */
  keyHint: z.string(),
  keyRotatedAt: IsoDateTime,
  lastSeenAt: IsoDateTime.nullable(),
  lastSync: DeviceSyncSummary.nullable(),
  enrolled: z.number().int(),
  createdAt: IsoDateTime,
});
export type DeviceView = z.infer<typeof DeviceView>;

export const CreateDeviceBody = z
  .object({
    branchId: Id,
    vendor: DeviceVendor,
    name: z.string().trim().min(2).max(80),
  })
  .strict();
export type CreateDeviceBody = z.infer<typeof CreateDeviceBody>;

export const UpdateDeviceBody = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    state: DeviceState.optional(),
  })
  .strict();
export type UpdateDeviceBody = z.infer<typeof UpdateDeviceBody>;

/** Answer to creating a device or rotating its key: the key, shown this once. */
export const DeviceKeyIssued = z.object({
  device: DeviceView,
  key: z.string(),
});
export type DeviceKeyIssued = z.infer<typeof DeviceKeyIssued>;

export const EnrollmentState = z.enum(['pending_push', 'enrolled', 'pending_removal', 'removed']);
export type EnrollmentState = z.infer<typeof EnrollmentState>;

export const EnrollmentView = z.object({
  id: Id,
  memberId: Id,
  memberNo: z.string(),
  memberName: z.string(),
  deviceUserId: z.string(),
  state: EnrollmentState,
  lastPushedAt: IsoDateTime.nullable(),
});
export type EnrollmentView = z.infer<typeof EnrollmentView>;

export const EnrollBody = z
  .object({
    memberId: Id,
    /** The member's user number on the device. Omitted: the next free number. */
    deviceUserId: z.string().trim().regex(/^[A-Za-z0-9_-]{1,24}$/).optional(),
  })
  .strict();
export type EnrollBody = z.infer<typeof EnrollBody>;

export const PunchOutcome = z.enum(['admitted', 'already_inside', 'denied', 'unknown_user']);
export type PunchOutcome = z.infer<typeof PunchOutcome>;

export const PunchView = z.object({
  id: Id,
  deviceUserId: z.string(),
  memberId: Id.nullable(),
  memberName: z.string().nullable(),
  punchedAt: IsoDateTime,
  receivedAt: IsoDateTime,
  outcome: PunchOutcome,
  decision: z.string().nullable(),
  checkInId: Id.nullable(),
});
export type PunchView = z.infer<typeof PunchView>;

export const DeviceDetail = z.object({
  device: DeviceView,
  enrollments: z.array(EnrollmentView),
  punches: z.array(PunchView),
});
export type DeviceDetail = z.infer<typeof DeviceDetail>;

/** What a device (or its bridge) sends: punches read off the device log. */
export const DevicePunchBody = z
  .object({
    punches: z
      .array(
        z
          .object({
            deviceUserId: z.string().trim().regex(/^[A-Za-z0-9_-]{1,24}$/),
            punchedAt: IsoDateTime,
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
export type DevicePunchBody = z.infer<typeof DevicePunchBody>;

export const DevicePunchResult = z.object({
  results: z.array(
    z.object({
      deviceUserId: z.string(),
      punchedAt: IsoDateTime,
      outcome: PunchOutcome,
      decision: z.string().nullable(),
      /** True when this punch had been received before: nothing new was written. */
      duplicate: z.boolean(),
    }),
  ),
});
export type DevicePunchResult = z.infer<typeof DevicePunchResult>;

/* — Guest passes ———————————————————————————————————————————————————————— */

/** `tenants.policy.guests`. Both off until the owner says otherwise. */
export const GuestPolicy = z
  .object({
    /** Reception must record that the guest's waiver was signed (on paper, at the desk). */
    waiverRequired: z.boolean(),
    /** Reception must record that they saw the guest's ID. The number is never stored. */
    idCheckRequired: z.boolean(),
  })
  .strict();
export type GuestPolicy = z.infer<typeof GuestPolicy>;

export const AdmitGuestBody = z
  .object({
    hostMemberId: Id,
    branchId: Id,
    guestName: z.string().trim().min(2).max(120),
    guestPhone: z.string().trim().regex(/^\+?[0-9 ()-]{8,20}$/, 'Enter a phone number with at least 8 digits.').nullable().optional(),
    waiverRecorded: z.boolean().optional(),
    idChecked: z.boolean().optional(),
  })
  .strict();
export type AdmitGuestBody = z.infer<typeof AdmitGuestBody>;

export const GuestAllowance = z.object({
  /** YYYY-MM on the visited branch's calendar. */
  month: z.string(),
  used: z.number().int(),
  allowed: z.number().int(),
});
export type GuestAllowance = z.infer<typeof GuestAllowance>;

export const GuestVisitView = z.object({
  id: Id,
  branchId: Id,
  hostMemberId: Id,
  hostName: z.string(),
  hostMemberNo: z.string(),
  guestName: z.string(),
  /** Last four digits only. */
  guestPhoneLast4: z.string().nullable(),
  visitOn: IsoDate,
  checkInId: Id,
  waiverRecorded: z.boolean(),
  idChecked: z.boolean(),
  staffName: z.string(),
  createdAt: IsoDateTime,
});
export type GuestVisitView = z.infer<typeof GuestVisitView>;

export const AdmitGuestResult = z.object({
  visit: GuestVisitView,
  allowance: GuestAllowance,
  /** True when this answer replays an earlier request with the same key. */
  replayed: z.boolean().optional(),
});
export type AdmitGuestResult = z.infer<typeof AdmitGuestResult>;

/** Refusal codes in `error.details.code` (412) when a guest is not admitted. */
export const GuestRefusal = z.enum([
  'GUEST_NOT_IN_PLAN',
  'GUEST_ALLOWANCE_USED',
  'GUEST_HOST_NOT_ELIGIBLE',
  'GUEST_BRANCH_FULL',
  'GUEST_BRANCH_CLOSED',
  'GUEST_WAIVER_REQUIRED',
  'GUEST_ID_CHECK_REQUIRED',
]);
export type GuestRefusal = z.infer<typeof GuestRefusal>;

/* — Staff clock ————————————————————————————————————————————————————————— */

/** `tenants.policy.staffClock`. Stored for the owner; nothing is paid from it. */
export const StaffClockPolicy = z
  .object({
    /** Minutes after a rostered shift starts before a clock-in is marked late. Null: lateness is not marked. */
    lateAfterMinutes: z.number().int().min(0).max(240).nullable(),
    /** Clock-in only near the branch. Stored off; it cannot be turned on until branches have a location. */
    geofence: z.object({ enabled: z.boolean(), radiusMeters: z.number().int().min(0).max(5000) }).strict(),
  })
  .strict();
export type StaffClockPolicy = z.infer<typeof StaffClockPolicy>;

export const FrontDeskSettings = z
  .object({
    guests: GuestPolicy,
    staffClock: StaffClockPolicy,
  })
  .strict();
export type FrontDeskSettings = z.infer<typeof FrontDeskSettings>;

export const FrontDeskSettingsView = FrontDeskSettings.extend({
  source: z.object({ guests: z.enum(['default', 'tenant']), staffClock: z.enum(['default', 'tenant']) }),
});
export type FrontDeskSettingsView = z.infer<typeof FrontDeskSettingsView>;

export const ClockSource = z.enum(['self', 'manager']);
export type ClockSource = z.infer<typeof ClockSource>;

export const ClockEntryView = z.object({
  id: Id,
  staffId: Id,
  staffName: z.string(),
  branchId: Id,
  branchName: z.string(),
  clockInAt: IsoDateTime,
  clockOutAt: IsoDateTime.nullable(),
  source: ClockSource,
  shiftId: Id.nullable(),
  note: z.string().nullable(),
  minutes: z.number().int(),
  corrected: z.boolean(),
  /** Null when the gym marks no lateness or there is no rostered shift. */
  late: z.boolean().nullable(),
});
export type ClockEntryView = z.infer<typeof ClockEntryView>;

export const ShiftSummary = z.object({
  id: Id,
  branchId: Id,
  startsAt: IsoDateTime,
  endsAt: IsoDateTime,
  role: z.string(),
  state: z.string(),
});
export type ShiftSummary = z.infer<typeof ShiftSummary>;

export const MyClockView = z.object({
  /** False for an account with no staff record (a platform operator acting as support). */
  isStaff: z.boolean(),
  open: ClockEntryView.nullable(),
  today: z.array(ClockEntryView),
  shift: ShiftSummary.nullable(),
  branchIds: z.array(Id),
});
export type MyClockView = z.infer<typeof MyClockView>;

export const ClockInBody = z.object({ branchId: Id }).strict();
export type ClockInBody = z.infer<typeof ClockInBody>;

export const ClockBoardStatus = z.enum(['clocked_in', 'clocked_in_no_shift', 'not_clocked_in', 'shift_over_still_in']);
export type ClockBoardStatus = z.infer<typeof ClockBoardStatus>;

export const ClockBoardRow = z.object({
  staffId: Id,
  staffName: z.string(),
  role: z.string(),
  shift: ShiftSummary.nullable(),
  entry: ClockEntryView.nullable(),
  status: ClockBoardStatus,
});
export type ClockBoardRow = z.infer<typeof ClockBoardRow>;

export const ClockBoard = z.object({
  at: IsoDateTime,
  rows: z.array(ClockBoardRow),
  recent: z.array(ClockEntryView),
});
export type ClockBoard = z.infer<typeof ClockBoard>;

export const CorrectClockBody = z
  .object({
    clockInAt: IsoDateTime.optional(),
    /** Closes an open entry, or moves the close of a closed one. Omit to leave it as it is. */
    clockOutAt: IsoDateTime.optional(),
    reason: z.string().trim().min(4).max(300),
  })
  .strict();
export type CorrectClockBody = z.infer<typeof CorrectClockBody>;
