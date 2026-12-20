import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [
    react(),
    {
      name: 'pwa-development-worker',
      configureServer(server) {
        server.middlewares.use('/sw.js', async (_request, response) => {
          try {
            const source = await readFile(
              process.env.BOT_E2E_BUILD === '1'
                ? new URL('../../.test-artifacts/sw.js', import.meta.url)
                : new URL('./dist/sw.js', import.meta.url),
            );
            response.setHeader(
              'Content-Type',
              'text/javascript; charset=utf-8',
            );
            response.setHeader('Cache-Control', 'no-cache');
            response.setHeader('Service-Worker-Allowed', '/');
            response.end(source);
          } catch {
            response.statusCode = 503;
            response.end(
              'Build the PWA service worker with npm run build first.',
            );
          }
        });
      },
    },
  ],
  envDir: fileURLToPath(new URL('../..', import.meta.url)),
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false } },
  },
});
