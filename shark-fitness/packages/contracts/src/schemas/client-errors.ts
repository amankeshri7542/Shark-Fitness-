import { z } from 'zod';
import {
  CLIENT_ERROR_KINDS,
  CLIENT_ERROR_MAX_MESSAGE,
  CLIENT_ERROR_MAX_ROUTE,
  CLIENT_ERROR_MAX_STACK,
  CLIENT_ERROR_SOURCES,
  type ClientErrorReportBody,
} from '../client/error-reporter.js';

/**
 * Browser error reports: the member app and the staff console send one to
 * POST /v1/client-errors when a screen crashes or an error escapes to the
 * window. Shared here so the API validates exactly what the apps send. The
 * reporter itself is Zod-free (client/error-reporter.ts) so the apps can load
 * it without Zod; it is re-exported here unchanged.
 */
export * from '../client/error-reporter.js';

export const ClientErrorReport = z
  .object({
    source: z.enum(CLIENT_ERROR_SOURCES),
    kind: z.enum(CLIENT_ERROR_KINDS),
    name: z.string().trim().min(1).max(120),
    message: z.string().max(CLIENT_ERROR_MAX_MESSAGE),
    stack: z.string().max(CLIENT_ERROR_MAX_STACK).optional(),
    /** The SPA route, e.g. /admin/members/mbr_123. The API collapses ids. */
    route: z.string().max(CLIENT_ERROR_MAX_ROUTE).optional(),
    /** The id the recovery screen shows, so support can find this report. */
    reference: z.string().regex(/^[A-Za-z0-9-]{8,40}$/),
    release: z.string().max(80).optional(),
  })
  .strict();
export type ClientErrorReport = z.infer<typeof ClientErrorReport>;

// The reporter's plain body type and the schema must describe the same object.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameShape: Same<ClientErrorReport, ClientErrorReportBody> = true;
void sameShape;
