import { describe, expect, it } from 'vitest';
import {
  classifyRequest,
  isCacheableAssetResponse,
  isUsableShellResponse,
  precacheName,
  staleCacheNames,
} from '../serviceWorkerRouting';

const origin = 'https://riviamigo.example';

function route(path: string, overrides: Partial<{ method: string; mode: string; url: string }> = {}) {
  return classifyRequest(
    { url: overrides.url ?? `${origin}${path}`, method: overrides.method ?? 'GET', mode: overrides.mode ?? 'cors' },
    origin
  );
}

describe('service worker routing', () => {
  it('never intercepts API, health, websocket, or worker-script requests', () => {
    expect(route('/v1/vehicles')).toBe('bypass');
    expect(route('/v1/auth/oidc/callback?code=abc', { mode: 'navigate' })).toBe('bypass');
    expect(route('/v2/themes')).toBe('bypass');
    expect(route('/v1/vehicles/live', { mode: 'websocket' })).toBe('bypass');
    expect(route('/health')).toBe('bypass');
    expect(route('/sw.js')).toBe('bypass');
  });

  it('bypasses non-GET and cross-origin requests', () => {
    expect(route('/assets/index-abc.js', { method: 'POST' })).toBe('bypass');
    expect(route('/', { url: 'https://api.github.com/repos/x/releases', mode: 'navigate' })).toBe('bypass');
    expect(route('/', { url: 'not a url' })).toBe('bypass');
  });

  it('routes document navigations network first', () => {
    expect(route('/', { mode: 'navigate' })).toBe('navigation');
    expect(route('/charging/123', { mode: 'navigate' })).toBe('navigation');
  });

  it('serves hashed build output cache first but leaves source maps alone', () => {
    expect(route('/assets/index-abc.js')).toBe('immutable-asset');
    expect(route('/assets/index-abc.css')).toBe('immutable-asset');
    expect(route('/assets/index-abc.js.map')).toBe('bypass');
  });

  it('caches public icons, brand art, and packaged vehicle fallbacks', () => {
    expect(route('/favicon.svg')).toBe('static-asset');
    expect(route('/manifest.webmanifest')).toBe('static-asset');
    expect(route('/pwa/pwa-192x192.png')).toBe('static-asset');
    expect(route('/vehicle-images/fallbacks/r1s/overview.webp')).toBe('static-asset');
    expect(route('/vehicle-images/fixtures/r1t/front.webp')).toBe('bypass');
  });
});

describe('offline shell validation', () => {
  const okCandidate = {
    ok: true,
    status: 200,
    redirected: false,
    type: 'basic',
    contentType: 'text/html; charset=utf-8',
  };
  const shell = '<script type="module" src="/assets/index-abc.js"></script>';

  it('accepts this build’s own index.html', () => {
    expect(isUsableShellResponse(okCandidate, shell, '/assets/index-abc.js')).toBe(true);
  });

  it('rejects a proxy sign-in page, redirects, errors, and other builds', () => {
    expect(isUsableShellResponse(okCandidate, '<html>Sign in</html>', '/assets/index-abc.js')).toBe(false);
    expect(isUsableShellResponse({ ...okCandidate, redirected: true }, shell, '/assets/index-abc.js')).toBe(false);
    expect(isUsableShellResponse({ ...okCandidate, ok: false, status: 502 }, shell, '/assets/index-abc.js')).toBe(false);
    expect(isUsableShellResponse({ ...okCandidate, type: 'opaqueredirect' }, shell, '/assets/index-abc.js')).toBe(false);
    expect(isUsableShellResponse({ ...okCandidate, contentType: 'application/json' }, shell, '/assets/index-abc.js')).toBe(false);
    expect(isUsableShellResponse(okCandidate, shell, '/assets/index-other.js')).toBe(false);
    expect(isUsableShellResponse(okCandidate, shell, '')).toBe(false);
  });
});

describe('cache housekeeping', () => {
  it('removes only superseded precaches', () => {
    const active = precacheName({ version: 'new' });
    expect(
      staleCacheNames(['riviamigo-precache-old', active, 'riviamigo-runtime-v1', 'other-app'], active)
    ).toEqual(['riviamigo-precache-old']);
  });
});

describe('runtime asset caching', () => {
  const asset = { ok: true, status: 200, redirected: false, type: 'basic', contentType: 'text/javascript' };

  it('stores real assets of the expected type', () => {
    expect(isCacheableAssetResponse(asset, 'immutable-asset')).toBe(true);
    expect(isCacheableAssetResponse({ ...asset, contentType: 'text/css; charset=utf-8' }, 'immutable-asset')).toBe(true);
    expect(isCacheableAssetResponse({ ...asset, contentType: 'image/svg+xml' }, 'static-asset')).toBe(true);
    expect(isCacheableAssetResponse({ ...asset, contentType: 'application/manifest+json' }, 'static-asset')).toBe(true);
  });

  it('refuses sign-in pages, SPA fallbacks, and redirects', () => {
    expect(isCacheableAssetResponse({ ...asset, contentType: 'text/html' }, 'immutable-asset')).toBe(false);
    expect(isCacheableAssetResponse({ ...asset, contentType: 'text/html' }, 'static-asset')).toBe(false);
    expect(isCacheableAssetResponse({ ...asset, redirected: true }, 'immutable-asset')).toBe(false);
    expect(isCacheableAssetResponse({ ...asset, ok: false, status: 404 }, 'immutable-asset')).toBe(false);
    expect(isCacheableAssetResponse({ ...asset, contentType: null }, 'static-asset')).toBe(false);
  });
});
