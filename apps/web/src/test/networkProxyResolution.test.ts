import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveApiBaseUrl } from '../../../../packages/hooks/src/api';
import { getWebSocketBaseUrl } from '../../../../packages/hooks/src/useVehicleStatus';

describe('network proxy URL resolution', () => {
  it('proxies both supported versioned REST roots in local and packaged deployments', () => {
    const viteConfig = readFileSync(resolve(process.cwd(), 'vite.config.ts'), 'utf8');
    const nginxConfig = readFileSync(resolve(process.cwd(), '../../compose/nginx/nginx.conf'), 'utf8');

    expect(viteConfig).toMatch(/['"]\/v1['"]\s*:/);
    expect(viteConfig).toMatch(/['"]\/v2['"]\s*:/);
    expect(nginxConfig).toMatch(/location\s+\^~\s+\/v1\//);
    expect(nginxConfig).toMatch(/location\s+\^~\s+\/v2\//);
  });

  it('lets history import files through at the API limit and keeps 10 MiB elsewhere', () => {
    const nginxConfig = readFileSync(resolve(process.cwd(), '../../compose/nginx/nginx.conf'), 'utf8');
    const v1Start = nginxConfig.search(/location\s+\^~\s+\/v1\/\s*\{/);
    const v2Start = nginxConfig.search(/location\s+\^~\s+\/v2\/\s*\{/);
    expect(v1Start).toBeGreaterThan(-1);
    // Nested inside `^~ /v1/`: a top-level regex location would never be consulted.
    const v1Block = nginxConfig.slice(v1Start, v2Start);
    const fileRoute = v1Block.match(
      /location\s+~\s+\^\/v1\/vehicles\/\[\^\/\]\+\/history-imports\/file\$\s*\{([^}]*)\}/,
    );
    expect(fileRoute?.[1]).toMatch(/client_max_body_size\s+64m;/);
    expect(nginxConfig).toMatch(/^\s{8}client_max_body_size\s+10m;/m);
  });

  it('keeps the SPA shell uncached and only caches existing Vite assets immutably', () => {
    const nginxConfig = readFileSync(resolve(process.cwd(), '../../compose/nginx/nginx.conf'), 'utf8');

    expect(nginxConfig).toMatch(
      /location\s+\^~\s+\/assets\/\s*\{[\s\S]*?try_files\s+\$uri\s+=404;[\s\S]*?expires\s+1y;[\s\S]*?add_header\s+Cache-Control\s+"public, max-age=31536000, immutable";/,
    );
    expect(nginxConfig).toMatch(
      /location\s+=\s+\/index\.html\s*\{[\s\S]*?try_files\s+\$uri\s+=404;[\s\S]*?expires\s+off;[\s\S]*?add_header\s+Cache-Control\s+"no-store, no-cache, must-revalidate";/,
    );
    expect(nginxConfig).toMatch(
      /location\s+\/\s*\{[\s\S]*?try_files\s+\$uri\s+\$uri\/\s+\/index\.html;[\s\S]*?add_header\s+Cache-Control\s+"no-store, no-cache, must-revalidate";/,
    );
    expect(nginxConfig).toMatch(
      /location\s+\^~\s+\/vehicle-images\/fallbacks\/\s*\{[\s\S]*?expires\s+1d;[\s\S]*?add_header\s+Cache-Control\s+"public, max-age=86400";/,
    );
    expect(nginxConfig).not.toMatch(/location\s+~\*\s+\\\.\(js\|css\|woff2\?/);
  });

  it('allows the optional browser release check through the SPA content security policy', () => {
    const nginxConfig = readFileSync(resolve(process.cwd(), '../../compose/nginx/nginx.conf'), 'utf8');

    for (const shellLocation of [/location\s+=\s+\/index\.html\s*\{([\s\S]*?)\n {8}\}/, /location\s+\/\s*\{([\s\S]*?)\n {8}\}/]) {
      const match = nginxConfig.match(shellLocation);
      expect(match?.[1]).toContain('add_header Content-Security-Policy');
      expect(match?.[1]).toContain('connect-src \'self\' https://api.github.com wss:');
    }
  });

  it('allows protected vehicle artwork object URLs through the SPA content security policy', () => {
    // Protected artwork is fetched with the bearer token and rendered from a
    // blob: object URL. Without blob: in img-src the browser rejects every
    // cached Rivian image and the UI silently drops to packaged fallbacks.
    const nginxConfig = readFileSync(resolve(process.cwd(), '../../compose/nginx/nginx.conf'), 'utf8');
    const apiRoutes = readFileSync(resolve(process.cwd(), '../api/src/routes/mod.rs'), 'utf8');

    for (const shellLocation of [/location\s+=\s+\/index\.html\s*\{([\s\S]*?)\n {8}\}/, /location\s+\/\s*\{([\s\S]*?)\n {8}\}/]) {
      const imgSrc = nginxConfig.match(shellLocation)?.[1]?.match(/img-src ([^;]+);/)?.[1];
      expect(imgSrc?.split(/\s+/)).toEqual(expect.arrayContaining(["'self'", 'blob:']));
    }
    expect(apiRoutes.match(/img-src ([^;]+);/)?.[1]?.split(/\s+/)).toEqual(expect.arrayContaining(["'self'", 'blob:']));
  });

  it('keeps REST calls same-origin for localhost browsers when VITE_API_URL targets localhost', () => {
    const baseUrl = resolveApiBaseUrl('http://localhost:3001', {
      hostname: 'localhost',
      origin: 'http://localhost:5173',
    });

    expect(baseUrl).toBe('');
  });

  it('keeps REST calls same-origin for remote browsers when VITE_API_URL targets localhost', () => {
    const baseUrl = resolveApiBaseUrl('http://localhost:3001', {
      hostname: '192.168.1.25',
      origin: 'http://192.168.1.25:5173',
    });

    expect(baseUrl).toBe('');
  });

  it('keeps websocket calls same-origin for remote browsers when VITE_WS_URL targets localhost', () => {
    const baseUrl = getWebSocketBaseUrl('http://localhost:3001', {
      hostname: '192.168.1.25',
      origin: 'http://192.168.1.25:5173',
    });

    expect(baseUrl).toBe('ws://192.168.1.25:5173');
  });

  it('keeps websocket calls same-origin for localhost browsers when VITE_WS_URL targets localhost', () => {
    const baseUrl = getWebSocketBaseUrl('http://localhost:3001', {
      hostname: 'localhost',
      origin: 'http://localhost:5173',
    });

    expect(baseUrl).toBe('ws://localhost:5173');
  });

  it('preserves explicit non-loopback API targets', () => {
    const baseUrl = resolveApiBaseUrl('http://192.168.1.50:3001', {
      hostname: '192.168.1.25',
      origin: 'http://192.168.1.25:5173',
    });

    expect(baseUrl).toBe('http://192.168.1.50:3001');
  });

  it('supports VITE_RIVIAMIGO_API_BASE_URL for websocket calls', () => {
    const baseUrl = getWebSocketBaseUrl('http://api.riviamigo.test', {
      hostname: 'riviamigo.test',
      origin: 'https://riviamigo.test',
    });

    expect(baseUrl).toBe('ws://api.riviamigo.test');
  });
});
