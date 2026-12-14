import { Hono } from 'hono';
import { streamedBodyLimit } from '../middleware/body-limit.js';
import { clientIp } from '../middleware/index.js';
import { handleRazorpayWebhook, WEBHOOK_MAX_BYTES } from '../services/payments/webhooks.js';

/**
 * Inbound provider webhooks. Server-to-server: no session, no cookies, no
 * Origin, so lib/security.ts exempts `/v1/webhooks/*` from the browser CSRF
 * checks; the HMAC signature over the raw body is the authentication.
 */
export const webhookRoutes = new Hono();

// Counted as the body streams in: a chunked request without Content-Length is
// refused at the limit instead of being buffered whole first (P09-SEC-02), and
// the handler's `c.req.text()` failing there is a 413, not a reported 500.
const webhookBodyLimit = streamedBodyLimit({ maxSize: WEBHOOK_MAX_BYTES, message: 'That webhook body is too large.' });

webhookRoutes.post('/razorpay', webhookBodyLimit, async (c) => {
  // The signature covers the exact bytes Razorpay sent: read them raw, before
  // anything parses or re-serialises the body.
  const rawBody = await c.req.text();
  const outcome = await handleRazorpayWebhook({
    rawBody,
    signature: c.req.header('x-razorpay-signature'),
    eventIdHeader: c.req.header('x-razorpay-event-id'),
    ip: clientIp(c),
    requestId: c.get('requestId') ?? 'unknown',
  });
  return c.json({ ok: true, ...outcome });
});
