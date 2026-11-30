/// <reference lib="webworker" />
/**
 * Emitted as `sw.js` instead of the normal worker when a build sets
 * VITE_PWA_DISABLED=true. Browsers pick it up on their next update check,
 * even from a tab whose old worker is still serving a cached shell: it takes
 * over immediately, deletes every Riviamigo cache, and unregisters itself, so
 * the next navigation goes straight to the network.
 */
import { OWNED_CACHE_PREFIX } from '../src/pwa/serviceWorkerRouting';

declare const self: ServiceWorkerGlobalScope;

self.addEventListener('install', () => {
  void self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name.startsWith(OWNED_CACHE_PREFIX)).map((name) => caches.delete(name)));
      await self.registration.unregister();
    })()
  );
});
