import { build } from 'esbuild';
import { mkdir, copyFile, writeFile } from 'node:fs/promises';
import { prebuiltAppConfig, ModelType } from '@mlc-ai/web-llm';
const origin = process.env.BOT_APP_ORIGIN || 'http://localhost:5173';
const url = new URL(origin);
if (
  url.origin !== origin ||
  (url.protocol !== 'https:' && origin !== 'http://localhost:5173')
)
  throw new Error(
    'BOT_APP_ORIGIN must be an exact HTTPS origin or http://localhost:5173',
  );
const dir = process.env.BOT_EXTENSION_OUT_DIR || 'apps/extension/dist';
await mkdir(dir, { recursive: true });
await build({
  entryPoints: [
    'apps/extension/src/popup.ts',
    'apps/extension/src/background.ts',
    'apps/extension/src/content.ts',
    'apps/extension/src/content-sync.ts',
    'apps/extension/src/content-page.ts',
    'apps/extension/src/local-ai-offscreen.ts',
    'apps/extension/src/local-ai-worker.ts',
    'apps/extension/src/local-ai-cache-worker.ts',
  ],
  outdir: dir,
  bundle: true,
  format: 'iife',
  target: 'chrome120',
  define: {
    __APP_ORIGIN__: JSON.stringify(origin),
    __AUTOMATIC_CHECKS__: String(process.env.BOT_AUTOMATIC_CHECKS === 'on'),
  },
  minify: true,
});
await copyFile('apps/web/public/icons/icon-192.png', `${dir}/icon-192.png`);
for (const file of ['popup.html', 'popup.css', 'local-ai-offscreen.html'])
  await copyFile(`apps/extension/${file}`, `${dir}/${file}`);
await writeFile(
  `${dir}/local-ai-models.json`,
  JSON.stringify(
    prebuiltAppConfig.model_list
      .filter((model) => (model.model_type ?? ModelType.LLM) === ModelType.LLM)
      .map((model) => ({
        id: model.model_id,
        memoryMB: model.vram_required_MB,
        features: model.required_features ?? [],
      })),
  ),
);
await writeFile(
  `${dir}/manifest.json`,
  JSON.stringify(
    {
      manifest_version: 3,
      name: 'Back on Track · KIT ILIAS',
      version: '1.18.0',
      description:
        'Importiere Lernmaterial aus deiner angemeldeten KIT-ILIAS-Sitzung.',
      permissions: [
        'activeTab',
        'scripting',
        'storage',
        'alarms',
        'webRequest',
        'offscreen',
      ],
      optional_permissions: ['notifications'],
      optional_host_permissions: [
        'https://ilias.studium.kit.edu/*',
        `${url.protocol}//${url.hostname}/*`,
        'https://github.com/*',
        'https://raw.githubusercontent.com/*',
        // Web search for the assistant: the search engine and result pages.
        'https://*/*',
      ],
      action: { default_popup: 'popup.html' },
      background: { service_worker: 'background.js' },
      externally_connectable: {
        matches: [`${url.protocol}//${url.hostname}/*`],
      },
      content_security_policy: {
        extension_pages:
          "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; object-src 'none'; base-uri 'none'",
      },
    },
    null,
    2,
  ),
);
console.log(
  `Extension built in ${dir}; only ${origin} may request reviewed imports.`,
);
