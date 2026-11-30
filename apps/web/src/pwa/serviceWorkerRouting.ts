/**
 * Request routing rules for the Riviamigo service worker.
 *
 * Kept free of DOM and worker globals so the same module is bundled into
 * `sw.js` and unit-tested in jsdom. The worker only ever serves the static
 * application shell and build assets from its caches; API traffic, sockets,
 * and anything cross-origin always go straight to the network.
 */

export const PRECACHE_PREFIX = 'riviamigo-precache-';
export const RUNTIME_CACHE = 'riviamigo-runtime-v1';
/**
 * Hashed assets of the build before the active one. Tabs still running that
 * build after another tab applied an update keep loading their lazy chunks
 * from here, even once a deploy has removed them from the server. Replaced on
 * every activation, so it never holds more than one older build.
 */
export const PREVIOUS_ASSETS_CACHE = 'riviamigo-previous-assets';
/** Every cache this worker owns; the kill-switch worker deletes these. */
export const OWNED_CACHE_PREFIX = 'riviamigo-';
export const SHELL_URL = '/index.html';

export type ServiceWorkerRoute =
  /** Not handled by the worker; the browser performs the request normally. */
  | 'bypass'
  /** Document navigation: network first, cached shell only when unreachable. */
  | 'navigation'
  /** Content-hashed Vite output: cache first. */
  | 'immutable-asset'
  /** Unhashed public files (icons, brand art, packaged vehicle fallbacks). */
  | 'static-asset';

export interface RoutableRequest {
  url: string;
  method: string;
  mode: string;
  /** `Request.destination`; empty for fetch()/XHR. */
  destination?: string;
}

/**
 * Server-owned path prefixes. These never use worker caches: their responses
 * are authenticated, user-specific, or live, and must fail honestly offline so
 * the app can show its own offline state.
 */
const NETWORK_ONLY_PREFIXES = ['/v1/', '/v2/', '/health'];

const STATIC_ASSET_PATTERN =
  /^\/(?:[^/]+\.(?:svg|png|webp|ico|webmanifest)|pwa\/[^/]+\.png|vehicle-images\/fallbacks\/.+\.(?:webp|png|json))$/;

export function classifyRequest(request: RoutableRequest, origin: string): ServiceWorkerRoute {
  if (request.method !== 'GET') return 'bypass';

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return 'bypass';
  }
  if (url.origin !== origin) return 'bypass';

  const path = url.pathname;
  if (NETWORK_ONLY_PREFIXES.some((prefix) => path === prefix.replace(/\/$/, '') || path.startsWith(prefix))) {
    return 'bypass';
  }
  // The worker script itself is fetched by the browser's update check.
  if (path === '/sw.js') return 'bypass';

  if (request.mode === 'navigate') return 'navigation';
  if (path.startsWith('/assets/') && !path.endsWith('.map')) return 'immutable-asset';
  if (STATIC_ASSET_PATTERN.test(path)) return 'static-asset';
  return 'bypass';
}

export interface ShellCandidate {
  ok: boolean;
  status: number;
  redirected: boolean;
  type: string;
  contentType: string | null;
}

/**
 * Accept a fetched document as the offline shell only when it is this build's
 * own `index.html`. A reverse proxy's sign-in page or an error page must never
 * be cached as the app, so the body has to reference this build's entry chunk.
 */
export function isUsableShellResponse(candidate: ShellCandidate, body: string, entryPath: string): boolean {
  if (!candidate.ok || candidate.status !== 200 || candidate.redirected) return false;
  if (candidate.type !== 'basic' && candidate.type !== 'default') return false;
  if (!candidate.contentType?.toLowerCase().includes('text/html')) return false;
  return entryPath.length > 0 && body.includes(entryPath);
}

const IMMUTABLE_ASSET_TYPES = /^(?:text\/css|(?:text|application)\/javascript|font\/|application\/font|application\/x-font|application\/octet-stream)/i;
const STATIC_ASSET_TYPES = /^(?:image\/|application\/(?:manifest\+)?json)/i;

/**
 * Store a fetched asset only when it is the asset itself: a same-origin,
 * unredirected 200 of the expected media type. A proxy's sign-in page or the
 * SPA's HTML fallback for a missing file must never be cached as an asset.
 */
export function isCacheableAssetResponse(
  candidate: ShellCandidate,
  route: Extract<ServiceWorkerRoute, 'immutable-asset' | 'static-asset'>
): boolean {
  if (!candidate.ok || candidate.status !== 200 || candidate.redirected) return false;
  if (candidate.type !== 'basic' && candidate.type !== 'default') return false;
  const contentType = candidate.contentType ?? '';
  return route === 'immutable-asset'
    ? IMMUTABLE_ASSET_TYPES.test(contentType)
    : STATIC_ASSET_TYPES.test(contentType);
}

/** Caches that belong to the worker but not to the active build. */
export function staleCacheNames(cacheNames: readonly string[], activePrecache: string): string[] {
  return cacheNames.filter(
    (name) => name.startsWith(PRECACHE_PREFIX) && name !== activePrecache
  );
}

export interface PrecacheManifest {
  /** Changes whenever any precached file changes. */
  version: string;
  /** Root-relative URL of the entry chunk referenced by `index.html`. */
  entry: string;
  /** Root-relative URLs fetched and stored on install. */
  urls: string[];
}

export function precacheName(manifest: Pick<PrecacheManifest, 'version'>): string {
  return `${PRECACHE_PREFIX}${manifest.version}`;
}

/** Message the page posts to a waiting worker after the user accepts an update. */
export const SKIP_WAITING_MESSAGE = 'riviamigo:skip-waiting';
