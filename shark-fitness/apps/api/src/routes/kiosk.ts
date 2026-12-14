import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { KioskCheckInBody, KioskExitBody, KioskOfflineCapture, KioskScanBody } from '@shark/contracts';
import { validate } from '../middleware/validate.js';
import { clientIp, ctxOf, rateLimit } from '../middleware/index.js';
import { AppError, invalid } from '../lib/errors.js';
import { runIdempotently } from '../lib/idempotency.js';
import { requireModule } from '../services/licences.js';
import { scanSignedPass } from '../services/access.js';
import { manualCheckIn } from '../services/attendance.js';
import { kioskSettingsFor, syncOfflineCapture } from '../services/desk-offline.js';
import {
  KIOSK_HEADER,
  exitKiosk,
  kioskResultFromCheckIn,
  kioskResultFromScan,
  kioskResultFromSync,
  kioskSearch,
  kioskSessionView,
  resolveKiosk,
  type KioskContext,
} from '../services/kiosk.js';

/**
 * The self-scan kiosk's own API (S05). A kiosk has no session cookie: it
 * sends the credential its unlock returned in `x-kiosk-token`, and only these
 * routes read that header (services/kiosk.ts). Every admin route refuses it,
 * so the tablet can scan and, when the owner allows it, let members find
 * themselves — nothing else.
 *
 * Order: the address limiter counts every request before anything is looked
 * up; then the kiosk is resolved (a locked kiosk answers 401); then the gym's
 * access-control module is checked (S03), as for the console's floor.
 */
export const kioskRoutes = new Hono<{ Variables: { kiosk: KioskContext } }>();

const authenticateKiosk: MiddlewareHandler<{ Variables: { kiosk: KioskContext } }> = async (c, next) => {
  const kiosk = resolveKiosk(c.req.header(KIOSK_HEADER), {
    requestId: c.get('requestId') ?? 'unknown',
    ip: clientIp(c),
    userAgent: c.req.header('user-agent') ?? 'kiosk',
  });
  c.set('kiosk', kiosk);
  c.set('ctx', kiosk.ctx);
  await next();
};

/** Each unlocked kiosk is its own budget: two tablets unlocked by one manager do not share one. */
const perKiosk = (c: Context): string => `kiosk:${ctxOf(c).sessionId}`;

kioskRoutes.use('*', rateLimit(600, 60_000, { identity: 'ip', bucket: 'kiosk-ip' }));
kioskRoutes.use('*', authenticateKiosk);
kioskRoutes.use('*', requireModule('access'));

function actorOf(kiosk: KioskContext, requestId: string) {
  return { requestId, name: kiosk.ctx.name, ip: kiosk.ctx.ip, userAgent: kiosk.ctx.userAgent };
}

/** The tablet's heartbeat: what it is unlocked for, and the owner's switches. */
kioskRoutes.get('/session', (c) => c.json(kioskSessionView(c.get('kiosk'))));

kioskRoutes.post(
  '/scan',
  rateLimit(240, 60_000, { identity: perKiosk, bucket: 'kiosk-scan' }),
  validate('json', KioskScanBody),
  (c) => {
    const kiosk = c.get('kiosk');
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    return c.json(
      runIdempotently(ctx, '/kiosk/scan', c.req.header('idempotency-key'), body, () =>
        kioskResultFromScan(
          ctx.tenantId,
          scanSignedPass({
            rawToken: body.token,
            branchId: kiosk.branch.id,
            staff: ctx,
            deskMethod: 'kiosk',
            actor: actorOf(kiosk, ctx.requestId),
          }),
        ),
      ),
    );
  },
);

function requireSelfSearch(kiosk: KioskContext): void {
  if (!kioskSettingsFor(kiosk.ctx.tenantId).selfSearch) {
    throw new AppError('FORBIDDEN', 'This kiosk scans passes only. Please see the front desk.');
  }
}

const SearchQuery = z.object({ q: z.string().trim().min(3).max(60) });

kioskRoutes.get('/search', rateLimit(60, 60_000, { identity: perKiosk, bucket: 'kiosk-search' }), validate('query', SearchQuery), (c) => {
  const kiosk = c.get('kiosk');
  requireSelfSearch(kiosk);
  return c.json(kioskSearch(kiosk, c.req.valid('query').q));
});

kioskRoutes.post(
  '/check-in',
  rateLimit(120, 60_000, { identity: perKiosk, bucket: 'kiosk-check-in' }),
  validate('json', KioskCheckInBody),
  (c) => {
    const kiosk = c.get('kiosk');
    requireSelfSearch(kiosk);
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    return c.json(
      runIdempotently(ctx, '/kiosk/check-in', c.req.header('idempotency-key'), body, () => {
        try {
          return kioskResultFromCheckIn(ctx.tenantId, manualCheckIn(ctx, { memberId: body.memberId, branchId: kiosk.branch.id, method: 'kiosk' }));
        } catch (error) {
          // Already inside another branch: the tablet says "see the desk".
          if (error instanceof AppError && error.code === 'CONFLICT') {
            return { outcome: 'refused' as const, firstName: null, reason: null, message: null };
          }
          throw error;
        }
      }),
    );
  },
);

/** Attempts the kiosk captured while offline, judged as of the capture. */
kioskRoutes.post(
  '/sync',
  rateLimit(240, 60_000, { identity: perKiosk, bucket: 'kiosk-sync' }),
  validate('json', KioskOfflineCapture),
  (c) => {
    const kiosk = c.get('kiosk');
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    const key = c.req.header('idempotency-key');
    if (!key) throw invalid('An offline attempt needs its Idempotency-Key.');
    if (body.kind === 'check_in') requireSelfSearch(kiosk);
    return c.json(
      runIdempotently(ctx, '/kiosk/sync', key, body, () =>
        kioskResultFromSync(
          ctx.tenantId,
          syncOfflineCapture(ctx, { ...body, branchId: kiosk.branch.id }, actorOf(kiosk, ctx.requestId), { scan: 'kiosk', checkIn: 'kiosk' }),
        ),
      ),
    );
  },
);

/** Leave kiosk mode: a manager or owner of this branch proves who they are. */
kioskRoutes.post('/exit', rateLimit(10, 60_000, { identity: perKiosk, bucket: 'kiosk-exit' }), validate('json', KioskExitBody), (c) =>
  c.json(exitKiosk(c.get('kiosk'), c.req.valid('json'))),
);
