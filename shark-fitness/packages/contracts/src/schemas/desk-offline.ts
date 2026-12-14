import { z } from 'zod';
import { Id, IsoDateTime } from './identity.js';

/* ============================================================================
   Offline desk queue and self-scan kiosk (S05, PRD-v3 §6).

   The two settings blocks are the gym owner's choices (PRD-v3 §13), stored in
   `tenants.policy` (`deskOffline`, `kiosk`); the defaults live in
   @shark/domain (desk-offline.ts) and are the safest behaviour: an offline
   attempt is "not yet checked", only today's attempts are accepted at sync,
   and the kiosk scans passes only and does not say why someone was refused.
   ========================================================================= */

export const DeskOfflineSettings = z
  .object({
    admitOnCachedPass: z.boolean(),
    /** Null: the branch's current local day only. */
    maxCaptureAgeHours: z.number().int().min(1).max(72).nullable(),
  })
  .strict();
export type DeskOfflineSettings = z.infer<typeof DeskOfflineSettings>;

export const KioskSettings = z
  .object({
    selfSearch: z.boolean(),
    showRefusalReason: z.boolean(),
  })
  .strict();
export type KioskSettings = z.infer<typeof KioskSettings>;

export const DeskModeSettings = z.object({ offline: DeskOfflineSettings, kiosk: KioskSettings }).strict();
export type DeskModeSettings = z.infer<typeof DeskModeSettings>;

export const DeskModeSettingsView = DeskModeSettings.extend({
  source: z.object({ offline: z.enum(['tenant', 'default']), kiosk: z.enum(['tenant', 'default']) }),
});
export type DeskModeSettingsView = z.infer<typeof DeskModeSettingsView>;

/* — Offline captures ———————————————————————————————————————————————————— */

const CaptureCommon = {
  branchId: Id,
  /** When the desk recorded the attempt, by the device's clock. */
  capturedAt: IsoDateTime,
  /** True when the desk told the member to come in while offline (the owner's setting). */
  admittedOffline: z.boolean(),
};

export const OfflineCapture = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('scan'), token: z.string().trim().min(20).max(4096), ...CaptureCommon }).strict(),
  z.object({ kind: z.literal('check_in'), memberId: Id, ...CaptureCommon }).strict(),
]);
export type OfflineCapture = z.infer<typeof OfflineCapture>;

export const OfflineSyncStatus = z.enum(['admitted', 'already_checked_in', 'refused']);
export type OfflineSyncStatus = z.infer<typeof OfflineSyncStatus>;

/** Why a capture could not be judged at all (it is still recorded in the audit). */
export const OfflineCaptureProblem = z.enum(['capture_in_future', 'capture_too_old', 'already_inside_elsewhere']);
export type OfflineCaptureProblem = z.infer<typeof OfflineCaptureProblem>;

export const OfflineSyncResult = z.object({
  status: OfflineSyncStatus,
  /** The access decision code when the attempt was judged; null when it could not be. */
  decision: z.string().nullable(),
  problem: OfflineCaptureProblem.nullable(),
  checkInId: z.string().nullable(),
  memberId: z.string().nullable(),
  memberName: z.string().nullable(),
  memberNo: z.string().nullable(),
  capturedAt: IsoDateTime,
  syncedAt: IsoDateTime,
  admittedOffline: z.boolean(),
  /** What was judged as of the capture, and what only as of the sync. */
  judgedAtCapture: z.array(z.string()),
  judgedAtSync: z.array(z.string()),
});
export type OfflineSyncResult = z.infer<typeof OfflineSyncResult>;

/* — The desk's saved roster (offline search and the cached-pass check) ———— */

export const DeskRosterEntry = z.object({
  memberId: Id,
  memberNo: z.string(),
  name: z.string(),
  initials: z.string(),
  homeBranchId: Id,
  /** The member pass state when the roster was saved (services/member-pass.ts). */
  passState: z.enum(['active', 'grace', 'frozen', 'expired', 'suspended', 'cancelled', 'pending', 'none']),
});
export type DeskRosterEntry = z.infer<typeof DeskRosterEntry>;

export const DeskRoster = z.object({
  branchId: Id,
  savedAt: IsoDateTime,
  /** True when the gym has more members in scope than one roster carries. */
  truncated: z.boolean(),
  items: z.array(DeskRosterEntry),
});
export type DeskRoster = z.infer<typeof DeskRoster>;

/* — Kiosk —————————————————————————————————————————————————————————————— */

export const KioskUnlockBody = z.object({ branchId: Id }).strict();
export type KioskUnlockBody = z.infer<typeof KioskUnlockBody>;

export const KioskSessionView = z.object({
  branch: z.object({ id: Id, name: z.string(), timezone: z.string() }),
  unlockedBy: z.string(),
  expiresAt: IsoDateTime,
  settings: KioskSettings,
  offline: DeskOfflineSettings,
});
export type KioskSessionView = z.infer<typeof KioskSessionView>;

export const KioskUnlockResult = KioskSessionView.extend({
  /** The device's kiosk credential. Shown once; it is not a staff session. */
  kioskToken: z.string(),
});
export type KioskUnlockResult = z.infer<typeof KioskUnlockResult>;

export const KioskScanBody = z.object({ token: z.string().trim().min(20).max(4096) }).strict();
export type KioskScanBody = z.infer<typeof KioskScanBody>;

export const KioskCheckInBody = z.object({ memberId: Id }).strict();
export type KioskCheckInBody = z.infer<typeof KioskCheckInBody>;

/** A kiosk capture made while offline: the branch is the kiosk's own. */
export const KioskOfflineCapture = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('scan'), token: z.string().trim().min(20).max(4096), capturedAt: IsoDateTime, admittedOffline: z.boolean() }).strict(),
  z.object({ kind: z.literal('check_in'), memberId: Id, capturedAt: IsoDateTime, admittedOffline: z.boolean() }).strict(),
]);
export type KioskOfflineCapture = z.infer<typeof KioskOfflineCapture>;

/** What a self-scan tablet shows. Only a first name; the reason only when the owner allows it. */
export const KioskResult = z.object({
  outcome: z.enum(['admitted', 'already_checked_in', 'refused']),
  firstName: z.string().nullable(),
  /** The access decision code, only when the gym shows refusal reasons on the kiosk. */
  reason: z.string().nullable(),
  /** The member-facing sentence for that reason, same condition. */
  message: z.string().nullable(),
});
export type KioskResult = z.infer<typeof KioskResult>;

export const KioskSearchResult = z.object({
  items: z.array(z.object({ memberId: Id, label: z.string(), insideNow: z.boolean() })),
});
export type KioskSearchResult = z.infer<typeof KioskSearchResult>;

export const KioskExitBody = z
  .object({
    email: z.string().trim().min(3).max(254),
    password: z.string().min(1).max(200),
    code: z.string().trim().regex(/^\d{6}$/).optional(),
  })
  .strict();
export type KioskExitBody = z.infer<typeof KioskExitBody>;
