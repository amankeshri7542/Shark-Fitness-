import { and, desc, eq, sql } from 'drizzle-orm';
import { isMetered } from '@shark/domain';
import { db, schema } from '../db/client.js';
import { id } from '../lib/ids.js';
import { isoDate } from '../lib/time.js';

/**
 * Usage meters for paid channels (S03, K-04).
 *
 * A meter counts messages a provider accepted, per gym, per calendar month
 * (UTC, the same period the automation quota check reads). Only a real send
 * counts: a message logged because no provider is configured, suppressed,
 * deferred or failed costs nothing and is not counted.
 */

/** The tenant quota that sets each meter's monthly ceiling. */
const QUOTA_FOR_METER: Record<string, string> = { sms: 'smsPerMonth' };

export const meterPeriod = (atMs: number): string => isoDate(atMs, 'UTC').slice(0, 7);

function ceilingFor(tenantId: string, meter: string): number {
  const quotaKey = QUOTA_FOR_METER[meter];
  if (quotaKey) {
    const quotas = db.select({ quotas: schema.tenants.quotas }).from(schema.tenants)
      .where(eq(schema.tenants.id, tenantId)).get()?.quotas as Record<string, number> | null | undefined;
    const value = quotas?.[quotaKey];
    if (typeof value === 'number') return value;
  }
  // No quota on the plan: carry the last month's ceiling, or none (0).
  return db.select({ limitValue: schema.usageMeters.limitValue }).from(schema.usageMeters)
    .where(and(eq(schema.usageMeters.tenantId, tenantId), eq(schema.usageMeters.meter, meter)))
    .orderBy(desc(schema.usageMeters.period)).get()?.limitValue ?? 0;
}

/** Counts one message a provider accepted on a paid channel. */
export function recordMeteredSend(tenantId: string, channel: string, atMs: number): void {
  if (!isMetered(channel)) return;
  const meter = channel;
  const period = meterPeriod(atMs);
  const bumped = db.update(schema.usageMeters)
    .set({ used: sql`${schema.usageMeters.used} + 1`, updatedAt: atMs })
    .where(and(
      eq(schema.usageMeters.tenantId, tenantId),
      eq(schema.usageMeters.meter, meter),
      eq(schema.usageMeters.period, period),
    ))
    .run();
  if (bumped.changes > 0) return;
  db.insert(schema.usageMeters)
    .values({ id: id('usg'), tenantId, meter, period, used: 1, limitValue: ceilingFor(tenantId, meter), updatedAt: atMs })
    .onConflictDoUpdate({
      target: [schema.usageMeters.tenantId, schema.usageMeters.meter, schema.usageMeters.period],
      set: { used: sql`${schema.usageMeters.used} + 1`, updatedAt: atMs },
    })
    .run();
}
