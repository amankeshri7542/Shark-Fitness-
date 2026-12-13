import type { Context, MiddlewareHandler } from 'hono';
import { AppError } from '../lib/errors.js';

/**
 * A request-body cap counted while the body streams in (P09-SEC-02), so a
 * chunked request with no Content-Length cannot make a reader buffer more than
 * `maxSize` bytes.
 *
 * This replaces `hono/body-limit` on every capped route (API-wide, webhook,
 * roster import, the two uploads), because
 * that one's refusal only survived when nothing between it and the response
 * looked at the error. It fails the body stream with a private
 * `BodyLimitError` and turns that into a 413 afterwards, and only if that
 * error is still the last one the request raised. The two ordinary ways of
 * reading a body both lost it:
 *
 * - the JSON validator catches *any* failure to read the body and throws
 *   "Malformed JSON" instead, so an over-size chunked body to a validated
 *   route was answered 422 "The request body is not valid JSON.";
 * - a handler that reads the body itself (the Razorpay webhook's
 *   `c.req.text()`) let the unknown `BodyLimitError` reach `app.onError`
 *   first, which reported a server exception to the team before the 413
 *   replaced its 500. Anyone on the internet could send that.
 *
 * Here the stream fails with the 413 AppError itself, and the cap remembers
 * that it refused this request: `errorHandler` answers with that refusal
 * whatever a reader turned the failure into, and the cap answers with it
 * after the handler if no error reached `errorHandler` at all (a handler
 * that caught the failure and answered on its own).
 */
const refusals = new WeakMap<Context, AppError>();

/** The 413 a body cap gave this request, if one did. */
export function bodyLimitRefusal(c: Context): AppError | undefined {
  return refusals.get(c);
}

export function streamedBodyLimit(options: { maxSize: number; message: string }): MiddlewareHandler {
  const tooLarge = () => new AppError('PAYLOAD_TOO_LARGE', options.message);
  return async (c, next) => {
    const body = c.req.raw.body;
    if (!body) return next();

    // Node frames a body by its Content-Length, so a declared size is the
    // size that will arrive: refuse it before anything reads a byte.
    const declared = c.req.raw.headers.get('content-length');
    if (declared !== null) {
      if (Number.parseInt(declared, 10) > options.maxSize) throw tooLarge();
      return next();
    }

    const source = body.getReader();
    let size = 0;
    // Pulled only when a reader asks (highWaterMark 0), so what is counted is
    // what was read, not whatever a prefetch happened to buffer.
    const capped = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          const { done, value } = await source.read();
          if (done) {
            controller.close();
            return;
          }
          size += value.byteLength;
          if (size > options.maxSize) {
            // Caps nest (this API-wide one, then the webhook's own): the
            // first one to refuse is the answer.
            const refusal = refusals.get(c) ?? tooLarge();
            refusals.set(c, refusal);
            controller.error(refusal);
            return;
          }
          controller.enqueue(value);
        },
      },
      { highWaterMark: 0 },
    );
    c.req.raw = new Request(c.req.raw, { body: capped, duplex: 'half' } as RequestInit);

    await next();

    const refusal = refusals.get(c);
    if (refusal && c.res.status !== refusal.status) throw refusal;
  };
}
