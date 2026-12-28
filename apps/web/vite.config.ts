/// <reference types="node" />
import { defineConfig, mergeConfig } from 'vitest/config';
import { sharedVitestConfig } from '@riviamigo/config/vitest';
import react from '@vitejs/plugin-react';
import path from 'path';
import type { ServerResponse } from 'node:http';
import { pwaServiceWorkerPlugin } from './tooling/pwaServiceWorkerPlugin';

/**
 * Production nginx answers 502 when the API is down; Vite's proxy would answer
 * 500. Match production so the app's offline handling behaves the same in
 * `vite dev` and `vite preview` (see docs/frontend/pwa.md).
 */
function answerUnreachableApiAsGateway(proxy: {
  on: (event: 'error', listener: (error: Error, req: unknown, res: unknown) => void) => unknown;
}) {
  proxy.on('error', (_error, _req, res) => {
    const response = res as Partial<ServerResponse> | undefined;
    if (!response || typeof response.writeHead !== 'function' || response.headersSent) return;
    response.writeHead(502, { 'Content-Type': 'text/plain' });
    response.end?.('Bad gateway: the Riviamigo API is not reachable.');
  });
}

export default mergeConfig(
  sharedVitestConfig,
  defineConfig({
    envDir: path.resolve(__dirname, '../..'),
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      alias: {
        // Resolve Iconify to a synchronous test double before Vitest evaluates
        // the dashboard package. A setup-file mock can be bypassed by a
        // pre-bundled workspace dependency, leaving Iconify timers alive after
        // jsdom teardown on CI.
        '@iconify/react': path.resolve(__dirname, './src/test/mocks/iconify-react.ts'),
      },
      css: false,
      exclude: ['tests/e2e/**', 'node_modules/**', 'dist/**'],
      coverage: {
        provider: 'v8',
        reporter: ['text', 'html', 'lcov'],
        reportsDirectory: './coverage',
        include: ['src/routes/**/*.tsx', 'src/components/**/*.tsx'],
        thresholds: {
          // Keep the gate just below the current route/component aggregate. The
          // suite intentionally includes browser-only route shells and settings
          // branches that are covered by E2E rather than jsdom unit tests.
          statements: 69,
          branches: 55,
          functions: 50,
          lines: 69,
        },
      },
    },
    plugins: [
      react(),
      // Production builds emit sw.js; see docs/frontend/pwa.md.
      pwaServiceWorkerPlugin({
        entry: path.resolve(__dirname, './sw/service-worker.ts'),
        killSwitchEntry: path.resolve(__dirname, './sw/kill-switch-worker.ts'),
      }),
    ],
    // MapLibre v6 resolves its worker relative to the package module. Vite's
    // dependency optimizer moves the entry without the sibling worker, so keep
    // this package on the normal module path in development.
    optimizeDeps: {
      exclude: ['maplibre-gl'],
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
        '@riviamigo/dashboards/pageVisit': path.resolve(__dirname, '../../packages/dashboards/src/pageVisit.ts'),
        '@riviamigo/dashboards': path.resolve(__dirname, '../../packages/dashboards/src/index.ts'),
        '@riviamigo/hooks': path.resolve(__dirname, '../../packages/hooks/src/index.ts'),
        '@riviamigo/config/typescript/react.json': path.resolve(
          __dirname,
          '../../packages/config/typescript/react.json'
        ),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 5173,
      proxy: {
        '/v1/restore-runtime': {
          target: process.env.VITE_RESTORE_AGENT_URL ?? 'http://127.0.0.1:3002',
          changeOrigin: true,
        },
        '/v1': {
          target:
            process.env.VITE_API_URL ??
            process.env.VITE_RIVIAMIGO_API_BASE_URL ??
            'http://localhost:3001',
          changeOrigin: true,
          ws: true,
          configure: (proxy) => {
            answerUnreachableApiAsGateway(proxy);
            proxy.on('error', (error) => {
              const code = (error as NodeJS.ErrnoException).code;
              // During refresh/reconnect churn, backend-closed sockets can
              // produce noisy ECONNRESET events that are expected in dev.
              if (code === 'ECONNRESET') return;
              console.error('[vite] ws proxy error:', error);
            });
          },
        },
        '/v2': {
          target:
            process.env.VITE_API_URL ??
            process.env.VITE_RIVIAMIGO_API_BASE_URL ??
            'http://localhost:3001',
          changeOrigin: true,
          configure: answerUnreachableApiAsGateway,
        },
      },
    },
    build: {
      sourcemap: true,
      rollupOptions: {
        output: {
          manualChunks: (id) => {
            if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/'))
              return 'react-vendor';
            if (id.includes('node_modules/@tanstack/react-router/')) return 'router';
            if (id.includes('node_modules/@tanstack/react-query/')) return 'query';
          },
        },
      },
    },
  })
);
