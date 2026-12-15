import { z } from 'zod';

/* ============================================================================
   S08 member community (builder B): announcements with read tracking, polls,
   opt-in leaderboards and the PR board, wearable imports, the privacy centre
   and notification preferences.

   Request schemas are imported from '@shark/contracts/community' (API and the
   screens that need them); the index re-exports types only, so the member
   app's main chunk does not grow (K-61).
   ========================================================================= */

const Clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time such as 22:30.');

/* ——— Announcements ———————————————————————————————————————— */

export const AnnouncementInput = z
  .object({
    body: z.string().trim().min(3).max(1000),
    /** Null posts to the whole gym. */
    branchId: z.string().min(1).nullable(),
  })
  .strict();
export type AnnouncementInput = z.infer<typeof AnnouncementInput>;

export interface MemberAnnouncement {
  id: string;
  body: string;
  branchId: string | null;
  createdAt: string;
  read: boolean;
}

export interface MemberAnnouncementList {
  items: MemberAnnouncement[];
  unread: number;
}

export interface StaffAnnouncement {
  id: string;
  body: string;
  branchId: string | null;
  createdAt: string;
  reads: number;
  /** Members who can see it (active members of the branch, or of the gym). */
  audience: number;
}

/* ——— Polls ———————————————————————————————————————————————— */

export const PollInput = z
  .object({
    question: z.string().trim().min(3).max(200),
    options: z.array(z.string().trim().min(1).max(80)).min(2).max(6),
    closesAt: z.string().datetime({ offset: true }),
    branchId: z.string().min(1).nullable(),
  })
  .strict();
export type PollInput = z.infer<typeof PollInput>;

export const PollVoteInput = z.object({ optionId: z.string().min(1).max(64) }).strict();
export type PollVoteInput = z.infer<typeof PollVoteInput>;

export interface PollOptionView {
  id: string;
  label: string;
  /** Null while the results are hidden from this member. */
  votes: number | null;
  percent: number | null;
}

export interface PollView {
  id: string;
  question: string;
  branchId: string | null;
  closesAt: string;
  state: 'open' | 'closed';
  withdrawn: boolean;
  options: PollOptionView[];
  myOptionId: string | null;
  resultsVisible: boolean;
  totalVotes: number | null;
}

/* ——— Leaderboards and the PR board ———————————————————————— */

export interface LeaderboardEntry {
  rank: number;
  name: string;
  initials: string;
  score: number;
  me: boolean;
}

export interface LeaderboardView {
  metric: 'visits' | 'workouts';
  scope: 'branch' | 'gym';
  month: string;
  entries: LeaderboardEntry[];
  me: { optedIn: boolean; minor: boolean; score: number; rank: number | null };
  fairnessNote: string;
}

export interface PrBoardEntry {
  recordId: string;
  name: string;
  initials: string;
  exerciseId: string;
  exerciseName: string;
  display: string;
  previousDisplay: string | null;
  achievedAt: string;
  highFives: number;
  highFivedByMe: boolean;
  me: boolean;
}

export interface PrBoardView {
  exercises: Array<{ id: string; name: string }>;
  exerciseId: string | null;
  entries: PrBoardEntry[];
  me: { optedIn: boolean; minor: boolean };
}

/* ——— Wearables ———————————————————————————————————————————— */

export const WEARABLE_SOURCES = ['health_connect', 'apple_health'] as const;
export type WearableImportSource = (typeof WEARABLE_SOURCES)[number];

export interface WearableImportView {
  id: string;
  source: WearableImportSource;
  state: 'completed' | 'failed';
  errorCode: string | null;
  createdAt: string;
  daysFound: number;
  created: number;
  updated: number;
  unchanged: number;
  kept: number;
  rejected: number;
  outOfRange: number;
  firstDate: string | null;
  lastDate: string | null;
}

export interface WearablesView {
  consentGranted: boolean;
  maxUploadBytes: number;
  windowDays: number;
  imports: WearableImportView[];
  days: Array<{ date: string; steps: number | null; sleepMin: number | null; source: string | null }>;
}

export interface WearableImportResult {
  import: WearableImportView;
  /** True when this exact file was imported before and nothing was written. */
  repeated: boolean;
  /** Days another app had already sent, flagged for the member to settle. */
  collisions: number;
}

/* ——— Privacy centre ———————————————————————————————————————— */

export const CORRECTION_FIELDS = ['name', 'email', 'phone', 'dob', 'gender', 'address', 'emergency_contact', 'other'] as const;
export type CorrectionField = (typeof CORRECTION_FIELDS)[number];

export const CorrectionInput = z
  .object({
    field: z.enum(CORRECTION_FIELDS),
    correction: z.string().trim().min(2).max(500),
  })
  .strict();
export type CorrectionInput = z.infer<typeof CorrectionInput>;

export const CorrectionDecisionInput = z
  .object({
    decision: z.enum(['corrected', 'refused']),
    note: z.string().trim().min(4).max(500),
  })
  .strict();
export type CorrectionDecisionInput = z.infer<typeof CorrectionDecisionInput>;

export interface PrivacyRequestView {
  id: string;
  kind: 'export' | 'deletion' | 'correction';
  state: string;
  submittedAt: string;
  completedAt: string | null;
  outcomeNote: string | null;
  correctionField: string | null;
  correctionValue: string | null;
  /** An export whose package has been built and can be downloaded by its subject. */
  downloadable: boolean;
}

export interface ConsentHistoryEntry {
  purpose: string;
  granted: boolean;
  at: string;
}

export interface PrivacyCentreView {
  privacyContact: string | null;
  requests: PrivacyRequestView[];
  consentHistory: ConsentHistoryEntry[];
}

/* ——— Notification preferences ————————————————————————————— */

const Channels = z
  .object({ push: z.boolean(), email: z.boolean(), sms: z.boolean(), whatsapp: z.boolean() })
  .partial()
  .strict();

export const NotificationPreferencesInput = z
  .object({
    matrix: z
      .object({ operational: Channels, coaching: Channels, community: Channels, marketing: Channels })
      .partial()
      .strict(),
    quietHours: z.object({ from: Clock, to: Clock }).strict().nullable(),
  })
  .strict();
export type NotificationPreferencesInput = z.infer<typeof NotificationPreferencesInput>;

export interface NotificationPreferencesView {
  matrix: Record<'operational' | 'coaching' | 'community' | 'marketing', Record<'push' | 'email' | 'sms' | 'whatsapp', boolean>>;
  quietHours: { from: string; to: string } | null;
  branchQuietHours: { from: string; to: string } | null;
  /** Marketing on a metered channel also needs that channel's consent; these say which are given. */
  marketingConsent: Record<'email' | 'sms' | 'whatsapp', boolean>;
  /** Channels this server can actually send on. */
  availableChannels: Array<'push' | 'email' | 'sms' | 'whatsapp'>;
}
