import { Hono } from 'hono';
import { z } from 'zod';
import {
  AdmitGuestBody,
  ClockInBody,
  CorrectClockBody,
  CreateDeviceBody,
  EnrollBody,
  FrontDeskSettings,
  UpdateDeviceBody,
} from '@shark/contracts';
import { ctxOf, rateLimit } from '../../middleware/index.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission } from '../../lib/context.js';
import { runIdempotently } from '../../lib/idempotency.js';
import {
  createDevice,
  deviceDetail,
  enrollMember,
  listDevices,
  rotateDeviceKey,
  syncDeviceNow,
  unenrollMember,
  updateDevice,
} from '../../services/devices/service.js';
import { admitGuest, hostAllowance, listGuestVisits } from '../../services/guests.js';
import {
  clockBoard,
  clockIn,
  clockOut,
  correctClockEntry,
  frontDeskSettings,
  myClock,
  updateFrontDeskSettings,
} from '../../services/staff-clock.js';

/**
 * Front desk (S05): devices, guest passes, staff clock and their settings.
 * Mounted by `app.ts` at `/v1/admin/access`; the access module licence is
 * enforced for the whole mount by `adminModuleGuard` (`ADMIN_MOUNT_MODULES`).
 * PRD-v3 §4 places staff attendance in the access module.
 */
export const accessRoutes = new Hono();

const IsoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const syncLimit = rateLimit(20, 60_000, { identity: 'actor', bucket: 'admin-device-sync' });

/* — Devices (settings.manage) ——————————————————————————————————————————— */

accessRoutes.get('/devices', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'settings.manage');
  return c.json({ devices: listDevices(ctx) });
});

accessRoutes.post('/devices', validate('json', CreateDeviceBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'settings.manage');
  return c.json(createDevice(ctx, c.req.valid('json')), 201);
});

accessRoutes.get('/devices/:deviceId', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'settings.manage');
  return c.json(deviceDetail(ctx, c.req.param('deviceId')));
});

accessRoutes.patch('/devices/:deviceId', validate('json', UpdateDeviceBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'settings.manage');
  return c.json({ device: updateDevice(ctx, c.req.param('deviceId'), c.req.valid('json')) });
});

accessRoutes.post('/devices/:deviceId/rotate-key', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'settings.manage');
  return c.json(rotateDeviceKey(ctx, c.req.param('deviceId')));
});

accessRoutes.post('/devices/:deviceId/enrollments', validate('json', EnrollBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'settings.manage');
  return c.json({ enrollment: enrollMember(ctx, c.req.param('deviceId'), c.req.valid('json')) }, 201);
});

accessRoutes.delete('/devices/:deviceId/enrollments/:memberId', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'settings.manage');
  return c.json({ enrollment: unenrollMember(ctx, c.req.param('deviceId'), c.req.param('memberId')) });
});

accessRoutes.post('/devices/:deviceId/sync', syncLimit, async (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'settings.manage');
  return c.json(await syncDeviceNow(ctx, c.req.param('deviceId')));
});

/* — Guests (attendance.checkin to admit, attendance.view to list) ———————— */

accessRoutes.get('/guests', validate('query', z.object({ branchId: z.string().min(1).optional(), day: IsoDay.optional() })), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'attendance.view');
  return c.json({ visits: listGuestVisits(ctx, c.req.valid('query')) });
});

accessRoutes.get(
  '/guests/allowance',
  validate('query', z.object({ hostMemberId: z.string().min(1), branchId: z.string().min(1) })),
  (c) => {
    const ctx = ctxOf(c);
    requirePermission(ctx, 'attendance.checkin');
    const query = c.req.valid('query');
    return c.json({ allowance: hostAllowance(ctx, query.hostMemberId, query.branchId) });
  },
);

accessRoutes.post('/guests', validate('json', AdmitGuestBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'attendance.checkin');
  const body = c.req.valid('json');
  return c.json(
    runIdempotently(ctx, '/admin/access/guests', c.req.header('idempotency-key'), body, () => admitGuest(ctx, body)),
    201,
  );
});

/* — Staff clock (staff.clock for oneself, staff.attendance.manage for the board) — */

accessRoutes.get('/clock/me', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'staff.clock');
  return c.json(myClock(ctx));
});

accessRoutes.post('/clock/in', validate('json', ClockInBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'staff.clock');
  return c.json(clockIn(ctx, c.req.valid('json').branchId));
});

accessRoutes.post('/clock/out', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'staff.clock');
  return c.json(clockOut(ctx));
});

accessRoutes.get('/clock/board', validate('query', z.object({ branchId: z.string().min(1).optional() })), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'staff.attendance.manage');
  return c.json(clockBoard(ctx, c.req.valid('query')));
});

accessRoutes.patch('/clock/entries/:entryId', validate('json', CorrectClockBody), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'staff.attendance.manage');
  return c.json({ entry: correctClockEntry(ctx, c.req.param('entryId'), c.req.valid('json')) });
});

/* — Settings ————————————————————————————————————————————————————————————— */

accessRoutes.get('/settings', (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'attendance.view');
  return c.json(frontDeskSettings(ctx));
});

accessRoutes.put('/settings', validate('json', FrontDeskSettings), (c) => {
  const ctx = ctxOf(c);
  requirePermission(ctx, 'settings.manage');
  return c.json(updateFrontDeskSettings(ctx, c.req.valid('json')));
});
