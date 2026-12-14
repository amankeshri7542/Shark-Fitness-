import { Hono } from 'hono';
import { DevicePunchBody } from '@shark/contracts';
import { clientIp, rateLimit } from '../middleware/index.js';
import { validate } from '../middleware/validate.js';
import { eq } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { asSystem, bindRequestTenant, withTenant } from '../db/tenant-scope.js';
import { authenticateDevice, receivePunches } from '../services/devices/service.js';
import { assertLicensed } from '../services/licences.js';

/**
 * Punch intake for door and biometric devices (S05, ADR 0008). Mounted by
 * `app.ts` at `/v1/devices`. No session: the device sends its id in
 * `x-device-id` and its key in `x-device-key`, issued once in the console and
 * stored only as a hash. A wrong id, a wrong key and a disabled device are
 * one answer (401). A gym without the access module is refused before any
 * punch is read, and nothing is recorded.
 */
export const deviceIntakeRoutes = new Hono();

deviceIntakeRoutes.post('/punches', rateLimit(240, 60_000, { bucket: 'device-punches' }), validate('json', DevicePunchBody), (c) => {
  const deviceId = c.req.header('x-device-id')?.trim();
  const found = deviceId
    ? asSystem('device intake: a device names its gym by its id', () =>
        db.select().from(schema.devices).where(eq(schema.devices.id, deviceId)).get(),
      )
    : undefined;
  const device = authenticateDevice(found, c.req.header('x-device-key') ?? '');
  bindRequestTenant(device.tenantId);
  assertLicensed(device.tenantId, 'access');
  const body = c.req.valid('json');
  return c.json(
    withTenant(
      device.tenantId,
      () =>
        receivePunches(device, body.punches, {
          requestId: c.get('requestId') ?? 'unknown',
          ip: clientIp(c),
          userAgent: c.req.header('user-agent') ?? 'device',
        }),
      'device punches',
    ),
  );
});
