import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  PREFERENCE_CATEGORIES,
  PREFERENCE_CHANNELS,
  clockToMinutes,
  type PreferenceMatrix,
  type QuietWindow,
} from '@shark/domain';
import type { NotificationPreferencesInput, NotificationPreferencesView } from '@shark/contracts/community';
import { db, schema } from '../db/client.js';
import { audit } from '../lib/audit.js';
import type { RequestContext } from '../lib/context.js';
import { forbidden, invalid } from '../lib/errors.js';
import { id } from '../lib/ids.js';
import { policyValue } from '../lib/policy.js';
import { now } from '../lib/time.js';
import { notificationDrivers } from './notifications/drivers.js';

/**
 * A person's notification preferences (S08): one switch per category
 * (operational, coaching, community, marketing) and channel (push, SMS, email,
 * WhatsApp), plus quiet hours of their own.
 *
 * Preferences only ever narrow what is already allowed:
 * - A switch left alone is on; turning it off suppresses that category on that
 *   channel in both send paths (services/notifications/service.ts and the push
 *   queue in services/notifications.ts).
 * - Marketing on a channel still needs that channel's marketing consent;
 *   turning the switch on here does not grant it.
 * - Quiet hours are added to the branch's, never instead of them: a member
 *   whose window is 23:00–06:00 at a branch quiet 21:00–08:00 is still not
 *   messaged at 22:00.
 *
 * What cannot be turned off, by design: in-app messages (the inbox is the
 * record) and transactional messages — receipts, payment problems, booking
 * confirmations a member just asked for, sign-in codes.
 */

type Row = typeof schema.notificationPreferences.$inferSelect;

export interface StoredPreferences {
  matrix: PreferenceMatrix;
  quiet: QuietWindow | null;
  quietHours: { from: string; to: string } | null;
}

function fromRow(row: Row): StoredPreferences {
  const fromMin = row.quietFrom ? clockToMinutes(row.quietFrom) : null;
  const toMin = row.quietTo ? clockToMinutes(row.quietTo) : null;
  const quiet = fromMin !== null && toMin !== null && fromMin !== toMin ? { fromMin, toMin } : null;
  return {
    matrix: row.matrix,
    quiet,
    quietHours: quiet && row.quietFrom && row.quietTo ? { from: row.quietFrom, to: row.quietTo } : null,
  };
}

/** Read by the send paths. Null when the person has never changed anything. */
export function preferencesOf(tenantId: string, userId: string): StoredPreferences | null {
  const row = db
    .select()
    .from(schema.notificationPreferences)
    .where(and(eq(schema.notificationPreferences.tenantId, tenantId), eq(schema.notificationPreferences.userId, userId)))
    .get();
  return row ? fromRow(row) : null;
}

function fullMatrix(matrix: PreferenceMatrix): NotificationPreferencesView['matrix'] {
  const out = {} as NotificationPreferencesView['matrix'];
  for (const category of PREFERENCE_CATEGORIES) {
    out[category] = { push: true, email: true, sms: true, whatsapp: true };
    for (const channel of PREFERENCE_CHANNELS) out[category][channel] = matrix[category]?.[channel] !== false;
  }
  return out;
}

function homeBranch(ctx: RequestContext): string | null {
  if (!ctx.memberId) return ctx.activeBranchId ?? null;
  return (
    db
      .select({ branchId: schema.members.homeBranchId })
      .from(schema.members)
      .where(and(eq(schema.members.id, ctx.memberId), eq(schema.members.tenantId, ctx.tenantId), isNull(schema.members.deletedAt)))
      .get()?.branchId ?? null
  );
}

export function notificationPreferences(ctx: RequestContext): NotificationPreferencesView {
  const stored = preferencesOf(ctx.tenantId, ctx.userId);
  const branchId = homeBranch(ctx);
  const consents = db
    .select({ purpose: schema.consents.purpose, granted: schema.consents.granted })
    .from(schema.consents)
    .where(
      and(
        eq(schema.consents.tenantId, ctx.tenantId),
        eq(schema.consents.userId, ctx.userId),
        inArray(schema.consents.purpose, ['marketing_email', 'marketing_sms', 'marketing_whatsapp']),
      ),
    )
    .all();
  const granted = (purpose: string): boolean => consents.some((row) => row.purpose === purpose && row.granted);
  const drivers = notificationDrivers();

  return {
    matrix: fullMatrix(stored?.matrix ?? {}),
    quietHours: stored?.quietHours ?? null,
    branchQuietHours: branchId
      ? {
          from: String(policyValue(ctx.tenantId, branchId, 'quietHoursFrom', '21:00')),
          to: String(policyValue(ctx.tenantId, branchId, 'quietHoursTo', '08:00')),
        }
      : null,
    marketingConsent: { email: granted('marketing_email'), sms: granted('marketing_sms'), whatsapp: granted('marketing_whatsapp') },
    availableChannels: PREFERENCE_CHANNELS.filter((channel) => drivers[channel].available),
  };
}

export function updateNotificationPreferences(ctx: RequestContext, input: NotificationPreferencesInput): NotificationPreferencesView {
  if (ctx.impersonatorId) throw forbidden('A support session cannot change the notification settings of the account it is using.');
  const quiet = input.quietHours;
  if (quiet && quiet.from === quiet.to) throw invalid('Quiet hours need a start and an end that differ.');

  const existing = db
    .select()
    .from(schema.notificationPreferences)
    .where(and(eq(schema.notificationPreferences.tenantId, ctx.tenantId), eq(schema.notificationPreferences.userId, ctx.userId)))
    .get();

  // Merge: a category or channel the request leaves out keeps what it was.
  const matrix: PreferenceMatrix = structuredClone(existing?.matrix ?? {});
  for (const category of PREFERENCE_CATEGORIES) {
    const channels = input.matrix[category];
    if (!channels) continue;
    const next = { ...(matrix[category] ?? {}) };
    for (const channel of PREFERENCE_CHANNELS) {
      const value = channels[channel];
      if (value === undefined) continue;
      // Stored only when off: "on" is the default and need not be written.
      if (value) delete next[channel];
      else next[channel] = false;
    }
    if (Object.keys(next).length > 0) matrix[category] = next;
    else delete matrix[category];
  }

  const atMs = now();
  if (existing) {
    db.update(schema.notificationPreferences)
      .set({ matrix, quietFrom: quiet?.from ?? null, quietTo: quiet?.to ?? null, updatedAt: atMs })
      .where(and(eq(schema.notificationPreferences.id, existing.id), eq(schema.notificationPreferences.tenantId, ctx.tenantId)))
      .run();
  } else {
    db.insert(schema.notificationPreferences)
      .values({ id: id('npf'), tenantId: ctx.tenantId, userId: ctx.userId, matrix, quietFrom: quiet?.from ?? null, quietTo: quiet?.to ?? null, updatedAt: atMs })
      .run();
  }

  const offList = (value: PreferenceMatrix | undefined): string =>
    PREFERENCE_CATEGORIES.flatMap((category) =>
      PREFERENCE_CHANNELS.filter((channel) => value?.[category]?.[channel] === false).map((channel) => `${category}.${channel}`),
    ).join(', ') || 'none';
  audit(ctx, {
    action: 'notifications.preferences_changed',
    entityType: 'notification_preferences',
    entityId: ctx.userId,
    entityLabel: ctx.name,
    before: {
      off: offList(existing?.matrix),
      quietHours: existing?.quietFrom && existing.quietTo ? `${existing.quietFrom}-${existing.quietTo}` : 'none',
    },
    after: { off: offList(matrix), quietHours: quiet ? `${quiet.from}-${quiet.to}` : 'none' },
  });

  return notificationPreferences(ctx);
}
