/* POS app-shell service worker (pos-shell-v2).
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
const CACHE_NAME = 'pos-shell-v2';
const SHELL_URLS = ['/', '/index.html'];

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

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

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
