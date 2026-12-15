import type { NotificationChannel, NotificationPurpose } from './notifications.js';
import { insideWindow } from './notifications.js';

/* ============================================================================
   S08 member community, leaderboards and notification preferences (pure).

   Polls, the opt-in leaderboards and the member's own notification settings
   are decided here, without a database, so the API, the member app and the
   tests read one rule. Nothing in this file holds a business number from PRD
   §13: the limits below are engineering limits (how long a question may be,
   how many options fit a phone), and every mechanism a gym might want starts
   off.
   ========================================================================= */

/* ——— Polls ———————————————————————————————————————————————— */

export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 6;
export const POLL_QUESTION_MAX = 200;
export const POLL_OPTION_MAX = 80;

export type PollState = 'open' | 'closed';

/** Open until its closing instant; a withdrawn poll is closed for good. */
export function pollState(poll: { closesAt: number; withdrawnAt: number | null }, atMs: number): PollState {
  if (poll.withdrawnAt !== null) return 'closed';
  return atMs < poll.closesAt ? 'open' : 'closed';
}

/**
 * Whether a member may see the counts. Results are shown after the member has
 * voted or once the poll has closed, so an early tally does not steer anyone
 * who has not answered yet. Staff always see them.
 */
export function pollResultsVisible(args: { state: PollState; hasVoted: boolean; staff: boolean }): boolean {
  return args.staff || args.state === 'closed' || args.hasVoted;
}

/** Whole-number percentages that add up to 100 (largest remainder), or all 0 with no votes. */
export function pollPercentages(counts: readonly number[]): number[] {
  const total = counts.reduce((sum, n) => sum + n, 0);
  if (total === 0) return counts.map(() => 0);
  const raw = counts.map((n) => (n / total) * 100);
  const floors = raw.map(Math.floor);
  let left = 100 - floors.reduce((sum, n) => sum + n, 0);
  const order = raw
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    floors[index]! += 1;
    left -= 1;
  }
  return floors;
}

/** Duplicate options (case and spacing ignored) are one option said twice. */
export function normalisePollOptions(options: readonly string[]): { options: string[]; duplicate: boolean } {
  const cleaned = options.map((option) => option.trim().replace(/\s+/g, ' '));
  const seen = new Set<string>();
  let duplicate = false;
  for (const option of cleaned) {
    const key = option.toLocaleLowerCase();
    if (seen.has(key)) duplicate = true;
    seen.add(key);
  }
  return { options: cleaned, duplicate };
}

/* ——— Leaderboards ————————————————————————————————————————— */

/**
 * The gym-wide boards. Both count turning up, never how much was lifted or
 * any body metric (PF-GAME-004): a visit day is one day with at least one
 * check-in, however many times the member scanned; a workout is one finished
 * workout. Late joiners are not penalised further than the month itself.
 */
export const LEADERBOARD_METRICS = ['visits', 'workouts'] as const;
export type LeaderboardMetric = (typeof LEADERBOARD_METRICS)[number];

/** The consent a member gives to appear by name on boards (it already existed in P07). */
export const LEADERBOARD_CONSENT_PURPOSE = 'community_visibility';

export interface BoardCandidate {
  memberId: string;
  score: number;
  /** Shown by name only with the member's own yes. */
  optedIn: boolean;
  /** Under 18: never on a public board (ENT-CHILD-003). */
  minor: boolean;
}

export interface BoardRow {
  memberId: string;
  rank: number;
  score: number;
}

/**
 * Standard competition ranking ("1, 2, 2, 4") of the members who opted in and
 * are adults, with a positive score; ties are broken by nothing but shown as a
 * tie. A member who did not opt in is never on the board, and their score does
 * not push anyone down.
 */
export function rankBoard(candidates: readonly BoardCandidate[], limit: number): BoardRow[] {
  const shown = candidates
    .filter((c) => c.optedIn && !c.minor && c.score > 0)
    .sort((a, b) => b.score - a.score || a.memberId.localeCompare(b.memberId));
  const rows: BoardRow[] = [];
  let rank = 0;
  let previous: number | null = null;
  shown.forEach((c, index) => {
    if (previous === null || c.score !== previous) rank = index + 1;
    previous = c.score;
    rows.push({ memberId: c.memberId, rank, score: c.score });
  });
  return rows.slice(0, Math.max(0, limit));
}

/**
 * Where the member would stand among those shown, for their own eyes only
 * ("you would be 4th"). Null with no score.
 */
export function privateRank(board: readonly BoardCandidate[], memberId: string): number | null {
  const me = board.find((c) => c.memberId === memberId);
  if (!me || me.score <= 0) return null;
  const ahead = board.filter((c) => c.memberId !== memberId && c.optedIn && !c.minor && c.score > me.score).length;
  return ahead + 1;
}

/* ——— Notification preferences ———————————————————————————— */

/**
 * What a member can switch, per channel. In-app is the inbox and is not
 * switchable here (it is where every message is kept). Transactional messages
 * (receipts, payment problems, security codes, account-standing notices) are
 * not a category: they are part of the membership and always go.
 */
export const PREFERENCE_CATEGORIES = ['operational', 'coaching', 'community', 'marketing'] as const;
export type PreferenceCategory = (typeof PREFERENCE_CATEGORIES)[number];

export const PREFERENCE_CHANNELS = ['push', 'email', 'sms', 'whatsapp'] as const;
export type PreferenceChannel = (typeof PREFERENCE_CHANNELS)[number];

export type PreferenceMatrix = Partial<Record<PreferenceCategory, Partial<Record<PreferenceChannel, boolean>>>>;

/** Messages a member cannot turn off, said on the settings screen and in the notes. */
export const MANDATORY_MESSAGES = ['transactional'] as const;

/**
 * Which switch a message answers to. `null` means none: a transactional
 * message, or the in-app inbox.
 */
export function preferenceCategory(purpose: NotificationPurpose, source: string, channel: NotificationChannel): PreferenceCategory | null {
  if (channel === 'in_app') return null;
  if (purpose === 'transactional') return null;
  if (purpose === 'promotional') return 'marketing';
  if (source === 'community') return 'community';
  return purpose;
}

/** Absence of a switch is "on": preferences only ever narrow what consent allows. */
export function preferenceAllows(matrix: PreferenceMatrix | null | undefined, category: PreferenceCategory | null, channel: NotificationChannel): boolean {
  if (category === null || channel === 'in_app') return true;
  return matrix?.[category]?.[channel as PreferenceChannel] !== false;
}

/** "HH:MM" to minutes past midnight, or null when it is not a clock time. */
export function clockToMinutes(clock: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clock);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

export interface QuietWindow {
  fromMin: number;
  toMin: number;
}

/**
 * A member's own quiet hours only ever add quiet time: a minute is quiet when
 * the branch's window or the member's window covers it. A member can never
 * shorten the branch's quiet hours (that would widen when the gym interrupts
 * people), only lengthen them for themselves.
 */
export function quietForMember(minutes: number, branch: QuietWindow | null, member: QuietWindow | null): boolean {
  const inBranch = branch ? insideWindow(branch.fromMin, branch.toMin, minutes) : false;
  const inMember = member ? insideWindow(member.fromMin, member.toMin, minutes) : false;
  return inBranch || inMember;
}

/**
 * The first whole minute (counted from `minutes`, wrapping the day) outside
 * both windows, as minutes to wait. 0 when not quiet now; null when the two
 * windows together cover the whole day (the message cannot go until something
 * changes, so the caller holds it for a day and checks again).
 */
export function minutesUntilNotQuiet(minutes: number, branch: QuietWindow | null, member: QuietWindow | null): number | null {
  for (let wait = 0; wait < 1440; wait++) {
    if (!quietForMember((minutes + wait) % 1440, branch, member)) return wait;
  }
  return null;
}
