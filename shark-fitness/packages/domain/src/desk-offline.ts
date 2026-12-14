import { localDayOf } from './access-network.js';

/* ============================================================================
   Front desk offline queue and kiosk (S05, PRD-v3 §6).

   A desk that loses its connection keeps recording who turned up; each
   attempt is judged by the server when the connection returns. Two choices
   here are the gym owner's (PRD-v3 §13), so each is stored in the gym's
   policy and defaults to the safest behaviour:

   - `admitOnCachedPass`: whether the desk may tell a member "come in" while
     offline, on the strength of the pass state it saved earlier. Off by
     default: an offline attempt is recorded as "not yet checked" and the
     desk claims nothing until the server has judged it.
   - `maxCaptureAgeHours`: how old an offline attempt may be when it reaches
     the server. Null by default, meaning "the branch's current local day
     only": yesterday's attempts are refused at sync, never silently judged.

   The kiosk's two switches (`selfSearch`, `showRefusalReason`) are off by
   default: a self-service tablet scans passes only and says "please see the
   front desk" rather than telling a queue why someone was refused.

   Everything here is pure; the clock and the zone are passed in.
   ========================================================================= */

export interface DeskOfflineSettings {
  /** Tell the member "come in" while offline, on the saved pass state. */
  admitOnCachedPass: boolean;
  /** Oldest offline attempt accepted at sync, in hours; null = the branch's current day only. */
  maxCaptureAgeHours: number | null;
}

export interface KioskSettings {
  /** Members may find themselves by name on the kiosk (off: scan only). */
  selfSearch: boolean;
  /** Show a refused member the reason (off: "Please see the front desk"). */
  showRefusalReason: boolean;
}

export const DESK_OFFLINE_DEFAULTS: Readonly<DeskOfflineSettings> = { admitOnCachedPass: false, maxCaptureAgeHours: null };
export const KIOSK_DEFAULTS: Readonly<KioskSettings> = { selfSearch: false, showRefusalReason: false };

/** The widest capture window an owner may choose: three days. */
export const MAX_CAPTURE_AGE_HOURS_LIMIT = 72;

/**
 * How far ahead of the server's clock a device's capture time may be and still
 * count as "now". Device clocks drift; a minute or two is normal, more is a
 * clock that is wrong, and the attempt is refused rather than dated in the future.
 */
export const CAPTURE_CLOCK_SKEW_MS = 2 * 60_000;

/** Where the gym keeps these choices in `tenants.policy`. */
export const DESK_OFFLINE_POLICY_KEY = 'deskOffline';
export const KIOSK_POLICY_KEY = 'kiosk';

function objectAt(policy: Record<string, unknown> | null | undefined, key: string): Record<string, unknown> | null {
  const raw = policy?.[key];
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

/** The saved offline settings, or the safe defaults for anything missing or malformed. */
export function deskOfflineSettingsOf(policy: Record<string, unknown> | null | undefined): DeskOfflineSettings {
  const raw = objectAt(policy, DESK_OFFLINE_POLICY_KEY);
  if (!raw) return { ...DESK_OFFLINE_DEFAULTS };
  const hours = raw.maxCaptureAgeHours;
  const validHours =
    typeof hours === 'number' && Number.isInteger(hours) && hours >= 1 && hours <= MAX_CAPTURE_AGE_HOURS_LIMIT ? hours : null;
  return { admitOnCachedPass: raw.admitOnCachedPass === true, maxCaptureAgeHours: validHours };
}

/** The saved kiosk settings, or the safe defaults for anything missing or malformed. */
export function kioskSettingsOf(policy: Record<string, unknown> | null | undefined): KioskSettings {
  const raw = objectAt(policy, KIOSK_POLICY_KEY);
  if (!raw) return { ...KIOSK_DEFAULTS };
  return { selfSearch: raw.selfSearch === true, showRefusalReason: raw.showRefusalReason === true };
}

export type CaptureCheck = { ok: true } | { ok: false; reason: 'capture_in_future' | 'capture_too_old' };

/**
 * Whether an offline attempt may still be judged: not after "now" (beyond the
 * clock-skew allowance) and not older than the gym allows. With no hour limit
 * set, the attempt must fall on the branch's current local day.
 */
export function checkCaptureTime(input: {
  capturedAtMs: number;
  nowMs: number;
  timeZone: string;
  maxCaptureAgeHours: number | null;
}): CaptureCheck {
  const { capturedAtMs, nowMs, timeZone, maxCaptureAgeHours } = input;
  if (!Number.isFinite(capturedAtMs)) return { ok: false, reason: 'capture_too_old' };
  if (capturedAtMs > nowMs + CAPTURE_CLOCK_SKEW_MS) return { ok: false, reason: 'capture_in_future' };
  if (maxCaptureAgeHours === null) {
    // A capture inside the skew allowance may be a moment past midnight on a
    // slow device clock; it still belongs to "today" as the server sees it.
    const at = Math.min(capturedAtMs, nowMs);
    return localDayOf(at, timeZone) === localDayOf(nowMs, timeZone) ? { ok: true } : { ok: false, reason: 'capture_too_old' };
  }
  return nowMs - capturedAtMs > maxCaptureAgeHours * 3_600_000 ? { ok: false, reason: 'capture_too_old' } : { ok: true };
}

/** The pass states a saved roster can carry (mirrors the member pass, services/member-pass.ts). */
export type CachedPassState = 'active' | 'grace' | 'frozen' | 'expired' | 'suspended' | 'cancelled' | 'pending' | 'none';

/**
 * What the desk may say about an attempt it could not send. `unchecked` is
 * the default: the attempt is queued and nobody is told they are in. With
 * the owner's `admitOnCachedPass` on, a member whose saved pass state was
 * active (or in grace, which the member app also shows a code for) is let in
 * provisionally; anyone else is still only "not yet checked", never refused
 * offline, because a refusal from stale data is worse than a short wait.
 */
export function offlineDeskVerdict(input: {
  settings: Pick<DeskOfflineSettings, 'admitOnCachedPass'>;
  cachedPassState: CachedPassState | null;
}): 'admitted_offline' | 'unchecked' {
  if (!input.settings.admitOnCachedPass) return 'unchecked';
  return input.cachedPassState === 'active' || input.cachedPassState === 'grace' ? 'admitted_offline' : 'unchecked';
}

/**
 * What a sync judges as of the moment of capture, and what it can only judge
 * as of the sync. Shown to staff with every offline result and kept in the
 * audit, so nobody reads a sync decision as more than it is.
 */
export const OFFLINE_JUDGED_AT_CAPTURE = [
  'pass_signature',
  'pass_rotation_window',
  'opening_hours',
  'plan_hours',
  'occupancy',
  'anti_passback',
  'visits_elsewhere',
] as const;
export const OFFLINE_JUDGED_AT_SYNC = ['membership_state', 'outstanding_balance', 'branch_state', 'code_reuse'] as const;
