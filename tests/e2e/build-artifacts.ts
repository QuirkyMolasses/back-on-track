import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { resolve } from 'node:path';
export default async function buildArtifacts() {
  execFileSync(process.execPath, ['scripts/build-extension.mjs'], {
    env: {
      ...process.env,
      BOT_APP_ORIGIN: 'http://localhost:5173',
      BOT_AUTOMATIC_CHECKS: 'on',
      BOT_EXTENSION_OUT_DIR: resolve('.test-artifacts/extension'),
    },
    stdio: 'pipe',
  });
  await build({
    entryPoints: ['apps/web/src/service-worker.ts'],
    outfile: '.test-artifacts/sw.js',
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
  });
}
