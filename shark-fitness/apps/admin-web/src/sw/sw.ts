/// <reference lib="webworker" />
/**
 * The staff console's service worker (scope /admin/).
 *
 * It exists to make the console installable on reception tablets and to
 * start fast. It precaches the shell (HTML, JS, CSS, fonts, icons) and
 * nothing else: every API call goes to the network, and every page load asks
 * the network first, because a console showing yesterday's occupancy or a
 * stale member record is worse than one that says it is offline. Without a
 * connection a navigation gets offline.html.
 *
 * The one exception is the front desk (S05): the Floor screen and the
 * self-scan kiosk keep working with no connection, recording attempts in the
 * browser's own queue (src/lib/desk-outbox.ts) and saying plainly that they are
 * offline. A navigation to either, with the network down, gets the cached
 * shell (index.html) instead of offline.html; the screen code it needs comes
 * from the asset cache below, filled on the last online visit. Neither screen
 * shows server data it did not just fetch, apart from the roster the desk saved
 * for offline search, which it labels as saved.
 *
 * API responses are never cached here: the API is another path (/v1), outside
 * this worker's routes, and nothing below stores a /v1 response.
 *
 * Its scope is /admin/, so it never sees the member app (/app/) or the API.
 */
import { cleanupOutdatedCaches, matchPrecache, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<{ url: string; revision: string | null }> };

const OFFLINE = '/admin/offline.html';
const SHELL = '/admin/index.html';
/** Hashed build files fetched while online (screens load on demand). */
const ASSETS_CACHE = 'shark-admin-assets-v1';
/** The pages that work offline: the front desk and the kiosk. */
const OFFLINE_PAGES = /^\/admin\/(floor|kiosk)\/?$/;

cleanupOutdatedCaches();
// No directory index (an empty name): a request for /admin/ is never answered from the
// precache, it goes to the network (or the offline page) like every page.
precacheAndRoute(self.__WB_MANIFEST, { directoryIndex: '' });

registerRoute(
  new NavigationRoute(async ({ request, url }) => {
    try {
      return await fetch(request);
    } catch {
      if (OFFLINE_PAGES.test(url.pathname)) {
        const shell = await matchPrecache(SHELL);
        if (shell) return shell;
      }
      return (await matchPrecache(OFFLINE)) ?? Response.error();
    }
  }),
);

// Hashed build files under /admin/assets/ never change under one name, so
// the copy from the last online visit is as good as the network's. Only
// same-origin GETs that came back 200 are kept.
registerRoute(
  ({ request, url }) => request.method === 'GET' && url.origin === self.location.origin && url.pathname.startsWith('/admin/assets/'),
  async ({ request }) => {
    const cache = await caches.open(ASSETS_CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.status === 200 && response.type === 'basic') await cache.put(request, response.clone());
    return response;
  },
);

// Shell only: a new build installs straight away. It does not claim open
// pages; the next navigation picks it up, so nobody's screen reloads under them.
self.addEventListener('install', () => void self.skipWaiting());

// A new build's screens have new names: drop the old build's files, so the
// cache holds one build. The desk refills it on its next online visit.
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.delete(ASSETS_CACHE).then(() => undefined));
});
