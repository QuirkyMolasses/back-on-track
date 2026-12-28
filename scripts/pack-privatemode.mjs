// Packs Privatemode's encryption for the website: Cloudflare hosts files of at
// most 25 MiB, and it is 28 MiB. The page unpacks it (apps/web/src/privatemode.ts).
import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const code = await readFile(
  'node_modules/privatemode-ai/dist/privatemode.wasm',
);
const packed = gzipSync(code, { level: 9 });
await writeFile('apps/web/public/privatemode.packed.bin', packed);
console.log(`Privatemode packed: ${(packed.length / 1e6).toFixed(1)} MB.`);
