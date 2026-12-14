import { expect, vi, type MockInstance } from 'vitest';
import { inArray } from 'drizzle-orm';
import { db, schema } from '../../db/client.js';
import { runtimeConfig } from '../../lib/config.js';
import {
  logDriver,
  notificationDrivers,
  setNotificationDrivers,
  type ChannelDriver,
  type DriverChannel,
  type OutboundMessage,
} from '../../services/notifications/drivers.js';

/**
 * "No real message ever sent" (S06 verify line). A test file that sends calls
 * `guardMessages()` in beforeAll and `guard.restore()` in afterAll.
 *
 * - The runtime config must select the log driver for email, SMS and WhatsApp,
 *   and the drivers in use must be log drivers: no real driver was constructed.
 * - Every channel is swapped for a log driver that also writes what it was
 *   handed into `guard.log`, the mock log.
 * - `fetch` is watched: no driver may reach the network.
 * - `guard.assertOnlyMockLog(ids)` checks the delivery rows the test made:
 *   none is `sent`, every row that reached a driver reached the log driver,
 *   and every such row is in the mock log.
 */
export interface MessageGuard {
  log: OutboundMessage[];
  assertOnlyMockLog(deliveryIds: string[]): void;
  restore(): void;
}

const REAL_CHANNELS: DriverChannel[] = ['email', 'sms', 'whatsapp'];

function recordingLog(channel: DriverChannel, log: OutboundMessage[]): ChannelDriver {
  const inner = logDriver(channel);
  return {
    name: 'log',
    delivers: false,
    available: true,
    async send(message) {
      log.push(message);
      return inner.send(message);
    },
  };
}

export function guardMessages(): MessageGuard {
  // The environment must default to the mock: nothing here overrides a real driver silently.
  expect(runtimeConfig.notify.emailDriver, 'test env must use the log email driver').toBe('log');
  expect(runtimeConfig.notify.smsDriver, 'test env must use the log SMS driver').toBe('log');
  expect(runtimeConfig.notify.whatsappDriver, 'test env must use the log WhatsApp driver').toBe('log');
  const before = notificationDrivers();
  for (const channel of REAL_CHANNELS) expect(before[channel].name, `${channel} driver before the test`).toBe('log');

  const log: OutboundMessage[] = [];
  setNotificationDrivers({
    email: recordingLog('email', log),
    sms: recordingLog('sms', log),
    whatsapp: recordingLog('whatsapp', log),
  });
  const fetchSpy: MockInstance = vi.spyOn(globalThis, 'fetch');

  return {
    log,
    assertOnlyMockLog(deliveryIds) {
      const drivers = notificationDrivers();
      for (const channel of REAL_CHANNELS) expect(drivers[channel].name, `${channel} driver during the test`).toBe('log');
      expect(fetchSpy, 'no driver may reach the network').not.toHaveBeenCalled();
      if (deliveryIds.length === 0) return;
      const rows = db.select().from(schema.notificationDeliveries).where(inArray(schema.notificationDeliveries.id, deliveryIds)).all();
      expect(rows.length).toBe(deliveryIds.length);
      const logged = new Set(log.map((message) => message.deliveryId));
      for (const row of rows) {
        expect(row.state, `delivery ${row.id} must not be sent by a provider`).not.toBe('sent');
        expect(row.providerMessageId, `delivery ${row.id} carries no provider message id`).toBeNull();
        if (row.channel !== 'in_app' && row.channel !== 'push' && row.state === 'logged') {
          expect(row.provider, `delivery ${row.id} went to the log driver`).toBe('log');
          expect(logged.has(row.id), `delivery ${row.id} is in the mock log`).toBe(true);
        }
      }
    },
    restore() {
      fetchSpy.mockRestore();
      setNotificationDrivers(null);
    },
  };
}
