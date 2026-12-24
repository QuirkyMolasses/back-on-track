import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import type { Helpers, Root, Rule } from 'postcss';
/**
 * A touch leaves `:hover` stuck on what was tapped. Every hover style applies
 * only to devices that can hover; writing it down once covers all of them.
 */
const hoverOnlyWithMouse = {
  postcssPlugin: 'hover-only-with-mouse',
  Once(root: Root, { AtRule }: Helpers) {
    const rules: Rule[] = [];
    root.walkRules(/:hover/, (rule) => void rules.push(rule));
    for (const rule of rules) {
      const hovering = rule.selectors.filter((s) => s.includes(':hover'));
      const others = rule.selectors.filter((s) => !s.includes(':hover'));
      const media = new AtRule({
        name: 'media',
        params: '(hover: hover) and (pointer: fine)',
      });
      media.append(rule.clone({ selectors: hovering }));
      rule.after(media);
      if (others.length) rule.selectors = others;
      else rule.remove();
    }
  },
};
export default defineConfig({
  css: { postcss: { plugins: [hoverOnlyWithMouse] } },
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
