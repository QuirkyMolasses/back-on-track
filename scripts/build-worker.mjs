import { build } from 'esbuild';
await build({
  entryPoints: ['apps/worker/src/index.ts'],
  outfile: 'apps/worker/dist/index.js',
  external: ['cloudflare:sockets'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
});
await build({
  entryPoints: ['apps/web/src/service-worker.ts'],
  outfile: 'apps/web/dist/sw.js',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
});
