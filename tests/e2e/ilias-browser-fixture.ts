import { createServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';

// A real local HTTPS server exercises browser redirects and response headers.
// The certificate is temporary and trusted only by the isolated test context.
export async function startIliasBrowserFixture(
  directory: string,
  overrides: Record<string, string> = {},
) {
  const key = join(directory, 'fixture-key.pem');
  const cert = join(directory, 'fixture-cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=ilias.studium.kit.edu',
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  );
  const requests: string[] = [];
  const state = {
    rateLimit: false,
    favourites: 'course' as 'course' | 'empty' | 'unknown',
  };
  const pages: Record<string, string> = {
    '100':
      '<h1>Analysis</h1><a href="goto.php?target=fold_101">Vorlesungen</a><a href="/goto.php/fold/102">Übungen</a>',
    '101':
      '<h1>Vorlesungen</h1><div id="materials"></div><script>setTimeout(() => { document.querySelector("#materials").innerHTML = \'<a href="/goto.php/sess/103">Woche 1</a>\'; }, 500);</script>',
    '102':
      '<h1>Übungen</h1><article><a href="/goto.php/file/2">Übungsblatt 1.pdf</a><span>Hochgeladen am: 28.10.2026</span></article>',
    '103':
      '<h1>Woche 1</h1><article><a href="/goto.php/file/1">Vorlesung 1.pdf</a><span>Hochgeladen am: 27.10.2026 · Geändert am: 28.10.2026</span></article>',
    '104':
      '<h1>Zusätzliche Übungen</h1><article><a href="/goto.php/file/3">Übungsblatt 2.pdf</a></article><article><a href="/goto.php/file/4">Lösung 2.pdf</a></article>',
    ...overrides,
  };
  const server = createServer(
    { key: await readFile(key), cert: await readFile(cert) },
    (request, response) => {
      const url = new URL(request.url ?? '/', 'https://ilias.studium.kit.edu');
      if (url.pathname === '/favicon.ico') {
        response.writeHead(204);
        response.end();
        return;
      }
      requests.push(url.pathname + url.search);
      response.setHeader('Cache-Control', 'no-store');
      if (url.pathname === '/login.php') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end('<h1>ILIAS anmelden</h1><input type="password">');
        return;
      }
      if (!request.headers.cookie?.includes('fixture_login=signed-in')) {
        response.writeHead(302, { Location: '/login.php' });
        response.end();
        return;
      }
      const object =
        url.pathname.match(/^\/goto\.php\/(crs|fold|sess)\/(\d+)$/) ??
        url.searchParams.get('target')?.match(/^(crs|fold|sess)_(\d+)$/);
      if (object) {
        if (state.rateLimit && object[2] === '100') {
          response.writeHead(429, {
            'Retry-After': '1800',
            'Content-Type': 'text/html; charset=utf-8',
          });
          response.end('<h1>Bitte später erneut versuchen</h1>');
          return;
        }
        response.writeHead(302, {
          Location: '/ilias.php?baseClass=ilRepositoryGUI&ref_id=' + object[2],
        });
        response.end();
        return;
      }
      const body =
        url.searchParams.get('baseClass')?.toLowerCase() === 'ildashboardgui'
          ? state.favourites === 'empty'
            ? '<h1>Dashboard</h1><section id="block_dash_fav_0">Keine Favoriten vorhanden.</section>'
            : state.favourites === 'unknown'
              ? '<h1>Dashboard</h1>'
              : '<h1>Dashboard</h1><section id="block_dash_fav_0"><a href="/goto.php/crs/100">Analysis</a></section>'
          : pages[url.searchParams.get('ref_id') ?? ''];
      response.writeHead(body ? 200 : 404, {
        'Content-Type': 'text/html; charset=utf-8',
      });
      response.end(body ?? '<h1>Unbekannte Seite</h1>');
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Fixture server did not bind');
  return {
    port: address.port,
    requests,
    state,
    setPage: (ref: string, html: string) => {
      pages[ref] = html;
    },
    courseRequests: () =>
      requests.filter((url) => url === '/goto.php/crs/100').length,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
