/* ============================================================================
   Personal training (S07, PRD-v3 §8): trainer availability, bookable slots,
   and the gym's PT cancellation rule.

   Pure functions. Times inside a day are branch-local minutes past midnight;
   the API turns them into instants with the branch's time zone. Every business
   number (late-cancel window, minimum notice) is the owner's and defaults to
   null, which keeps the most generous behaviour: a cancelled booking always
   gives its credit back, and any future slot can be booked.
   ========================================================================= */

export const MINUTES_PER_DAY = 24 * 60;
/** Input bounds for a slot, not business numbers: a slot shorter than a
 *  quarter of an hour or longer than four is a typing mistake. */
export const PT_SLOT_MIN_MINUTES = 15;
export const PT_SLOT_MAX_MINUTES = 240;
/** How far ahead an availability read may look in one request. */
export const PT_AVAILABILITY_MAX_DAYS = 28;

export interface AvailabilityWindow {
  startMinute: number;
  endMinute: number;
  slotMinutes: number;
}

export type AvailabilityException =
  | { kind: 'off'; startMinute: number | null; endMinute: number | null }
  | { kind: 'extra'; startMinute: number; endMinute: number; slotMinutes: number };

/** Why a window is not acceptable, or null. */
export function windowProblem(window: { startMinute: number; endMinute: number; slotMinutes: number }): string | null {
  const { startMinute, endMinute, slotMinutes } = window;
  if (![startMinute, endMinute, slotMinutes].every(Number.isInteger)) return 'Times must be whole minutes.';
  if (startMinute < 0 || endMinute > MINUTES_PER_DAY) return 'A window must sit inside one day.';
  if (endMinute <= startMinute) return 'A window must end after it starts.';
  if (slotMinutes < PT_SLOT_MIN_MINUTES || slotMinutes > PT_SLOT_MAX_MINUTES) {
    return `A session must be ${PT_SLOT_MIN_MINUTES} to ${PT_SLOT_MAX_MINUTES} minutes long.`;
  }
  if (endMinute - startMinute < slotMinutes) return 'The window is shorter than one session.';
  return null;
}

/** Two windows overlap when each starts before the other ends. */
export function windowsOverlap(a: { startMinute: number; endMinute: number }, b: { startMinute: number; endMinute: number }): boolean {
  return a.startMinute < b.endMinute && b.startMinute < a.endMinute;
}

export interface Slot {
  startMinute: number;
  endMinute: number;
}

/**
 * The bookable slots of one day: each weekly window and each `extra` window
 * cut into whole sessions from its start (a remainder shorter than a session
 * is not offered), minus anything an `off` exception covers. A whole-day `off`
 * (no minutes) leaves nothing. Duplicate slots (two windows that produce the
 * same session) are listed once; the result is in time order.
 */
export function slotsForDay(windows: readonly AvailabilityWindow[], exceptions: readonly AvailabilityException[]): Slot[] {
  if (exceptions.some((e) => e.kind === 'off' && e.startMinute === null)) return [];
  const sources: AvailabilityWindow[] = [
    ...windows,
    ...exceptions.flatMap((e) => (e.kind === 'extra' ? [{ startMinute: e.startMinute, endMinute: e.endMinute, slotMinutes: e.slotMinutes }] : [])),
  ];
  const blocks = exceptions.flatMap((e) =>
    e.kind === 'off' && e.startMinute !== null && e.endMinute !== null ? [{ startMinute: e.startMinute, endMinute: e.endMinute }] : [],
  );
  const seen = new Set<string>();
  const slots: Slot[] = [];
  for (const window of sources) {
    if (windowProblem(window)) continue;
    for (let start = window.startMinute; start + window.slotMinutes <= window.endMinute; start += window.slotMinutes) {
      const slot = { startMinute: start, endMinute: start + window.slotMinutes };
      if (blocks.some((block) => windowsOverlap(block, slot))) continue;
      const key = `${slot.startMinute}-${slot.endMinute}`;
      if (seen.has(key)) continue;
      seen.add(key);
      slots.push(slot);
    }
  }
  return slots.sort((a, b) => a.startMinute - b.startMinute || a.endMinute - b.endMinute);
}

/* ---------------------------------------------------------------------------
   The gym's PT policy (`tenants.policy.pt`)
   ------------------------------------------------------------------------- */

export interface PtPolicy {
  /** Hours before the start inside which a cancellation forfeits the credit.
   *  Null (the default): a cancellation always gives the credit back. */
  lateCancelWindowHours: number | null;
  /** Hours of notice a booking needs. Null (the default): any future slot. */
  minNoticeHours: number | null;
}

export const PT_POLICY_DEFAULT: PtPolicy = { lateCancelWindowHours: null, minNoticeHours: null };
/** Input bounds (one week), not business numbers. */
export const PT_POLICY_MAX_HOURS = 168;

function hoursOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= PT_POLICY_MAX_HOURS ? value : null;
}

/** The stored policy read defensively: anything unreadable is the default. */
export function ptPolicyOf(stored: unknown): PtPolicy {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return { ...PT_POLICY_DEFAULT };
  const record = stored as Record<string, unknown>;
  return { lateCancelWindowHours: hoursOrNull(record.lateCancelWindowHours), minNoticeHours: hoursOrNull(record.minNoticeHours) };
}

export function validatePtPolicy(input: { lateCancelWindowHours: number | null; minNoticeHours: number | null }): { ok: true; policy: PtPolicy } | { ok: false; message: string } {
  for (const [label, value] of [['late-cancel window', input.lateCancelWindowHours], ['minimum notice', input.minNoticeHours]] as const) {
    if (value === null) continue;
    if (!Number.isInteger(value) || value < 0 || value > PT_POLICY_MAX_HOURS) {
      return { ok: false, message: `The ${label} must be a whole number of hours from 0 to ${PT_POLICY_MAX_HOURS}, or empty.` };
    }
  }
  return { ok: true, policy: { lateCancelWindowHours: input.lateCancelWindowHours, minNoticeHours: input.minNoticeHours } };
}

const HOUR_MS = 3_600_000;

/** What cancelling a booked session now does to its credit. */
export function ptCancelOutcome(policy: PtPolicy, startsAt: number, atMs: number): 'refund' | 'forfeit' {
  if (policy.lateCancelWindowHours === null) return 'refund';
  return startsAt - atMs < policy.lateCancelWindowHours * HOUR_MS ? 'forfeit' : 'refund';
}

/** Whether a slot starting at `startsAt` can still be booked at `atMs`. */
export function ptBookable(policy: PtPolicy, startsAt: number, atMs: number): boolean {
  if (startsAt <= atMs) return false;
  return policy.minNoticeHours === null || startsAt - atMs >= policy.minNoticeHours * HOUR_MS;
}

/** A pack bound to a trainer pays only for that trainer; an unbound one for anyone. */
export function packCoversTrainer(packTrainerId: string | null, trainerId: string): boolean {
  return packTrainerId === null || packTrainerId === trainerId;
}

/** Minutes past midnight as "HH:MM". */
export function minuteLabel(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
