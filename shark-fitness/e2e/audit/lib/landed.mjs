/**
 * Did Lighthouse score the page it was asked for? (S12, K-160.)
 *
 * A signed-in screen whose session did not reach the browser redirects to
 * sign-in in the client, and Lighthouse then scores the sign-in screen under
 * the signed-in page's name. Its report says where the page ended up:
 * `finalDisplayedUrl` (Lighthouse 10 and later), `finalUrl` before that.
 * Pure function; unit-tested in audit/test/landed.test.mjs.
 */

import { URL } from 'node:url';

/** `/app/` and `/app` are the same screen; `/` stays `/`. */
function normalise(pathname) {
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

/**
 * `null` when the report ended on the requested path (query and fragment
 * ignored), otherwise a one-line reason for the audit's record.
 *
 * @param {string} requestedPath the route's path under the origin, e.g. `/app/book`
 * @param {{ finalDisplayedUrl?: string, finalUrl?: string }} report a Lighthouse result (LHR)
 * @returns {string | null}
 */
export function wrongPage(requestedPath, report) {
  const final = report?.finalDisplayedUrl ?? report?.finalUrl;
  if (typeof final !== 'string' || final === '') return `Lighthouse's report names no final URL, so the page it scored is unknown (asked for ${requestedPath})`;
  let landed;
  try {
    landed = new URL(final);
  } catch {
    return `Lighthouse's final URL "${final}" is not a URL (asked for ${requestedPath})`;
  }
  const wanted = normalise(new URL(requestedPath, landed.origin).pathname);
  const got = normalise(landed.pathname);
  if (got === wanted) return null;
  const signIn = /\/sign-in$/.test(got) && !/\/sign-in$/.test(wanted);
  return `measured the wrong page: asked for ${wanted}, Lighthouse ended on ${got}${landed.search}${signIn ? ' (signed out: the saved session did not reach the browser)' : ''}`;
}
