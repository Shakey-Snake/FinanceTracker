/* Finance Tracker service worker.
 *
 * - App shell: network-first, falling back to the cached shell so the app opens offline.
 * - Hashed build assets (/assets/*): cache-first (they never change).
 * - A read-only set of API GETs: network-first, falling back to the last good response,
 *   so you can still look at balances/budgets/recent transactions when the PC is off.
 * - Writes (POST/PATCH/DELETE) are never cached or queued: offline is read-only.
 *
 * Cached API data is deleted when you tap "Lock" (see src/lib/pwa.ts).
 */
const VERSION = 'v2';
const CACHE_PREFIX = 'finance-tracker-';
const SHELL_CACHE = `${CACHE_PREFIX}shell-${VERSION}`;
// v2: older servers could answer a missing script with the app page; drop anything cached then.
const ASSET_CACHE = `${CACHE_PREFIX}assets-v2`;
const API_CACHE = `${CACHE_PREFIX}api-${VERSION}`;
const KEEP = new Set([SHELL_CACHE, ASSET_CACHE, API_CACHE]);

const SHELL_URLS = ['/', '/manifest.webmanifest', '/favicon.svg', '/icons/icon-192.png'];

/** API reads worth keeping for offline viewing. */
const OFFLINE_API = [
  '/api/auth/status',
  '/api/dashboard',
  '/api/accounts',
  '/api/budgets',
  '/api/categories',
  '/api/tags',
  '/api/rules',
  '/api/sync/status',
  '/api/health',
  '/api/transactions',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((c) => c.addAll(SHELL_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((n) => n.startsWith(CACHE_PREFIX) && !KEEP.has(n))
            .map((n) => caches.delete(n)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function offlineJson() {
  return new Response(JSON.stringify({ error: 'Offline', code: 'OFFLINE' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' },
  });
}

function cacheableApi(url) {
  if (!OFFLINE_API.some((p) => url.pathname === p)) return false;
  // Only the first page of transactions; deeper pages aren't worth the storage.
  return !(url.pathname === '/api/transactions' && url.searchParams.has('cursor'));
}

async function networkFirst(request, cacheName, fallback) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch {
    return (await cache.match(request)) ?? fallback();
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(async (res) => {
          if (res.ok) (await caches.open(SHELL_CACHE)).put('/', res.clone());
          return res;
        })
        .catch(async () => (await caches.match('/')) ?? Response.error()),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.open(ASSET_CACHE).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const res = await fetch(request);
        // Never keep a page in place of a script or stylesheet.
        const isHtml = (res.headers.get('Content-Type') ?? '').includes('text/html');
        if (res.ok && !isHtml) cache.put(request, res.clone());
        return res;
      }),
    );
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    if (cacheableApi(url)) event.respondWith(networkFirst(request, API_CACHE, offlineJson));
    return;
  }

  event.respondWith(networkFirst(request, SHELL_CACHE, () => Response.error()));
});

// --- Push notifications ------------------------------------------------------------------
// The server sends { title, body, url, tag } (encrypted end to end by the Web Push protocol).

self.addEventListener('push', (event) => {
  let data = { title: 'Finance Tracker', body: '', url: '/', tag: 'general' };
  try {
    data = { ...data, ...event.data.json() };
  } catch {
    /* not JSON: show the defaults */
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url: data.url },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      // Reuse an open window if there is one.
      for (const client of clients) {
        if ('focus' in client) {
          client.navigate(url);
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
