// Bump CACHE_NAME on every release that changes web assets, otherwise
// returning users keep being served the previous cache-first copy.
const CACHE_NAME = 'salah-tracker-2.0-v2';
const ASSETS = [
  './',
  './index.html',
  './auth.js',
  './prayer-core.js',
  './ui-components.js',
  './alpine.min.js',
  './icon.png',
  './manifest.json'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.map((k) => k !== CACHE_NAME && caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  // Only handle GETs; let writes (e.g. Drive API) go straight to network.
  if (e.request.method !== 'GET') return;
  // Let cross-origin requests (Google Drive, fonts, GIS) use the network
  // directly instead of being answered with a cached HTML fallback.
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;

  e.respondWith(
    caches.match(e.request).then((cached) => {
      const network = fetch(e.request).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(e.request, copy));
        }
        return res;
      }).catch(() => cached || caches.match('./index.html'));
      // Stale-while-revalidate: serve cache instantly, refresh in background.
      return cached || network;
    })
  );
});
