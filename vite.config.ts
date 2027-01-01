import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { normalizePath } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import { defineConfig } from 'vitest/config';

/**
 * Dynamically locates `onnxruntime-web/dist` so `ort-wasm*.{wasm,mjs}` can be
 * served from the app's own origin (`/ort/`) without any CDN access.
 * Falls back to resolving nested inside `@huggingface/transformers` if hoisted
 * differently. Returns `null` when dependencies are not installed yet.
 */
function resolveOrtDistDir(): string | null {
  const rootRequire = createRequire(import.meta.url);
  try {
    return join(dirname(rootRequire.resolve('onnxruntime-web/package.json')), 'dist');
  } catch {
    try {
      const transformersPkg = rootRequire.resolve('@huggingface/transformers/package.json');
      const transformersRequire = createRequire(transformersPkg);
      return join(dirname(transformersRequire.resolve('onnxruntime-web/package.json')), 'dist');
    } catch {
      return null;
    }
  }
}

const ortDistDir = resolveOrtDistDir();
const ortStaticCopyPlugin = ortDistDir
  ? viteStaticCopy({
      targets: [
        {
          src: normalizePath(relative(process.cwd(), join(ortDistDir, 'ort-wasm*.{wasm,mjs}'))),
          dest: 'ort',
          rename: { stripBase: true },
        },
      ],
    })
  : null;

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    ...(ortStaticCopyPlugin ? [ortStaticCopyPlugin] : []),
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
        globPatterns: ['**/*.{js,css,html,ico,png,svg,wasm,mjs}', 'ort/*.{wasm,mjs}'],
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
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  resolve: { alias: { '@': resolve(process.cwd(), 'src') } },
  test: {
    environment: 'node',
    globals: false,
    include: ['src/**/*.test.ts'],
  },
});
