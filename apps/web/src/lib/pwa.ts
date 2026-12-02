// Service worker registration and offline cache helpers.

/** Must match CACHE_PREFIX in public/sw.js. */
const CACHE_PREFIX = 'finance-tracker-';

export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err: unknown) => {
      console.warn('Service worker registration failed', err);
    });
  });
}

/** Drop cached financial data (on lock/logout) so it isn't left on the device. */
export async function clearOfflineCache() {
  if (typeof caches === 'undefined') return;
  const names = await caches.keys();
  await Promise.all(
    names.filter((n) => n.startsWith(`${CACHE_PREFIX}api`)).map((n) => caches.delete(n)),
  );
}
