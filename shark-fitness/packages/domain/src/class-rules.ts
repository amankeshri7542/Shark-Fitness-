/**
 * Class booking rules a gym owner sets (S07): how far ahead a plan may book,
 * how many classes a member may hold at once, who goes first on a waitlist,
 * whether a late cancellation fee is invoiced, and what missed classes cost.
 *
 * Every one of these is the owner's business decision (PRD-v3 §13), so every
 * default is off or null and keeps the behaviour the product shipped with:
 * no plan window, no cap, a first-come waitlist, fees stated but not
 * invoiced, no strikes. Pure functions; the API reads `tenants.policy.classRules`
 * and the plan snapshot on the membership and passes the numbers in.
 */

export const DAY_MS = 86_400_000;
export const HOUR_MS = 3_600_000;

export interface NoShowRule {
  /** Missed classes that trigger a pause in booking. */
  strikes: number;
  /** Counted over this many days back from the latest one. */
  withinDays: number;
  /** How long booking stays paused. */
  blockDays: number;
}

export interface ClassRules {
  /** Use each plan's `access.bookingWindowHours` as the furthest ahead a member may book. */
  planBookingWindow: boolean;
  /** Order a full class's waitlist by the plan's `access.classPriorityTier` (higher first), first come first served within a tier. */
  waitlistByPlanTier: boolean;
  /** Raise an invoice for a session's late cancellation fee when a booking is cancelled late. */
  invoiceLateCancelFees: boolean;
  /** Pause booking after repeated no-shows. Null: no strikes. */
  noShow: NoShowRule | null;
}

export const DEFAULT_CLASS_RULES: ClassRules = Object.freeze({
  planBookingWindow: false,
  waitlistByPlanTier: false,
  invoiceLateCancelFees: false,
  noShow: null,
}) as ClassRules;

/** Input bounds, not business numbers. */
export const NO_SHOW_BOUNDS = Object.freeze({
  strikes: { min: 1, max: 20 },
  withinDays: { min: 1, max: 365 },
  blockDays: { min: 1, max: 90 },
});

export const UPCOMING_CAP_BOUNDS = Object.freeze({ min: 1, max: 100 });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function wholeIn(value: unknown, bounds: { min: number; max: number }): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= bounds.min && value <= bounds.max ? value : null;
}

/** Reads the stored policy defensively: anything missing or malformed is the default. */
export function classRulesOf(raw: unknown): ClassRules {
  if (!isRecord(raw)) return { ...DEFAULT_CLASS_RULES };
  let noShow: NoShowRule | null = null;
  if (isRecord(raw.noShow)) {
    const strikes = wholeIn(raw.noShow.strikes, NO_SHOW_BOUNDS.strikes);
    const withinDays = wholeIn(raw.noShow.withinDays, NO_SHOW_BOUNDS.withinDays);
    const blockDays = wholeIn(raw.noShow.blockDays, NO_SHOW_BOUNDS.blockDays);
    if (strikes !== null && withinDays !== null && blockDays !== null) noShow = { strikes, withinDays, blockDays };
  }
  return {
    planBookingWindow: raw.planBookingWindow === true,
    waitlistByPlanTier: raw.waitlistByPlanTier === true,
    invoiceLateCancelFees: raw.invoiceLateCancelFees === true,
    noShow,
  };
}

export function validateClassRules(rules: ClassRules): { ok: true } | { ok: false; message: string } {
  if (rules.noShow) {
    const { strikes, withinDays, blockDays } = rules.noShow;
    if (wholeIn(strikes, NO_SHOW_BOUNDS.strikes) === null) {
      return { ok: false, message: `Missed classes must be a whole number from ${NO_SHOW_BOUNDS.strikes.min} to ${NO_SHOW_BOUNDS.strikes.max}.` };
    }
    if (wholeIn(withinDays, NO_SHOW_BOUNDS.withinDays) === null) {
      return { ok: false, message: `The counting period must be ${NO_SHOW_BOUNDS.withinDays.min} to ${NO_SHOW_BOUNDS.withinDays.max} days.` };
    }
    if (wholeIn(blockDays, NO_SHOW_BOUNDS.blockDays) === null) {
      return { ok: false, message: `The pause must be ${NO_SHOW_BOUNDS.blockDays.min} to ${NO_SHOW_BOUNDS.blockDays.max} days.` };
    }
  }
  return { ok: true };
}

/* ——— Booking window and cap ————————————————————————————————————————— */

/**
 * The earliest a member on this plan may book a class starting at `startsAtMs`.
 * Null when the rule is off or the plan states no positive window.
 */
export function planBookingOpensAt(startsAtMs: number, windowHours: number | null | undefined, ruleOn: boolean): number | null {
  if (!ruleOn || typeof windowHours !== 'number' || !Number.isFinite(windowHours) || windowHours <= 0) return null;
  return startsAtMs - windowHours * HOUR_MS;
}

/** The later of the session's own opening and the plan's, and which one it is. */
export function effectiveBookingOpensAt(
  sessionOpensAtMs: number | null,
  planOpensAtMs: number | null,
): { at: number | null; source: 'session' | 'plan' | null } {
  if (planOpensAtMs === null) return { at: sessionOpensAtMs, source: sessionOpensAtMs === null ? null : 'session' };
  if (sessionOpensAtMs === null || planOpensAtMs > sessionOpensAtMs) return { at: planOpensAtMs, source: 'plan' };
  return { at: sessionOpensAtMs, source: 'session' };
}

/** A plan's cap on classes booked ahead, or null for none. Older snapshots carry no field. */
export function upcomingCapOf(access: { maxUpcomingBookings?: number | null } | null | undefined): number | null {
  const cap = access?.maxUpcomingBookings;
  return wholeIn(cap, UPCOMING_CAP_BOUNDS);
}

/* ——— Waitlist order ————————————————————————————————————————————————— */

export interface WaitlistOrderEntry {
  position: number;
  priorityTier: number;
}

/**
 * Who is next. With tiers off (the default) it is first come, first served by
 * position, exactly as before. With tiers on, a higher plan tier goes first
 * and, within a tier, first come first served.
 */
export function compareWaitlist(byTier: boolean) {
  return (a: WaitlistOrderEntry, b: WaitlistOrderEntry): number =>
    (byTier ? b.priorityTier - a.priorityTier : 0) || a.position - b.position;
}

/** A member's place in line (1-based) among the live entries. */
export function waitlistPlace(entry: WaitlistOrderEntry, live: WaitlistOrderEntry[], byTier: boolean): number {
  const order = compareWaitlist(byTier);
  return live.filter((other) => order(other, entry) < 0).length + 1;
}

/* ——— No-show strikes ———————————————————————————————————————————————— */

/**
 * Whether a no-show just recorded starts a pause. Counts missed classes that
 * started within `withinDays` of `nowMs` and after `sinceMs` (the moment the
 * member's previous pause started, so the no-shows that caused one are not
 * counted twice). Returns when the pause ends, or null.
 */
export function noShowBlockUntil(
  rule: NoShowRule | null,
  noShowStartsAtMs: number[],
  sinceMs: number | null,
  nowMs: number,
): number | null {
  if (!rule) return null;
  const from = Math.max(nowMs - rule.withinDays * DAY_MS, sinceMs ?? Number.NEGATIVE_INFINITY);
  const counted = noShowStartsAtMs.filter((at) => at >= from && at <= nowMs).length;
  return counted >= rule.strikes ? nowMs + rule.blockDays * DAY_MS : null;
}

/* ——— Late cancellation fee ———————————————————————————————————————————— */

/**
 * The taxable amount whose total, with tax at `taxRateBp` added the way
 * invoices add it (rounded to the paisa), is exactly `totalMinor`: the fee a
 * member was told is what they are invoiced. When rounding makes an exact
 * match impossible the nearest base is returned (a paisa either way).
 */
export function taxInclusiveBase(totalMinor: number, taxRateBp: number): number {
  if (taxRateBp <= 0) return totalMinor;
  const withTax = (base: number) => base + Math.round((base * taxRateBp) / 10_000);
  const guess = Math.round((totalMinor * 10_000) / (10_000 + taxRateBp));
  for (const delta of [0, -1, 1, -2, 2]) {
    if (withTax(guess + delta) === totalMinor) return guess + delta;
  }
  return guess;
}

/* ——— Spots ——————————————————————————————————————————————————————————— */

export interface Spot {
  /** Stable id: the label as staff typed it. */
  id: string;
  label: string;
  row: number;
  col: number;
}

export interface SpotLayout {
  rows: number;
  cols: number;
  spots: Spot[];
}

export type SpotLayoutInput =
  | { kind: 'grid'; rows: number; cols: number; missing?: string[] }
  | { kind: 'named'; names: string[] };

export const SPOT_BOUNDS = Object.freeze({ rows: 26, cols: 30, spots: 200, labelLength: 12 });
const LABEL_SHAPE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u;
const NAMED_COLUMNS = 6;
const ROW_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** A grid labels its spots by row letter and seat number ("A1"); a list keeps the names staff gave. */
export function buildSpotLayout(input: SpotLayoutInput): { ok: true; layout: SpotLayout } | { ok: false; message: string } {
  if (input.kind === 'grid') {
    const { rows, cols } = input;
    if (!Number.isInteger(rows) || rows < 1 || rows > SPOT_BOUNDS.rows) return { ok: false, message: `Rows must be 1 to ${SPOT_BOUNDS.rows}.` };
    if (!Number.isInteger(cols) || cols < 1 || cols > SPOT_BOUNDS.cols) return { ok: false, message: `Spots per row must be 1 to ${SPOT_BOUNDS.cols}.` };
    const missing = new Set((input.missing ?? []).map((label) => label.trim().toUpperCase()));
    const spots: Spot[] = [];
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const label = `${ROW_LETTERS[row]}${col + 1}`;
        if (!missing.has(label)) spots.push({ id: label, label, row, col });
      }
    }
    if (spots.length === 0) return { ok: false, message: 'A layout needs at least one spot.' };
    if (spots.length > SPOT_BOUNDS.spots) return { ok: false, message: `A layout can have at most ${SPOT_BOUNDS.spots} spots.` };
    return { ok: true, layout: { rows, cols, spots } };
  }
  const names = input.names.map((name) => name.trim());
  if (names.length === 0) return { ok: false, message: 'A layout needs at least one spot.' };
  if (names.length > SPOT_BOUNDS.spots) return { ok: false, message: `A layout can have at most ${SPOT_BOUNDS.spots} spots.` };
  const seen = new Set<string>();
  for (const name of names) {
    if (name.length === 0 || name.length > SPOT_BOUNDS.labelLength || !LABEL_SHAPE.test(name)) {
      return { ok: false, message: `Spot names are 1 to ${SPOT_BOUNDS.labelLength} letters, numbers, spaces, dots, dashes or underscores.` };
    }
    const key = name.toLocaleLowerCase('en');
    if (seen.has(key)) return { ok: false, message: `"${name}" is in the list twice.` };
    seen.add(key);
  }
  const cols = Math.min(NAMED_COLUMNS, names.length);
  return {
    ok: true,
    layout: {
      rows: Math.ceil(names.length / cols),
      cols,
      spots: names.map((label, index) => ({ id: label, label, row: Math.floor(index / cols), col: index % cols })),
    },
  };
}

/** A stored layout, read defensively. Anything malformed reads as no layout. */
export function spotLayoutOf(raw: unknown): SpotLayout | null {
  if (!isRecord(raw) || !Array.isArray(raw.spots)) return null;
  const rows = wholeIn(raw.rows, { min: 1, max: SPOT_BOUNDS.rows + SPOT_BOUNDS.spots });
  const cols = wholeIn(raw.cols, { min: 1, max: SPOT_BOUNDS.cols });
  if (rows === null || cols === null) return null;
  const spots: Spot[] = [];
  for (const spot of raw.spots) {
    if (!isRecord(spot) || typeof spot.id !== 'string' || typeof spot.label !== 'string') return null;
    if (typeof spot.row !== 'number' || typeof spot.col !== 'number') return null;
    spots.push({ id: spot.id, label: spot.label, row: spot.row, col: spot.col });
  }
  return spots.length > 0 ? { rows, cols, spots } : null;
}

export function spotById(layout: SpotLayout, spotId: string): Spot | null {
  return layout.spots.find((spot) => spot.id === spotId) ?? null;
}

/** The first free spot in reading order (row by row), for a booking that named none. */
export function firstFreeSpot(layout: SpotLayout, taken: ReadonlySet<string>): Spot | null {
  const ordered = [...layout.spots].sort((a, b) => a.row - b.row || a.col - b.col);
  return ordered.find((spot) => !taken.has(spot.id)) ?? null;
}
