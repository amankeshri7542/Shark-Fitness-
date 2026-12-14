import type { NotificationChannel } from './notifications.js';

/**
 * Campaigns, DLT and lead-funnel rules (S06). Pure: the API applies them.
 *
 * Nothing here sets a business number. Whether SMS must carry an approved DLT
 * registration, how many messages the gym may send, and how many recipients
 * need an owner's approval are the gym owner's (or the platform's) settings;
 * these functions only judge against what was set.
 */

/* ——— India DLT (TRAI TCCCPR 2018) ———————————————————————————————— */

/**
 * Where a template's DLT registration stands, as the gym records it from its
 * operator's DLT portal. Only `approved` lets an SMS go when the gym requires
 * DLT; the product never moves a template to `approved` by itself.
 */
export const DLT_APPROVAL_STATES = ['draft', 'submitted', 'approved', 'rejected'] as const;
export type DltApprovalState = (typeof DLT_APPROVAL_STATES)[number];

/**
 * A DLT Principal Entity ID or Content Template ID.
 *
 * The operators' DLT portals issue both as numeric strings; every one seen in
 * operator and aggregator documentation is 19 digits. The length is not stated
 * in the TRAI regulation itself, so this accepts 12 to 25 digits rather than
 * refusing a real id of an unexpected length; it refuses letters, spaces and
 * punctuation, which are always a copying mistake. Kept as text: a number type
 * would lose precision past 15 digits.
 */
export const DLT_ID_PATTERN = /^\d{12,25}$/;

export function isDltId(value: string): boolean {
  return DLT_ID_PATTERN.test(value);
}

/**
 * The SMS header (sender id) registered on DLT: six characters. Service and
 * transactional headers are letters (`SHRKFT`); promotional headers are six
 * digits. A mix of letters and digits is refused here; the operator portal is
 * the authority if a gym holds a header this does not accept. Stored in capitals.
 */
export const SENDER_ID_PATTERN = /^(?:[A-Z]{6}|\d{6})$/;

export function normaliseSenderId(value: string): string {
  return value.trim().toUpperCase();
}

export function isSenderId(value: string): boolean {
  return SENDER_ID_PATTERN.test(normaliseSenderId(value));
}

export interface DltFields {
  dltEntityId: string | null;
  dltTemplateId: string | null;
  senderId: string | null;
  dltApprovalState: string;
}

/** Field problems with a template's DLT details, by field name. Empty when fine. */
export function dltFieldErrors(fields: Partial<DltFields>): Array<{ field: keyof DltFields; message: string }> {
  const errors: Array<{ field: keyof DltFields; message: string }> = [];
  if (fields.dltEntityId && !isDltId(fields.dltEntityId)) {
    errors.push({ field: 'dltEntityId', message: 'A DLT entity id is digits only (usually 19), as the DLT portal shows it.' });
  }
  if (fields.dltTemplateId && !isDltId(fields.dltTemplateId)) {
    errors.push({ field: 'dltTemplateId', message: 'A DLT template id is digits only (usually 19), as the DLT portal shows it.' });
  }
  if (fields.senderId && !isSenderId(fields.senderId)) {
    errors.push({ field: 'senderId', message: 'A sender id (header) is six letters, or six digits for a promotional header.' });
  }
  if (fields.dltApprovalState !== undefined && !DLT_APPROVAL_STATES.includes(fields.dltApprovalState as DltApprovalState)) {
    errors.push({ field: 'dltApprovalState', message: 'Choose draft, submitted, approved or rejected.' });
  }
  if (fields.dltApprovalState === 'approved' && (!fields.dltTemplateId || !fields.dltEntityId || !fields.senderId)) {
    errors.push({ field: 'dltApprovalState', message: 'An approved template needs its entity id, template id and sender id.' });
  }
  return errors;
}

/** Whether an SMS from this template may go when the gym requires DLT. */
export function dltReady(template: DltFields | null): boolean {
  if (!template) return false;
  return (
    template.dltApprovalState === 'approved' &&
    Boolean(template.dltTemplateId && isDltId(template.dltTemplateId)) &&
    Boolean(template.dltEntityId && isDltId(template.dltEntityId)) &&
    Boolean(template.senderId && isSenderId(template.senderId))
  );
}

/* ——— SMS quota (K-04) ———————————————————————————————————————————— */

export interface SmsQuotaFacts {
  /** The month's ceiling, or null when none is set (no limit). */
  limit: number | null;
  /** Messages a provider accepted this month (the usage meter). */
  used: number;
  /** SMS still waiting to go (queued, deferred or being sent). */
  pending: number;
  /** What this send would add. */
  needed: number;
}

export type SmsQuotaDecision = { allowed: true; remaining: number | null } | { allowed: false; remaining: number };

/**
 * Whether a send fits in what is left of the month's SMS allowance. A limit of
 * zero or none means no limit, as everywhere else quotas are read (`meterHealth`,
 * `checkLimit`): a gym is never blocked by a number nobody set.
 */
export function smsQuotaDecision(facts: SmsQuotaFacts): SmsQuotaDecision {
  if (facts.limit === null || facts.limit <= 0) return { allowed: true, remaining: null };
  const remaining = Math.max(0, facts.limit - facts.used - facts.pending);
  return facts.needed <= remaining ? { allowed: true, remaining } : { allowed: false, remaining };
}

/* ——— Lead consent ———————————————————————————————————————————————— */

/** The channels a lead can be reached on: a lead has no app account. */
export const LEAD_CHANNELS = ['email', 'sms', 'whatsapp'] as const satisfies readonly NotificationChannel[];

export interface LeadConsentRow {
  purpose: string;
  granted: boolean;
  capturedAt: number;
}

export type LeadConsentDecision =
  | { allowed: true; code: 'ok'; reason: '' }
  | { allowed: false; code: 'no_consent' | 'opted_out' | 'channel_unavailable'; reason: string };

/**
 * Whether a lead's recorded consent allows a campaign message on `channel`.
 *
 * Lead consent is append-only, so the newest row for a purpose is the answer.
 * A per-channel answer (`marketing_sms`) wins over the general one the website
 * form records (`marketing`); with neither, the lead never said yes, and a
 * campaign is marketing, so absence is refusal.
 */
export function leadConsentAllows(channel: NotificationChannel, rows: readonly LeadConsentRow[]): LeadConsentDecision {
  if (!(LEAD_CHANNELS as readonly string[]).includes(channel)) {
    return { allowed: false, code: 'channel_unavailable', reason: 'A lead has no app account, so only email, SMS or WhatsApp can reach them.' };
  }
  const latest = (purpose: string): LeadConsentRow | undefined =>
    rows.filter((row) => row.purpose === purpose).sort((a, b) => b.capturedAt - a.capturedAt)[0];
  const answer = latest(`marketing_${channel}`) ?? latest('marketing');
  if (!answer) return { allowed: false, code: 'no_consent', reason: 'They have not agreed to offers from the gym.' };
  if (!answer.granted) return { allowed: false, code: 'opted_out', reason: 'They said no to offers from the gym.' };
  return { allowed: true, code: 'ok', reason: '' };
}

/* ——— Lead funnel (sales reports) ——————————————————————————————————— */

/** The stages a lead moves forward through, in order. */
export const LEAD_FUNNEL_STAGES = ['new', 'contacted', 'qualified', 'trial_booked', 'trial_completed', 'won'] as const;
export type LeadFunnelStage = (typeof LEAD_FUNNEL_STAGES)[number];

/**
 * How far along the funnel a lead got: the furthest funnel stage it was ever
 * in. A lead that skipped a stage (nurture → trial booked) still passed it, so
 * "reached qualified" counts every lead at or beyond qualified. Stages outside
 * the funnel (nurture, lost, disqualified, reopened) move nothing.
 */
export function furthestFunnelIndex(stagesSeen: readonly string[]): number {
  let furthest = 0;
  for (const stage of stagesSeen) {
    const index = (LEAD_FUNNEL_STAGES as readonly string[]).indexOf(stage);
    if (index > furthest) furthest = index;
  }
  return furthest;
}

/** The middle value (mean of the two middle values for an even count), or null. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** A campaign code: what goes in `utm_campaign`. Lowercase letters, digits, dot, dash, underscore. */
export const CAMPAIGN_CODE_PATTERN = /^[a-z0-9][a-z0-9._-]{1,59}$/;

export function normaliseCampaignCode(value: string): string {
  return value.trim().toLowerCase();
}
