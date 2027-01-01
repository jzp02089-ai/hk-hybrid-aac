import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';

const ORT_WASM_FILE_RE = /^ort-wasm.*\.(wasm|mjs)$/;
const ORT_BUNDLE_WASM_RE = /(^|\/)ort-wasm.*\.wasm$/i;

function hasOrtAssets(dir: string): boolean {
  try {
    return existsSync(dir) && readdirSync(dir).some((name) => ORT_WASM_FILE_RE.test(name));
  } catch {
    return false;
  }
}

/**
 * Dynamically locates `onnxruntime-web/dist` without relying on
 * `onnxruntime-web/package.json` (which modern `exports` maps may omit).
 * Keeps all ORT runtime binaries served from the app's own origin (`/ort/`).
 */
function resolveOrtDistDir(): string | null {
  const cwd = process.cwd();
  const candidates: string[] = [
    join(cwd, 'node_modules', 'onnxruntime-web', 'dist'),
    join(cwd, 'node_modules', '@huggingface', 'transformers', 'node_modules', 'onnxruntime-web', 'dist'),
    join(cwd, 'node_modules', '@huggingface', 'transformers', 'dist'),
  ];

  const rootRequire = createRequire(import.meta.url);
  for (const specifier of ['onnxruntime-web', 'onnxruntime-web/webgpu']) {
    try {
      candidates.push(dirname(rootRequire.resolve(specifier)));
    } catch {
      // Try next resolution strategy.
    }
  }

  try {
    const transformersEntry = rootRequire.resolve('@huggingface/transformers');
    const transformersRequire = createRequire(transformersEntry);
    for (const specifier of ['onnxruntime-web', 'onnxruntime-web/webgpu']) {
      try {
        candidates.push(dirname(transformersRequire.resolve(specifier)));
      } catch {
        // Try next resolution strategy.
      }
    }
  } catch {
    // Dependency not installed yet.
  }

  for (const dir of candidates) {
    if (hasOrtAssets(dir)) {
      return dir;
    }
  }
  return null;
}

/**
 * Removes raw `ort-wasm*.wasm` binaries from worker/main Rollup bundles so
 * Cloudflare Pages' 25 MiB per-file limit is never exceeded by uncompressed WASM.
 */
function createStripOrtWasmPlugin(): Plugin {
  return {
    name: 'strip-ort-wasm-from-bundle',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const fileName of Object.keys(bundle)) {
        if (ORT_BUNDLE_WASM_RE.test(fileName)) {
          delete bundle[fileName];
        }
      }
    },
  };
}

/**
 * Serves `/ort/*` directly from `node_modules` in dev, and emits `.mjs` plus
 * gzip-compressed `.wasm.bin` files into `dist/ort/` during `generateBundle`
 * (before `vite-plugin-pwa` / Workbox scans the output directory).
 */
function createOrtOfflineAssetsPlugin(
  ortDistDir: string | null,
  ortAssetFiles: string[],
  isBuild: boolean,
): Plugin {
  return {
    name: 'ort-offline-assets',
    enforce: 'post',
    configureServer(server) {
      if (!ortDistDir) {
        return;
      }
      server.middlewares.use('/ort', (req, res, next) => {
        const rawPath = (req.url ?? '/').split('?')[0].split('#')[0];
        let decodedPath: string;
        try {
          decodedPath = decodeURIComponent(rawPath);
        } catch {
          next();
          return;
        }
        const fileName = decodedPath.replace(/^\/+/, '');
        if (!fileName || fileName.includes('/') || fileName.includes('..') || !ORT_WASM_FILE_RE.test(fileName)) {
          next();
          return;
        }
        const filePath = join(ortDistDir, fileName);
        if (!existsSync(filePath)) {
          next();
          return;
        }
        res.setHeader(
          'Content-Type',
          fileName.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8',
        );
        res.end(readFileSync(filePath));
      });
    },
    generateBundle(_options, bundle) {
      for (const fileName of Object.keys(bundle)) {
        if (ORT_BUNDLE_WASM_RE.test(fileName)) {
          delete bundle[fileName];
        }
      }

      if (!isBuild) {
        return;
      }

      if (!ortDistDir || ortAssetFiles.length === 0) {
        console.warn('[ort-offline-assets] WARNING: Could not locate onnxruntime-web/dist; /ort/ assets were not emitted.');
        return;
      }

      for (const fileName of ortAssetFiles) {
        const raw = readFileSync(join(ortDistDir, fileName));
        if (fileName.endsWith('.wasm')) {
          const gz = gzipSync(raw, { level: 9 });
          this.emitFile({
            type: 'asset',
            fileName: `ort/${fileName}.bin`,
            source: new Uint8Array(gz),
          });
          console.log(
            `[ort-offline-assets] ort/${fileName}.bin (${(raw.byteLength / (1024 * 1024)).toFixed(2)} MiB -> ${(gz.byteLength / (1024 * 1024)).toFixed(2)} MiB gzip)`,
          );
        } else {
          this.emitFile({
            type: 'asset',
            fileName: `ort/${fileName}`,
            source: new Uint8Array(raw),
          });
          console.log(`[ort-offline-assets] ort/${fileName} (${(raw.byteLength / 1024).toFixed(1)} KiB)`);
        }
      }
    },
    writeBundle(options) {
      if (!options.dir) {
        return;
      }
      const assetsDir = join(options.dir, 'assets');
      if (!existsSync(assetsDir)) {
        return;
      }
      for (const name of readdirSync(assetsDir)) {
        if (/^ort-wasm.*\.wasm$/i.test(name)) {
          rmSync(join(assetsDir, name), { force: true });
        }
      }
    },
  };
}

export default defineConfig(({ command }) => {
  const isBuild = command === 'build';
  const ortDistDir = resolveOrtDistDir();
  const ortAssetFiles = ortDistDir
    ? readdirSync(ortDistDir)
        .filter((name) => ORT_WASM_FILE_RE.test(name))
        .sort()
    : [];
  const gzippedWasmFiles = isBuild ? ortAssetFiles.filter((name) => name.endsWith('.wasm')) : [];

  return {
    define: {
      __ORT_GZIPPED_WASM_FILES__: JSON.stringify(gzippedWasmFiles),
    },
    plugins: [
      react(),
      tailwindcss(),
      createOrtOfflineAssetsPlugin(ortDistDir, ortAssetFiles, isBuild),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['icons/icon.svg', 'icons/icon-maskable.svg'],
        manifest: {
          name: '粵語溝通板 Hybrid AAC',
          short_name: '粵語溝通板',
          lang: 'zh-HK',
          start_url: '/',
          scope: '/',
          description: '離線混合式輔助溝通應用程式（香港粵語）',
          theme_color: '#0f172a',
          background_color: '#0f172a',
          display: 'standalone',
          icons: [
            {
              src: 'icons/icon.svg',
              sizes: 'any',
              type: 'image/svg+xml',
              purpose: 'any',
            },
            {
              src: 'icons/icon-maskable.svg',
              sizes: 'any',
              type: 'image/svg+xml',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,wasm,mjs,bin}', 'ort/*.{mjs,bin}'],
          maximumFileSizeToCacheInBytes: 32 * 1024 * 1024,
          navigateFallbackDenylist: [/^\/ort\//],
          runtimeCaching: [
            {
              urlPattern: ({ url }) =>
                /(^|\.)huggingface\.co$/.test(url.hostname) ||
                /^cdn-lfs.*\.(hf|huggingface)\.co$/.test(url.hostname),
              handler: 'CacheFirst',
              options: {
                cacheName: 'slm-model-weights',
                rangeRequests: true,
                cacheableResponse: { statuses: [0, 200, 206] },
              },
            },
          ],
        },
      }),
    ],
    worker: {
      format: 'es',
      plugins: () => [createStripOrtWasmPlugin()],
    },
    optimizeDeps: { exclude: ['onnxruntime-web'] },
    resolve: { alias: { '@': resolve(process.cwd(), 'src') } },
    test: {
      environment: 'node',
      globals: false,
      include: ['src/**/*.test.ts'],
    },
  };
});
