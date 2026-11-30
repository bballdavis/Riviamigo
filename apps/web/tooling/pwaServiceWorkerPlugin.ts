/// <reference types="node" />
/**
 * Emits `sw.js` for production builds.
 *
 * The worker source (`sw/service-worker.ts`) is bundled with esbuild and given
 * this build's precache manifest: every emitted JS/CSS/font asset plus the
 * public icons and brand art the shell needs offline. The manifest version is
 * a hash over all precached content, so any deploy that changes what the shell
 * loads produces a new worker and a new update prompt. Development builds do
 * not register a worker, so the plugin only runs for `vite build`.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { build as esbuild } from 'esbuild';
import type { Plugin, ResolvedConfig } from 'vite';
import type { PrecacheManifest } from '../src/pwa/serviceWorkerRouting';

const PRECACHE_ASSET_PATTERN = /\.(?:js|css|woff2?|ttf|otf)$/;
/** Public files the shell renders without a network: icons, wordmarks, manifest. */
const PUBLIC_PRECACHE_PATTERN = /^(?:[^/]+\.(?:svg|webmanifest)|pwa\/[^/]+\.png)$/;

function listFiles(root: string, dir = ''): string[] {
  const absolute = path.join(root, dir);
  return readdirSync(absolute).flatMap((entry) => {
    const relative = dir ? `${dir}/${entry}` : entry;
    return statSync(path.join(root, relative)).isDirectory() ? listFiles(root, relative) : [relative];
  });
}

export function pwaServiceWorkerPlugin(options: { entry: string }): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'riviamigo:pwa-service-worker',
    apply: 'build',
    enforce: 'post',
    configResolved(resolved) {
      config = resolved;
    },
    async generateBundle(_outputOptions, bundle) {
      const hash = createHash('sha256');
      const urls: string[] = [];
      let entry = '';

      for (const output of Object.values(bundle).sort((a, b) => a.fileName.localeCompare(b.fileName))) {
        if (output.type === 'chunk' && output.isEntry) entry = `/${output.fileName}`;
        if (output.fileName === 'index.html' && output.type === 'asset') {
          hash.update(output.source);
          continue;
        }
        if (!PRECACHE_ASSET_PATTERN.test(output.fileName)) continue;
        urls.push(`/${output.fileName}`);
        // Vite file names already carry a content hash.
        hash.update(output.fileName);
      }
      if (!entry) this.error('PWA: no entry chunk was emitted; cannot build the service worker.');

      const publicDir = config.publicDir;
      if (publicDir) {
        for (const file of listFiles(publicDir).sort()) {
          if (!PUBLIC_PRECACHE_PATTERN.test(file)) continue;
          urls.push(`/${file}`);
          hash.update(file);
          hash.update(readFileSync(path.join(publicDir, file)));
        }
      }

      const manifest: PrecacheManifest = {
        version: hash.digest('hex').slice(0, 16),
        entry,
        urls,
      };

      const result = await esbuild({
        entryPoints: [options.entry],
        bundle: true,
        write: false,
        format: 'iife',
        platform: 'browser',
        target: 'es2020',
        minify: true,
        legalComments: 'none',
        define: { __RM_PRECACHE_MANIFEST__: JSON.stringify(manifest) },
      });
      const output = result.outputFiles[0];
      if (!output) this.error('PWA: esbuild produced no service worker output.');

      this.emitFile({ type: 'asset', fileName: 'sw.js', source: output.text });
      config.logger.info(
        `[pwa] sw.js ${manifest.version}: ${urls.length} precached files, entry ${entry}`
      );
    },
  };
}
