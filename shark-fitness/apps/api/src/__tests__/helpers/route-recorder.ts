import { appendFileSync } from 'node:fs';

/**
 * Route coverage (P08). When SHARK_ROUTE_COVERAGE_LOG names a file, every
 * request the integration suite sends through the app (`app.request`, or a
 * real server built on `app.fetch`) is appended to it as one JSON line:
 * method, path, status and, for refusals, the error code and message.
 * `scripts/route-coverage.ts` resolves those requests to registered routes.
 *
 * Off by default, so ordinary `pnpm test` runs import nothing extra. Requests a
 * test file sends while it is being collected (before its first hook) are not
 * logged; behavioural tests send theirs from tests and hooks. A request
 * sent with `x-route-coverage: skip` is not logged: the authorization matrix
 * replays every admin route with lenient validation, and coverage should count
 * behavioural tests only.
 */
const log = process.env.SHARK_ROUTE_COVERAGE_LOG;

if (log) {
  const { beforeAll } = await import('vitest');
  // Attached in a hook, not here: a setup file runs before the test file, and
  // importing the app at this point would load it before a test has installed
  // its own module mocks (the authorization matrix swaps the validator for a
  // lenient one), silently changing what that test exercises.
  beforeAll(async () => {
    const { app } = await import('../../app.js');
    const current = app.fetch as typeof app.fetch & { recording?: true };
    if (current.recording) return;
    const record = async (request: Request, response: Response): Promise<void> => {
      if (request.headers.get('x-route-coverage') === 'skip') return;
      let code: string | undefined;
      let message: string | undefined;
      if (response.status >= 400 && (response.headers.get('content-type') ?? '').includes('json')) {
        try {
          const body = (await response.clone().json()) as { error?: { code?: string; message?: string } };
          code = body.error?.code;
          message = body.error?.message;
        } catch {
          /* not JSON after all */
        }
      }
      const line = { method: request.method, path: new URL(request.url).pathname, status: response.status, code, message };
      appendFileSync(log, `${JSON.stringify(line)}\n`);
    };
    const recorded = ((request: Request, ...rest: unknown[]) => {
      const result = (current as (request: Request, ...rest: unknown[]) => Response | Promise<Response>)(request, ...rest);
      return Promise.resolve(result).then(async (response) => {
        await record(request, response);
        return response;
      });
    }) as typeof app.fetch & { recording?: true };
    recorded.recording = true;
    app.fetch = recorded;
  });
}
