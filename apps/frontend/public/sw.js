/* POS app-shell service worker (pos-shell-v3).
 *
 * Scope is deliberately narrow:
 * - cache-first for hashed static assets (JS/CSS/fonts/images under /assets),
 * - network-first for navigations, falling back to the cached app shell so
 *   the POS can at least boot while offline,
 * - API responses are NEVER cached here. Menu data lives in IndexedDB where
 *   the app controls freshness, and every other API response must come from
 *   the network or fail honestly.
 *
 * The previous worker (v1) was a self-unregistering stub; this version takes
 * over from it on update and deletes every other cache, so stale shells from
 * the retired build cannot survive.
 */
const CACHE_NAME = 'pos-shell-v3';
const SHELL_URLS = ['/', '/index.html', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          SHELL_URLS.map((url) =>
            fetch(url)
              .then((response) => (response.ok ? cache.put(url, response) : undefined))
              .catch(() => undefined)
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('sync', (event) => {
  if (event.tag === 'offline-outbox-sync') {
    // Wake the app shell so it can run its in-app flush (which owns the outbox).
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
        if (clients.length > 0) {
          clients.forEach((client) => {
            try {
              client.postMessage({ type: 'OFFLINE_OUTBOX_SYNC' });
            } catch {
              // ignore
            }
          });
          return undefined;
        }
        // No open POS window: open one; App boots startOfflineSync() which flushes.
        if (self.clients.openWindow) return self.clients.openWindow('/');
        return undefined;
      })
    );
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Immutable B2-backed media images: cache-first so menu/deal photos work offline.
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/media/')) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches
                .open(CACHE_NAME)
                .then((cache) => cache.put(request, copy))
                .catch(() => undefined);
            }
            return response;
          })
      )
    );
    return;
  }

  // API and cross-origin traffic (sockets, print agent, CDNs) is network-only.
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (url.pathname === '/sw.js') return;

  // Navigations: freshest shell when online, cached shell when offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.put('/index.html', copy))
            .catch(() => undefined);
          return response;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Hashed static assets are immutable: cache-first, then populate on miss.
  const isStaticAsset =
    url.pathname.startsWith('/assets/') ||
    ['script', 'style', 'image', 'font'].includes(request.destination);
  if (isStaticAsset) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches
                .open(CACHE_NAME)
                .then((cache) => cache.put(request, copy))
                .catch(() => undefined);
            }
            return response;
          })
      )
    );
  }
});
