import { Hono } from 'hono';
import { NotificationPreferencesInput } from '@shark/contracts/community';
import { validate } from '../middleware/validate.js';
import { ctxOf, rateLimit } from '../middleware/index.js';
import { notificationPreferences, updateNotificationPreferences } from '../services/notification-preferences.js';

/**
 * The signed-in person's notification preferences (S08), under
 * `/v1/me/notification-preferences`. Core: no licence module guards whether
 * someone may switch messages off.
 *
 * GET /  — the full category × channel matrix, own and branch quiet hours,
 *          marketing consents and which channels this server can send on
 * PUT /  — change switches (partial) and own quiet hours
 */
export const notificationPreferenceRoutes = new Hono();

const writeLimit = rateLimit(30, 60_000, { identity: 'actor', bucket: 'me-notification-preferences' });

notificationPreferenceRoutes.get('/', (c) => c.json(notificationPreferences(ctxOf(c))));

notificationPreferenceRoutes.put('/', writeLimit, validate('json', NotificationPreferencesInput), (c) =>
  c.json(updateNotificationPreferences(ctxOf(c), c.req.valid('json'))),
);
