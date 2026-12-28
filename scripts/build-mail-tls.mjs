// Builds the mailbox's TLS (apps/mail-tls) for the page. The result is
// committed, since neither the site's build nor GitHub needs Go for it. Run it
// with the newest Go after a security release of Go or once in a while: the
// list of trusted authorities comes along (go get -u, then this).
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const out = 'apps/web/src/mail-tls';
const work = await mkdtemp(join(tmpdir(), 'mail-tls-'));
try {
  const wasm = join(work, 'tls.wasm');
  execFileSync(
    'go',
    ['build', '-trimpath', '-ldflags=-s -w -buildid=', '-o', wasm, '.'],
    {
      cwd: 'apps/mail-tls',
      env: { ...process.env, GOOS: 'js', GOARCH: 'wasm' },
      stdio: 'inherit',
    },
  );
  const root = execFileSync('go', ['env', 'GOROOT'], { encoding: 'utf8' });
  const glue = await readFile(
    join(root.trim(), 'lib/wasm/wasm_exec.js'),
    'utf8',
  );
  // Exported instead of global: Privatemode brings a Go of its own version.
  const own = glue.replace('globalThis.Go = class', 'made.Go = class');
  if (own === glue) throw new Error('wasm_exec.js has changed.');
  await writeFile(
    `${out}/go-runtime.js`,
    `/* eslint-disable */\n// Go's own file, made a module by scripts/build-mail-tls.mjs.\nconst made = {};\n${own}\nexport const Go = made.Go;\n`,
  );
  await writeFile(
    `${out}/tls.packed.bin`,
    gzipSync(await readFile(wasm), { level: 9 }),
  );
} finally {
  await rm(work, { recursive: true });
}
