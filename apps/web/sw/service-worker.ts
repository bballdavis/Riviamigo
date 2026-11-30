/// <reference lib="webworker" />
/**
 * Riviamigo service worker.
 *
 * Built by `tooling/pwaServiceWorkerPlugin.ts` into `dist/sw.js` with this
 * build's precache manifest injected as `__RM_PRECACHE_MANIFEST__`.
 *
 * Policy:
 * - Navigations go to the network first. The cached shell is used only when
 *   the network request fails outright, so a reverse proxy's sign-in redirect
 *   or a fresh deployment is never masked while the server is reachable.
 * - Content-hashed build assets are served cache first. Old chunks stay
 *   available to tabs that loaded an earlier build until the update applies.
 * - API, websocket, health, and cross-origin requests are never intercepted.
 * - A new worker waits until the page asks it to take over, so a running tab
 *   never swaps builds underneath the user.
 */
import {
  RUNTIME_CACHE,
  SHELL_URL,
  SKIP_WAITING_MESSAGE,
  classifyRequest,
  isUsableShellResponse,
  precacheName,
  staleCacheNames,
  type PrecacheManifest,
} from '../src/pwa/serviceWorkerRouting';

declare const self: ServiceWorkerGlobalScope;
declare const __RM_PRECACHE_MANIFEST__: PrecacheManifest;

const manifest = __RM_PRECACHE_MANIFEST__;
const PRECACHE = precacheName(manifest);

async function precacheShell(cache: Cache) {
  const response = await fetch(SHELL_URL, { cache: 'reload', credentials: 'same-origin' });
  const body = await response.clone().text();
  const usable = isUsableShellResponse(
    {
      ok: response.ok,
      status: response.status,
      redirected: response.redirected,
      type: response.type,
      contentType: response.headers.get('content-type'),
    },
    body,
    manifest.entry
  );
  if (!usable) {
    // Abort install; the browser retries on the next navigation.
    throw new Error('The application shell did not match this build.');
  }
  await cache.put(SHELL_URL, response);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(PRECACHE);
      await precacheShell(cache);
      await cache.addAll(
        manifest.urls.map((url) => new Request(url, { cache: 'reload', credentials: 'same-origin' }))
      );
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(staleCacheNames(names, PRECACHE).map((name) => caches.delete(name)));
      // Navigation preload stays off: it would issue a second request for
      // navigations this worker deliberately bypasses, such as the
      // single-use OIDC callback under /v1/.
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if ((event.data as { type?: unknown } | null)?.type === SKIP_WAITING_MESSAGE) {
    void self.skipWaiting();
  }
});

async function fromPrecache(request: Request | string) {
  const cache = await caches.open(PRECACHE);
  return cache.match(request);
}

async function handleNavigation(event: FetchEvent): Promise<Response> {
  try {
    return await fetch(event.request);
  } catch (error) {
    const shell = await fromPrecache(SHELL_URL);
    if (shell) return shell;
    throw error;
  }
}

async function handleImmutableAsset(request: Request): Promise<Response> {
  const cached = (await fromPrecache(request)) ?? (await caches.match(request));
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') {
    const cache = await caches.open(RUNTIME_CACHE);
    await cache.put(request, response.clone());
  }
  return response;
}

async function handleStaticAsset(event: FetchEvent): Promise<Response> {
  const { request } = event;
  const cached = (await fromPrecache(request)) ?? (await caches.match(request, { cacheName: RUNTIME_CACHE }));
  const network = fetch(request)
    .then(async (response) => {
      if (response.ok && response.type === 'basic') {
        const cache = await caches.open(RUNTIME_CACHE);
        await cache.put(request, response.clone());
      }
      return response;
    });
  if (cached) {
    // Revalidate in the background; the cached copy answers immediately.
    event.waitUntil(network.then(() => undefined, () => undefined));
    return cached;
  }
  return network;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const route = classifyRequest(
    { url: request.url, method: request.method, mode: request.mode, destination: request.destination },
    self.location.origin
  );
  switch (route) {
    case 'navigation':
      event.respondWith(handleNavigation(event));
      return;
    case 'immutable-asset':
      event.respondWith(handleImmutableAsset(request));
      return;
    case 'static-asset':
      event.respondWith(handleStaticAsset(event));
      return;
    case 'bypass':
      return;
  }
});
